import 'reflect-metadata';
import { expect, it } from 'bun:test';
import { PunchStatsAssessmentService } from '../src/modules/punch/punch-stats-assessment.service.js';

for (const count of [0, 1, 250]) {
  it(`考核观察保留已有注册时间，对 ${count} 位活跃成员幂等准入`, async () => {
    const ids = Array.from({ length: count }, (_, i) => String(i));
    const members = [...ids, ...ids.slice(0, 1)].map((id) => ({ id, status: 'active' }));
    if (count !== 1) members.push({ id: '停用', status: 'disabled' }, { id: '测试', status: 'test' });
    const admissions = new Map([['0', new Date(0)]]);
    const inserts: number[] = [];
    const builder = {
      insert() {
        return this;
      },
      into() {
        return this;
      },
      orIgnore() {
        return this;
      },
      values(input: any) {
        const rows = Array.isArray(input) ? input : [input];
        return {
          orIgnore: () => ({
            execute: () => {
              inserts.push(rows.length);
              for (const row of rows)
                if (!admissions.has(row.userId)) admissions.set(row.userId, row.registeredAt);
            },
          }),
        };
      },
    };
    const stop = new Error('已开始回读准入记录');
    const service = Object.assign(Object.create(PunchStatsAssessmentService.prototype), {
      userRepo: { find: () => members },
      observedRequiredYears: () => [],
      assessMemberRepo: {
        createQueryBuilder: () => builder,
        find: () => {
          throw stop;
        },
      },
    });
    await expect(service.observeTeam('团队', Date.now(), '2026-W01', 0, '2026-W48')).rejects.toBe(stop);
    expect([...admissions.keys()]).toEqual(count ? ids : ['0']);
    expect(admissions.get('0')).toEqual(new Date(0));
    expect(inserts).toEqual(count === 250 ? [100, 100, 50] : count ? [1] : []);
  });
}
it('空团队直接结束观察', async () => {
  const service = Object.assign(Object.create(PunchStatsAssessmentService.prototype), {
    userRepo: { find: () => [] },
  });
  await service.observeTeam('团队', 0, '', 0, '');
});
