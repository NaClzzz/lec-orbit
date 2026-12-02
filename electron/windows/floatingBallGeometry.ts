/**
 * 打卡悬浮球窗口几何与拖拽计算（纯函数模块）：
 * - 统一以常量目标尺寸作为 `BrowserWindow.setBounds` 宽高，彻底避免 Windows 非 100% DPI 缩放下
 *   读取 `getBounds()` 向上取整后回传导致的逐帧尺寸膨胀（胶囊漂移与甩出屏幕）。
 * - 基于主进程 DIP 坐标系（`screen.getCursorScreenPoint()` 与 `win.getBounds()` 同源）计算拖拽位移，
 *   避免渲染进程 `window.screenX / e.screenX` 在多屏异 DPI 下产生偏移。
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
