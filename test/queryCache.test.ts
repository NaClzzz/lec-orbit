import { expect, mock, test } from 'bun:test';
import { QueryCache, queryKey, accountScope } from '../src/services/queryCache';
import { member } from './helpers/orbitQueries';

test('同参同代际共享原 Promise，不同周次、页码、角色、账号和代际分别读取', async () => {
  const cache = new QueryCache();
  const key = (who = member(), epoch = 1, params = { week: '本周', page: 1 }) =>
    queryKey(accountScope(who, epoch), '成员', params);
  const gate = Promise.withResolvers<number>();
  const load = mock(() => gate.promise);
  const first = cache.read(key(), load);
  expect(cache.read(key(member(), 1, { page: 1, week: '本周' }), load)).toBe(first);
  for (const other of [key(member('乙')), key(member('甲', true)), key(member('甲', false, false)), key(member(), 2),
    key(member(), 1, {week: '上周', page: 1}), key(member(), 1, {week: '本周', page: 2})]) cache.read(other, load);
  expect(load).toHaveBeenCalledTimes(7);
  gate.resolve(4); expect(await first).toBe(4);
});

test('相同错误对象交给两个调用者，失败后立即可重试', async () => {
  const cache = new QueryCache();
  const key = queryKey('甲', '考勤');
  const error = new Error('超时');
  const load = mock(async () => 7).mockRejectedValueOnce(error);
  const both = await Promise.allSettled([cache.read(key, load), cache.read(key, load)]);
  expect(both).toEqual([{status:'rejected', reason:error}, {status:'rejected', reason:error}]);
  expect(await cache.read(key, load)).toBe(7);
  expect(load).toHaveBeenCalledTimes(2);
});

test('有效期以成功完成时间为准，到期共享后台读取，失效后旧响应不能复活', async () => {
  let now = 10;
  const cache = new QueryCache(() => now);
  const key = queryKey('队长', 'admin/members');
  const gate = Promise.withResolvers<number>();
  const load = mock(async () => 1);
  await cache.read(key, load, 60_000);
  now += 59_999; expect(await cache.read(key, load, 60_000)).toBe(1);
  expect(load).toHaveBeenCalledTimes(1);
  now++; load.mockReturnValueOnce(gate.promise);
  const first = cache.read(key, load, 60_000);
  expect(cache.read(key, load, 60_000)).toBe(first);
  expect(cache.peek(key)?.value).toBe(1);
  cache.invalidate('admin/members');
  expect(cache.peek(key)).toBeUndefined();
  gate.resolve(5); await first;
  expect(cache.peek(key)).toBeUndefined();
});

for (const status of [401, 403]) test(`强刷遇 ${status} 立即清除旧值和在途记录`, async () => {
  const cache = new QueryCache(); const key = queryKey('甲', '邮件');
  const load = mock(async () => '成功');
  await cache.read(key, load, 20_000);
  const error = Object.assign(new Error('权限变化'), { status });
  load.mockRejectedValueOnce(error);
  await expect(cache.read(key, load, 20_000, true)).rejects.toBe(error);
  expect(cache.peek(key)).toBeUndefined();
  expect(await cache.read(key, load, 20_000)).toBe('成功');
  expect(load).toHaveBeenCalledTimes(3);
});


test('仅在途模式绕过同键历史值，由本次读取决定结果', async () => {
  const cache = new QueryCache(); const key = queryKey('甲','按需查询');
  const load = mock(async () => '本次').mockResolvedValueOnce('上次');
  await cache.read(key, load, 60_000);
  expect(await cache.read(key, load)).toBe('本次');
  expect(load).toHaveBeenCalledTimes(2);
});


test('细分角色规范化后共享作用域，撤销队长立即更换作用域', () => {
  const auth = member('甲', true);
  const scope = (roles: string[]) => accountScope({ ...auth, profile: { ...auth.profile!, roles } }, 2);
  expect(scope([' admin ', 'CAPTAIN', 'admin', ''])).toBe(scope(['captain', 'admin']));
  expect(scope(['admin'])).not.toBe(scope(['admin', 'captain']));
});

test('组织角色保留组织标识大小写，角色名和排列顺序按权限判断规范化', () => {
  const auth = member('甲', true);
  const scope = (organizationRoles: string[]) => accountScope({
    ...auth, profile: { ...auth.profile!, organizationRoles },
  }, 2);
  expect(scope(['工作室: captain ', 'admin', 'admin'])).toBe(scope(['ADMIN', '工作室:CAPTAIN']));
  expect(scope(['Studio:captain'])).not.toBe(scope(['studio:captain']));
});
