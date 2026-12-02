import { describe, expect, it } from 'bun:test';
import {
  advanceGameState,
  applyGameAction,
  CARD_CATALOG,
  CARD_PITY_LIMITS,
  COIN_COST_PER_DRAW,
  createGameState,
  getPlayerWeek,
  WEEKLY_MAX_PAID_DRAWS,
  type GameAction,
  type GameContext,
} from '../src/modules/punch/punch-card-engine.js';
import {
  ASSESSMENT_SETTLEMENT_DELAY_MS,
  createAssessmentWeek,
  finalizeAssessmentWeek,
  observeAssessmentWeek,
  parseMondayWeekBounds,
  validateAssessmentStartWeek,
} from '../src/modules/punch/punch-assessment-engine.js';

const PLAYERS = [
  { id: 'u1', username: 'alice', name: 'Alice', enrollYear: 2025 },
  { id: 'u2', username: 'bob', name: 'Bob', enrollYear: 2025 },
  { id: 'u3', username: 'carol', name: 'Carol', enrollYear: 2025 },
  { id: 'u4', username: 'dave', name: 'Dave', enrollYear: 2024 },
];

function makeCtx(overrides: Partial<GameContext> = {}): GameContext {
  return {
    week: '2026-11-23',
    now: Date.parse('2026-11-26T10:00:00+08:00'),
    players: PLAYERS,
    baseSeconds: { u1: 36_000, u2: 36_000, u3: 36_000, u4: 36_000 },
    actorCoinBalance: 1000,
    random: () => 0.1,
    assessmentYears: [2025, 2024],
    ...overrides,
  };
}

describe('卡牌工坊背包融卡与拆卡（三档乐币加成）', () => {
  const cases = [
    ['fuse', 'n-shield', 'R', 45, [[1, 6, 65], [2, 12, 75], [3, 18, 85]]],
    ['fuse', 'r-add', 'SR', 25, [[1, 12, 45], [2, 24, 55], [3, 36, 65]]],
    ['fuse', 'sr-angel', 'SSR', 10, [[1, 24, 20], [2, 48, 30], [3, 72, 40]]],
    ['split', 'r-add', 'N', 85, [[1, 3, 95], [2, 4, 97], [3, 5, 99]]],
    ['split', 'sr-angel', 'R', 80, [[1, 6, 90], [2, 8, 95], [3, 10, 98]]],
    ['split', 'ssr-invincible', 'SR', 75, [[1, 12, 90], [2, 16, 95], [3, 20, 98]]],
  ] as const;

  for (const [action, cardId, rarity, baseRate, tiers] of cases) {
    it(`${action} ${cardId} 按免费与三档概率结算，付费判定失败也收取对应档位费用`, () => {
      // 融拆引擎只产出费用，服务层以事务内锁定的乐币余额结算。
      const context = makeCtx({ actorCoinBalance: 0 });
      const materialCount = action === 'fuse' ? 2 : 1;
      const rewardCount = action === 'fuse' ? 1 : 2;
      const input = { action, cardId, secondCardId: action === 'fuse' ? cardId : undefined };
      const modes: Array<{ boost?: boolean; boostTier?: 0 | 1 | 2 | 3; rate: number; cost: number }> = [
        { boost: false, boostTier: 0, rate: baseRate, cost: 0 },
        { boost: true, rate: tiers[0][2], cost: tiers[0][1] },
        ...tiers.map(([tier, cost, rate]) => ({ boostTier: tier, rate, cost })),
      ];
      for (const mode of modes) {
        for (const success of [true, false]) {
          const state = createGameState();
          const week = getPlayerWeek(state, 'u1', context.week);
          week.freeUsed = 1;
          week.bonusDraws = 4;
          week.paidDrawsUsed = 20;
          state.members.u1.inventory[cardId] = materialCount;
          state.members.u1.pitySR = 12;
          state.members.u1.pitySSR = 30;
          const result = applyGameAction(
            state,
            'u1',
            { ...input, ...(mode.boost !== undefined ? { boost: mode.boost } : {}), ...(mode.boostTier !== undefined ? { boostTier: mode.boostTier } : {}) },
            {
              ...context,
              random: () => (mode.rate + (success ? -0.01 : 0.01)) / 100,
            },
          );
          const member = state.members.u1;
          expect(result.spentCoins).toBe(mode.cost);
          expect(result.conversion).toEqual({
            success,
            successRate: mode.rate,
            consumedCardIds: Array(success ? materialCount : materialCount - 1).fill(cardId),
            ...(success ? {} : { retainedCardId: cardId }),
          });
          expect(member.inventory[cardId]).toBe(success ? 0 : 1);
          expect(result.gainedCardIds).toHaveLength(success ? rewardCount : 0);
          for (const id of result.gainedCardIds ?? []) {
            expect(CARD_CATALOG.find((card) => card.id === id)?.rarity).toBe(rarity);
            expect(member.discovered).toContain(id);
            expect(member.inventory[id]).toBe(rewardCount);
          }
          expect(member.weeks[context.week]).toMatchObject({ freeUsed: 1, bonusDraws: 4, paidDrawsUsed: 20 });
          expect([member.pitySR, member.pitySSR]).toEqual([12, 30]);
        }
      }
    });
  }

  it('拒绝无效材料和兵粮寸断，拒绝的请求保留背包', () => {
    const state = createGameState();
    const context = makeCtx();
    const week = getPlayerWeek(state, 'u1', context.week);
    const inventory = { 'n-shield': 1, 'n-acceleration': 1, 'r-add': 1 };
    state.members.u1.inventory = { ...inventory };
    expect(() => applyGameAction(state, 'u1', {
      action: 'fuse', cardId: 'n-shield', secondCardId: 'n-shield',
    }, context)).toThrow('没有这张卡片');
    expect(() => applyGameAction(state, 'u1', {
      action: 'fuse', cardId: 'n-shield', secondCardId: 'r-add',
    }, context)).toThrow('同品质');
    expect(() => applyGameAction(state, 'u1', {
      action: 'split', cardId: 'n-shield',
    }, context)).toThrow('不能拆卡');
    week.starvedUntil = context.now + 1000;
    expect(() => applyGameAction(state, 'u1', {
      action: 'split', cardId: 'r-add',
    }, context)).toThrow('兵粮寸断');
    expect(state.members.u1.inventory).toEqual(inventory);
  });

  it('异名融卡失败只随机消耗一张，且融 SSR 与拆卡可连续操作', () => {
    const state = createGameState();
    const context = makeCtx();
    getPlayerWeek(state, 'u1', context.week);
    state.members.u1.inventory = { 'n-shield': 1, 'n-acceleration': 1, 'sr-angel': 24 };
    const failed = applyGameAction(state, 'u1', {
      action: 'fuse', cardId: 'n-shield', secondCardId: 'n-acceleration',
    }, { ...context, random: () => 0.9 });
    expect(failed.conversion?.retainedCardId).toBe('n-acceleration');
    expect(state.members.u1.inventory['n-shield']).toBe(0);
    expect(state.members.u1.inventory['n-acceleration']).toBe(1);

    const firstCard = { ...context, random: () => 0 };
    for (let index = 0; index < 12; index++) {
      const fused = applyGameAction(state, 'u1', {
        action: 'fuse', cardId: 'sr-angel', secondCardId: 'sr-angel',
      }, firstCard);
      expect(fused.conversion?.success).toBe(true);
      const split = applyGameAction(state, 'u1', {
        action: 'split', cardId: fused.gainedCardIds![0],
      }, firstCard);
      expect(split.conversion?.success).toBe(true);
    }
    expect(state.members.u1.inventory['sr-angel']).toBe(24);
  });
});

describe('卡牌工坊批量融卡', () => {
  const input = {
    action: 'fuse-batch', rarity: 'N',
    pairs: [
      { cardId: 'n-shield', secondCardId: 'n-shield' },
      { cardId: 'n-acceleration', secondCardId: 'n-shield' },
      { cardId: 'n-acceleration', secondCardId: 'n-reduce' },
    ],
  } as const;
  const pairs = [...input.pairs];

  for (const [name, rolls, successes, inventory, retained] of [
    ['全部成功', [0, 0, 0, 0, 0, 0], [true, true, true], [0, 0, 0], [undefined, undefined, undefined]],
    ['全部失败', [99, 0, 99, 1, 99, 0], [false, false, false], [2, 1, 0], ['n-shield', 'n-shield', 'n-acceleration']],
    ['有成功有失败', [74, 0, 75, 0, 1, 0], [true, false, true], [0, 1, 0], [undefined, 'n-acceleration', undefined]],
  ] as const) {
    it(`${name}时逐组结算，统一收取二档费用并保留抽卡进度`, () => {
      const randomInts = [...rolls] as number[];
      const context = makeCtx({ randomInt: () => randomInts.shift()! });
      const state = createGameState();
      const week = getPlayerWeek(state, 'u1', context.week);
      Object.assign(week, { freeUsed: 1, bonusDraws: 2, paidDrawsUsed: 20 });
      Object.assign(state.members.u1, {
        inventory: { 'n-shield': 3, 'n-acceleration': 2, 'n-reduce': 1 }, pitySR: 12, pitySSR: 30,
      });

      const result = applyGameAction(state, 'u1', { ...input, pairs, boostTier: 2 }, context);
      const successCount = successes.filter(Boolean).length;
      const member = state.members.u1;
      const gained = CARD_CATALOG.find((card) => card.rarity === 'R')!.id;
      expect(randomInts).toHaveLength(0);
      expect(result.spentCoins).toBe(36);
      expect(result.gainedCardIds).toEqual(Array(successCount).fill(gained));
      expect(result.batchConversion).toMatchObject({ rarity: 'N', outputRarity: 'R', successCount, failCount: 3 - successCount });
      expect(result.batchConversion!.groups).toEqual(pairs.map((pair, i) => {
        const materials: string[] = [pair.cardId, pair.secondCardId];
        const retainedCardId = retained[i];
        if (retainedCardId) materials.splice(materials.indexOf(retainedCardId), 1);
        return {
          success: successes[i], successRate: 75, consumedCardIds: materials,
          ...(successes[i] ? { gainedCardId: gained } : { retainedCardId }),
        };
      }));
      expect(['n-shield', 'n-acceleration', 'n-reduce'].map((id) => member.inventory[id])).toEqual([...inventory]);
      expect(member.inventory[gained] ?? 0).toBe(successCount);
      expect(member.discovered).toEqual(successCount ? [gained] : []);
      expect(member.weeks[context.week]).toMatchObject({ freeUsed: 1, bonusDraws: 2, paidDrawsUsed: 20 });
      expect([member.pitySR, member.pitySSR]).toEqual([12, 30]);
    });
  }

  it('同名材料可以组成 10 组，免费失败逐组返还一张', () => {
    const context = makeCtx({ random: () => 0.99 });
    const state = createGameState();
    getPlayerWeek(state, 'u1', context.week);
    state.members.u1.inventory = { 'n-shield': 20 };
    const result = applyGameAction(state, 'u1', { ...input, pairs: Array(10).fill(pairs[0]) }, context);
    expect(result.spentCoins).toBe(0);
    expect(result.batchConversion?.failCount).toBe(10);
    expect(state.members.u1.inventory).toEqual({ 'n-shield': 10 });
  });

  it('材料不足时在判定前拒绝，失败返还的牌不能补足后续组', () => {
    const context = makeCtx({ randomInt: () => { throw new Error('不应开始判定'); } });
    const state = createGameState();
    getPlayerWeek(state, 'u1', context.week);
    state.members.u1.inventory = { 'n-shield': 3 };
    for (const quantity of [3, 1]) {
      state.members.u1.inventory['n-shield'] = quantity;
      const before = structuredClone(state);
      expect(() => applyGameAction(state, 'u1', { ...input, pairs: [pairs[0], pairs[0]] }, context))
        .toThrow('没有这张卡片');
      expect(state).toEqual(before);
    }
  });

  it('拒绝跨组品质不符、SSR、越界组数和兵粮寸断，完整保留状态', () => {
    const context = makeCtx();
    const state = createGameState();
    const week = getPlayerWeek(state, 'u1', context.week);
    state.members.u1.inventory = { 'n-shield': 24, 'r-add': 2, 'ssr-harvest': 2 };
    const rPair = { cardId: 'r-add', secondCardId: 'r-add' };
    const ssrPair = { cardId: 'ssr-harvest', secondCardId: 'ssr-harvest' };
    const invalid: [GameAction, string][] = [
      [{ ...input, pairs: [pairs[0], rPair] }, '同品质'],
      [{ ...input, rarity: 'R', pairs: [pairs[0]] }, '同品质'],
      [{ ...input, rarity: 'SSR', pairs: [ssrPair] }, '不能融卡'],
      [{ ...input, pairs: [] }, '1 至 10 组'],
      [{ ...input, pairs: Array(11).fill(pairs[0]) }, '1 至 10 组'],
    ];
    const before = structuredClone(state);
    for (const [action, message] of invalid) {
      expect(() => applyGameAction(state, 'u1', action, context)).toThrow(message);
      expect(state).toEqual(before);
    }
    week.starvedUntil = context.now + 1000;
    const locked = structuredClone(state);
    expect(() => applyGameAction(state, 'u1', { ...input, pairs: [pairs[0]] }, context)).toThrow('兵粮寸断');
    expect(state).toEqual(locked);
  });
});

describe('卡牌工坊 27 张卡完整引擎（对接新版 coin 乐币）', () => {
  it('免费 2 抽 + 赠礼抽优先，之后按 60 乐币/抽（十连 600 乐币）计费且校验余额与周上限 20 抽', () => {
    const state = createGameState();
    const w = getPlayerWeek(state, 'u1', '2026-11-23');
    w.bonusDraws = 1;

    // 10 连抽：消耗 2 免费 + 1 赠礼 + 7 付费 = 420 乐币
    const res = applyGameAction(
      state,
      'u1',
      { action: 'draw', count: 10 },
      makeCtx({ actorCoinBalance: 420 }),
    );
    expect(res.gainedCardIds).toHaveLength(10);
    expect(res.paidDraws).toBe(7);
    expect(COIN_COST_PER_DRAW).toBe(60);
    expect(res.spentCoins).toBe(7 * COIN_COST_PER_DRAW);
    const updatedW = state.members.u1.weeks['2026-11-23'];
    expect(updatedW.freeUsed).toBe(2);
    expect(updatedW.bonusDraws).toBe(0);
    expect(updatedW.paidDrawsUsed).toBe(7);

    // 余额不足拦截且不扣次数
    expect(() =>
      applyGameAction(state, 'u1', { action: 'draw', count: 1 }, makeCtx({ actorCoinBalance: 59 })),
    ).toThrow('可用乐币不足');
    expect(state.members.u1.weeks['2026-11-23'].paidDrawsUsed).toBe(7);

    // 超过每周付费上限 20 抽拦截
    state.members.u1.weeks['2026-11-23'].paidDrawsUsed = WEEKLY_MAX_PAID_DRAWS;
    expect(() =>
      applyGameAction(state, 'u1', { action: 'draw', count: 1 }, makeCtx({ actorCoinBalance: 100 })),
    ).toThrow('本周付费抽卡已达上限');
  });

  it('覆盖其余全部攻击/随机/赠送卡牌（减时长、赌枪、问号、神偷奶爸、天使、雷电、南蛮入侵、万箭穿心、赠卡）', () => {
    const state = createGameState();
    const week = '2026-11-23';
    for (const id of ['u1', 'u2', 'u3']) getPlayerWeek(state, id, week);

    // 1. 赠卡（同年级 & 跨年级均允许，禁止赠送给自己）
    state.members.u1.inventory['r-add'] = 2;
    applyGameAction(state, 'u1', { action: 'gift', cardId: 'r-add', targetId: 'u2' }, makeCtx());
    expect(state.members.u1.inventory['r-add']).toBe(1);
    expect(state.members.u2.inventory['r-add']).toBe(1);
    expect(state.members.u2.discovered).toContain('r-add');

    // 跨年级赠卡（2025 级 u1 -> 2024 级 u4）
    applyGameAction(state, 'u1', { action: 'gift', cardId: 'r-add', targetId: 'u4' }, makeCtx());
    expect(state.members.u1.inventory['r-add']).toBe(0);
    expect(state.members.u4.inventory['r-add']).toBe(1);
    expect(state.members.u4.discovered).toContain('r-add');

    // 禁止赠送给自己
    state.members.u1.inventory['r-add'] = 1;
    expect(() =>
      applyGameAction(state, 'u1', { action: 'gift', cardId: 'r-add', targetId: 'u1' }, makeCtx()),
    ).toThrow('请选择团队中的其他有效成员');
    state.members.u1.inventory['r-add'] = 0;

    // 2. 问号卡随机换卡（绝不抽出 r-mystery 自身）
    state.members.u1.inventory['r-mystery'] = 1;
    const mysRes = applyGameAction(state, 'u1', { action: 'use', cardId: 'r-mystery' }, makeCtx({ random: () => 0.91 }));
    expect(mysRes.gainedCardId).toBeDefined();
    expect(mysRes.gainedCardId).not.toBe('r-mystery');

    // 3. 减时长（随机选同年级其他玩家扣 30min）与仁王盾挡 N 级
    state.members.u1.inventory['n-reduce'] = 1;
    state.members.u2.inventory['n-shield'] = 1;
    const redRes = applyGameAction(state, 'u1', { action: 'use', cardId: 'n-reduce' }, makeCtx({ random: () => 0 }));
    expect(redRes.defenses?.[0]?.defenseCardId).toBe('n-shield');

    // 4. 赌枪（R 级：random < 0.3 幸运 +1h = 3600s）
    state.members.u1.inventory['n-gamble'] = 1;
    applyGameAction(state, 'u1', { action: 'use', cardId: 'n-gamble' }, makeCtx({ random: () => 0.1 }));
    expect(state.members.u1.weeks[week].entertainmentSeconds).toBe(3600);

    // 5. 神偷奶爸（从随机他人偷 30min 给指定接收方）
    state.members.u1.inventory['r-thief'] = 1;
    applyGameAction(state, 'u1', { action: 'use', cardId: 'r-thief', targetId: 'u2' }, makeCtx({ random: () => 0 }));
    expect(state.members.u2.weeks[week].entertainmentSeconds).toBe(1800);
    expect(state.members.u3.weeks[week].entertainmentSeconds).toBe(-1800);

    // 6. 天使卡（同年级全员 +30min）
    state.members.u1.inventory['sr-angel'] = 1;
    applyGameAction(state, 'u1', { action: 'use', cardId: 'sr-angel' }, makeCtx());
    expect(state.members.u1.weeks[week].entertainmentSeconds).toBe(5400);
    expect(state.members.u2.weeks[week].entertainmentSeconds).toBe(3600);
    expect(state.members.u3.weeks[week].entertainmentSeconds).toBe(0);

    // 7. 雷电（随机打乱同年级其他玩家顺序后逐人 50% 判定，首个命中扣 60min 并停止）
    state.members.u1.inventory['sr-lightning'] = 1;
    const lightningRolls = [1, 0]; // 洗牌保持 [u2, u3]，随后 u2 50% 判定命中（0 < 1）
    applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'sr-lightning' },
      makeCtx({ randomInt: () => lightningRolls.shift() ?? 0 }),
    );
    expect(state.members.u2.weeks[week].entertainmentSeconds).toBe(0);
    expect(state.members.u3.weeks[week].entertainmentSeconds).toBe(0);

    // 8. 南蛮入侵（有 N 卡随机弃 1 张，无 N 卡扣 15min；乐不思蜀已调整为 N 卡）
    state.members.u1.inventory['sr-invasion'] = 1;
    state.members.u2.inventory['r-skip'] = 1;
    applyGameAction(state, 'u1', { action: 'use', cardId: 'sr-invasion' }, makeCtx());
    expect(state.members.u2.inventory['r-skip']).toBe(0);
    expect(state.members.u2.weeks[week].entertainmentSeconds).toBe(0);
    expect(state.members.u3.weeks[week].entertainmentSeconds).toBe(-900);

    // 9. 万箭穿心（群体扣 10% 上限 15min，指定目标额外扣损失总额一半）
    state.members.u1.inventory['ssr-arrows'] = 1;
    applyGameAction(state, 'u1', { action: 'use', cardId: 'ssr-arrows', targetId: 'u2' }, makeCtx());
    // u2 和 u3 各扣 900s，合计 1800s，指定目标 u2 再扣 900s -> u2 共 -1800s，u3 共 -1800s
    expect(state.members.u2.weeks[week].entertainmentSeconds).toBe(-1800);
    expect(state.members.u3.weeks[week].entertainmentSeconds).toBe(-1800);
  });

  it('SR 30 抽硬保底与 SSR 70 抽硬保底 + 十连辉光升级精确生效', () => {
    const state = createGameState();
    getPlayerWeek(state, 'u1', '2026-11-23');
    state.members.u1.pitySR = CARD_PITY_LIMITS.sr - 1;
    // random 始终给 0（通常落 N 权重），应被 SR 硬保底拉起为 SR
    const srRes = applyGameAction(state, 'u1', { action: 'draw', count: 1 }, makeCtx({ random: () => 0 }));
    const srCard = CARD_CATALOG.find((c) => c.id === srRes.gainedCardId)!;
    expect(srCard.rarity).toBe('SR');
    expect(state.members.u1.pitySR).toBe(0);

    // SSR 硬保底 + 十连触发辉光（random < 0.3）
    state.members.u1.pitySSR = CARD_PITY_LIMITS.ssr - 1;
    const radRes = applyGameAction(
      state,
      'u1',
      { action: 'draw', count: 10 },
      makeCtx({ random: () => 0.05 }),
    );
    expect(radRes.drawAnimation).toBe('radiance');
    expect(radRes.radianceCount).toBe(1);
    const ssrCount = radRes.gainedCardIds!.filter(
      (id) => CARD_CATALOG.find((c) => c.id === id)?.rarity === 'SSR',
    ).length;
    expect(ssrCount).toBeGreaterThanOrEqual(2);
  });

  it('仁王盾 / 名刀司命 / 反弹 / 无懈可击 24h 跨周保护与铁索连环传导完整生效', () => {
    const state = createGameState();
    const week = '2026-11-23';
    for (const id of ['u1', 'u2', 'u3']) getPlayerWeek(state, id, week);

    // 1. 铁索连环绑定 u2 & u3，随后 u1 对 u2 用加时卡，u2 与 u3 同步 +1800s，且连环触发后解除
    state.members.u1.inventory['sr-chain'] = 1;
    state.members.u1.inventory['r-add'] = 2;
    applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'sr-chain', targetId: 'u2', secondTargetId: 'u3' },
      makeCtx(),
    );
    expect(state.links).toHaveLength(1);
    applyGameAction(state, 'u1', { action: 'use', cardId: 'r-add', targetId: 'u2' }, makeCtx());
    expect(state.members.u2.weeks[week].entertainmentSeconds).toBe(1800);
    expect(state.members.u3.weeks[week].entertainmentSeconds).toBe(1800);
    expect(state.links).toHaveLength(0);

    // 2. 反弹：u1 对 u2 用红桃 K，u2 持 sr-reflect 自动反弹扣 u1 1800s
    state.members.u1.inventory['sr-redking'] = 1;
    state.members.u2.inventory['sr-reflect'] = 1;
    const refRes = applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'sr-redking', targetId: 'u2' },
      makeCtx(),
    );
    expect(refRes.defenses?.[0]?.outcome).toBe('reflected');
    expect(state.members.u1.weeks[week].entertainmentSeconds).toBe(-1800);
    expect(state.members.u2.weeks[week].entertainmentSeconds).toBe(1800);

    // 3. 名刀司命挡顺手牵羊（R 级）
    state.members.u1.inventory['r-steal'] = 1;
    state.members.u2.inventory['r-blade'] = 1;
    const bladeRes = applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'r-steal', targetId: 'u2' },
      makeCtx(),
    );
    expect(bladeRes.defenses?.[0]?.defenseCardId).toBe('r-blade');
    expect(state.members.u2.weeks[week].entertainmentSeconds).toBe(1800);

    // 4. 无懈可击 24h 免疫跨周延续
    const sundayNight = Date.parse('2026-11-29T22:00:00+08:00');
    const mondayMorning = Date.parse('2026-11-30T09:00:00+08:00');
    state.members.u2.inventory['ssr-invincible'] = 1;
    applyGameAction(
      state,
      'u2',
      { action: 'use', cardId: 'ssr-invincible' },
      makeCtx({ now: sundayNight }),
    );
    advanceGameState(state, makeCtx({ week: '2026-11-30', now: mondayMorning }));
    expect(state.members.u2.weeks['2026-11-30'].immuneUntil).toBe(sundayNight + 24 * 3_600_000);
  });

  it('周一凌晨未签退时保留上周加速，跨午夜签退后结算到原周', () => {
    const state = createGameState();
    const week = '2026-11-23';
    const playerWeek = getPlayerWeek(state, 'u1', week);
    playerWeek.accelerationAt = Date.parse('2026-11-29T22:00:00+08:00');
    const first = makeCtx({ week: '2026-11-30', now: Date.parse('2026-11-30T00:05:00+08:00') });
    advanceGameState(state, first);
    expect(playerWeek.accelerationAt).toBeDefined();

    const checkOutAt = Date.parse('2026-11-30T01:00:00+08:00');
    advanceGameState(state, {
      ...first, now: checkOutAt,
      sessions: [{ id: 'overnight', userId: 'u1', weekKey: week, durationSeconds: 9_000, checkOutAt }],
    });
    expect(playerWeek.accelerationAt).toBeUndefined();
    expect(playerWeek.entertainmentSeconds).toBe(1_350);
  });

  it('加速卡下次有效签退自动结算 +15%（上限 30min），并覆盖控制卡与群体卡', () => {
    const state = createGameState();
    const week = '2026-11-23';
    for (const id of ['u1', 'u2', 'u3', 'u4']) getPlayerWeek(state, id, week);

    const t0 = Date.parse('2026-11-26T10:00:00+08:00');
    state.members.u1.inventory['n-acceleration'] = 1;
    applyGameAction(state, 'u1', { action: 'use', cardId: 'n-acceleration' }, makeCtx({ now: t0 }));
    expect(state.members.u1.weeks[week].accelerationAt).toBe(t0);

    // 签退一条 4 小时（14400s）有效打卡 -> 15% = 2160s，封顶 1800s
    advanceGameState(
      state,
      makeCtx({
        now: t0 + 15_000_000,
        sessions: [
          {
            id: 's1',
            userId: 'u1',
            weekKey: week,
            checkOutAt: t0 + 14_400_000,
            durationSeconds: 14_400,
          },
        ],
      }),
    );
    expect(state.members.u1.weeks[week].accelerationAt).toBeUndefined();
    expect(state.members.u1.weeks[week].entertainmentSeconds).toBe(1800);

    // 乐不思蜀（N 级）禁止目标 30 分钟主动用卡；兵粮寸断禁止目标 3h 抽卡与收赠卡
    state.members.u1.inventory['r-skip'] = 1;
    state.members.u1.inventory['sr-famine'] = 1;
    state.members.u2.inventory['r-add'] = 1;
    applyGameAction(state, 'u1', { action: 'use', cardId: 'r-skip', targetId: 'u2' }, makeCtx({ now: t0 }));
    expect(state.members.u2.weeks[week].lockedUntil).toBe(t0 + 30 * 60_000);
    expect(() =>
      applyGameAction(state, 'u2', { action: 'use', cardId: 'r-add', targetId: 'u2' }, makeCtx({ now: t0 + 1000 })),
    ).toThrow('乐不思蜀期间不能主动使用卡牌');

    applyGameAction(state, 'u1', { action: 'use', cardId: 'sr-famine', targetId: 'u3' }, makeCtx({ now: t0 }));
    expect(() =>
      applyGameAction(state, 'u3', { action: 'draw', count: 1 }, makeCtx({ now: t0 + 1000 })),
    ).toThrow('兵粮寸断期间不能获得新卡');

    // 五谷丰登（同年级全员 +2 抽）+ 慈善家（应考跨年级分摊 10%）
    state.members.u1.inventory['ssr-harvest'] = 1;
    state.members.u1.inventory['r-charity'] = 1;
    applyGameAction(state, 'u1', { action: 'use', cardId: 'ssr-harvest' }, makeCtx({ now: t0 }));
    expect(state.members.u1.weeks[week].bonusDraws).toBe(2);
    expect(state.members.u2.weeks[week].bonusDraws).toBe(2);
    expect(state.members.u4.weeks[week].bonusDraws).toBe(0); // 2024 级不同年级

    applyGameAction(state, 'u1', { action: 'use', cardId: 'r-charity' }, makeCtx({ now: t0 }));
    // u4 属于 2024 应考届，应该收到慈善家分摊
    expect(state.members.u4.weeks[week].entertainmentSeconds).toBeGreaterThan(0);
  });
});

describe('周考核自动观测与跨周结算引擎（60 秒定时任务核心逻辑）', () => {
  it('严格校验起算周必须为北京时间周一', () => {
    expect(validateAssessmentStartWeek('')).toEqual({ startWeek: null, enabledAt: null });
    expect(validateAssessmentStartWeek('2026-10-26').startWeek).toBe('2026-10-26');
    expect(() => validateAssessmentStartWeek('2026-10-27')).toThrow('周一');
  });

  it('完整覆盖开周观测、新成员/停用/非应考届豁免、5 小时延迟结算与防断档误判', () => {
    const weekKey = '2026-11-16';
    const { startsAt, endsAt } = parseMondayWeekBounds(weekKey);
    const enabledAt = parseMondayWeekBounds('2026-10-26').startsAt;
    const oldJoin = startsAt - 10 * 86_400_000;

    const members = [
      { userId: 'pass', enrollYear: 2025, goalSeconds: 28 * 3600, createdAt: oldJoin, joinedAt: oldJoin, status: 'active' as const },
      { userId: 'fail', enrollYear: 2025, goalSeconds: 28 * 3600, createdAt: oldJoin, joinedAt: oldJoin, status: 'active' as const },
      { userId: 'newbie', enrollYear: 2025, goalSeconds: 28 * 3600, createdAt: startsAt + 3600_000, joinedAt: startsAt + 3600_000, status: 'active' as const },
      { userId: 'senior', enrollYear: 2022, goalSeconds: 38 * 3600, createdAt: oldJoin, joinedAt: oldJoin, status: 'active' as const },
      { userId: 'disabled', enrollYear: 2024, goalSeconds: 38 * 3600, createdAt: oldJoin, joinedAt: oldJoin, status: 'disabled' as const },
    ];

    let state = createAssessmentWeek(weekKey, startsAt + 60_000, members, enabledAt, [2025, 2024, 2023]);
    expect(state.coverageTrusted).toBe(true);

    // 模拟周内持续观测至周结束（步长 4 分钟 <= 5 分钟间隔）
    for (let ts = startsAt + 4 * 60_000; ts <= endsAt; ts += 4 * 60_000) {
      state = observeAssessmentWeek(state, ts, members, [2025, 2024, 2023]);
    }
    state = observeAssessmentWeek(state, endsAt, members, [2025, 2024, 2023]);
    expect(state.coverageTrusted).toBe(true);

    // 未满 5 小时保持 pending
    const early = finalizeAssessmentWeek(state, endsAt + 3_600_000, {});
    expect(early.outcomes.pass.status).toBe('pending');
    expect(early.outcomes.pass.reason).toBe('settlement_window');

    // 满 5 小时后结算
    const settled = finalizeAssessmentWeek(state, endsAt + ASSESSMENT_SETTLEMENT_DELAY_MS, {
      pass: { rawSeconds: 29 * 3600, manualSeconds: 0, entertainmentSeconds: 0 },
      fail: { rawSeconds: 10 * 3600, manualSeconds: 0, entertainmentSeconds: 1800 },
    });
    expect(settled.outcomes.pass.status).toBe('complete');
    expect(settled.outcomes.fail.status).toBe('failed');
    expect(settled.outcomes.fail.comprehensiveSeconds).toBe(10 * 3600 + 1800);
    expect(settled.outcomes.newbie.status).toBe('exempt');
    expect(settled.outcomes.senior.status).toBe('exempt');
    expect(settled.outcomes.disabled.status).toBe('exempt');
  });
});
