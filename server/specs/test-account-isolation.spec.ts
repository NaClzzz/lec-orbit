import 'reflect-metadata';
import { describe, expect, it } from 'bun:test';
import { DataSource, type QueryRunner } from 'typeorm';
import { loadAppConfig } from '../src/config/env.config.js';
import { ALL_ENTITIES } from '../src/database/data-source.js';
import {
  isTestAccountCustomData,
  isTestAccountIdentity,
} from '../src/modules/auth/auth.service.js';
import { PunchAttendanceSessionEntity } from '../src/modules/punch/entities/punch-attendance.entities.js';
import { PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import { OrbitMemberEntity } from '../src/modules/roster/entities/orbit-member.entity.js';
import { RosterService } from '../src/modules/roster/roster.service.js';

/** 创建绑定真实 TypeORM 实体元数据的记录型 DataSource，确保每条 Repository/QueryBuilder SQL 都经真实 PostgreSQL 编译器校验。 */
async function createRecordingDataSource(
  responder?: (sql: string, params: unknown[]) => unknown,
) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  class MetadataDataSource extends DataSource {
    async loadMetadatas(): Promise<void> {
      await this.buildMetadatas();
    }
  }
  const ds = new MetadataDataSource({
    type: 'postgres',
    entities: [...ALL_ENTITIES],
  });
  await ds.loadMetadatas();

  const noopBroadcaster = new Proxy({}, { get: () => () => undefined });
  const fakeRunner = {
    connection: ds,
    dataSource: ds,
    manager: ds.manager,
    broadcaster: noopBroadcaster,
    isReleased: false,
    isTransactionActive: false,
    connect: async () => undefined,
    release: async () => undefined,
    query: async (sql: string, params: unknown[] = [], useStructuredResult?: boolean) => {
      calls.push({ sql, params });
      const res = responder ? responder(sql, params) : [];
      if (useStructuredResult) {
        const records = Array.isArray(res) ? res : [];
        return { records, affected: records.length, raw: records };
      }
      return res;
    },
  } as unknown as QueryRunner;

  Object.defineProperty(ds, 'isInitialized', { value: true, configurable: true });
  ds.createQueryRunner = () => fakeRunner;
  ds.query = async <T = unknown>(sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    return (responder ? responder(sql, params) : []) as T;
  };

  return { ds, calls };
}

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

  it('RosterService.upsertFromAuth 写入测试账号时强制 is_active=false 且通过 TypeORM Repository 联动降级考勤账号', async () => {
    const { ds, calls } = await createRecordingDataSource();
    const cfg = loadAppConfig({ ORBIT_TEST_ACCOUNT_SUBS: 'lec.qa' });
    const service = new RosterService(
      ds.getRepository(OrbitMemberEntity),
      cfg,
      ds.getRepository(PunchUserEntity),
      ds.getRepository(PunchAttendanceSessionEntity),
    );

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
    // 第 2 条通过 TypeORM QueryBuilder 联动更新 punch_users 为 status = 'test'
    expect(calls[1]!.sql).toContain('UPDATE "punch_users"');
    expect(calls[1]!.params).toContain('sub-qa');
    expect(calls[1]!.params).toContain('test');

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

  it('RosterService 降级既有正式账号为测试号时，通过 TypeORM QueryBuilder 使用真实列 check_out_at 作废活跃打卡会话（绝不引用 ended_at）', async () => {
    const { ds, calls } = await createRecordingDataSource((sql) => {
      if (sql.includes('UPDATE "punch_users"') && sql.includes('RETURNING')) {
        return [{ id: 'punch-user-1' }];
      }
      return [];
    });
    const cfg = loadAppConfig({ ORBIT_TEST_ACCOUNT_SUBS: 'lec.qa' });
    const service = new RosterService(
      ds.getRepository(OrbitMemberEntity),
      cfg,
      ds.getRepository(PunchUserEntity),
      ds.getRepository(PunchAttendanceSessionEntity),
    );

    await service.reconcileConfiguredTestAccounts();

    const invalidateCall = calls.find((c) => c.sql.includes('UPDATE "punch_attendance_sessions"'));
    expect(invalidateCall).toBeDefined();
    expect(invalidateCall!.sql).toContain('"check_out_at"');
    expect(invalidateCall!.sql).toContain('"status" =');
    expect(invalidateCall!.sql).not.toContain('ended_at');
    expect(invalidateCall!.params).toContain('punch-user-1');
    expect(invalidateCall!.params).toContain('invalidated');
    expect(invalidateCall!.params).toContain('active');
  });
});
