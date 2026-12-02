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
