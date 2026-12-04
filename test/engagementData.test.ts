import { describe, expect, test } from 'bun:test';
import { engagementDays, heatLabels, heatLevel, weekdays } from '../src/pages/hub/engagementData';

describe('工坊游玩统计', () => {
  // UTC 周日 16:00 已是上海周一；跨月和跨周都按服务端自然日计算。
  const now = new Date('2026-11-29T16:00:00Z');
  test('14 天趋势保留零、缺日和峰值，乱序和窗口外的数据不影响结果', () => {
    const { trend } = engagementDays([
      { day: '2026-11-30', plays: 0, uniquePlayers: 0 },
      { day: '2026-11-16', plays: 999, uniquePlayers: 100 },
      { day: '2026-11-17', plays: 73, uniquePlayers: 12 },
    ], now);
    expect(trend).toHaveLength(14);
    expect(trend[0]).toMatchObject({ day: '2026-11-17', plays: 73, uniquePlayers: 12 });
    expect(trend[1]).toMatchObject({ plays: null, uniquePlayers: null });
    expect(trend.at(-1)).toMatchObject({ day: '2026-11-30', plays: 0, uniquePlayers: 0 });
    expect(Math.max(...trend.map((point) => point.plays ?? 0))).toBe(73);
  });

  test('35 天覆盖真实日历周，保留首尾不满一周的位置和空值', () => {
    const { heat, weeks } = engagementDays([{ day: '2026-11-29', plays: 0, uniquePlayers: 0 }], now);
    expect(heat).toHaveLength(35);
    expect(weeks).toHaveLength(6);
    expect(new Set(heat.map(({ week, weekday }) => week + weekday)).size).toBe(35);
    expect(heat[0]).toMatchObject({ day: '2026-10-27', week: '10-26', weekday: weekdays[1], level: null });
    expect(heat.at(-2)).toMatchObject({ week: '11-23', weekday: '周日', level: 0 });
    expect(heat.at(-1)).toMatchObject({ week: '11-30', weekday: '周一', level: null });
    expect(engagementDays([], now).heat.every((day) => day.level === null)).toBe(true);
  });

  test('固定色阶涵盖零、边界及超出最高阈值的局数', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 900].map(heatLevel))
      .toEqual([0, 1, 2, 3, 4, 5, 5, 5]);
    expect(heatLabels[5]).toBe('5+');
  });
});
