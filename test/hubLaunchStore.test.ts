import { expect, test } from 'bun:test';
import { useHubLaunchStore } from '../src/stores/useHubLaunchStore';

test('concurrent Hub launches retain each app’s progress across page subscriptions', () => {
  const { startLaunch, finishLaunch, setInstallProgress } = useHubLaunchStore.getState();
  const appA = { appId: 'app-a', version: '1.0.0' };
  const appB = { appId: 'app-b', version: '1.0.0' };
  let visibleState = useHubLaunchStore.getState();
  const unmount = useHubLaunchStore.subscribe((state) => { visibleState = state; });

  expect(startLaunch(appA.appId)).toBe(true);
  setInstallProgress({ ...appA, stage: 'downloading', percent: 25 });
  expect(startLaunch(appB.appId)).toBe(true);
  setInstallProgress({ ...appB, stage: 'downloading', percent: 60 });
  expect([...visibleState.launchingAppIds]).toEqual([appA.appId, appB.appId]);
  expect(visibleState.installProgressByAppId.get(appA.appId)?.percent).toBe(25);
  expect(visibleState.installProgressByAppId.get(appB.appId)?.percent).toBe(60);

  unmount();
  setInstallProgress({ ...appA, stage: 'verifying', percent: null });
  setInstallProgress({ ...appB, stage: 'done', percent: 100 });
  finishLaunch(appB.appId);
  setInstallProgress({ ...appA, stage: 'extracting', percent: 75 });

  visibleState = useHubLaunchStore.getState();
  const unmountAgain = useHubLaunchStore.subscribe((state) => { visibleState = state; });
  try {
    expect([...visibleState.launchingAppIds]).toEqual([appA.appId]);
    expect(startLaunch(appA.appId)).toBe(false);
    expect([...visibleState.installProgressByAppId.values()]).toEqual([
      { ...appA, stage: 'extracting', percent: 75 },
    ]);
    setInstallProgress({ ...appA, stage: 'error', percent: null });
    expect(visibleState.installProgressByAppId.size).toBe(0);
    finishLaunch(appA.appId);
    expect(visibleState.launchingAppIds.size).toBe(0);
  } finally {
    unmountAgain();
  }
});

test('launch task state machine supports background loading, non-intrusive ready transition, modal reopen, and cancellation', () => {
  const store = useHubLaunchStore.getState();
  const inputA = { appId: 'game-a', mode: 'workspace' as const };
  const inputB = { appId: 'game-b', mode: 'sidepanel' as const };

  try {
    // 1. Register foreground task A -> opens modal with backgrounded=false
    store.registerTask(
      { appId: 'game-a', appName: '象棋', version: '1.3.0', engine: 'web', type: 'minigame', mode: 'workspace', launchInput: inputA },
      'preparing',
    );
    expect(useHubLaunchStore.getState().activeModalAppId).toBe('game-a');
    expect(useHubLaunchStore.getState().tasksByAppId.get('game-a')?.backgrounded).toBe(false);

    // 2. Progress updates sync into task state
    store.setInstallProgress({
      appId: 'game-a',
      version: '1.3.0',
      stage: 'downloading',
      percent: 42,
      receivedBytes: 420,
      totalBytes: 1000,
      speedBytesPerSec: 100,
    });
    expect(useHubLaunchStore.getState().tasksByAppId.get('game-a')).toMatchObject({
      status: 'downloading',
      percent: 42,
      receivedBytes: 420,
      totalBytes: 1000,
      speedBytesPerSec: 100,
    });

    // 3. Minimize to background -> closes modal, marks backgrounded=true
    store.minimizeToBackground('game-a');
    expect(useHubLaunchStore.getState().activeModalAppId).toBeNull();
    expect(useHubLaunchStore.getState().tasksByAppId.get('game-a')?.backgrounded).toBe(true);

    // 4. Preparation completes while backgrounded -> transitions to ready (non-intrusive!)
    expect(store.completePreparation('game-a')).toBe('ready');
    expect(useHubLaunchStore.getState().tasksByAppId.get('game-a')).toMatchObject({
      status: 'ready',
      percent: 100,
      backgrounded: true,
    });
    expect(useHubLaunchStore.getState().activeModalAppId).toBeNull();

    // 5. Register foreground task B and finish preparation in foreground -> transitions directly to starting
    store.registerTask(
      { appId: 'game-b', appName: '杂交版', version: '0.26.1', engine: 'godot', type: 'minigame', mode: 'sidepanel', launchInput: inputB },
      'preparing',
    );
    expect(useHubLaunchStore.getState().activeModalAppId).toBe('game-b');
    expect(store.completePreparation('game-b')).toBe('starting');
    expect(useHubLaunchStore.getState().tasksByAppId.get('game-b')?.status).toBe('starting');

    // 6. Cancel task B -> transitions to cancelled, closes modal, clears installProgressByAppId
    store.setInstallProgress({ appId: 'game-b', version: '0.26.1', stage: 'extracting', percent: 55 });
    store.cancelTask('game-b');
    expect(useHubLaunchStore.getState().tasksByAppId.get('game-b')?.status).toBe('cancelled');
    expect(useHubLaunchStore.getState().activeModalAppId).toBeNull();
    expect(useHubLaunchStore.getState().installProgressByAppId.has('game-b')).toBe(false);

    // 7. Reopen ready task A modal and dismiss
    store.openTaskModal('game-a');
    expect(useHubLaunchStore.getState().activeModalAppId).toBe('game-a');
    store.dismissTask('game-a');
    expect(useHubLaunchStore.getState().tasksByAppId.has('game-a')).toBe(false);
    expect(useHubLaunchStore.getState().activeModalAppId).toBeNull();
  } finally {
    store.dismissTask('game-a');
    store.dismissTask('game-b');
  }
});
