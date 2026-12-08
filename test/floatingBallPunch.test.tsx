import { expect, mock, test } from 'bun:test';
import { act } from 'react';
import type { FloatingBallState, FloatingPunchAction } from '../src/shared/ipc';
import { CHECKOUT_URGENT_SECONDS } from '../src/shared/reminders';
import { flush } from './helpers/orbitQueries';
import { mount, setupDom } from './helpers/queryDom';

const state: FloatingBallState = {
  authenticated: true, checkedIn: true, expanded: false, elapsedSeconds: CHECKOUT_URGENT_SECONDS,
  statusLabel: '专注中', theme: 'system', visual: 'minimal', ballTheme: 'auto',
  health: {
    dateKey: '2026-12-08', checkoutAlertActive: true, checkoutAlertDismissed: false,
    waterEnabled: true, waterIntervalSec: 2700, waterElapsedSec: 0, waterDismissed: false,
    waterMl: 0, waterGoalMl: 2000, waterCupMl: 250, lastDrinkText: null,
    sitEnabled: true, sitIntervalSec: 3600, sitElapsedSec: 0, sitDismissed: false,
    standCount: 0, lastStandText: null,
  },
};

for (const result of [
  { ok: true, checkedIn: false, message: '签退成功' },
  { ok: false, message: '考勤服务暂时离线' },
]) {
  test(`即将超时只展开大圆，手动签退后副标题显示「${result.message}」`, async () => {
    setupDom();
    const setExpanded = mock(async (_expanded: boolean) => {});
    const submitPunch = mock(async (_action: FloatingPunchAction) => result);
    Object.defineProperty(window, 'orbit', {
      configurable: true,
      value: { floating: {
        getState: async () => state, setExpanded, submitPunch,
        onStateChanged: () => () => {}, onCursorGaze: () => () => {},
      } },
    });
    const { FloatingBallPage } = await import('../src/pages/floating-ball');
    const page = await mount(<FloatingBallPage />);
    try {
      await act(async () => {
        page.el.querySelector<HTMLButtonElement>('[aria-label="即将超时，展开浮窗"]')!.click();
        await flush();
      });
      expect(setExpanded).toHaveBeenCalledWith(true);
      expect(submitPunch).not.toHaveBeenCalled();
      expect(page.el.querySelector('[data-mode="expanded"]')).not.toBeNull();

      await act(async () => {
        page.el.querySelector<HTMLButtonElement>('[aria-label="签退"]')!.click();
        await flush();
      });
      expect(submitPunch).toHaveBeenCalledWith('checkOut');
      expect(page.el.querySelector('[role="status"]')?.textContent).toBe(result.message);
    } finally {
      await page.unmount();
    }
  });
}

for (const key of ['Enter', ' ']) {
  test(`扇区可用${key === ' ' ? '空格' : key}操作，每次按键只触发一次`, async () => {
    setupDom();
    const completeHealthAction = mock(async () => {});
    Object.defineProperty(window, 'orbit', {
      configurable: true,
      value: { floating: {
        getState: async () => ({ ...state, expanded: true }), completeHealthAction,
        onStateChanged: () => () => {}, onCursorGaze: () => () => {},
      } },
    });
    const { FloatingBallPage } = await import('../src/pages/floating-ball');
    const page = await mount(<FloatingBallPage />);
    try {
      await act(async () => {
        for (const label of ['喝一口', '起身了', '详情']) {
          const sector = page.el.querySelector<SVGGElement>(`g[aria-label="${label}"]`)!;
          sector.focus();
          expect(document.activeElement).toBe(sector);
          const press = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
          sector.dispatchEvent(press);
          expect(press.defaultPrevented).toBe(true);
          sector.dispatchEvent(new KeyboardEvent('keydown', { key, repeat: true, bubbles: true, cancelable: true }));
        }
      });
      expect(completeHealthAction.mock.calls).toEqual([['water'], ['sit']]);
      expect(page.el.querySelector('[data-exp-view="detail"]')).not.toBeNull();
    } finally {
      await page.unmount();
    }
  });
}
