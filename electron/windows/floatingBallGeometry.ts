/**
 * 打卡悬浮球窗口几何与拖拽计算（纯函数模块）：
 * - 统一以常量目标尺寸作为 `BrowserWindow.setBounds` 宽高，彻底避免 Windows 非 100% DPI 缩放下
 *   读取 `getBounds()` 向上取整后回传导致的逐帧尺寸膨胀（胶囊漂移与甩出屏幕）；
 * - 统一在 DIP 坐标系下计算拖拽位移与多显示器归属，避免 Windows 混 DPI 多屏下
 *   `screen.getDisplayMatching(rect)` 误匹配主屏导致的高度限制与回弹。
 */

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

/** 窗口比可视胶囊四周各预留 16px 透明阴影安全区，防止阴影被窗口边缘裁切。 */
export const FLOATING_BALL_COLLAPSED_SIZE: Readonly<FloatingSize> = { width: 172, height: 70 };
export const FLOATING_BALL_EXPANDED_SIZE: Readonly<FloatingSize> = { width: 304, height: 156 };

export function getFloatingBallTargetSize(expanded: boolean): FloatingSize {
  return expanded
    ? { ...FLOATING_BALL_EXPANDED_SIZE }
    : { ...FLOATING_BALL_COLLAPSED_SIZE };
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
  edgeBleed = 10,
): FloatingRect {
  const { width, height } = getFloatingBallTargetSize(expanded);
  const minX = workArea.x - edgeBleed;
  const maxX = workArea.x + workArea.width - width + edgeBleed;
  const minY = workArea.y - edgeBleed;
  const maxY = workArea.y + workArea.height - height + edgeBleed;
  return {
    x: Math.round(clampAxis(origin.x, minX, maxX)),
    y: Math.round(clampAxis(origin.y, minY, maxY)),
    width,
    height,
  };
}

/** 计算悬浮球展开/收起切换后的目标窗口矩形（按贴右/贴左自适应锚定并防越界）。 */
export function computeFloatingExpandedBounds(
  prevOrigin: FloatingPoint,
  nextExpanded: boolean,
  workArea: FloatingRect,
): FloatingRect {
  const prevSize = getFloatingBallTargetSize(!nextExpanded);
  const nextSize = getFloatingBallTargetSize(nextExpanded);
  const dockedRight =
    prevOrigin.x + prevSize.width / 2 > workArea.x + workArea.width / 2;
  const rawX = dockedRight
    ? prevOrigin.x + prevSize.width - nextSize.width
    : prevOrigin.x;
  const rawY = prevOrigin.y + Math.round((prevSize.height - nextSize.height) / 2);
  return clampFloatingBoundsToWorkArea({ x: rawX, y: rawY }, nextExpanded, workArea, 4);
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
export function resolveSavedFloatingBallPosition(
  saved: FloatingPoint | undefined,
  displays: readonly FloatingDisplayInfo[],
  primaryWorkArea: FloatingRect,
): FloatingPoint {
  const defaultOrigin: FloatingPoint = {
    x: primaryWorkArea.x + primaryWorkArea.width - FLOATING_BALL_COLLAPSED_SIZE.width - 4,
    y: primaryWorkArea.y + Math.round(primaryWorkArea.height * 0.14),
  };
  if (!saved || !Number.isFinite(saved.x) || !Number.isFinite(saved.y)) {
    return defaultOrigin;
  }

  const candidate: FloatingRect = {
    x: Math.round(saved.x),
    y: Math.round(saved.y),
    width: FLOATING_BALL_COLLAPSED_SIZE.width,
    height: FLOATING_BALL_COLLAPSED_SIZE.height,
  };
  const minVisibleArea = candidate.width * candidate.height * MIN_SAVED_VISIBLE_AREA_RATIO;
  const matched = findBestOverlappingDisplay(candidate, displays);
  if (!matched || matched.area < minVisibleArea) {
    return defaultOrigin;
  }

  const clamped = clampFloatingBoundsToWorkArea(
    { x: candidate.x, y: candidate.y },
    false,
    matched.display.workArea,
    2,
  );
  return { x: clamped.x, y: clamped.y };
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
