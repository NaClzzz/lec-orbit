import type { MiniAppDailyTrendPoint } from '@/services/orbitServerApi';

const dayMs = 86_400_000;
export const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
export const heatLabels = ['0', '1', '2', '3', '4', '5+'];

/** 用固定局数阈值比较不同周，避免峰值变化后同一种色阶代表不同区间。 */
export function heatLevel(plays: number): number {
  return Math.min(plays, heatLabels.length - 1);
}

/** 服务端按上海自然日汇总。显式补全时间窗，缺报保留为空，已上报的零值保留为零。 */
export function engagementDays(points: readonly MiniAppDailyTrendPoint[], now = new Date()) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(now);
  const end = Date.parse(today + 'T00:00:00Z');
  const byDay = new Map(points.map((point) => [point.day, point]));
  const heat = Array.from({ length: 35 }, (_, index) => {
    const date = new Date(end - (34 - index) * dayMs);
    const day = date.toISOString().slice(0, 10);
    const weekdayIndex = (date.getUTCDay() + 6) % 7;
    const monday = new Date(date.getTime() - weekdayIndex * dayMs);
    const point = byDay.get(day);
    return {
      day, week: monday.toISOString().slice(5, 10), weekday: weekdays[weekdayIndex]!,
      plays: point?.plays ?? null, uniquePlayers: point?.uniquePlayers ?? null,
      level: point ? heatLevel(point.plays) : null,
    };
  });
  return { heat, trend: heat.slice(-14), weeks: [...new Set(heat.map((row) => row.week))] };
}
