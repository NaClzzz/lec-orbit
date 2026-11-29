import 'reflect-metadata';
import { describe, expect, it } from 'bun:test';
import { loadAppConfig } from '../src/config/env.config.js';
import {
  isTestAccountCustomData,
  isTestAccountIdentity,
} from '../src/modules/auth/auth.service.js';
import { RosterService } from '../src/modules/roster/roster.service.js';

describe('受控测试账号隔离（Logto customData.isTestAccount + ORBIT_TEST_ACCOUNT_SUBS）', () => {
  it('准确识别 customData 中的多种测试号标记与环境变量白名单', () => {
    expect(isTestAccountCustomData({ isTestAccount: true })).toBe(true);
    expect(isTestAccountCustomData({ is_test_account: true })).toBe(true);
    expect(isTestAccountCustomData({ isTestAccount: 'true' })).toBe(true);
    expect(isTestAccountCustomData({ accountType: 'test' })).toBe(true);
    expect(isTestAccountCustomData({ isTestAccount: false })).toBe(false);
    expect(isTestAccountCustomData({})).toBe(false);
    expect(isTestAccountCustomData(undefined)).toBe(false);

    expect(
      isTestAccountIdentity({
        userId: 'sub-qa-01',
        username: 'lec.qa',
        configuredIds: ['lec.qa'],
      }),
    ).toBe(true);
    expect(
      isTestAccountIdentity({
        userId: 'sub-real-01',
        username: 'zhangsan.01',
        configuredIds: ['lec.qa'],
      }),
    ).toBe(false);
  });

  it('RosterService.upsertFromAuth 写入测试账号时强制 is_active=false 且不污染在岗名单', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const repo = {
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        return [];
      },
    };
    const cfg = loadAppConfig({ ORBIT_TEST_ACCOUNT_SUBS: 'lec.qa' });
    const service = new RosterService(repo as never, cfg);

    await service.upsertFromAuth({
      userId: 'sub-qa',
      username: 'lec.qa',
      displayName: '测试队长',
      avatar: '',
      organizations: ['lec-studio'],
      roles: ['lec-studio:captain'],
      isStudio: true,
      isCaptain: true,
    });

    expect(calls).toHaveLength(2);
    // 第 1 条写入 orbit_members：[userId, username, display, avatar, isCaptain, isActive, isTestAccount, now]
    expect(calls[0]!.params[4]).toBe(true);
    expect(calls[0]!.params[5]).toBe(false);
    expect(calls[0]!.params[6]).toBe(true);
    expect(calls[0]!.sql).toContain('is_test_account = orbit_members.is_test_account OR EXCLUDED.is_test_account');
    // 第 2 条同步联动 punch_users 标记为 status = 'test'
    expect(calls[1]!.sql).toContain("UPDATE punch_users");
    expect(calls[1]!.params[0]).toBe('sub-qa');

    await service.upsertFromAuth({
      userId: 'sub-real',
      username: 'lisi.01',
      displayName: '李同学',
      avatar: '',
      organizations: ['lec-studio'],
      roles: ['lec-studio:member'],
      isStudio: true,
      isCaptain: false,
    });
    expect(calls[2]!.params[5]).toBe(true);
    expect(calls[2]!.params[6]).toBe(false);
  });
});
