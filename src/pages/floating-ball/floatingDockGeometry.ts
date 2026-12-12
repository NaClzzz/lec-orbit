import type { FloatingBallDockEdge } from '@shared/ipc';

export interface FloatingVisualState {
  dockEdge: FloatingBallDockEdge | null;
  mode: 'idle' | 'alert' | 'expanded';
  hovered: boolean;
  tucked: boolean;
}

/** 以固定画布中心为原点：球外缘留 11px，耳标外缘贴齐工作区。 */
export function getFloatingVisualOffset({ dockEdge, mode, hovered, tucked }: FloatingVisualState) {
  if (!dockEdge || mode === 'expanded') return { x: 0, y: 0 };
  const distance = mode === 'alert' || hovered ? 68 : tucked ? 125 : 92;
  if (dockEdge === 'top') return { x: 0, y: -distance };
  return { x: dockEdge === 'left' ? -distance : distance, y: 0 };
}

export function isPointerInsideFloatingHitArea(params: FloatingVisualState & {
  clientX: number;
  clientY: number;
  canvasWidth: number;
  canvasHeight: number;
}): boolean {
  const { clientX, clientY, canvasWidth, canvasHeight, dockEdge, mode, hovered, tucked } = params;
  const cx = canvasWidth / 2;
  const cy = canvasHeight / 2;
  // 将三条边统一为距屏边的法向距离和沿边偏差。
  const normal = dockEdge === 'top' ? clientY : dockEdge === 'left' ? clientX : canvasWidth - clientX;
  const tangent = dockEdge === 'top' ? Math.abs(clientX - cx) : Math.abs(clientY - cy);
  if (dockEdge && mode === 'idle' && tucked) {
    return normal >= 0 && normal <= 22 && tangent <= 38;
  }

  const offset = getFloatingVisualOffset(params);
  const radius = mode === 'expanded' ? 122 : mode === 'alert' || hovered ? 56 : 32;
  if (Math.hypot(clientX - cx - offset.x, clientY - cy - offset.y) <= radius) return true;
  // 探出后填补球与屏边的空隙，避免指针在边缘反复触发缩进。
  if (!dockEdge || mode === 'expanded' || !(hovered || mode === 'alert')) return false;
  const depth = dockEdge === 'top' ? cy + offset.y : cx - Math.abs(offset.x);
  return normal >= 0 && normal <= depth && tangent <= radius;
}
