/**
 * 打卡悬浮窗拖拽状态机（渲染层）：
 * - 统一以事件自身的 DIP 屏幕坐标（screenX / screenY）驱动主进程 startDrag / dragMove / endDrag，
 *   兼顾鼠标、触屏、触控笔，并消除异步 IPC 延迟导致的起止落点偏差；
 * - 严格忽略非主指针（!isPrimary）与进行中的次级触点，避免多指触摸误中断主拖拽；
 * - 对 pointercancel / lostpointercapture / 鼠标松键回移 / 窗口失焦 / 组件卸载做完整收口，
 *   取消待执行 rAF 并就地裁剪保存，绝不执行过期移动或跳往松手后的悬停位置。
 */

export interface FloatingScreenPoint {
  x: number;
  y: number;
}

export interface FloatingPointerTarget {
  setPointerCapture?: (pointerId: number) => void;
  hasPointerCapture?: (pointerId: number) => boolean;
  releasePointerCapture?: (pointerId: number) => void;
}

export interface FloatingPointerEventLike {
  pointerId: number;
  pointerType: string;
  isPrimary: boolean;
  button: number;
  buttons: number;
  screenX: number;
  screenY: number;
  currentTarget: FloatingPointerTarget | null;
}

export interface FloatingDragControllerDeps {
  thresholdPx: number;
  startDrag: (point: FloatingScreenPoint) => void;
  dragMove: (point: FloatingScreenPoint) => void;
  endDrag: (commit: boolean, point?: FloatingScreenPoint) => void;
  snapToEdge: () => void;
  onDragEnd: () => void;
  onToggleExpand: () => void;
  requestFrame?: (cb: () => void) => number;
  cancelFrame?: (id: number) => void;
  subscribeWindowInterrupts?: (handlers: {
    onRelease: (pointerId: number) => void;
    onBlur: () => void;
  }) => () => void;
}

export interface FloatingDragController {
  onPointerDown: (e: FloatingPointerEventLike) => void;
  onPointerMove: (e: FloatingPointerEventLike) => void;
  onPointerUp: (e: FloatingPointerEventLike, toggleOnClick: boolean) => void;
  onPointerInterrupted: (e: FloatingPointerEventLike) => void;
  dispose: () => void;
}

export function createFloatingDragController(
  deps: FloatingDragControllerDeps,
): FloatingDragController {
  const requestFrame =
    deps.requestFrame ?? ((cb: () => void) => window.requestAnimationFrame(cb));
  const cancelFrame =
    deps.cancelFrame ?? ((id: number) => window.cancelAnimationFrame(id));
  const subscribeWindowInterrupts =
    deps.subscribeWindowInterrupts ??
    ((handlers) => {
      // 冒泡阶段兜底监听：React onPointerUp 先于 window 冒泡执行，此处仅兜底窗口外松手或失焦中断
      const onRelease = (ev: PointerEvent) => handlers.onRelease(ev.pointerId);
      const onBlur = () => handlers.onBlur();
      window.addEventListener('pointerup', onRelease);
      window.addEventListener('pointercancel', onRelease);
      window.addEventListener('blur', onBlur);
      return () => {
        window.removeEventListener('pointerup', onRelease);
        window.removeEventListener('pointercancel', onRelease);
        window.removeEventListener('blur', onBlur);
      };
    });

  let activeDrag: {
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
    target: FloatingPointerTarget | null;
  } | null = null;
  let rafId: number | null = null;
  let pendingPoint: FloatingScreenPoint | null = null;
  let cleanupInterrupts: (() => void) | null = null;

  const clearScheduledFrame = () => {
    pendingPoint = null;
    if (rafId !== null) {
      cancelFrame(rafId);
      rafId = null;
    }
  };

  const finish = (options: {
    pointerId?: number;
    toggleOnClick: boolean;
    allowToggle: boolean;
    releasePoint?: FloatingScreenPoint;
  }) => {
    const drag = activeDrag;
    if (!drag) return;
    if (options.pointerId !== undefined && drag.pointerId !== options.pointerId) return;

    const crossedOnRelease =
      !drag.moved &&
      options.releasePoint !== undefined &&
      Math.hypot(
        options.releasePoint.x - drag.startX,
        options.releasePoint.y - drag.startY,
      ) >= deps.thresholdPx;
    const wasDrag = drag.moved || crossedOnRelease;
    const capturedPointerId = drag.pointerId;
    const target = drag.target;
    activeDrag = null;
    cleanupInterrupts?.();
    cleanupInterrupts = null;
    clearScheduledFrame();

    if (target) {
      try {
        if (target.hasPointerCapture?.(capturedPointerId)) {
          target.releasePointerCapture?.(capturedPointerId);
        }
      } catch {
        // 忽略已释放的指针捕获
      }
    }

    if (wasDrag) {
      deps.onDragEnd();
      if (options.releasePoint) {
        deps.endDrag(true, options.releasePoint);
      } else {
        // 异常中断时仅清偏移并就地裁剪保存，绝不跳往松手后的悬停位置
        deps.endDrag(false);
        deps.snapToEdge();
      }
      return;
    }

    deps.endDrag(false);
    if (options.allowToggle && options.toggleOnClick) {
      deps.onToggleExpand();
    }
  };

  const onPointerDown = (e: FloatingPointerEventLike) => {
    // 仅响应主指针（多指触控时忽略次级触点，不中断正在进行的拖拽）
    if (!e.isPrimary) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (activeDrag) return;

    const target = e.currentTarget;
    const downPoint: FloatingScreenPoint = { x: e.screenX, y: e.screenY };
    activeDrag = {
      pointerId: e.pointerId,
      startX: downPoint.x,
      startY: downPoint.y,
      moved: false,
      target,
    };
    try {
      target?.setPointerCapture?.(e.pointerId);
    } catch {
      // 忽略无法捕获指针的场景
    }
    cleanupInterrupts = subscribeWindowInterrupts({
      onRelease: (pointerId) =>
        finish({ pointerId, toggleOnClick: false, allowToggle: false }),
      onBlur: () =>
        finish({ toggleOnClick: false, allowToggle: false }),
    });
    deps.startDrag(downPoint);
  };

  const onPointerMove = (e: FloatingPointerEventLike) => {
    const drag = activeDrag;
    if (!drag || drag.pointerId !== e.pointerId) return;
    // 若鼠标左键已在窗口外松开但未触发 pointerup，立即中断收口避免残留拖拽态
    if (e.pointerType === 'mouse' && (e.buttons & 1) === 0) {
      finish({ pointerId: e.pointerId, toggleOnClick: false, allowToggle: false });
      return;
    }
    const dx = e.screenX - drag.startX;
    const dy = e.screenY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) >= deps.thresholdPx) {
      drag.moved = true;
    }
    if (drag.moved) {
      pendingPoint = { x: e.screenX, y: e.screenY };
      if (rafId === null) {
        rafId = requestFrame(() => {
          rafId = null;
          if (!activeDrag?.moved || !pendingPoint) return;
          const pt = pendingPoint;
          pendingPoint = null;
          deps.dragMove(pt);
        });
      }
    }
  };

  const onPointerUp = (e: FloatingPointerEventLike, toggleOnClick: boolean) => {
    finish({
      pointerId: e.pointerId,
      toggleOnClick,
      allowToggle: true,
      releasePoint: { x: e.screenX, y: e.screenY },
    });
  };

  const onPointerInterrupted = (e: FloatingPointerEventLike) => {
    finish({ pointerId: e.pointerId, toggleOnClick: false, allowToggle: false });
  };

  const dispose = () => {
    const hadActiveDrag = activeDrag !== null;
    activeDrag = null;
    cleanupInterrupts?.();
    cleanupInterrupts = null;
    clearScheduledFrame();
    if (hadActiveDrag) {
      deps.endDrag(false);
    }
  };

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerInterrupted,
    dispose,
  };
}
