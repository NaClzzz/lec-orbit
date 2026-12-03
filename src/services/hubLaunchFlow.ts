import {
  MINIAPP_INSTALL_CANCELLED_MESSAGE,
  modeDisplayLabel,
  type MiniAppLaunchInput,
  type MiniAppRuntimeSnapshot,
  type RunningMiniAppState,
} from '@shared/miniapp';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import {
  isPreparingLaunch,
  useHubLaunchStore,
  type MiniAppLaunchTask,
} from '@/stores/useHubLaunchStore';

type LaunchDetails = Pick<MiniAppLaunchTask, 'appName' | 'version' | 'iconUrl' | 'engine' | 'type'>;
type GetHubState = () => {
  hubRuntime: MiniAppRuntimeSnapshot;
  refreshHubLocal: () => Promise<void>;
  refreshHubPresence: () => Promise<void>;
  setActiveTab: (tab: 'hub') => void;
};

interface LaunchRequest {
  getHubState: GetHubState;
  cancellation?: Promise<void>;
}

const requests = new Map<string, LaunchRequest>();
const getLaunchState = useHubLaunchStore.getState;

export async function launchHubApp(input: MiniAppLaunchInput, details: LaunchDetails, getHubState: GetHubState) {
  const { appId, launchRoom, remoteBundle } = input;
  const state = getLaunchState();
  const task = state.tasksByAppId.get(appId);
  if (task && task.status !== 'cancelled') {
    if (!launchRoom || state.launchingAppIds.has(appId)) {
      if (launchRoom && !task.cancelling && isPreparingLaunch(task.status) &&
        (!remoteBundle || (task.version === remoteBundle.version &&
          task.launchInput.remoteBundle?.bundleSha256 === remoteBundle.bundleSha256))) {
        const mode = input.mode ?? task.mode;
        state.updateTask(appId, { launchInput: { ...task.launchInput, mode, launchRoom }, mode });
      }
      state.openTaskModal(appId);
      return;
    }
  }
  await runLaunch(input, details, getHubState);
}

export async function enterHubLaunchTask(appId: string) {
  const task = getLaunchState().tasksByAppId.get(appId);
  const request = requests.get(appId);
  if (!task || !request || (task.status !== 'ready' && task.status !== 'error')) return;
  await runLaunch(task.launchInput, task, request.getHubState);
}

export function dismissHubLaunchTask(appId: string): void {
  requests.delete(appId);
  getLaunchState().dismissTask(appId);
}

function markCancelled(appId: string, appName: string): void {
  const state = getLaunchState();
  if (state.tasksByAppId.get(appId)?.status === 'cancelled') return;
  state.cancelTask(appId);
  notifyToast({ tone: 'info', title: `《${appName}》${MINIAPP_INSTALL_CANCELLED_MESSAGE}` });
}

export async function cancelHubLaunch(appId: string) {
  const state = getLaunchState();
  const task = state.tasksByAppId.get(appId);
  const request = requests.get(appId);
  if (!request || !task || task.cancelling) return;
  const preparing = isPreparingLaunch(task.status);
  if (!preparing && task.status !== 'starting') return;

  state.updateTask(appId, { cancelling: true });
  request.cancellation = (async () => {
    try {
      const stopped = await getOrbitClient().hub.cancelLaunch(appId);
      if (stopped || preparing) {
        markCancelled(appId, task.appName);
      } else {
        state.updateTask(appId, { cancelling: false });
      }
    } catch (error) {
      state.updateTask(appId, { cancelling: false });
      notifyToast({
        tone: 'error',
        title: '中止加载失败',
        description: error instanceof Error ? error.message : undefined,
      });
    }
  })();
  await request.cancellation;
}

async function waitForStartup(launched: RunningMiniAppState): Promise<RunningMiniAppState> {
  if (launched.error) throw new Error(launched.error);
  if (!launched.loading) return launched;

  const hub = getOrbitClient().hub;
  return new Promise((resolve, reject) => {
    const check = (snapshot: MiniAppRuntimeSnapshot) => {
      const app = snapshot.apps.find(({ appId }) => appId === launched.appId);
      if (app?.loading && !app.error) return;
      unsubscribe();
      if (app && !app.error) resolve(app);
      else reject(new Error(app?.error ?? '游戏已关闭'));
    };
    const unsubscribe = hub.onRuntimeChanged(check);
    void hub.getRuntimeSnapshot().then(check, (error) => {
      unsubscribe();
      reject(error);
    });
  });
}

async function runLaunch(input: MiniAppLaunchInput, details: LaunchDetails, getHubState: GetHubState) {
  const { appId, remoteBundle } = input;
  const { appName, version, iconUrl, engine, type } = details;
  const hub = getOrbitClient().hub;
  const store = getLaunchState();
  if (!store.startLaunch(appId)) return;

  const previous = store.tasksByAppId.get(appId);
  const request: LaunchRequest = { getHubState };
  if (previous?.status === 'cancelled') dismissHubLaunchTask(appId);
  if (previous?.status === 'ready' || previous?.status === 'error') requests.set(appId, request);
  const taskIsCancelled = () => getLaunchState().tasksByAppId.get(appId)?.status === 'cancelled';
  const refreshLocal = () => {
    void getHubState().refreshHubLocal().catch((error) => console.warn('[orbit:hub] refresh local apps failed', error));
  };
  let launchInput = input;
  try {
    const running = getHubState().hubRuntime.apps.find((app) => app.appId === appId);
    const canFocusRunning = running && (!remoteBundle || running.version === remoteBundle.version ||
      running.source === 'local-dir' || running.source === 'dev-url');
    const needsPrepare = remoteBundle && !canFocusRunning && !(await hub.listInstalled()).some((app) =>
      app.appId === appId && app.version === remoteBundle.version &&
      app.sha256.toLowerCase() === remoteBundle.bundleSha256.toLowerCase());

    if (needsPrepare) {
      requests.set(appId, request);
      store.registerTask({ appId, appName, version, iconUrl, engine, type, launchInput: input, mode: input.mode }, 'preparing');
      await hub.prepare(input);
      if (request.cancellation) await request.cancellation;
      if (taskIsCancelled()) return;

      launchInput = getLaunchState().tasksByAppId.get(appId)!.launchInput;
      if (store.completePreparation(appId) === 'ready') {
        refreshLocal();
        notifyToast({
          tone: 'success',
          title: `《${appName}》已加载完成`,
          description: '点击立即进入游戏',
          action: {
            label: '立即进入',
            onClick: () => {
              if (requests.get(appId) === request) void enterHubLaunchTask(appId);
            },
          },
        });
        return;
      }
    } else if (previous?.status === 'ready' || previous?.status === 'error') {
      store.updateTask(appId, {
        appName, version, iconUrl, engine, type, status: 'starting', percent: null,
        message: undefined, launchInput: input, mode: input.mode,
      });
    }

    const launched = await hub.launch(launchInput);
    const app = canFocusRunning ? launched : await waitForStartup(launched);
    if (request.cancellation) await request.cancellation;
    if (taskIsCancelled()) return;

    dismissHubLaunchTask(appId);
    if (app.mode === 'workspace') getHubState().setActiveTab('hub');
    refreshLocal();
    void getHubState().refreshHubPresence();

    const room = launchInput.launchRoom;
    notifyToast(room ? {
      tone: 'success',
      title: `正在进入《${app.name || appName}》`,
      description: `已连接 ${room.inviter.displayName} 的房间：${room.roomName || room.roomId}`,
    } : {
      tone: 'success',
      title: `已启动「${app.name}」`,
      description: `当前形态：${modeDisplayLabel(app.mode)}（关闭后自动结算本局并获得评分机会）`,
    });
  } catch (error) {
    if (request.cancellation) await request.cancellation;
    if (taskIsCancelled()) return;
    const message = error instanceof Error ? error.message : '请稍后重试。';
    if (message.endsWith(MINIAPP_INSTALL_CANCELLED_MESSAGE)) {
      markCancelled(appId, appName);
    } else {
      const task = getLaunchState().tasksByAppId.get(appId);
      if (requests.get(appId) === request) store.updateTask(appId, { status: 'error', percent: null, message });
      if (!task || getLaunchState().activeModalAppId !== appId) {
        notifyToast({
          tone: 'error',
          title: launchInput.launchRoom ? '接受组队邀请失败' : `启动「${appName}」失败`,
          description: message,
        });
      }
    }
  } finally {
    const status = getLaunchState().tasksByAppId.get(appId)?.status;
    if (status === 'cancelled') dismissHubLaunchTask(appId);
    else if (status !== 'ready' && status !== 'error') requests.delete(appId);
    store.finishLaunch(appId);
  }
}
