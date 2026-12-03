import { afterEach, describe, expect, mock, test } from 'bun:test';
import type {
  MiniAppLaunchInput,
  MiniAppLaunchRoomContext,
  MiniAppRuntimeSnapshot,
  RunningMiniAppState,
} from '../src/shared/miniapp';
import { getOrderedTrayTasks } from '../src/components/MiniAppBackgroundTray';
import {
  dismissHubLaunchTask,
  enterHubLaunchTask,
  launchHubApp,
} from '../src/services/hubLaunchFlow';
import { useHubLaunchStore } from '../src/stores/useHubLaunchStore';

function makeRunningState(overrides: Partial<RunningMiniAppState> = {}): RunningMiniAppState {
  return {
    appId: 'demo-game',
    name: '演示游戏',
    type: 'minigame',
    engine: 'godot',
    version: '1.0.0',
    mode: 'workspace',
    supportedModes: ['sidepanel', 'workspace', 'standalone'],
    sidepanelWidth: 400,
    source: 'installed',
    crossOriginIsolated: true,
    loading: false,
    overlayHidden: false,
    ...overrides,
  };
}

interface MockHubHarness {
  runtimeApps: RunningMiniAppState[];
  setActiveTab: ReturnType<typeof mock>;
  launch: ReturnType<typeof mock>;
  close: ReturnType<typeof mock>;
  emitRuntime: (apps: RunningMiniAppState[]) => void;
  getHubState: () => {
    hubRuntime: MiniAppRuntimeSnapshot;
    refreshHubLocal: () => Promise<void>;
    refreshHubPresence: () => Promise<void>;
    setActiveTab: (tab: 'hub') => void;
  };
  cleanup: () => void;
}

function setupMockHub(): MockHubHarness {
  const listeners = new Set<(snapshot: MiniAppRuntimeSnapshot) => void>();
  let runtimeApps: RunningMiniAppState[] = [];

  const emitRuntime = (apps: RunningMiniAppState[]) => {
    runtimeApps = apps;
    for (const listener of listeners) {
      listener({ apps });
    }
  };

  const launch = mock(async (_input: MiniAppLaunchInput) => makeRunningState({ loading: false }));
  const close = mock(async (appId: string) => {
    runtimeApps = runtimeApps.filter((app) => app.appId !== appId);
    return { ok: true };
  });
  const setActiveTab = mock((_tab: 'hub') => undefined);

  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window: unknown }).window = {
    orbit: {
      hub: {
        listInstalled: async () => [],
        prepare: async () => null,
        launch,
        close,
        cancelLaunch: async () => true,
        getRuntimeSnapshot: async () => ({ apps: runtimeApps }),
        onRuntimeChanged: (listener: (snapshot: MiniAppRuntimeSnapshot) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
  };

  return {
    get runtimeApps() {
      return runtimeApps;
    },
    set runtimeApps(apps: RunningMiniAppState[]) {
      runtimeApps = apps;
    },
    setActiveTab,
    launch,
    close,
    emitRuntime,
    getHubState: () => ({
      hubRuntime: { apps: runtimeApps },
      refreshHubLocal: async () => undefined,
      refreshHubPresence: async () => undefined,
      setActiveTab,
    }),
    cleanup: () => {
      listeners.clear();
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window: unknown }).window = prevWindow;
      }
    },
  };
}

const cleanupApps: string[] = [];

afterEach(() => {
  for (const appId of cleanupApps.splice(0)) {
    dismissHubLaunchTask(appId);
    useHubLaunchStore.getState().finishLaunch(appId);
  }
});

describe('hubLaunchFlow Greptile regression fixes', () => {
  test('cold-starting a cached/builtin game registers a starting task and opens the launch modal', async () => {
    const harness = setupMockHub();
    cleanupApps.push('cached-game');
    const loadingDone = Promise.withResolvers<void>();

    harness.launch.mockImplementation(async () => {
      const loadingState = makeRunningState({ appId: 'cached-game', name: '缓存游戏', loading: true });
      harness.runtimeApps = [loadingState];
      return loadingState;
    });

    try {
      const launchPromise = launchHubApp(
        { appId: 'cached-game', mode: 'workspace' },
        { appName: '缓存游戏', version: '1.0.0', engine: 'godot', type: 'minigame' },
        harness.getHubState,
      );

      // 等待异步 launch 调用注册任务
      await Promise.resolve();
      await Promise.resolve();

      expect(useHubLaunchStore.getState().tasksByAppId.get('cached-game')?.status).toBe('starting');
      expect(useHubLaunchStore.getState().activeModalAppId).toBe('cached-game');

      harness.emitRuntime([makeRunningState({ appId: 'cached-game', name: '缓存游戏', loading: false })]);
      loadingDone.resolve();
      await launchPromise;

      expect(useHubLaunchStore.getState().tasksByAppId.has('cached-game')).toBe(false);
      expect(harness.setActiveTab).toHaveBeenCalledWith('hub');
    } finally {
      harness.cleanup();
    }
  });

  test('retrying a failed launch closes the errored container instead of focusing it as success', async () => {
    const harness = setupMockHub();
    cleanupApps.push('broken-game');

    let attempt = 0;
    harness.launch.mockImplementation(async () => {
      attempt += 1;
      if (attempt === 1) {
        const failed = makeRunningState({
          appId: 'broken-game',
          name: '故障游戏',
          loading: false,
          error: 'WebGL init failed',
        });
        harness.runtimeApps = [failed];
        return failed;
      }
      const recovered = makeRunningState({ appId: 'broken-game', name: '故障游戏', loading: false });
      harness.runtimeApps = [recovered];
      return recovered;
    });

    try {
      await launchHubApp(
        { appId: 'broken-game', mode: 'workspace' },
        { appName: '故障游戏', version: '1.0.0', engine: 'godot', type: 'minigame' },
        harness.getHubState,
      );

      expect(useHubLaunchStore.getState().tasksByAppId.get('broken-game')).toMatchObject({
        status: 'error',
        message: 'WebGL init failed',
      });
      expect(harness.setActiveTab).not.toHaveBeenCalled();

      await enterHubLaunchTask('broken-game');

      expect(harness.close).toHaveBeenCalledWith('broken-game');
      expect(harness.launch).toHaveBeenCalledTimes(2);
      expect(useHubLaunchStore.getState().tasksByAppId.has('broken-game')).toBe(false);
      expect(harness.setActiveTab).toHaveBeenCalledWith('hub');
    } finally {
      harness.cleanup();
    }
  });

  test('backgrounding during starting does not steal focus when startup completes, and entering later switches tab', async () => {
    const harness = setupMockHub();
    cleanupApps.push('bg-game');

    harness.launch.mockImplementation(async () => {
      const existingReady = harness.runtimeApps.find((a) => a.appId === 'bg-game' && !a.loading);
      if (existingReady) return existingReady;
      const loadingState = makeRunningState({ appId: 'bg-game', name: '后台游戏', loading: true });
      harness.runtimeApps = [loadingState];
      return loadingState;
    });

    try {
      const launchPromise = launchHubApp(
        { appId: 'bg-game', mode: 'workspace' },
        { appName: '后台游戏', version: '1.0.0', engine: 'godot', type: 'minigame' },
        harness.getHubState,
      );

      await Promise.resolve();
      await Promise.resolve();

      // 用户在启动中点击后台加载
      useHubLaunchStore.getState().minimizeToBackground('bg-game');
      expect(useHubLaunchStore.getState().activeModalAppId).toBeNull();

      // 容器加载完成
      harness.emitRuntime([makeRunningState({ appId: 'bg-game', name: '后台游戏', loading: false })]);
      await launchPromise;

      // 不会强行切换页面，而是保留 ready 状态
      expect(harness.setActiveTab).not.toHaveBeenCalled();
      expect(useHubLaunchStore.getState().tasksByAppId.get('bg-game')).toMatchObject({
        status: 'ready',
        percent: 100,
        backgrounded: true,
      });

      // 用户主动点击「立即进入」后切入工坊并清理任务
      await enterHubLaunchTask('bg-game');
      expect(harness.setActiveTab).toHaveBeenCalledWith('hub');
      expect(useHubLaunchStore.getState().tasksByAppId.has('bg-game')).toBe(false);
    } finally {
      harness.cleanup();
    }
  });

  test('accepting a room invite while game is starting delivers hot roomJoin once startup completes', async () => {
    const harness = setupMockHub();
    cleanupApps.push('invite-game');

    const launchCalls: MiniAppLaunchInput[] = [];
    harness.launch.mockImplementation(async (input: MiniAppLaunchInput) => {
      launchCalls.push(input);
      if (launchCalls.length === 1) {
        const loadingState = makeRunningState({ appId: 'invite-game', name: '象棋', loading: true });
        harness.runtimeApps = [loadingState];
        return loadingState;
      }
      const readyState = makeRunningState({ appId: 'invite-game', name: '象棋', loading: false });
      harness.runtimeApps = [readyState];
      return readyState;
    });

    const roomInvite: MiniAppLaunchRoomContext = {
      inviteId: 'inv-1',
      appId: 'invite-game',
      roomId: 'room-888',
      roomName: '棋友房间',
      inviter: { userId: 'u-1', displayName: '队友' },
      acceptedAt: '2026-12-03T12:00:00.000Z',
    };

    try {
      const firstLaunch = launchHubApp(
        { appId: 'invite-game', mode: 'workspace' },
        { appName: '象棋', version: '1.3.0', engine: 'web', type: 'minigame' },
        harness.getHubState,
      );

      await Promise.resolve();
      await Promise.resolve();

      // 启动中收到组队邀请
      await launchHubApp(
        { appId: 'invite-game', mode: 'workspace', launchRoom: roomInvite },
        { appName: '象棋', version: '1.3.0', engine: 'web', type: 'minigame' },
        harness.getHubState,
      );

      // 首次启动完成 -> 自动补发带 launchRoom 的热进房
      harness.emitRuntime([makeRunningState({ appId: 'invite-game', name: '象棋', loading: false })]);
      await firstLaunch;

      expect(launchCalls).toHaveLength(2);
      expect(launchCalls[0]?.launchRoom).toBeUndefined();
      expect(launchCalls[1]?.launchRoom).toEqual(roomInvite);
    } finally {
      harness.cleanup();
    }
  });

  test('consecutive room invites during startup and hot-join deliver the latest invite without dropping', async () => {
    const harness = setupMockHub();
    cleanupApps.push('multi-invite-game');

    const secondJoinGate = Promise.withResolvers<void>();
    const launchCalls: MiniAppLaunchInput[] = [];
    harness.launch.mockImplementation(async (input: MiniAppLaunchInput) => {
      launchCalls.push(input);
      if (launchCalls.length === 1) {
        const loadingState = makeRunningState({ appId: 'multi-invite-game', name: '象棋', loading: true });
        harness.runtimeApps = [loadingState];
        return loadingState;
      }
      if (launchCalls.length === 2) {
        await secondJoinGate.promise;
      }
      const readyState = makeRunningState({ appId: 'multi-invite-game', name: '象棋', loading: false });
      harness.runtimeApps = [readyState];
      return readyState;
    });

    const invite1: MiniAppLaunchRoomContext = {
      inviteId: 'inv-1',
      appId: 'multi-invite-game',
      roomId: 'room-1',
      inviter: { userId: 'u-1', displayName: '队友A' },
      acceptedAt: '2026-12-03T12:00:00.000Z',
    };
    const invite2: MiniAppLaunchRoomContext = {
      inviteId: 'inv-2',
      appId: 'multi-invite-game',
      roomId: 'room-2',
      inviter: { userId: 'u-2', displayName: '队友B' },
      acceptedAt: '2026-12-03T12:00:05.000Z',
    };

    try {
      const firstLaunch = launchHubApp(
        { appId: 'multi-invite-game', mode: 'workspace' },
        { appName: '象棋', version: '1.3.0', engine: 'web', type: 'minigame' },
        harness.getHubState,
      );

      await Promise.resolve();
      await Promise.resolve();

      // 邀请 1 在启动中到达
      await launchHubApp(
        { appId: 'multi-invite-game', mode: 'workspace', launchRoom: invite1 },
        { appName: '象棋', version: '1.3.0', engine: 'web', type: 'minigame' },
        harness.getHubState,
      );

      // 首次启动完成，开始执行邀请 1 的热进房
      harness.emitRuntime([makeRunningState({ appId: 'multi-invite-game', name: '象棋', loading: false })]);
      await Promise.resolve();
      await Promise.resolve();

      // 邀请 1 热进房进行中，又收到连续邀请 2
      await launchHubApp(
        { appId: 'multi-invite-game', mode: 'workspace', launchRoom: invite2 },
        { appName: '象棋', version: '1.3.0', engine: 'web', type: 'minigame' },
        harness.getHubState,
      );

      secondJoinGate.resolve();
      await firstLaunch;

      expect(launchCalls).toHaveLength(3);
      expect(launchCalls[1]?.launchRoom).toEqual(invite1);
      expect(launchCalls[2]?.launchRoom).toEqual(invite2);
    } finally {
      harness.cleanup();
    }
  });

  test('tray task ordering prioritizes active downloads/starts ahead of ready and error tasks', () => {
    const store = useHubLaunchStore.getState();
    cleanupApps.push('ready-app', 'downloading-app', 'error-app');

    store.registerTask(
      { appId: 'ready-app', appName: '就绪游戏', version: '1.0.0', launchInput: { appId: 'ready-app' } },
      'preparing',
    );
    store.minimizeToBackground('ready-app');
    store.completePreparation('ready-app');

    store.registerTask(
      { appId: 'error-app', appName: '失败游戏', version: '1.0.0', launchInput: { appId: 'error-app' } },
      'preparing',
    );
    store.updateTask('error-app', { status: 'error', message: 'boom' });

    store.registerTask(
      { appId: 'downloading-app', appName: '下载中游戏', version: '1.0.0', launchInput: { appId: 'downloading-app' } },
      'downloading',
    );

    const ordered = getOrderedTrayTasks(useHubLaunchStore.getState().tasksByAppId);
    expect(ordered.map((t) => t.appId)).toEqual(['downloading-app', 'ready-app', 'error-app']);
  });
});
