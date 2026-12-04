import { describe, expect, test } from 'bun:test';
import { remainingExtraDraws, weeklyFocusSeconds } from '../src/shared/punch';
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
  test('额外抽数合并赠礼和未用的额外付费额度，不包含基础额度或已消费的加成', () => {
    const game = { giftDraws: 2, weeklyPaidDrawsBaseLimit: 20, weeklyPaidDrawsLimit: 25 };
    expect(remainingExtraDraws({ ...game, weeklyPaidDrawsUsed: 3 })).toBe(7);
    expect(remainingExtraDraws({ ...game, weeklyPaidDrawsUsed: 23 })).toBe(4);
    expect(remainingExtraDraws({ ...game, weeklyPaidDrawsUsed: 25 })).toBe(2);
    expect(remainingExtraDraws({ giftDraws: 0 })).toBe(0);
  });
  test('考核组件只采用打卡、人工调时和实时会话，旧版综合值不能作为回退', () => {
    const stats = { recordedDurationSeconds: 3600, manualAdjustmentSeconds: -600, totalDurationSeconds: 8400 };
    expect(weeklyFocusSeconds(stats, 120)).toBe(3120);
    expect(weeklyFocusSeconds({ ...stats, totalDurationSeconds: 0 }, 120)).toBe(3120);
    expect(weeklyFocusSeconds({ totalDurationSeconds: 8400 }, 0)).toBeNull();
  });
  test('根据窗口宽度动态计算列数，且行高恒定协调不被高视口强行拉变形', () => {
    const compact = computeGridMetrics(680, 440);
    expect(compact.cols).toBe(4);
    expect(compact.cellHeight).toBeGreaterThanOrEqual(122);
    expect(compact.cellHeight).toBeLessThanOrEqual(148);

    const standard = computeGridMetrics(980, 600);
    expect(standard.cols).toBe(6);

    // 同一宽度下，即使把窗口高度拉到极高（1400px），单格行高依然保持恒定，不拉伸小组件
    const tallSameWidth = computeGridMetrics(980, 1400);
    expect(tallSameWidth.cols).toBe(standard.cols);
    expect(tallSameWidth.cellHeight).toBe(standard.cellHeight);

    const ultrawide = computeGridMetrics(1680, 920);
    expect(ultrawide.cols).toBeGreaterThanOrEqual(8);
  });

  test('所有官方预设布局在 6×4 标准视口下无重叠且一屏装下', () => {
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
      expect(resolved.usedRows).toBe(4);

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

  test('窗口缩放（变窄 4 列或变宽 8 列）时严格保持每个组件设定的尺寸不拉伸，仅流式重排并允许跨页', () => {
    const doc = createDefaultHomeLayoutDocument();
    const expectedSizes = new Map(doc.items.map((item) => [item.id, { w: item.w, h: item.h }]));

    // 变窄到 4 列：所有组件设定尺寸 100% 保持原样（因为所有默认组件 w <= 3 <= 4），允许自然超过 4 行
    const narrow = resolveViewportLayout(doc, 4, 4);
    expect(narrow.usedRows).toBeGreaterThan(4);
    expect(narrow.overflowed).toBe(true);
    for (let i = 0; i < narrow.items.length; i += 1) {
      const a = narrow.items[i]!;
      expect({ w: a.w, h: a.h }).toEqual(expectedSizes.get(a.id)!);
      expect(a.x + a.w).toBeLessThanOrEqual(4);
      for (let j = i + 1; j < narrow.items.length; j += 1) {
        expect(rectsOverlap(a, narrow.items[j]!)).toBe(false);
      }
    }

    // 变宽到 8 列：同样严格保持用户设定的 w × h，绝不擅自拉伸组件大小
    const wide = resolveViewportLayout(doc, 8, 4);
    for (let i = 0; i < wide.items.length; i += 1) {
      const a = wide.items[i]!;
      expect({ w: a.w, h: a.h }).toEqual(expectedSizes.get(a.id)!);
      expect(a.x + a.w).toBeLessThanOrEqual(8);
      for (let j = i + 1; j < wide.items.length; j += 1) {
        expect(rectsOverlap(a, wide.items[j]!)).toBe(false);
      }
    }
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

  test('编辑态支持拖到下方跨页新行、无阻挡放大组件与无限添加小组件', () => {
    // 1) 在 6 列满载 4 行的布局下，直接把打卡卡放大到 4×2：邻近组件自动顺滑向下避让，不再拒绝
    const resized = resizeHomeWidget(DEFAULT_HOME_LAYOUT, 'punch-timer', 4, 2, 6);
    expect(resized.ok).toBe(true);
    const punch = resized.items.find((i) => i.id === 'punch-timer')!;
    expect(punch.w).toBe(4);
    expect(punch.h).toBe(2);

    // 2) 直接把任意组件拖到第 5 行（超过首屏 4 行）
    const movedDown = moveHomeWidget(DEFAULT_HOME_LAYOUT, 'team-points', 0, 5, 6);
    expect(movedDown.ok).toBe(true);
    const pts = movedDown.items.find((i) => i.id === 'team-points')!;
    expect(pts.y).toBe(5);

    // 3) 即使 6×4 已铺满，点击添加「今日课表」也直接成功并自动排到下方新行
    const added = addHomeWidget(DEFAULT_HOME_LAYOUT, 'today-courses', 6);
    expect(added.ok).toBe(true);
    const courseWidget = added.items.find((i) => i.id === 'today-courses')!;
    expect(courseWidget.w).toBe(3);
    expect(courseWidget.h).toBe(2);
    expect(courseWidget.y).toBeGreaterThanOrEqual(4);
  });

  test('大屏布局缩到小窗无损重排，拉回大屏后原样恢复', () => {
    const wideAdd = addHomeWidget(DEFAULT_HOME_LAYOUT, 'today-courses', 8);
    expect(wideAdd.ok).toBe(true);

    const wideDoc: HomeLayoutDocument = {
      version: 2,
      baseCols: 8,
      baseRows: 4,
      items: wideAdd.items,
    };
    const snapshotBefore: HomeWidgetPlacement[] = wideDoc.items.map((i) => ({ ...i }));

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

    // 拉回 8 列原尺寸：100% 恢复原坐标
    const restored = resolveViewportLayout(wideDoc, 8, 4);
    expect(restored.items).toEqual(
      [...snapshotBefore].sort((a, b) => a.y - b.y || a.x - b.x),
    );
  });

  test('损坏或恶意 localStorage 中包含千万级 x/y 坐标时瞬时安全钳位不卡死', () => {
    const start = performance.now();
    const repaired = sanitizeHomeLayout([
      { id: 'today-courses', x: 10_000_000, y: 9_999_999, w: 3, h: 2 },
    ]);
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(100);
    expect(repaired.some((i) => i.id === 'punch-timer')).toBe(true);
    expect(repaired.some((i) => i.id === 'duty-roster')).toBe(true);
    for (const item of repaired) {
      expect(item.x).toBeLessThanOrEqual(10);
      expect(item.y).toBeLessThanOrEqual(40);
    }
  });
});
