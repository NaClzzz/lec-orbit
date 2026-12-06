import 'reflect-metadata';
import { describe, expect, it } from 'bun:test';
import { ForbiddenException, GoneException } from '@nestjs/common';
import { loadAppConfig } from '../src/config/env.config.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { EconomyGatewayService } from '../src/modules/economy/economy-gateway.service.js';
import { EconomyOrderParticipantEntity } from '../src/modules/economy/entities/economy-order-participant.entity.js';
import { EconomyOrderEntity } from '../src/modules/economy/entities/economy-order.entity.js';
import { PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import { OrbitMemberEntity } from '../src/modules/roster/entities/orbit-member.entity.js';
import { getShanghaiWeekKey } from '../src/common/utils/week-key.js';

const cfg = loadAppConfig({ NODE_ENV: 'test' });

const FORMAL_USER: AuthUser = {
  userId: 'sub-opponent',
  username: 'opponent',
  displayName: '应战同学',
  avatar: '',
  organizations: ['lec-studio'],
  roles: ['lec-studio:member'],
  isStudio: true,
  isCaptain: false,
  isTestAccount: false,
};

describe('EconomyGatewayService 交易隔离、过期退款提交与定时回收复检', () => {
  it('查询订单识别历史收款方角色并返回交易对方', async () => {
    const now = new Date();
    const order = { id: '订单', acceptExpiresAt: now, createdAt: now };
    const participants = [{ role: 'creator', userId: '付款人' }, { role: 'recipient', userId: FORMAL_USER.userId }];
    const db = {
      getRepository: (entity: unknown) => entity === EconomyOrderEntity
        ? { findOne: async () => order }
        : { find: async () => participants },
    };
    const gateway = new EconomyGatewayService(db as never, cfg, {} as never, {} as never);
    expect((await gateway.getWager(FORMAL_USER, '应用', order.id)).opponentUserId).toBe(FORMAL_USER.userId);
  });

  it('assertTradingCounterparty 补查 PunchUserEntity（logtoUserId 或 id）命中 status=test 时抛 403', async () => {
    const punchRows = [
      { id: 'pu-by-logto', logtoUserId: 'sub-punch-test', username: 'qa.logto', status: 'test' },
      { id: 'pu-legacy-test-id', logtoUserId: null, username: 'qa.legacy', status: 'test' },
      { id: 'pu-active', logtoUserId: 'sub-formal', username: 'formal.user', status: 'active' },
    ];

    const fakeManager = {
      findOne: async (entity: unknown) => {
        if (entity === OrbitMemberEntity) return null;
        return null;
      },
      find: async (entity: unknown, opts?: { where?: Array<{ logtoUserId?: string; id?: string }> }) => {
        if (entity !== PunchUserEntity || !Array.isArray(opts?.where)) return [];
        return punchRows.filter((row) =>
          opts.where!.some(
            (cond) =>
              (cond.logtoUserId !== undefined && row.logtoUserId === cond.logtoUserId) ||
              (cond.id !== undefined && row.id === cond.id),
          ),
        );
      },
    };

    const gateway = new EconomyGatewayService(
      { manager: fakeManager } as never,
      cfg,
      {} as never,
      {} as never,
    );

    // 1. 按 logtoUserId 命中 punch_users.status = 'test'
    await expect(gateway.assertTradingCounterparty('sub-punch-test')).rejects.toThrow(
      ForbiddenException,
    );
    // 2. 按历史 punch_users.id 命中 punch_users.status = 'test'
    await expect(gateway.assertTradingCounterparty('pu-legacy-test-id')).rejects.toThrow(
      ForbiddenException,
    );
    // 3. 正式成员正常放行
    await expect(gateway.assertTradingCounterparty('sub-formal')).resolves.toBeUndefined();
  });

  it('acceptWager 发现赌约过期时先在事务内正常提交退款，再在事务外抛 410 GoneException', async () => {
    const expiredOrder: EconomyOrderEntity = Object.assign(new EconomyOrderEntity(), {
      id: 'order-expired-1',
      appId: 'app-1',
      orderType: 'escrow_wager' as const,
      externalMatchId: 'match-1',
      title: '过期对局',
      asset: 'coin' as const,
      amount: 20,
      weekKey: getShanghaiWeekKey(new Date()),
      status: 'pending_accept' as EconomyOrderEntity['status'],
      creatorUserId: 'sub-creator',
      summary: '',
      acceptExpiresAt: new Date(Date.now() - 60_000),
      settleExpiresAt: null,
      settledAt: null,
      createdAt: new Date(Date.now() - 120_000),
      updatedAt: new Date(Date.now() - 120_000),
    });
    const creatorPart = Object.assign(new EconomyOrderParticipantEntity(), {
      orderId: expiredOrder.id,
      userId: 'sub-creator',
      role: 'creator' as const,
      stakeAmount: 20,
      holdId: 'hold-creator-1',
      outcome: '',
      payoutDelta: 0,
      acceptedAt: new Date(Date.now() - 120_000),
    });

    let txCommitted = false;
    let txRolledBack = false;
    const releasedHolds: string[] = [];

    const fakeManager = {
      createQueryBuilder: () => ({
        setLock: () => ({
          where: () => ({
            getOne: async () => expiredOrder,
          }),
        }),
      }),
      findOne: async () => null,
      find: async (entity: unknown) => {
        if (entity === EconomyOrderParticipantEntity) return [creatorPart];
        return [];
      },
      save: async (_entity: unknown, obj: unknown) => obj,
    };

    const fakeDataSource = {
      transaction: async <T>(fn: (mgr: typeof fakeManager) => Promise<T>) => {
        try {
          const result = await fn(fakeManager);
          txCommitted = true;
          return result;
        } catch (err) {
          txRolledBack = true;
          throw err;
        }
      },
    };

    const fakeLedger = {
      releaseHoldTx: async (_mgr: unknown, holdId: string) => {
        releasedHolds.push(holdId);
      },
    };

    const gateway = new EconomyGatewayService(
      fakeDataSource as never,
      cfg,
      fakeLedger as never,
      {} as never,
    );

    await expect(gateway.acceptWager(FORMAL_USER, 'app-1', expiredOrder.id)).rejects.toThrow(
      GoneException,
    );
    expect(txCommitted).toBe(true);
    expect(txRolledBack).toBe(false);
    expect(releasedHolds).toEqual(['hold-creator-1']);
    expect(expiredOrder.status).toBe('expired');
  });

  it('reapExpiredOrders 持行锁后按最新状态复检：刚进入 locked 且未到结算超时的订单绝不被误回收', async () => {
    const now = new Date();
    const currentWeekKey = getShanghaiWeekKey(now);

    // 扫描阶段看到的是刚过 acceptExpiresAt 的 pending_accept
    const scannedStale = Object.assign(new EconomyOrderEntity(), {
      id: 'order-just-accepted',
      appId: 'app-1',
      asset: 'coin' as const,
      weekKey: currentWeekKey,
      status: 'pending_accept' as const,
      acceptExpiresAt: new Date(now.getTime() - 1000),
      settleExpiresAt: null,
    });
    // 拿到行锁时，订单已被应战转为 locked 且 settleExpiresAt 在未来 30 分钟
    const latestLocked = Object.assign(new EconomyOrderEntity(), {
      id: 'order-just-accepted',
      appId: 'app-1',
      asset: 'coin' as const,
      weekKey: currentWeekKey,
      status: 'locked' as const,
      acceptExpiresAt: new Date(now.getTime() - 1000),
      settleExpiresAt: new Date(now.getTime() + 30 * 60_000),
    });

    // 另一笔确实已过结算超时的 locked 订单应正常回收
    const genuinelyExpired: EconomyOrderEntity = Object.assign(new EconomyOrderEntity(), {
      id: 'order-really-expired',
      appId: 'app-1',
      asset: 'coin' as const,
      weekKey: currentWeekKey,
      status: 'locked' as EconomyOrderEntity['status'],
      acceptExpiresAt: new Date(now.getTime() - 3600_000),
      settleExpiresAt: new Date(now.getTime() - 10_000),
    });

    const latestById = new Map<string, EconomyOrderEntity>([
      [latestLocked.id, latestLocked],
      [genuinelyExpired.id, genuinelyExpired],
    ]);

    const releasedHolds: string[] = [];
    const fakeManager = {
      createQueryBuilder: () => {
        let targetId = '';
        return {
          setLock: function () {
            return this;
          },
          where: function (_sql: string, params: { id: string }) {
            targetId = params.id;
            return this;
          },
          getOne: async () => latestById.get(targetId) ?? null,
        };
      },
      find: async (_entity: unknown, opts: { where: { orderId: string } }) => [
        Object.assign(new EconomyOrderParticipantEntity(), {
          orderId: opts.where.orderId,
          userId: 'u1',
          role: 'creator' as const,
          holdId: `hold-${opts.where.orderId}`,
          outcome: '',
          payoutDelta: 0,
        }),
      ],
      save: async (_entity: unknown, obj: unknown) => obj,
    };

    const fakeDataSource = {
      getRepository: () => ({
        createQueryBuilder: () => ({
          where: () => ({
            take: () => ({
              getMany: async () => [scannedStale, genuinelyExpired],
            }),
          }),
        }),
      }),
      transaction: async <T>(fn: (mgr: typeof fakeManager) => Promise<T>) => fn(fakeManager),
    };

    const fakeLedger = {
      releaseHoldTx: async (_mgr: unknown, holdId: string) => {
        releasedHolds.push(holdId);
      },
    };

    const gateway = new EconomyGatewayService(
      fakeDataSource as never,
      cfg,
      fakeLedger as never,
      {} as never,
    );

    const reaped = await gateway.reapExpiredOrders();
    expect(reaped).toBe(1);
    expect(latestLocked.status).toBe('locked');
    expect(genuinelyExpired.status).toBe('expired');
    expect(releasedHolds).toEqual(['hold-order-really-expired']);
  });
});
