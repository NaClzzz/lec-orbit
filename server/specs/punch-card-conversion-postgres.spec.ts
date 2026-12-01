import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { expect, spyOn, test } from 'bun:test';
import { DataSource } from 'typeorm';
import { getShanghaiWeekKey } from '../src/common/utils/week-key.js';
import { loadAppConfig } from '../src/config/env.config.js';
import { ALL_ENTITIES, ALL_MIGRATIONS } from '../src/database/data-source.js';
import { EconomyLedgerEntryEntity } from '../src/modules/economy/entities/economy-ledger-entry.entity.js';
import { EconomyLedgerService } from '../src/modules/economy/economy-ledger.service.js';
import { PunchAssessmentWeekEntity } from '../src/modules/punch/entities/punch-assessment.entities.js';
import { PunchAttendanceSessionEntity, PunchDurationAdjustmentEntity } from '../src/modules/punch/entities/punch-attendance.entities.js';
import { PunchCardActionArchiveEntity, PunchCardGameEntity, PunchCardWeekArchiveEntity } from '../src/modules/punch/entities/punch-cards.entities.js';
import { PunchTeamEntity, PunchUserEntity } from '../src/modules/punch/entities/punch-core.entities.js';
import type { PunchAuthUser } from '../src/modules/punch/punch-auth.guard.js';
import { createGameState, getPlayerWeek, toPublicCardId } from '../src/modules/punch/punch-card-engine.js';
import { PunchCardsController, PunchCardsService } from '../src/modules/punch/punch-cards.service.js';
import type { PunchTitlesService } from '../src/modules/punch/punch-titles.service.js';
import { PunchUsersService } from '../src/modules/punch/punch-users.service.js';
import type { S3StorageService } from '../src/modules/storage/s3-storage.service.js';

const dsn = process.env.ORBIT_TEST_POSTGRES_DSN?.trim();

test.skipIf(!dsn)('融卡回执隔离账号和团队，付费按事务余额结算并去重', async () => {
  const schema = 'conversion_' + randomUUID().replaceAll('-', '');
  const cfg = loadAppConfig({ NODE_ENV: 'test' });
  const db = await new DataSource({
    type: 'postgres', url: dsn, schema, entities: ALL_ENTITIES, migrations: ALL_MIGRATIONS,
    extra: { options: '-c search_path=' + schema },
  }).initialize();
  try {
    await db.query('CREATE SCHEMA "' + schema + '"');
    await db.runMigrations();
    const now = new Date();
    const actor: PunchAuthUser = {
      userId: 'player', ssoSub: 'orbit-player', teamId: 'team',
      username: 'player', displayName: 'Player', role: 'member', enrollYear: now.getFullYear() - 1,
    };
    await db.getRepository(PunchTeamEntity).insert({ id: actor.teamId, name: 'Team', createdAt: now, updatedAt: now });
    const users = db.getRepository(PunchUserEntity);
    await users.insert({
      id: actor.userId, logtoUserId: actor.ssoSub, teamId: actor.teamId, username: actor.username,
      displayName: actor.displayName, enrollYear: actor.enrollYear, createdAt: now, updatedAt: now,
    });
    const state = createGameState();
    const week = getShanghaiWeekKey(now);
    getPlayerWeek(state, actor.userId, week);
    state.members[actor.userId].inventory = { 'n-shield': 4 };
    state.members[actor.userId].discovered = ['n-shield'];
    const games = db.getRepository(PunchCardGameEntity);
    const receipts = db.getRepository(PunchCardActionArchiveEntity);
    const game = games.create({
      id: 'game', teamId: actor.teamId, revision: 0, startWeek: week, receipts: {}, pendingWrite: null,
      createdAt: now, updatedAt: now,
    });
    game.state = state as unknown as Record<string, unknown>;
    await games.save(game);
    const ledger = new EconomyLedgerService(db, cfg);
    const usersService = new PunchUsersService(users, cfg);
    const titles = { invalidateTeamCache() {} } satisfies Pick<PunchTitlesService, 'invalidateTeamCache'>;
    const cards = new PunchCardsService(
      db, games, receipts, db.getRepository(PunchCardWeekArchiveEntity),
      db.getRepository(PunchAttendanceSessionEntity), db.getRepository(PunchDurationAdjustmentEntity),
      db.getRepository(PunchAssessmentWeekEntity), users, usersService,
      ledger, titles as unknown as PunchTitlesService, {} as S3StorageService, cfg,
    );
    const controller = new PunchCardsController(cards, usersService);
    const { conversionViewer } = await cards.getMe(actor);
    const cardId = toPublicCardId('n-shield');
    const input = {
      action: 'fuse', cardId, secondCardId: cardId, boost: true, conversionScope: conversionViewer.scope,
    };
    const requestKey = 'first';
    await expect(controller.actionStatus(actor, requestKey, input.conversionScope))
      .rejects.toMatchObject({ status: 404 });
    for (const changed of [{ ...actor, ssoSub: 'another-account' }, { ...actor, teamId: 'another-team' }]) {
      await expect(controller.performAction(changed, { ...input, requestKey })).rejects.toMatchObject({ status: 409 });
      await expect(controller.actionStatus(changed, requestKey, input.conversionScope)).rejects.toMatchObject({ status: 409 });
    }

    // 模拟外部钱包快照仍为旧余额，数据库中实际已经到账。
    const staleWallet = await ledger.getWalletSummary(actor.ssoSub);
    await ledger.mintCoins({
      userId: actor.ssoSub, amount: 6, reason: 'attendance', title: '测试到账',
      idempotencyKey: 'conversion-test-mint', appId: 'lec-punch-cards',
    });
    const wallet = spyOn(ledger, 'getWalletSummary').mockResolvedValue(staleWallet);
    const outcomes = await Promise.allSettled(['first', 'second'].map((key) =>
      controller.performAction(actor, { ...input, requestKey: key }),
    ));
    wallet.mockRestore();
    const winner = outcomes.find((outcome) => outcome.status === 'fulfilled');
    const loser = outcomes.find((outcome) => outcome.status === 'rejected');
    if (!winner || !loser) throw new Error('预期仅一笔融卡使用最后 6 乐币');
    expect(loser.reason).toMatchObject({ status: 400 });
    const receipt = await receipts.findOneByOrFail({ actorId: actor.userId });
    expect(await receipts.countBy({ actorId: actor.userId })).toBe(1);
    expect(await controller.actionStatus(actor, receipt.requestKey, input.conversionScope))
      .toMatchObject({ result: winner.value.result });
    const replay = await controller.performAction(actor, {
      ...input, cardId: 'n-shield', requestKey: receipt.requestKey,
    });
    expect(replay.result).toEqual(winner.value.result);
    await expect(controller.performAction(actor, {
      ...input, secondCardId: 'n-shield', requestKey: receipt.requestKey,
    })).resolves.toMatchObject({ result: winner.value.result });
    await expect(controller.performAction(actor, {
      ...input, secondCardId: 'n-acceleration', requestKey: receipt.requestKey,
    })).rejects.toMatchObject({ status: 409 });
    const legacyHash = createHash('sha256').update(JSON.stringify({
      action: 'fuse', cardId: 'n-shield', targetId: null, secondTargetId: null,
      secondCardId: cardId, boost: true,
    })).digest('hex');
    await receipts.update(receipt.id, { hash: legacyHash });
    await expect(controller.performAction(actor, {
      ...input, cardId: 'n-shield', requestKey: receipt.requestKey,
    })).resolves.toMatchObject({ result: winner.value.result });
    expect(replay.state.collection.find((card) => card.id === cardId)?.quantity)
      .toBe(winner.value.state.collection.find((card) => card.id === cardId)?.quantity);
    expect(await db.getRepository(EconomyLedgerEntryEntity).countBy({
      userId: actor.ssoSub, reason: 'card_conversion', delta: -6,
    })).toBe(1);
  } finally {
    try {
      await db.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
    } finally {
      await db.destroy();
    }
  }
}, 60_000);
