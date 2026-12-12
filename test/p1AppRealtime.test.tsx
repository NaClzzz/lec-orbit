import { expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import { mount, setupDom } from './helpers/queryDom';
import { flush, member, setupOrbit } from './helpers/orbitQueries';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { punchApi } from '../src/services/punchApi';
import * as orbitApi from '../src/services/orbitServerApi';

test('主窗口隐藏时停止 HTTP 时钟，连续订阅仍保留三分钟打卡心跳，切换账号丢弃旧连接消息', async () => {
  setupDom();
  setupOrbit();
  Object.assign(globalThis, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });
  const timers = new Map<number, Function[]>();
  spyOn(window, 'setInterval').mockImplementation((fn, delay) => {
    const slot = timers.get(delay!) ?? [];
    slot.push(fn as Function);
    timers.set(delay!, slot);
    return Number(delay);
  });
  const connect = spyOn(orbitApi, 'connectOrbitWebSocket').mockReturnValue(() => {});
  const keep = spyOn(punchApi, 'sendAttendanceKeepAlive').mockResolvedValue({} as never);
  const sync = mock(() => {});
  useOrbitStore.setState({
    ready: false,
    auth: member(),
    attendance: { isCheckedIn: true } as never,
    bootstrap: mock(async () => {}),
    syncStaleData: sync,
    config: { ...useOrbitStore.getState().config, remindersEnabled: false, backdropMotion: false },
  });
  const { App } = await import('../src/app/App');
  const page = await mount(<App />);
  try {
    const [receive, connection] = connect.mock.calls[0]!;
    await act(async () => {
      connection!(true);
      receive({ type: 'orbit.ready', payload: { domains: ['orbit/center', 'hub/presence'] } });
      await flush();
    });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => {
      for (const tick of timers.get(60_000) ?? []) await tick();
      await flush();
    });
    expect(sync).not.toHaveBeenCalled();
    expect(timers.get(180_000)).toHaveLength(1);
    await act(async () => {
      await timers.get(180_000)![0]!();
      await flush();
    });
    expect(keep).toHaveBeenCalledTimes(1);
    await act(async () => {
      useOrbitStore.getState().setAuthState(member('乙'));
      await flush();
    });
    receive({ type: 'announcement.created', payload: { id: '旧账号的公告' } });
    expect(useOrbitStore.getState().orbitAnnouncements.some((a) => a.id === '旧账号的公告')).toBe(false);
    expect(connect).toHaveBeenCalledTimes(2);
  } finally {
    await page.unmount();
    mock.restore();
  }
});
