import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_HOME_LAYOUT,
  HOME_LAYOUT_PRESETS,
  addHomeWidget,
  computeGridMetrics,
  createDefaultHomeLayoutDocument,
  moveHomeWidget,
  rectsOverlap,
  removeHomeWidget,
  resizeHomeWidget,
  resolveViewportLayout,
  sanitizeHomeLayout,
  type HomeLayoutDocument,
  type HomeWidgetPlacement,
} from '../src/shared/homeWidgets';

describe('首页自由小组件看板引擎 (homeWidgets)', () => {
  test('根据窗口宽高动态计算网格行列数', () => {
    const compact = computeGridMetrics(680, 440);
    expect(compact.cols).toBe(4);
    expect(compact.rows).toBe(3);

    const standard = computeGridMetrics(980, 600);
    expect(standard.cols).toBe(6);
    expect(standard.rows).toBe(4);

    const ultrawide = computeGridMetrics(1680, 920);
    expect(ultrawide.cols).toBeGreaterThanOrEqual(8);
    expect(ultrawide.rows).toBe(6);
  });

  test('所有官方预设布局在 6×4 标准视口下无重叠且零离屏', () => {
    for (const preset of HOME_LAYOUT_PRESETS) {
      const resolved = resolveViewportLayout(
        {
          version: 2,
          baseCols: preset.baseCols,
          baseRows: preset.baseRows,
          items: preset.items,
        },
        6,
        4,
      );
      expect(resolved.overflowed).toBe(false);
      expect(resolved.effectiveRows).toBe(4);

      for (let i = 0; i < resolved.items.length; i += 1) {
        const a = resolved.items[i]!;
        expect(a.x).toBeGreaterThanOrEqual(0);
        expect(a.y).toBeGreaterThanOrEqual(0);
        expect(a.x + a.w).toBeLessThanOrEqual(6);
        expect(a.y + a.h).toBeLessThanOrEqual(4);
        for (let j = i + 1; j < resolved.items.length; j += 1) {
          expect(rectsOverlap(a, resolved.items[j]!)).toBe(false);
        }
      }
    }
  });

  test('窗口拉窄为 4×6 时执行紧致重排与行尾自动补齐，彻底消灭锯齿空洞', () => {
    const doc = createDefaultHomeLayoutDocument();
    const narrow = resolveViewportLayout(doc, 4, 6);
    expect(narrow.overflowed).toBe(false);
    expect(narrow.usedRows).toBeLessThanOrEqual(5);

    // 验证所有组件严格不重叠、不越界，且总占用格数铺满画布（无锯齿孤儿空洞）
    let occupiedCells = 0;
    for (let i = 0; i < narrow.items.length; i += 1) {
      const a = narrow.items[i]!;
      expect(a.x + a.w).toBeLessThanOrEqual(4);
      occupiedCells += a.w * a.h;
      for (let j = i + 1; j < narrow.items.length; j += 1) {
        expect(rectsOverlap(a, narrow.items[j]!)).toBe(false);
      }
    }
    expect(occupiedCells).toBe(4 * narrow.usedRows);
  });

  test('窗口拉宽为 8×4 时按比例自适应放大铺满全屏，不会全挤在左上角', () => {
    const doc = createDefaultHomeLayoutDocument();
    const wide = resolveViewportLayout(doc, 8, 4);
    expect(wide.overflowed).toBe(false);

    const maxRight = Math.max(...wide.items.map((item) => item.x + item.w));
    expect(maxRight).toBe(8);
    const totalArea = wide.items.reduce((sum, item) => sum + item.w * item.h, 0);
    expect(totalArea).toBe(8 * wide.usedRows);
  });

  test('必选组件（专注打卡、本周值日生）不可删除且清洗时自动补回', () => {
    const delPunch = removeHomeWidget(DEFAULT_HOME_LAYOUT, 'punch-timer');
    expect(delPunch.ok).toBe(false);
    expect(delPunch.items.some((item) => item.id === 'punch-timer')).toBe(true);

    const delDuty = removeHomeWidget(DEFAULT_HOME_LAYOUT, 'duty-roster');
    expect(delDuty.ok).toBe(false);
    expect(delDuty.items.some((item) => item.id === 'duty-roster')).toBe(true);

    const delOptional = removeHomeWidget(DEFAULT_HOME_LAYOUT, 'team-points');
    expect(delOptional.ok).toBe(true);
    expect(delOptional.items.some((item) => item.id === 'team-points')).toBe(false);

    const repaired = sanitizeHomeLayout([{ id: 'today-courses', x: 0, y: 0, w: 3, h: 2 }]);
    expect(repaired.some((item) => item.id === 'punch-timer')).toBe(true);
    expect(repaired.some((item) => item.id === 'duty-roster')).toBe(true);
  });

  test('拖拽换位支持智能互换且不重叠', () => {
    const moved = moveHomeWidget(DEFAULT_HOME_LAYOUT, 'studio-presence', 3, 2, 6, 4);
    expect(moved.ok).toBe(true);
    const presence = moved.items.find((i) => i.id === 'studio-presence')!;
    const agenda = moved.items.find((i) => i.id === 'today-agenda')!;
    expect(presence.x).toBe(3);
    expect(presence.y).toBe(2);
    expect(agenda.x).toBe(0);
    expect(agenda.y).toBe(2);
  });

  test('调整大小会遵守组件边界并在空位不足时拒绝撑爆视口', () => {
    const blocked = resizeHomeWidget(DEFAULT_HOME_LAYOUT, 'punch-timer', 4, 2, 6, 4);
    expect(blocked.ok).toBe(false);

    const expanded = resizeHomeWidget(DEFAULT_HOME_LAYOUT, 'punch-timer', 4, 2, 8, 4);
    expect(expanded.ok).toBe(true);
    const punch = expanded.items.find((i) => i.id === 'punch-timer')!;
    expect(punch.w).toBe(4);
    expect(punch.h).toBe(2);
  });

  test('大屏布局缩到小窗无损重排，拉回大屏后原样恢复', () => {
    const wideAdd = addHomeWidget(DEFAULT_HOME_LAYOUT, 'today-courses', 8, 4);
    expect(wideAdd.ok).toBe(true);

    const wideDoc: HomeLayoutDocument = {
      version: 2,
      baseCols: 8,
      baseRows: 4,
      items: wideAdd.items,
    };
    const snapshotBefore: HomeWidgetPlacement[] = wideDoc.items.map((i) => ({ ...i }));

    // 缩到 4×3 紧凑窗口：不重叠、不丢失组件、原数据不被修改
    const compactResolved = resolveViewportLayout(wideDoc, 4, 3);
    expect(compactResolved.items.length).toBe(wideDoc.items.length);
    for (let i = 0; i < compactResolved.items.length; i += 1) {
      const a = compactResolved.items[i]!;
      expect(a.x + a.w).toBeLessThanOrEqual(4);
      for (let j = i + 1; j < compactResolved.items.length; j += 1) {
        expect(rectsOverlap(a, compactResolved.items[j]!)).toBe(false);
      }
    }
    expect(wideDoc.items).toEqual(snapshotBefore);

    // 拉回 8×4 原尺寸：100% 恢复原坐标
    const restored = resolveViewportLayout(wideDoc, 8, 4);
    expect(restored.items).toEqual(
      [...snapshotBefore].sort((a, b) => a.y - b.y || a.x - b.x),
    );
  });
});
