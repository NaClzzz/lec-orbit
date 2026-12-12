/**
 * 打卡悬浮球窗口几何与拖拽计算（纯函数模块）：
 * - 统一以常量目标尺寸作为 `BrowserWindow.setBounds` 宽高，彻底避免 Windows 非 100% DPI 缩放下
 *   读取 `getBounds()` 向上取整后回传导致的逐帧尺寸膨胀（胶囊漂移与甩出屏幕）；
 * - 统一在 DIP 坐标系下计算拖拽位移与多显示器归属，避免 Windows 混 DPI 多屏下
 *   `screen.getDisplayMatching(rect)` 误匹配主屏导致的高度限制与回弹。
 */

import type { FloatingBallDockEdge } from '../../src/shared/ipc';

export interface FloatingPoint {
  x: number;
  y: number;
}

export interface FloatingSize {
  width: number;
  height: number;
}

export interface FloatingRect extends FloatingPoint, FloatingSize {}

export interface FloatingDisplayInfo {
  bounds: FloatingRect;
  workArea: FloatingRect;
}

export interface FloatingDragOffset {
  offsetX: number;
  offsetY: number;
}

/**
 * 固定透明画布尺寸（DIP）：
 * - 常态（58px）、Hover/提醒（106px）与展开大圆（236px）全程共用同一 264×264 窗口画布，
 *   彻底避免 Windows 透明窗口调用 setBounds 改变宽高时 DirectComposition 重建 swapchain 导致的频闪；
 * - 透明外圈通过 setIgnoreMouseEvents 动态点击穿透，常态时允许透明边距适度越过屏幕边缘以支持贴边摆放。
 */
export const FLOATING_BALL_CANVAS_SIZE: Readonly<FloatingSize> = { width: 264, height: 264 };
/** 常态/紧凑态窗口画布尺寸（与展开态等大，消除切态重绘闪烁）。 */
export const FLOATING_BALL_COMPACT_SIZE: Readonly<FloatingSize> = FLOATING_BALL_CANVAS_SIZE;
/** 兼容别名：指向统一画布尺寸。 */
export const FLOATING_BALL_COLLAPSED_SIZE: Readonly<FloatingSize> = FLOATING_BALL_CANVAS_SIZE;
/** 展开大圆窗口画布尺寸（DIP）：容纳 236px 双环大圆及四周安全边距。 */
export const FLOATING_BALL_EXPANDED_SIZE: Readonly<FloatingSize> = FLOATING_BALL_CANVAS_SIZE;

/** 常态 58px 球四周各有 103px 透明边距，自由摆放时允许最多 86px 透明区越界。 */
export const FLOATING_BALL_COMPACT_EDGE_BLEED = 86;
export const FLOATING_BALL_DOCK_THRESHOLD_PX = 24;
/** 展开 236px 大圆四周仅留 14px 透明边距，裁剪时限制在工作区内以防大圆被裁切。 */
export const FLOATING_BALL_EXPANDED_EDGE_BLEED = 4;
/** 贴边展开/收起窗口缓动平移时长（ms），与渲染层 `.ball` 的 320ms 过渡同步。 */
export const FLOATING_BALL_EXPAND_ANIMATION_MS = 320;
/** 窗口缓动平移采样步进（ms），兼顾 60Hz/120Hz 屏幕并在整数坐标未变化时跳过冗余 setBounds。 */
export const FLOATING_BALL_ANIMATION_TICK_MS = 8;

/** 返回浮窗窗口画布的目标常量尺寸（全程固定 264×264，零 resize 频闪）。 */
export function getFloatingBallTargetSize(_expanded: boolean): FloatingSize {
  return { ...FLOATING_BALL_CANVAS_SIZE };
}

export function computeFloatingDragOffset(
  cursor: FloatingPoint,
  winOrigin: FloatingPoint,
): FloatingDragOffset {
  return {
    offsetX: cursor.x - winOrigin.x,
    offsetY: cursor.y - winOrigin.y,
  };
}

export function computeFloatingDragBounds(
  cursor: FloatingPoint,
  offset: FloatingDragOffset,
  expanded: boolean,
): FloatingRect {
  const { width, height } = getFloatingBallTargetSize(expanded);
  return {
    x: Math.round(cursor.x - offset.offsetX),
    y: Math.round(cursor.y - offset.offsetY),
    width,
    height,
  };
}

function clampAxis(value: number, min: number, max: number): number {
  if (max < min) return Math.round((min + max) / 2);
  return Math.max(min, Math.min(value, max));
}

/** 结束拖拽后按目标常量尺寸裁剪到显示器可见工作区内，防止越界或异常消失。 */
export function clampFloatingBoundsToWorkArea(
  origin: FloatingPoint,
  expanded: boolean,
  workArea: FloatingRect,
  edgeBleed?: number,
): FloatingRect {
  const { width, height } = getFloatingBallTargetSize(expanded);
  const bleed =
    edgeBleed ?? (expanded ? FLOATING_BALL_EXPANDED_EDGE_BLEED : FLOATING_BALL_COMPACT_EDGE_BLEED);
  const minX = workArea.x - bleed;
  const maxX = workArea.x + workArea.width - width + bleed;
  const minY = workArea.y - bleed;
  const maxY = workArea.y + workArea.height - height + bleed;
  return {
    x: Math.round(clampAxis(origin.x, minX, maxX)),
    y: Math.round(clampAxis(origin.y, minY, maxY)),
    width,
    height,
  };
}

/** 根据可视球外沿的有符号距离选最近边，排除底部任务栏。 */
export function detectFloatingDockEdge(
  origin: FloatingPoint,
  workArea: FloatingRect,
  thresholdPx = FLOATING_BALL_DOCK_THRESHOLD_PX,
  currentDockEdge: FloatingBallDockEdge | null = null,
): FloatingBallDockEdge | null {
  // 仅原贴边方向按 106px 探出球计算，避免沿边拖动时将 11px 间隙误算为 35px。
  const { width } = FLOATING_BALL_CANVAS_SIZE;
  const marginFor = (edge: FloatingBallDockEdge) => (width - (edge === currentDockEdge ? 106 : 58)) / 2;
  const left = origin.x + marginFor('left') - workArea.x;
  const right = workArea.x + workArea.width - (origin.x + width - marginFor('right'));
  const top = origin.y + marginFor('top') - workArea.y;
  const nearest = Math.min(left, right, top);
  if (nearest > thresholdPx) return null;
  if (nearest === left) return 'left';
  return nearest === right ? 'right' : 'top';
}

/** 只允许沿边方向的透明区越界，法向严格对齐工作区，避免跨屏拼接缝。 */
export function computeFloatingDockedBounds(
  origin: FloatingPoint,
  dockEdge: FloatingBallDockEdge,
  workArea: FloatingRect,
): FloatingRect {
  const bounds = clampFloatingBoundsToWorkArea(origin, false, workArea);
  if (dockEdge === 'top') bounds.y = workArea.y;
  else bounds.x = dockEdge === 'left' ? workArea.x : workArea.x + workArea.width - bounds.width;
  return bounds;
}

/** 计算悬浮球展开/收起切换后的目标窗口矩形：保持固定 264×264 尺寸，仅在展开靠边越界时平滑内移坐标。 */
export function computeFloatingExpandedBounds(
  prevOrigin: FloatingPoint,
  nextExpanded: boolean,
  workArea: FloatingRect,
): FloatingRect {
  if (!nextExpanded) {
    return clampFloatingBoundsToWorkArea(prevOrigin, false, workArea);
  }
  return clampFloatingBoundsToWorkArea(prevOrigin, true, workArea, FLOATING_BALL_EXPANDED_EDGE_BLEED);
}

function intersectionArea(a: FloatingRect, b: FloatingRect): number {
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return xOverlap * yOverlap;
}

function pointInRect(x: number, y: number, rect: FloatingRect): boolean {
  return (
    x >= rect.x &&
    x < rect.x + rect.width &&
    y >= rect.y &&
    y < rect.y + rect.height
  );
}

function squaredDistanceToRect(x: number, y: number, rect: FloatingRect): number {
  const nearestX = clampAxis(x, rect.x, rect.x + rect.width);
  const nearestY = clampAxis(y, rect.y, rect.y + rect.height);
  const dx = x - nearestX;
  const dy = y - nearestY;
  return dx * dx + dy * dy;
}

/** 与 windowState.ts 保持一致：启动恢复至少需有 25% 面积落在在线显示器内，避免副屏拼接缝溢出 10 DIP 误命主屏。 */
const MIN_SAVED_VISIBLE_AREA_RATIO = 0.25;

function findBestOverlappingDisplay(
  rect: FloatingRect,
  displays: readonly FloatingDisplayInfo[],
): { display: FloatingDisplayInfo; area: number } | null {
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  let best: FloatingDisplayInfo | null = null;
  let bestArea = 0;
  let bestContainsCenter = false;

  for (const display of displays) {
    const area = intersectionArea(rect, display.bounds);
    if (area <= 0) continue;
    const containsCenter = pointInRect(centerX, centerY, display.bounds);
    if (
      area > bestArea ||
      (area === bestArea && containsCenter && !bestContainsCenter)
    ) {
      best = display;
      bestArea = area;
      bestContainsCenter = containsCenter;
    }
  }
  return best ? { display: best, area: bestArea } : null;
}

/**
 * 纯 DIP 坐标系解析目标窗口所属显示器的 workArea：
 * - 绕过 Windows 混 DPI 下 `screen.getDisplayMatching(rect)` 按主屏缩放换算或边缘无交集时
 *   回退主屏的问题，避免扩展屏高出主屏区域被错误裁剪或拉回主屏高度；
 * - 优先匹配与 `display.bounds` 相交面积最大的显示器（含任务栏区）；无相交时按窗口中心点
 *   就近匹配最近显示器，仅在显示器列表为空时回退主屏。
 */
export function resolveFloatingDisplayWorkArea(
  rect: FloatingRect,
  displays: readonly FloatingDisplayInfo[],
  primaryWorkArea: FloatingRect,
): FloatingRect {
  if (displays.length === 0) return primaryWorkArea;
  const overlapping = findBestOverlappingDisplay(rect, displays);
  if (overlapping) return overlapping.display.workArea;

  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  let nearest = displays[0]!;
  let minDistSq = squaredDistanceToRect(centerX, centerY, nearest.bounds);
  for (let i = 1; i < displays.length; i++) {
    const candidate = displays[i]!;
    const distSq = squaredDistanceToRect(centerX, centerY, candidate.bounds);
    if (distSq < minDistSq) {
      minDistSq = distSq;
      nearest = candidate;
    }
  }
  return nearest.workArea;
}

/**
 * 启动恢复持久化悬浮球坐标：
 * - 匹配当前在线显示器 `bounds` 中相交面积最大且占比不低于 25% 的一块（与主窗口恢复阈值一致），
 *   避免拼接缝边缘（最多溢出 10 DIP）在副屏断开后被主屏边缘误匹配；
 * - 若保存坐标与全部在线显示器的最大可见占比不足 25%（如外接屏已断开），安全回退主屏右上默认位置。
 */
export function resolveSavedFloatingBallState(
  saved: FloatingPoint | undefined,
  displays: readonly FloatingDisplayInfo[],
  primaryWorkArea: FloatingRect,
  savedDockEdge: FloatingBallDockEdge | null = null,
  autoHide = true,
): { position: FloatingPoint; dockEdge: FloatingBallDockEdge | null } {
  const defaultOrigin: FloatingPoint = {
    x: primaryWorkArea.x + primaryWorkArea.width - FLOATING_BALL_CANVAS_SIZE.width + 64,
    y: primaryWorkArea.y + Math.round(primaryWorkArea.height * 0.14) - 64,
  };
  if (!saved || !Number.isFinite(saved.x) || !Number.isFinite(saved.y)) {
    return { position: defaultOrigin, dockEdge: null };
  }

  const candidate: FloatingRect = {
    x: Math.round(saved.x),
    y: Math.round(saved.y),
    width: FLOATING_BALL_CANVAS_SIZE.width,
    height: FLOATING_BALL_CANVAS_SIZE.height,
  };
  // 以画布中心 106×106 可视核心区作为显示器可见占比判定基准，避免 86px 透明边距误判归属
  const coreSize = 106;
  const corePad = Math.round((FLOATING_BALL_CANVAS_SIZE.width - coreSize) / 2);
  const coreCandidate: FloatingRect = {
    x: candidate.x + corePad,
    y: candidate.y + corePad,
    width: coreSize,
    height: coreSize,
  };
  const minVisibleArea = coreCandidate.width * coreCandidate.height * MIN_SAVED_VISIBLE_AREA_RATIO;
  const matched = findBestOverlappingDisplay(coreCandidate, displays);
  if (!matched || matched.area < minVisibleArea) {
    return { position: defaultOrigin, dockEdge: null };
  }

  const dockEdge = autoHide ? savedDockEdge : null;
  const { x, y } = dockEdge
    ? computeFloatingDockedBounds(candidate, dockEdge, matched.display.workArea)
    : clampFloatingBoundsToWorkArea(candidate, false, matched.display.workArea);
  return { position: { x, y }, dockEdge };
}

export function resolveSavedFloatingBallPosition(
  saved: FloatingPoint | undefined,
  displays: readonly FloatingDisplayInfo[],
  primaryWorkArea: FloatingRect,
): FloatingPoint {
  return resolveSavedFloatingBallState(saved, displays, primaryWorkArea).position;
}

/**
 * 判断 Windows 跨 DPI 显示器 `setBounds` 后实际读回是否发生明显偏移（`WM_DPICHANGED` 换算漂移）。
 * 容忍单屏非 100% DPI 正常 1~2px 取整误差，避免无漂移场景产生冗余重设。
 */
export function hasFloatingBoundsDrift(actual: FloatingRect, target: FloatingRect): boolean {
  return (
    Math.abs(actual.x - target.x) > 2 ||
    Math.abs(actual.y - target.y) > 2 ||
    Math.abs(actual.width - target.width) > 3 ||
    Math.abs(actual.height - target.height) > 3
  );
}

const EASE_X1 = 0.22;
const EASE_Y1 = 1;
const EASE_X2 = 0.36;
const EASE_Y2 = 1;
const EASE_CX = 3 * EASE_X1;
const EASE_BX = 3 * (EASE_X2 - EASE_X1) - EASE_CX;
const EASE_AX = 1 - EASE_CX - EASE_BX;
const EASE_CY = 3 * EASE_Y1;
const EASE_BY = 3 * (EASE_Y2 - EASE_Y1) - EASE_CY;
const EASE_AY = 1 - EASE_CY - EASE_BY;

/** 求值与 CSS `cubic-bezier(0.22, 1, 0.36, 1)` 一致的缓动进度（输入与输出均在 [0, 1]）。 */
export function evaluateFloatingExpandEase(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  let lo = 0;
  let hi = 1;
  let u = t;
  for (let i = 0; i < 6; i++) {
    const x = ((EASE_AX * u + EASE_BX) * u + EASE_CX) * u;
    const err = x - t;
    if (Math.abs(err) < 1e-6) break;
    if (err > 0) {
      hi = u;
    } else {
      lo = u;
    }
    const dx = (3 * EASE_AX * u + 2 * EASE_BX) * u + EASE_CX;
    const candidate = dx > 1e-6 ? u - err / dx : (lo + hi) / 2;
    u = candidate > lo && candidate < hi ? candidate : (lo + hi) / 2;
  }
  return ((EASE_AY * u + EASE_BY) * u + EASE_CY) * u;
}

/** 按给定缓动进度在起点与目标矩形间线性插值，并始终锁定目标常量宽高。 */
export function interpolateFloatingBounds(
  from: FloatingPoint,
  to: FloatingRect,
  easedProgress: number,
): FloatingRect {
  const p = Math.max(0, Math.min(1, easedProgress));
  return {
    x: Math.round(from.x + (to.x - from.x) * p),
    y: Math.round(from.y + (to.y - from.y) * p),
    width: to.width,
    height: to.height,
  };
}
