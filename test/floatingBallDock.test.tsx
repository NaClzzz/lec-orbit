import { expect, mock, test } from 'bun:test';
import { act } from 'react';
import type { FloatingBallState } from '../src/shared/ipc';
import {
  getFloatingVisualOffset,
  isPointerInsideFloatingHitArea,
} from '../src/pages/floating-ball/floatingDockGeometry';
import { mount, setupDom } from './helpers/queryDom';

for (const [dockEdge, dx, dy] of [['left', -1, 0], ['right', 1, 0], ['top', 0, -1]] as const) {
  test(`${dockEdge} 偏移、0px 唤醒、桥接及展开后命中区`, () => {
    const idle = { dockEdge, mode: 'idle', hovered: false, tucked: false } as const;
    const tucked = { ...idle, tucked: true };
    const hover = { ...idle, hovered: true };
    const alert = { ...idle, mode: 'alert' } as const;
    const expanded = { ...hover, mode: 'expanded' } as const;
    const offset = (distance: number) => ({ x: distance * dx, y: distance * dy });
    expect(getFloatingVisualOffset(idle)).toEqual(offset(92));
    expect(getFloatingVisualOffset(tucked)).toEqual(offset(125));
    expect(getFloatingVisualOffset(hover)).toEqual(offset(68));
    expect(getFloatingVisualOffset(alert)).toEqual(offset(68));
    expect(getFloatingVisualOffset(expanded)).toEqual({ x: 0, y: 0 });
    const point = (depth: number, along = 0) => ({
      canvasWidth: 264, canvasHeight: 264,
      clientX: 132 + dx * (132 - depth) + dy * along,
      clientY: 132 + dy * (132 - depth) + dx * along,
    });
    expect(isPointerInsideFloatingHitArea({ ...tucked, ...point(0, 38) })).toBe(true);
    expect(isPointerInsideFloatingHitArea({ ...tucked, ...point(22) })).toBe(true);
    expect(isPointerInsideFloatingHitArea({ ...tucked, ...point(23) })).toBe(false);
    expect(isPointerInsideFloatingHitArea({ ...tucked, ...point(0, 39) })).toBe(false);
    expect(isPointerInsideFloatingHitArea({ ...tucked, ...point(-1) })).toBe(false);
    expect(isPointerInsideFloatingHitArea({ ...hover, ...point(0, 56) })).toBe(true);
    expect(isPointerInsideFloatingHitArea({ ...alert, ...point(3, 54) })).toBe(true);
    expect(isPointerInsideFloatingHitArea({ ...hover, ...point(0, 57) })).toBe(false);
    expect(isPointerInsideFloatingHitArea({ ...idle, ...point(40) })).toBe(true);
    expect(isPointerInsideFloatingHitArea({ ...expanded, ...point(0) })).toBe(false);
    expect(isPointerInsideFloatingHitArea({ ...expanded, ...point(10) })).toBe(true);
  });
}

const initial: FloatingBallState = {
  authenticated: true, checkedIn: true, expanded: false, elapsedSeconds: 9000,
  statusLabel: '专注中', theme: 'system', visual: 'minimal', ballTheme: 'auto',
  dockEdge: 'left', autoHide: true,
  health: {
    dateKey: '2026-12-08', checkoutAlertActive: false, checkoutAlertDismissed: false,
    waterEnabled: true, waterIntervalSec: 2700, waterElapsedSec: 0, waterDismissed: false,
    waterMl: 0, waterGoalMl: 2000, waterCupMl: 250, lastDrinkText: null,
    sitEnabled: false, sitIntervalSec: 3600, sitElapsedSec: 0, sitDismissed: false,
    standCount: 0, lastStandText: null,
  },
};

async function mountDock() {
  setupDom();
  Object.defineProperties(window, { innerWidth: { value: 264 }, innerHeight: { value: 264 } });
  let notify: (next: FloatingBallState) => void = () => {};
  const setTucked = mock(async (_value: boolean) => {});
  const setExpanded = mock(async (_value: boolean) => {});
  const endDrag = mock(async (..._args: unknown[]) => {});
  Object.defineProperty(window, 'orbit', {
    configurable: true,
    value: { floating: {
      getState: async () => initial, setTucked, setExpanded, endDrag, startDrag: async () => {},
      onStateChanged: (listener: typeof notify) => { notify = listener; return () => {}; },
      onCursorGaze: () => () => {},
    } },
  });
  const { FloatingBallPage } = await import('../src/pages/floating-ball');
  const page = await mount(<FloatingBallPage />);
  const ball = page.el.querySelector<HTMLElement>('[data-dock-edge]')!;
  const move = (clientX: number) => act(async () => {
    window.dispatchEvent(new MouseEvent('mousemove', { clientX, clientY: 132 }));
  });
  const pointer = (type: string, screenX: number) => act(async () => {
    ball.dispatchEvent(new window.PointerEvent(type, {
      bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0, isPrimary: true,
      screenX, screenY: 332, clientX: 64, clientY: 132,
    }));
  });
  return { ...page, ball, setTucked, setExpanded, endDrag, move, pointer, notify };
}

const waitForTuck = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 460)); });

test('延迟缩进后显示进度，边缘立即唤醒，离开后再缩进，提醒强制探出', async () => {
  const { ball, move, setTucked, notify, unmount } = await mountDock();
  try {
    expect(ball.dataset.tucked).toBe('false');
    expect(ball.style.getPropertyValue('--dock-tx')).toBe('-92px');
    await waitForTuck();
    expect(ball.dataset.tucked).toBe('true');
    expect(ball.style.getPropertyValue('--dock-progress')).toBe('50%');
    expect(ball.style.getPropertyValue('--dock-tx')).toBe('-125px');
    await move(0);
    expect(ball.dataset.tucked).toBe('false');
    expect(ball.dataset.hovered).toBe('true');
    expect(ball.style.getPropertyValue('--dock-tx')).toBe('-68px');
    await move(230);
    expect(ball.dataset.tucked).toBe('false');
    await waitForTuck();
    expect(ball.dataset.tucked).toBe('true');
    await act(async () => notify({ ...initial, health: { ...initial.health, waterElapsedSec: 2700 } }));
    expect(ball.dataset.tucked).toBe('false');
    expect(ball.dataset.mode).toBe('alert');
    expect(ball.style.getPropertyValue('--dock-tx')).toBe('-68px');
    expect(setTucked.mock.calls).toEqual([[false], [true], [false], [true], [false]]);
  } finally {
    await unmount();
  }
});

test('点击探出的球后大圆回到画布中心', async () => {
  const { ball, move, pointer, setExpanded, unmount } = await mountDock();
  try {
    await move(40);
    await pointer('pointerdown', 64);
    await pointer('pointerup', 64);
    expect(setExpanded).toHaveBeenCalledWith(true);
    expect(ball.dataset.mode).toBe('expanded');
    expect(ball.style.getPropertyValue('--dock-tx')).toBe('0px');
  } finally {
    await unmount();
  }
});

test('拖出时冻结视觉偏移并将松手坐标和偏移一起发送，解绑时不回弹', async () => {
  const { ball, move, pointer, endDrag, notify, unmount } = await mountDock();
  try {
    await move(40);
    await pointer('pointerdown', 64);
    await move(232);
    expect(ball.dataset.dragging).toBe('true');
    expect(ball.style.getPropertyValue('--dock-tx')).toBe('-68px');
    await pointer('pointerup', 500);
    expect(endDrag).toHaveBeenCalledWith(true, { x: 500, y: 332 }, { x: -68, y: 0 });
    await act(async () => notify({ ...initial, dockEdge: null }));
    expect(ball.dataset.dragging).toBe('false');
    expect(ball.style.getPropertyValue('--dock-tx')).toBe('0px');
  } finally {
    await unmount();
  }
});

for (const key of ['Enter', ' ']) {
  test(`耳标聚焦后按 ${key === ' ' ? '空格' : key} 直接展开`, async () => {
    const { ball, setExpanded, unmount } = await mountDock();
    try {
      await waitForTuck();
      expect(ball.dataset.tucked).toBe('true');
      await act(async () => {
        ball.focus();
        ball.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(ball);
      expect(setExpanded).toHaveBeenCalledWith(true);
      expect(ball.dataset.tucked).toBe('false');
      expect(ball.dataset.mode).toBe('expanded');
    } finally {
      await unmount();
    }
  });
}
