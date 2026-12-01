import { randomInt } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import {
  advanceGameState,
  applyGameAction,
  CARD_CATALOG,
  CARD_CONVERSION_RULES,
  CARD_DRAW_WEIGHT_TOTAL,
  CARD_DRAW_WEIGHTS,
  CARD_PITY_LIMITS,
  CARD_SSR_SOFT_PITY_START,
  CARD_SSR_SOFT_PITY_STEP_WEIGHT,
  COIN_COST_PER_DRAW,
  createGameState,
  getEffectiveCardDrawWeights,
  getPlayerWeek,
  getWeeklyPaidDrawLimitBreakdown,
  WEEKLY_MAX_PAID_DRAWS,
  type GameContext,
} from '../src/modules/punch/punch-card-engine.js';
import { extractCardInteractionsFromReceipt } from '../src/modules/punch/punch-title-engine.js';

function makeContext(overrides: Partial<GameContext> = {}): GameContext {
  return {
    week: '2026-11-23',
    now: Date.parse('2026-11-25T10:00:00+08:00'),
    players: [
      { id: 'u1', username: 'alice', name: '爱丽丝', enrollYear: 2025 },
      { id: 'u2', username: 'bob', name: '鲍勃', enrollYear: 2025 },
      { id: 'u3', username: 'charlie', name: '查理', enrollYear: 2024 },
      { id: 'u4', username: 'dave', name: '大卫', enrollYear: 2024 },
    ],
    baseSeconds: { u1: 10 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 36 * 3600 },
    recordedSeconds: { u1: 10 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 36 * 3600 },
    random: () => 0.5,
    ...overrides,
  };
}

describe('新增 6 张平衡卡牌（时间胶囊、团队光环、再来亿次、复制卡、跟你爆了、雪中送炭）', () => {
  it('卡池总数更新为 27 张且无重复 ID', () => {
    expect(CARD_CATALOG).toHaveLength(27);
    expect(new Set(CARD_CATALOG.map((c) => c.id)).size).toBe(27);
  });

  it('跟你爆了：遵守 3% 保底30m/封顶60m 与 10% 封顶90m，无视仁王盾/名刀/反弹，仅无懈可击可免疫', () => {
    const state = createGameState();
    // u1 拥有 2 张跟你爆了，u2 拥有仁王盾 + 名刀司命 + 反弹
    getPlayerWeek(state, 'u1', '2026-11-23');
    getPlayerWeek(state, 'u2', '2026-11-23');
    state.members.u1.inventory['ssr-explode'] = 2;
    state.members.u2.inventory['n-shield'] = 1;
    state.members.u2.inventory['r-blade'] = 1;
    state.members.u2.inventory['sr-reflect'] = 1;

    // u1 综合时长 10h（3% = 18m < 30m -> 保底扣 30m = 1800s）
    // u2 综合时长 30h（10% = 180m > 90m -> 封顶扣 90m = 5400s）
    const ctx = makeContext();
    applyGameAction(state, 'u1', { action: 'use', cardId: 'ssr-explode', targetId: 'u2' }, ctx);
    expect(state.members.u1.weeks['2026-11-23'].entertainmentSeconds).toBe(-1800);
    expect(state.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(-5400);
    // 仁王盾/名刀/反弹均未被消耗且未生效
    expect(state.members.u2.inventory['n-shield']).toBe(1);
    expect(state.members.u2.inventory['r-blade']).toBe(1);
    expect(state.members.u2.inventory['sr-reflect']).toBe(1);

    // 若 u2 开启了 SSR「无懈可击」，则可免疫本次爆破
    state.members.u2.weeks['2026-11-23'].immuneUntil = ctx.now + 3_600_000;
    const resImmune = applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'ssr-explode', targetId: 'u2' },
      ctx,
    );
    expect(resImmune.effects?.some((e) => e.targetId === 'u2' && e.outcome === 'blocked')).toBe(true);
    expect(state.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(-5400);
  });

  it('雪中送炭：按年级目标自适应补齐至周目标，不可对自己用，且每人每周限受助 1 次', () => {
    const state = createGameState();
    getPlayerWeek(state, 'u1', '2026-11-23');
    getPlayerWeek(state, 'u2', '2026-11-23');
    getPlayerWeek(state, 'u3', '2026-11-23');
    getPlayerWeek(state, 'u4', '2026-11-23');
    state.members.u1.inventory['ssr-snowcoal'] = 2;
    state.members.u3.inventory['ssr-snowcoal'] = 1;

    // 25 级目标 28h：正好 25.0h（下界闭区间 [goal - 3h, goal)）允许使用，补 +3h (10800s)
    const ctxExactMin = makeContext({
      baseSeconds: { u1: 26 * 3600, u2: 25 * 3600, u3: 36 * 3600, u4: 35 * 3600 },
    });
    // 不能对自己用
    expect(() =>
      applyGameAction(state, 'u1', { action: 'use', cardId: 'ssr-snowcoal', targetId: 'u1' }, ctxExactMin),
    ).toThrow();

    applyGameAction(state, 'u1', { action: 'use', cardId: 'ssr-snowcoal', targetId: 'u2' }, ctxExactMin);
    expect(state.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(3 * 3600);

    // 同一周不能再次对 u2 使用
    state.members.u2.weeks['2026-11-23'].entertainmentSeconds = 0;
    expect(() =>
      applyGameAction(state, 'u1', { action: 'use', cardId: 'ssr-snowcoal', targetId: 'u2' }, ctxExactMin),
    ).toThrow('已受助过一次');

    // 24 级目标 38h：正好 35.0h -> 补 +3h (10800s)
    applyGameAction(state, 'u3', { action: 'use', cardId: 'ssr-snowcoal', targetId: 'u4' }, ctxExactMin);
    expect(state.members.u4.weeks['2026-11-23'].entertainmentSeconds).toBe(3 * 3600);
  });

  it('再来亿次：严格按 40%/30%/20%/9%/1% 分布发放 1/2/3/5/10 抽，受兵粮寸断限制', () => {
    const rolls = [0.1, 0.5, 0.8, 0.95, 0.995];
    const expected = [1, 2, 3, 5, 10];
    rolls.forEach((r, idx) => {
      const state = createGameState();
      getPlayerWeek(state, 'u1', '2026-11-23');
      state.members.u1.inventory['sr-again'] = 1;
      applyGameAction(state, 'u1', { action: 'use', cardId: 'sr-again' }, makeContext({ random: () => r }));
      expect(state.members.u1.weeks['2026-11-23'].bonusDraws).toBe(expected[idx]);
    });
  });

  it('时间胶囊：本周扣 1h 且限存 1 次，跨周推进时自动返还 1.5h', () => {
    const state = createGameState();
    getPlayerWeek(state, 'u1', '2026-11-23');
    state.members.u1.inventory['r-capsule'] = 2;

    const ctxW1 = makeContext({ week: '2026-11-23' });
    applyGameAction(state, 'u1', { action: 'use', cardId: 'r-capsule' }, ctxW1);
    expect(state.members.u1.weeks['2026-11-23'].entertainmentSeconds).toBe(-3600);
    expect(state.members.u1.pendingCapsules?.['2026-11-30']).toBe(5400);

    // 同周不能再存第二个
    expect(() =>
      applyGameAction(state, 'u1', { action: 'use', cardId: 'r-capsule' }, ctxW1),
    ).toThrow('每人每周限存 1 次');

    // 进入下周 2026-11-30，advanceGameState 自动返还 1.5h (5400s)
    advanceGameState(state, makeContext({ week: '2026-11-30', now: Date.parse('2026-12-01T10:00:00+08:00') }));
    expect(state.members.u1.weeks['2026-11-30'].entertainmentSeconds).toBe(5400);
    expect(state.members.u1.pendingCapsules).toBeUndefined();
  });

  it('团队光环：未达 80% 真实总时长时挂起，后续达标自动全年级 +30m 且每周限 1 次', () => {
    const state = createGameState();
    getPlayerWeek(state, 'u1', '2026-11-23');
    getPlayerWeek(state, 'u2', '2026-11-23');
    state.members.u1.inventory['r-aura'] = 1;
    state.members.u2.inventory['r-aura'] = 1;

    // 25 级 2 人目标总时长 80% = 2 * 28h * 0.8 = 44.8h，当前 u1+u2 = 40h -> 挂起不发放
    const ctxLow = makeContext({ recordedSeconds: { u1: 10 * 3600, u2: 30 * 3600, u3: 0, u4: 0 } });
    applyGameAction(state, 'u1', { action: 'use', cardId: 'r-aura' }, ctxLow);
    expect(state.members.u1.weeks['2026-11-23'].entertainmentSeconds).toBe(0);
    expect(state.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(0);

    // 同年级本周不能重复激活
    expect(() =>
      applyGameAction(state, 'u2', { action: 'use', cardId: 'r-aura' }, ctxLow),
    ).toThrow('每周限触发 1 次');

    // 后续真实打卡达到 46h >= 44.8h -> advanceGameState 自动全年级每人 +30m
    advanceGameState(state, makeContext({ recordedSeconds: { u1: 16 * 3600, u2: 30 * 3600, u3: 0, u4: 0 } }));
    expect(state.members.u1.weeks['2026-11-23'].entertainmentSeconds).toBe(1800);
    expect(state.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(1800);
    expect(state.members.u3.weeks['2026-11-23'].entertainmentSeconds).toBe(0);
  });

  it('复制卡：复刻本周已结算主动卡且效果减半（正向封顶 +1h），拒绝复制非白名单或未结算卡', () => {
    const state = createGameState();
    getPlayerWeek(state, 'u1', '2026-11-23');
    getPlayerWeek(state, 'u2', '2026-11-23');
    state.members.u1.inventory['sr-copy'] = 3;

    // 1. 复制加时卡（+30m -> 减半 +15m = 900s）
    const ctx = makeContext({
      baseSeconds: { u1: 10 * 3600, u2: 25.2 * 3600, u3: 36 * 3600, u4: 36 * 3600 },
      copyableCardIds: ['r-add', 'ssr-snowcoal'],
    });
    applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'sr-copy', copyCardId: 'r-add', targetId: 'u1' },
      ctx,
    );
    expect(state.members.u1.weeks['2026-11-23'].entertainmentSeconds).toBe(900);

    // 2. 复制雪中送炭（u2 距 28h 差 2.8h -> 减半 1.4h 但硬封顶 +1h = 3600s）
    applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'sr-copy', copyCardId: 'ssr-snowcoal', targetId: 'u2' },
      ctx,
    );
    expect(state.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(3600);

    // 3. 拒绝复制非白名单卡（如复制卡自身、时间胶囊）或本周未结算卡
    expect(() =>
      applyGameAction(state, 'u1', { action: 'use', cardId: 'sr-copy', copyCardId: 'r-capsule' }, ctx),
    ).toThrow('不支持');
    expect(() =>
      applyGameAction(state, 'u1', { action: 'use', cardId: 'sr-copy', copyCardId: 'sr-redking', targetId: 'u2' }, ctx),
    ).toThrow('只能复制本周已经结算过的主动卡');
  });

  it('回归 PR #23 Bot 评审：跨周团队光环补结算、复制控制卡不缩短已有时长、复制卡保留原卡称号交互', () => {
    // 周一 00:05 查看到仍未达标的光环，01:00 跨午夜签退后仍可补发到上周。
    const auraState = createGameState();
    getPlayerWeek(auraState, 'u1', '2026-11-23');
    getPlayerWeek(auraState, 'u2', '2026-11-23');
    auraState.members.u1.inventory['r-aura'] = 1;
    applyGameAction(
      auraState,
      'u1',
      { action: 'use', cardId: 'r-aura' },
      makeContext({ week: '2026-11-23', recordedSeconds: { u1: 10 * 3600, u2: 20 * 3600 } }),
    );
    advanceGameState(auraState, makeContext({
      week: '2026-11-30',
      now: Date.parse('2026-11-30T00:05:00+08:00'),
      recordedSecondsByWeek: { '2026-11-23': { u1: 18 * 3600, u2: 26 * 3600 } },
    }));
    expect(auraState.teamAuras).toHaveLength(1);
    expect(auraState.teamAuras?.[0].settled).toBe(false);

    advanceGameState(
      auraState,
      makeContext({
        week: '2026-11-30',
        now: Date.parse('2026-11-30T01:00:00+08:00'),
        recordedSeconds: { u1: 0, u2: 0 },
        recordedSecondsByWeek: {
          '2026-11-23': { u1: 20 * 3600, u2: 26 * 3600 },
          '2026-11-30': { u1: 0, u2: 0 },
        },
      }),
    );
    expect(auraState.members.u1.weeks['2026-11-23'].entertainmentSeconds).toBe(1800);
    expect(auraState.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(1800);
    expect(auraState.teamAuras).toHaveLength(0);

    // 2. 复制兵粮寸断（1.5h）不应覆盖并缩短原版兵粮寸断（3h）的截止时间
    const ctrlState = createGameState();
    getPlayerWeek(ctrlState, 'u1', '2026-11-23');
    getPlayerWeek(ctrlState, 'u2', '2026-11-23');
    ctrlState.members.u1.inventory['sr-famine'] = 1;
    ctrlState.members.u1.inventory['sr-copy'] = 1;
    const baseNow = Date.parse('2026-11-25T10:00:00+08:00');
    applyGameAction(
      ctrlState,
      'u1',
      { action: 'use', cardId: 'sr-famine', targetId: 'u2' },
      makeContext({ now: baseNow }),
    );
    const fullEnd = ctrlState.members.u2.weeks['2026-11-23'].starvedUntil!;
    applyGameAction(
      ctrlState,
      'u1',
      { action: 'use', cardId: 'sr-copy', copyCardId: 'sr-famine', targetId: 'u2' },
      makeContext({ now: baseNow + 60_000, copyableCardIds: ['sr-famine'] }),
    );
    expect(ctrlState.members.u2.weeks['2026-11-23'].starvedUntil).toBe(fullEnd);

    // 3. 复制卡回执携带 copiedCard 时，称号引擎正确识别其正/负面交互
    const negEvents = extractCardInteractionsFromReceipt({
      actorId: 'u1',
      at: '2026-11-25T10:05:00+08:00',
      result: {
        action: 'use',
        actionCard: { name: '复制卡' },
        copiedCard: { name: '兵粮寸断' },
        effects: [{ target: { id: 'u2' }, kind: 'status', outcome: 'applied' }],
      },
    });
    expect(negEvents).toHaveLength(1);
    expect(negEvents[0].polarity).toBe('negative');

    const posEvents = extractCardInteractionsFromReceipt({
      actorId: 'u1',
      at: '2026-11-25T10:06:00+08:00',
      result: {
        action: 'use',
        actionCard: { name: '复制卡' },
        copiedCard: { name: '五谷丰登' },
        effects: [{ target: { id: 'u2' }, kind: 'status', outcome: 'applied' }],
      },
    });
    expect(posEvents).toHaveLength(1);
    expect(posEvents[0].polarity).toBe('positive');

    const legacyForgedReceipt = extractCardInteractionsFromReceipt({
      actorId: 'u1',
      at: '2026-11-25T10:06:00+08:00',
      result: {
        action: 'use',
        actionCard: { name: '兵粮寸断' },
        copiedCard: { name: '五谷丰登' },
        effects: [{ target: { id: 'u2' }, kind: 'status', outcome: 'applied' }],
      },
    });
    expect(legacyForgedReceipt[0].polarity).toBe('negative');
  });
});

describe('卡牌平衡调整与三档融拆规则回归', () => {
  it('乐不思蜀降为 N 级且锁卡 30 分钟（复制减半 15 分钟），可被仁王盾抵挡', () => {
    const skipDef = CARD_CATALOG.find((c) => c.id === 'r-skip')!;
    expect(skipDef.rarity).toBe('N');

    const state = createGameState();
    const week = '2026-11-23';
    const t0 = Date.parse('2026-11-25T10:00:00+08:00');
    getPlayerWeek(state, 'u1', week);
    getPlayerWeek(state, 'u2', week);
    state.members.u1.inventory['r-skip'] = 2;
    state.members.u1.inventory['sr-copy'] = 1;
    state.members.u2.inventory['n-shield'] = 1;

    // 1. 仁王盾可抵挡已成为 N 级的乐不思蜀
    const blocked = applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'r-skip', targetId: 'u2' },
      makeContext({ now: t0 }),
    );
    expect(blocked.defenses?.[0]?.defenseCardId).toBe('n-shield');
    expect(state.members.u2.weeks[week].lockedUntil).toBeUndefined();

    // 2. 正常命中锁卡 30 分钟，到期后自动恢复
    applyGameAction(state, 'u1', { action: 'use', cardId: 'r-skip', targetId: 'u2' }, makeContext({ now: t0 }));
    expect(state.members.u2.weeks[week].lockedUntil).toBe(t0 + 30 * 60_000);
    state.members.u2.inventory['r-add'] = 1;
    expect(() =>
      applyGameAction(state, 'u2', { action: 'use', cardId: 'r-add', targetId: 'u2' }, makeContext({ now: t0 + 29 * 60_000 })),
    ).toThrow('乐不思蜀');
    // 30 分钟后解除
    applyGameAction(state, 'u2', { action: 'use', cardId: 'r-add', targetId: 'u2' }, makeContext({ now: t0 + 30 * 60_000 }));

    // 3. 复制卡复制乐不思蜀减半为 15 分钟
    const t1 = t0 + 60 * 60_000;
    applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'sr-copy', copyCardId: 'r-skip', targetId: 'u2' },
      makeContext({ now: t1, copyableCardIds: ['r-skip'] }),
    );
    expect(state.members.u2.weeks[week].lockedUntil).toBe(t1 + 15 * 60_000);
  });

  it('我赌你的枪里没有子弹升为 R 级，30% +1h / 70% -1h，每日净增满 2h 后 100% 必扣且跨日重置', () => {
    const gambleDef = CARD_CATALOG.find((c) => c.id === 'n-gamble')!;
    expect(gambleDef.rarity).toBe('R');

    const state = createGameState();
    const week = '2026-11-23';
    const day1 = Date.parse('2026-11-25T10:00:00+08:00');
    const day2 = Date.parse('2026-11-26T00:05:00+08:00');
    getPlayerWeek(state, 'u1', week);
    state.members.u1.inventory['n-gamble'] = 10;
    state.members.u1.inventory['n-shield'] = 1;
    state.members.u1.inventory['r-blade'] = 1;

    // 1. 仁王盾不挡 R 级赌枪；名刀司命可挡不利结果（random=0.3 属 70% 不利区间）
    const blockedByBlade = applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'n-gamble' },
      makeContext({ now: day1, random: () => 0.3 }),
    );
    expect(blockedByBlade.defenses?.[0]?.defenseCardId).toBe('r-blade');
    expect(state.members.u1.inventory['n-shield']).toBe(1);
    expect(state.members.u1.weeks[week].entertainmentSeconds).toBe(0);

    // 2. 连赢两次（random < 0.3）：+1h, +1h -> 当日净增满 2h (7200s)
    applyGameAction(state, 'u1', { action: 'use', cardId: 'n-gamble' }, makeContext({ now: day1, random: () => 0.29 }));
    applyGameAction(state, 'u1', { action: 'use', cardId: 'n-gamble' }, makeContext({ now: day1, random: () => 0.01 }));
    expect(state.members.u1.weeks[week].entertainmentSeconds).toBe(7200);
    expect(state.members.u1.weeks[week].gambleDailyNetSeconds?.['2026-11-25']).toBe(7200);

    // 3. 净增已满 2h，即使 random=0 也 100% 强制扣 1h；且被名刀司命挡住时不减少当日净增
    state.members.u1.inventory['r-blade'] = 1;
    const forcedBlocked = applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'n-gamble' },
      makeContext({ now: day1, random: () => 0 }),
    );
    expect(forcedBlocked.defenses?.[0]?.defenseCardId).toBe('r-blade');
    expect(forcedBlocked.effects?.find((e) => e.kind === 'judgement')?.detail).toContain('不利');
    expect(state.members.u1.weeks[week].entertainmentSeconds).toBe(7200);
    expect(state.members.u1.weeks[week].gambleDailyNetSeconds?.['2026-11-25']).toBe(7200);

    // 4. 无防御时再次发动仍 100% 强制扣 1h，净增回落到 1h 后下一次可重新走 30% 概率
    applyGameAction(state, 'u1', { action: 'use', cardId: 'n-gamble' }, makeContext({ now: day1, random: () => 0 }));
    expect(state.members.u1.weeks[week].entertainmentSeconds).toBe(3600);
    expect(state.members.u1.weeks[week].gambleDailyNetSeconds?.['2026-11-25']).toBe(3600);

    // 5. 复制赌枪赢 +30m（净增至 1.5h = 5400s），再赢一次普通赌枪被钳位至 +30m（净增封顶 2h = 7200s）
    state.members.u1.inventory['sr-copy'] = 1;
    applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'sr-copy', copyCardId: 'n-gamble' },
      makeContext({ now: day1, random: () => 0.1, copyableCardIds: ['n-gamble'] }),
    );
    expect(state.members.u1.weeks[week].entertainmentSeconds).toBe(5400);
    applyGameAction(state, 'u1', { action: 'use', cardId: 'n-gamble' }, makeContext({ now: day1, random: () => 0.1 }));
    expect(state.members.u1.weeks[week].entertainmentSeconds).toBe(7200);
    expect(state.members.u1.weeks[week].gambleDailyNetSeconds?.['2026-11-25']).toBe(7200);

    // 6. 次日（上海时区 2026-11-26）净增额度重置，可再次赢 +1h
    applyGameAction(state, 'u1', { action: 'use', cardId: 'n-gamble' }, makeContext({ now: day2, random: () => 0.1 }));
    expect(state.members.u1.weeks[week].entertainmentSeconds).toBe(10800);
    expect(state.members.u1.weeks[week].gambleDailyNetSeconds?.['2026-11-26']).toBe(3600);
  });

  it('加时卡在目标纯真实打卡达标时改为 +2 抽卡上限（复制 +1），超额打卡每小时 +2 上限且次周重置', () => {
    const state = createGameState();
    const w1 = '2026-11-23';
    const w2 = '2026-11-30';
    getPlayerWeek(state, 'u1', w1);
    getPlayerWeek(state, 'u2', w1);
    state.members.u1.inventory['r-add'] = 3;
    state.members.u1.inventory['sr-copy'] = 1;

    // u1（25 级，目标 28h）：真实打卡 27.5h + 娱乐时长 5h（综合 32.5h），但纯真实未达标 -> 仍加 30 分钟娱乐时长，不加抽卡上限
    state.members.u1.weeks[w1].entertainmentSeconds = 5 * 3600;
    const ctxBelow = makeContext({
      week: w1,
      recordedSeconds: { u1: 27.5 * 3600, u2: 29.5 * 3600, u3: 0, u4: 0 },
      actorCoinBalance: 5000,
    });
    applyGameAction(state, 'u1', { action: 'use', cardId: 'r-add', targetId: 'u1' }, ctxBelow);
    expect(state.members.u1.weeks[w1].entertainmentSeconds).toBe(5 * 3600 + 1800);
    expect(getWeeklyPaidDrawLimitBreakdown(state, ctxBelow, 'u1').totalLimit).toBe(WEEKLY_MAX_PAID_DRAWS);

    // u2（25 级，目标 28h）：纯真实打卡 29.5h -> 达标超额 1.5h 计 +2 上限（20 + 2 = 22）
    expect(getWeeklyPaidDrawLimitBreakdown(state, ctxBelow, 'u2')).toMatchObject({
      baseLimit: 20,
      overtimeBonus: 2,
      cardBonus: 0,
      totalLimit: 22,
    });

    // u1 对已达标的 u2 使用加时卡 -> 不再加娱乐时长，改为 u2 本周抽卡上限 +2（22 -> 24）
    const addGoalRes = applyGameAction(state, 'u1', { action: 'use', cardId: 'r-add', targetId: 'u2' }, ctxBelow);
    expect(state.members.u2.weeks[w1].entertainmentSeconds).toBe(0);
    expect(state.members.u2.weeks[w1].extraPaidDrawLimit).toBe(2);
    expect(addGoalRes.effects?.[0]?.kind).toBe('status');
    expect(getWeeklyPaidDrawLimitBreakdown(state, ctxBelow, 'u2').totalLimit).toBe(24);

    // 复制加时卡对已达标的 u2 -> 上限 +1（24 -> 25）
    applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'sr-copy', copyCardId: 'r-add', targetId: 'u2' },
      { ...ctxBelow, copyableCardIds: ['r-add'] },
    );
    expect(state.members.u2.weeks[w1].entertainmentSeconds).toBe(0);
    expect(getWeeklyPaidDrawLimitBreakdown(state, ctxBelow, 'u2').totalLimit).toBe(25);

    // u2 本周已用 20 抽免费后，仍可继续付费抽至 25 抽（每抽 60 乐币，5 抽 300 乐币），第 26 抽被拦
    state.members.u2.weeks[w1].freeUsed = 2;
    state.members.u2.weeks[w1].paidDrawsUsed = 24;
    const extraDraw = applyGameAction(state, 'u2', { action: 'draw', count: 1 }, ctxBelow);
    expect(extraDraw.spentCoins).toBe(60);
    expect(() => applyGameAction(state, 'u2', { action: 'draw', count: 1 }, ctxBelow)).toThrow('25/25');

    // 进入下周（2026-11-30，新周真实打卡 0h）：所有上限加成清零，恢复常规 20 抽上限；十连消耗 600 乐币
    const ctxNextWeek = makeContext({
      week: w2,
      now: Date.parse('2026-12-01T10:00:00+08:00'),
      recordedSeconds: { u1: 0, u2: 0, u3: 0, u4: 0 },
      actorCoinBalance: 600,
    });
    expect(getWeeklyPaidDrawLimitBreakdown(state, ctxNextWeek, 'u2')).toMatchObject({
      baseLimit: 20,
      overtimeBonus: 0,
      cardBonus: 0,
      totalLimit: 20,
    });
    const nextW = getPlayerWeek(state, 'u2', w2);
    nextW.freeUsed = 2;
    const tenDraw = applyGameAction(state, 'u2', { action: 'draw', count: 10 }, ctxNextWeek);
    expect(tenDraw.spentCoins).toBe(600);
    expect(COIN_COST_PER_DRAW).toBe(60);
  });

  it('融卡/拆卡三档乐币加成配置与指定档位数值完全一致', () => {
    expect(CARD_CONVERSION_RULES.fuse.N?.boostTiers).toEqual([
      { tier: 1, cost: 6, rate: 65 },
      { tier: 2, cost: 12, rate: 75 },
      { tier: 3, cost: 18, rate: 85 },
    ]);
    expect(CARD_CONVERSION_RULES.fuse.R?.boostTiers).toEqual([
      { tier: 1, cost: 12, rate: 45 },
      { tier: 2, cost: 24, rate: 55 },
      { tier: 3, cost: 36, rate: 65 },
    ]);
    expect(CARD_CONVERSION_RULES.fuse.SR?.boostTiers).toEqual([
      { tier: 1, cost: 24, rate: 20 },
      { tier: 2, cost: 48, rate: 30 },
      { tier: 3, cost: 72, rate: 40 },
    ]);
    expect(CARD_CONVERSION_RULES.split.R?.boostTiers).toEqual([
      { tier: 1, cost: 3, rate: 95 },
      { tier: 2, cost: 4, rate: 97 },
      { tier: 3, cost: 5, rate: 99 },
    ]);
    expect(CARD_CONVERSION_RULES.split.SR?.boostTiers).toEqual([
      { tier: 1, cost: 6, rate: 90 },
      { tier: 2, cost: 8, rate: 95 },
      { tier: 3, cost: 10, rate: 98 },
    ]);
    expect(CARD_CONVERSION_RULES.split.SSR?.boostTiers).toEqual([
      { tier: 1, cost: 12, rate: 90 },
      { tier: 2, cost: 16, rate: 95 },
      { tier: 3, cost: 20, rate: 98 },
    ]);
  });
});

describe('SSR 40 抽软保底爬坡、全量 CSPRNG 整数随机与雷电洗牌公平性', () => {
  it('SSR 前 40 抽维持基础 0.30%，第 41～69 抽每抽线性 +0.50%，第 70 抽 100% 硬保底且总权重恒为 10000', () => {
    expect(CARD_SSR_SOFT_PITY_START).toBe(40);
    expect(CARD_SSR_SOFT_PITY_STEP_WEIGHT).toBe(50);

    // 前 40 抽（pitySSR = 0..39）保持基础权重
    expect(getEffectiveCardDrawWeights(0)).toEqual(CARD_DRAW_WEIGHTS);
    expect(getEffectiveCardDrawWeights(39)).toEqual(CARD_DRAW_WEIGHTS);

    // 第 41 抽（pitySSR = 40）：SSR = 30 + 50 = 80 (0.80%)，仅扣减 N
    expect(getEffectiveCardDrawWeights(40)).toEqual({ N: 8950, R: 770, SR: 200, SSR: 80 });
    // 第 50 抽（pitySSR = 49）：SSR = 30 + 10*50 = 530 (5.30%)
    expect(getEffectiveCardDrawWeights(49)).toEqual({ N: 8500, R: 770, SR: 200, SSR: 530 });
    // 第 69 抽（pitySSR = 68）：SSR = 30 + 29*50 = 1480 (14.80%)
    expect(getEffectiveCardDrawWeights(68)).toEqual({ N: 7550, R: 770, SR: 200, SSR: 1480 });
    // 第 70 抽（pitySSR = 69）：100% 硬保底
    expect(getEffectiveCardDrawWeights(CARD_PITY_LIMITS.ssr - 1)).toEqual({
      N: 0,
      R: 0,
      SR: 0,
      SSR: CARD_DRAW_WEIGHT_TOTAL,
    });

    // 任意进度下总权重恒等于 10_000
    for (let pity = 0; pity <= 75; pity++) {
      const w = getEffectiveCardDrawWeights(pity);
      expect(w.N + w.R + w.SR + w.SSR).toBe(CARD_DRAW_WEIGHT_TOTAL);
    }

    // 实战抽卡验证：pitySSR=40 时 roll=9920（区间 9920..9999）应命中 SSR 并清零大小保底
    const state = createGameState();
    getPlayerWeek(state, 'u1', '2026-11-23');
    state.members.u1.pitySSR = 40;
    state.members.u1.pitySR = 15;
    const rolls = [9920, 0];
    const drawRes = applyGameAction(
      state,
      'u1',
      { action: 'draw', count: 1 },
      makeContext({
        random: () => {
          throw new Error('should use randomInt');
        },
        randomInt: () => rolls.shift() ?? 0,
      }),
    );
    const drawnCard = CARD_CATALOG.find((c) => c.id === drawRes.gainedCardId)!;
    expect(drawnCard.rarity).toBe('SSR');
    expect(state.members.u1.pitySSR).toBe(0);
    expect(state.members.u1.pitySR).toBe(0);

    // 问号卡（?）严格按基础概率抽取，不受个人 SSR 软保底影响
    state.members.u1.pitySSR = 68;
    state.members.u1.inventory['r-mystery'] = 1;
    const mysteryRolls = [9920, 0]; // 基础权重下 9920 落在 SR 区间（9770..9969），非 SSR
    const mysteryRes = applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'r-mystery' },
      makeContext({
        random: () => {
          throw new Error('should use randomInt');
        },
        randomInt: () => mysteryRolls.shift() ?? 0,
      }),
    );
    const mysteryCard = CARD_CATALOG.find((c) => c.id === mysteryRes.gainedCardId)!;
    expect(mysteryCard.rarity).toBe('SR');
  });

  it('全量卡牌操作（抽卡、赌枪、再来亿次、减时长、融卡、拆卡）统一优先走 CSPRNG randomInt', () => {
    const state = createGameState();
    const week = '2026-11-23';
    for (const id of ['u1', 'u2']) getPlayerWeek(state, id, week);
    state.members.u1.inventory = {
      'n-gamble': 1,
      'sr-again': 1,
      'n-reduce': 1,
      'n-shield': 2,
      'r-add': 1,
    };

    const strictCtx = makeContext({
      actorCoinBalance: 1000,
      random: () => {
        throw new Error('floating-point random should not be called when randomInt is provided');
      },
      randomInt: (max) => randomInt(max),
    });

    expect(() => applyGameAction(state, 'u1', { action: 'draw', count: 10 }, strictCtx)).not.toThrow();
    expect(() => applyGameAction(state, 'u1', { action: 'use', cardId: 'n-gamble' }, strictCtx)).not.toThrow();
    expect(() => applyGameAction(state, 'u1', { action: 'use', cardId: 'sr-again' }, strictCtx)).not.toThrow();
    expect(() => applyGameAction(state, 'u1', { action: 'use', cardId: 'n-reduce' }, strictCtx)).not.toThrow();
    expect(() =>
      applyGameAction(state, 'u1', { action: 'fuse', cardId: 'n-shield', secondCardId: 'n-shield' }, strictCtx),
    ).not.toThrow();
    expect(() =>
      applyGameAction(state, 'u1', { action: 'split', cardId: 'r-add' }, strictCtx),
    ).not.toThrow();
  });

  it('雷电使用 Fisher-Yates 洗牌打乱顺序，大样本下各同年级目标中雷概率均匀无字典序偏差', () => {
    const fivePeers = [
      { id: 'u1', username: 'alice', name: '爱丽丝', enrollYear: 2025 },
      { id: 'u2', username: 'bob', name: '鲍勃', enrollYear: 2025 },
      { id: 'u3', username: 'carol', name: '卡罗尔', enrollYear: 2025 },
      { id: 'u4', username: 'dave', name: '大卫', enrollYear: 2025 },
      { id: 'u5', username: 'erin', name: '艾琳', enrollYear: 2025 },
    ];
    const hits: Record<string, number> = { u2: 0, u3: 0, u4: 0, u5: 0 };
    const trials = 4_000;
    const csprngCtx = makeContext({
      players: fivePeers,
      baseSeconds: { u1: 36_000, u2: 36_000, u3: 36_000, u4: 36_000, u5: 36_000 },
      random: () => {
        throw new Error('should use randomInt');
      },
      randomInt: (max) => randomInt(max),
    });

    for (let i = 0; i < trials; i++) {
      const state = createGameState();
      for (const p of fivePeers) getPlayerWeek(state, p.id, '2026-11-23');
      state.members.u1.inventory['sr-lightning'] = 1;
      const res = applyGameAction(state, 'u1', { action: 'use', cardId: 'sr-lightning' }, csprngCtx);
      const struck = res.effects?.find((e) => e.kind === 'time' && e.outcome === 'applied');
      if (struck) hits[struck.targetId] = (hits[struck.targetId] ?? 0) + 1;
    }

    // 4 名目标每人理论中雷率 = (1 - 0.5^4) / 4 = 23.4375%（n=4000 标准误 0.67%，[20%, 27%] 覆盖 ±5σ，远低于旧顺位 50%/6.25% 偏差）
    for (const id of ['u2', 'u3', 'u4', 'u5']) {
      const rate = hits[id] / trials;
      expect(rate).toBeGreaterThan(0.2);
      expect(rate).toBeLessThan(0.27);
    }
  }, 15_000);
});
