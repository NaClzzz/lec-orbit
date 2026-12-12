import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { overviewTransport } from '../src/services/overview';
import { flush, guest, holdOverview, member, setupOrbit, state } from './helpers/orbitQueries';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { punchApi } from '../src/services/punchApi';

afterEach(async () => {
  state().setAuthState(guest);
  await flush();
  mock.restore();
});

for (const inFlight of [true, false]) {
  test(`今日页冷启首连复用${inFlight ? '在途' : '刚完成'}的通知中心读取，后台工坊推送零请求`, async () => {
    const f = setupOrbit();
    let now = Date.now();
    spyOn(Date, 'now').mockImplementation(() => now);
    const gate = Promise.withResolvers<{ announcements: []; notifications: [] }>();
    const transport = spyOn(overviewTransport, 'read').mockImplementation((_client, _base, path) =>
      path === '/api/v1/inbox/overview' ? gate.promise : undefined);
    const inboxCount = () => transport.mock.calls.filter(([, , path]) => path === '/api/v1/inbox/overview').length;
    await state().bootstrap();
    expect(state().activeTab).toBe('punch-today');
    expect(inboxCount()).toBe(1);
    if (!inFlight) { gate.resolve({ announcements: [], notifications: [] }); await flush(); }
    state().setOrbitWsConnected(true);
    state().applyOrbitWsEvent({ type: 'orbit.ready', payload: { domains: ['orbit/center', 'hub/presence'] } });
    gate.resolve({ announcements: [], notifications: [] });
    await flush();
    expect(inboxCount()).toBe(1);
    for (const seq of [1, 3]) {
      state().applyOrbitWsEvent({ type: 'hub.presence.updated', domain: 'hub/presence', seq, payload: {} });
      await flush();
    }
    expect(f.presence).toHaveBeenCalledTimes(0);
    now += 16_000;
    state().syncStaleData(15_000);
    await flush();
    expect(inboxCount()).toBe(inFlight ? 1 : 2);
    const beforeReconnect = inboxCount();
    state().setOrbitWsConnected(false);
    state().setOrbitWsConnected(true);
    await flush();
    expect(inboxCount()).toBe(beforeReconnect + 1);
    expect(f.presence).toHaveBeenCalledTimes(0);
    state().setActiveTab('hub');
    await state().refreshHubData();
    expect(f.presence).toHaveBeenCalledTimes(1);
    state().setOrbitWsConnected(false);
    state().setOrbitWsConnected(true);
    await flush();
    expect(inboxCount()).toBe(beforeReconnect + 2);
    expect(f.presence).toHaveBeenCalledTimes(2);
  });
}

test('换号后首连复用新账号的通知中心，注销再登录同号也只读一次', async () => {
  const f = setupOrbit();
  await state().bootstrap();
  state().setOrbitWsConnected(true);
  await flush();
  for (const next of [member('乙'), guest, member('乙')]) {
    state().setAuthState(next);
    if (!next.authenticated) continue;
    await flush();
    const reads = f.announcements.mock.calls.length;
    state().setOrbitWsConnected(true);
    await flush();
    expect(f.announcements).toHaveBeenCalledTimes(reads);
    expect(f.notices).toHaveBeenCalledTimes(reads);
    expect(f.presence).toHaveBeenCalledTimes(0);
  }
});
test('没有实时订阅时，通知中心和考勤仍按原时钟刷新，打卡心跳独立执行', async () => {
  const f = setupOrbit();
  useOrbitStore.setState({ auth: member(), attendance: { isCheckedIn: true } as never });
  const heart = spyOn(punchApi, 'sendAttendanceKeepAlive').mockResolvedValue({} as never);
  await state().refreshOrbitCenter();
  state().syncStaleData(0);
  await state().sendAttendanceHeartbeat();
  await flush();
  expect(f.announcements).toHaveBeenCalledTimes(2);
  expect(punchApi.fetchAttendance).toHaveBeenCalledTimes(1);
  expect(heart).toHaveBeenCalledTimes(1);
});

test('握手并补齐后延长连续域轮询，缺序、重连和超时按域补齐', async () => {
  const f = setupOrbit();
  useOrbitStore.setState({ auth: member(), activeTab: 'hub' });
  let now = Date.now();
  spyOn(Date, 'now').mockImplementation(() => now);
  const ready = () =>
    state().applyOrbitWsEvent({ type: 'orbit.ready', payload: { domains: ['orbit/center', 'hub/presence'] } });
  state().setOrbitWsConnected(true);
  ready();
  await flush();
  expect(f.announcements).toHaveBeenCalledTimes(1);
  expect(f.presence).toHaveBeenCalledTimes(1);
  now += 16_000;
  state().applyOrbitWsEvent({
    type: 'announcement.deleted',
    domain: 'orbit/center',
    seq: 1,
    payload: { id: '公告' },
  });
  state().syncStaleData(15_000);
  await state().pollHubPresence();
  await flush();
  expect(f.announcements).toHaveBeenCalledTimes(1);
  expect(f.presence).toHaveBeenCalledTimes(1);
  expect(punchApi.fetchAttendance).toHaveBeenCalledTimes(1);
  state().applyOrbitWsEvent({
    type: 'announcement.deleted',
    domain: 'orbit/center',
    seq: 3,
    payload: { id: '公告' },
  });
  await flush();
  expect(f.announcements).toHaveBeenCalledTimes(2);
  state().applyOrbitWsEvent({ type: 'announcement.deleted', payload: { id: '公告' } });
  await flush();
  expect(f.announcements).toHaveBeenCalledTimes(3);
  state().setOrbitWsConnected(false);
  state().setOrbitWsConnected(true);
  ready();
  await flush();
  expect(f.announcements).toHaveBeenCalledTimes(4);
  expect(f.presence).toHaveBeenCalledTimes(2);
  now += 130_000;
  state().syncStaleData(55_000);
  await state().pollHubPresence();
  await flush();
  expect(f.announcements).toHaveBeenCalledTimes(5);
  expect(f.presence).toHaveBeenCalledTimes(3);
  now += 20_000;
  state().syncStaleData(15_000, true);
  await flush();
  expect(f.announcements).toHaveBeenCalledTimes(6);
  expect(f.presence).toHaveBeenCalledTimes(4);
  state().setOrbitWsConnected(false);
});

test('补齐中的公告更新不会被晚到的旧快照覆盖', async () => {
  const f = setupOrbit();
  useOrbitStore.setState({ auth: member(), orbitAnnouncements: [{ id: '一', title: '旧标题' }] as never });
  const gate = Promise.withResolvers<never>();
  f.announcements.mockReturnValueOnce(gate.promise);
  const task = state().refreshOrbitCenter();
  state().applyOrbitWsEvent({ type: 'announcement.updated', payload: { id: '一', title: '新标题' } });
  gate.resolve([{ id: '一', title: '旧标题' }] as never);
  await task;
  expect(state().orbitAnnouncements[0]?.title).toBe('新标题');
});

test('同域连续跳号只保留一个在途补齐，完成后补读最后一个缺口', async () => {
  const f = setupOrbit();
  useOrbitStore.setState({ auth: member() });
  state().setOrbitWsConnected(true);
  state().applyOrbitWsEvent({ type: 'orbit.ready', payload: { domains: ['orbit/center'] } });
  await flush();
  const gate = Promise.withResolvers<never>();
  f.announcements.mockReturnValueOnce(gate.promise);
  for (const seq of [2, 4, 6])
    state().applyOrbitWsEvent({
      type: 'announcement.deleted',
      domain: 'orbit/center',
      seq,
      payload: { id: '公告' },
    });
  expect(f.announcements).toHaveBeenCalledTimes(2);
  gate.resolve([] as never);
  await flush();
  expect(f.announcements).toHaveBeenCalledTimes(3);
  state().setOrbitWsConnected(false);
});

for (const failed of ['公告', '通知', '全部']) {
  test(`通知中心${failed}失败时保留对应旧值，成功分段可见且下轮立即重试`, async () => {
    setupOrbit();
    useOrbitStore.setState({ auth: member(), orbitAnnouncements: [{ id: '旧公告' }] as never,
      orbitNotifications: [{ id: '旧通知' }] as never });
    const error = { status: 500, message: '暂不可用' };
    const read = spyOn(overviewTransport, 'read').mockImplementation((_client, _base, path) =>
      path === '/api/v1/inbox/overview' ? Promise.resolve({
        announcements: [{ id: '新公告' }], notifications: [{ id: '新通知' }],
        errors: { ...(failed !== '通知' && { announcements: error }), ...(failed !== '公告' && { notifications: error }) },
      }) : undefined);
    await state().refreshOrbitCenter();
    expect(state()).toMatchObject({
      orbitAnnouncements: [{ id: failed === '通知' ? '新公告' : '旧公告' }],
      orbitNotifications: [{ id: failed === '公告' ? '新通知' : '旧通知' }],
      orbitServerOnline: failed !== '全部',
    });
    state().syncStaleData(15_000);
    await flush();
    expect(read.mock.calls.filter(([, , path]) => path === '/api/v1/inbox/overview')).toHaveLength(2);
  });
}

test('冷启通知中心失败后首连只读一次，下轮同步才重试', async () => {
  setupOrbit();
  const read = spyOn(overviewTransport, 'read').mockImplementation((_client, _base, path) =>
    path === '/api/v1/inbox/overview' ? Promise.reject(new Error('暂不可用')) : undefined);
  const reads = () => read.mock.calls.filter(([, , path]) => path === '/api/v1/inbox/overview').length;
  state().setAuthState(member());
  await state().bootstrap();
  await flush();
  expect(state().activeTab).toBe('punch-today');
  expect(reads()).toBe(1);
  state().setOrbitWsConnected(true);
  await flush();
  expect(reads()).toBe(1);
  state().syncStaleData(15_000);
  await flush();
  expect(reads()).toBe(2);
});

test('认证推送和首次建连早于启动 IPC 完成时，同一身份只读一次通知中心', async () => {
  const f = setupOrbit();
  const auth = Promise.withResolvers<ReturnType<typeof member>>();
  f.bridge.auth.getState.mockReturnValueOnce(auth.promise);
  const route = '/api/v1/inbox/overview';
  const inbox = holdOverview(route);
  const startup = state().bootstrap();
  state().setAuthState(member());
  state().setOrbitWsConnected(true);
  inbox.succeed({ announcements: [{ id: '首连公告' }], notifications: [] });
  await flush();
  expect(state().ready).toBe(false);
  expect(state().orbitAnnouncements[0]?.id).toBe('首连公告');
  expect(inbox.requests).toEqual([route]);
  auth.resolve(member());
  await startup;
  await flush();
  expect(state().ready).toBe(true);
  expect(inbox.requests).toEqual([route]);
});
