import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import { DutyScheduleCard } from '../src/pages/settings/DutyScheduleCard';
import { mount, setupDom } from './helpers/queryDom';
import { flush, member, setupOrbit } from './helpers/orbitQueries';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import { orbitServerApi } from '../src/services/orbitServerApi';
import { OrbitHttpError } from '../src/services/dutySync';
import { accountScope, orbitQueries, queryKey } from '../src/services/queryCache';

const schedule = { groups: [['甲', '乙']], anchor: '2026-11-30', version: '版本一' };
beforeEach(() => { setupDom(); setupOrbit(); orbitQueries.invalidate(); useOrbitStore.setState({ ready: true, auth: member('队长', true) }); });
afterEach(() => mock.restore());

test('排班展示组内顺序，移除一组后保存带原版本，复访读取最新服务端版本', async () => {
  const read = spyOn(orbitServerApi, 'getEditableDutySchedule').mockResolvedValueOnce(schedule).mockResolvedValue({ ...schedule, groups: [], version: '版本二' });
  const save = spyOn(orbitServerApi, 'saveDutySchedule').mockResolvedValue('版本二');
  const page = await mount(<DutyScheduleCard />);
  expect(page.el.textContent).toContain('甲');
  expect(page.el.textContent).toContain('乙');
  const btn = (name: string) => Array.from(page.el.querySelectorAll('button')).find(b =>
    (b.title || b.getAttribute('aria-label') || b.textContent || '').includes(name))!;
  await act(async () => { btn('删除第 1 组').click(); }); await act(async () => { btn('保存排班').click(); await flush(); });
  expect(save).toHaveBeenCalledWith([], '版本一');
  await page.unmount();
  const next = await mount(<DutyScheduleCard />); expect(next.el.textContent).toContain('首次保存');
  expect(read).toHaveBeenCalledTimes(2);
  await next.unmount();
});

test('排班拒绝访问清空名单并展示权限提示', async () => {
  spyOn(orbitServerApi, 'getEditableDutySchedule').mockRejectedValue(new OrbitHttpError('无权', 403));
  const page = await mount(<DutyScheduleCard />);
  expect(page.el.textContent).toContain('当前账号无权管理排班');
  await page.unmount();
});

test('同一队长两次进入值日排班，显示相同名单和顺序', async () => {
  const read = spyOn(orbitServerApi, 'getEditableDutySchedule').mockResolvedValue(schedule);
  const first = await mount(<DutyScheduleCard />); const original = first.el.textContent; await first.unmount();
  const second = await mount(<DutyScheduleCard />); expect(second.el.textContent).toEqual(original);
  expect(read).toHaveBeenCalledTimes(1); await second.unmount();
});


test('保留管理员但撤销队长时递增代际并立即清除旧排班', async () => {
  const auth = member('甲', true);
  const captain = { ...auth, profile: { ...auth.profile!, organizationRoles: ['lec-studio:admin', 'lec-studio:captain'] } };
  useOrbitStore.setState({ auth: captain });
  const epoch = useOrbitStore.getState().authEpoch;
  const key = queryKey(accountScope(captain, epoch), 'admin/duty');
  spyOn(orbitServerApi, 'getEditableDutySchedule').mockResolvedValue(schedule);
  const page = await mount(<DutyScheduleCard />);
  await page.unmount();
  expect(orbitQueries.peek(key)?.value).toEqual(schedule);
  useOrbitStore.getState().setAuthState({ ...auth, profile: { ...auth.profile!, organizationRoles: ['lec-studio:admin'] } });
  expect(useOrbitStore.getState().authEpoch).toBe(epoch + 1);
  expect(orbitQueries.peek(key)).toBeUndefined();
  useOrbitStore.getState().setAuthState(useOrbitStore.getInitialState().auth);
});
