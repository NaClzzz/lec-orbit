import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  FLOATING_BALL_COLLAPSED_SIZE,
  FLOATING_BALL_EXPANDED_SIZE,
  clampFloatingBoundsToWorkArea,
  computeFloatingDragBounds,
  computeFloatingDragOffset,
  computeFloatingExpandedBounds,
  getFloatingBallTargetSize,
} from '../electron/windows/floatingBallGeometry';

const rootDir = resolve(import.meta.dir, '..');

describe('打卡悬浮窗 DPI 固定尺寸与主进程拖拽几何回归', () => {
  it('连续拖拽 100 帧始终保持常量目标尺寸，零尺寸膨胀且光标偏移精确锁定', () => {
    const startWin = { x: 400, y: 300 };
    const startCursor = { x: 458, y: 334 };
    const offset = computeFloatingDragOffset(startCursor, startWin);
    expect(offset).toEqual({ offsetX: 58, offsetY: 34 });

    for (let i = 1; i <= 100; i++) {
      const next = computeFloatingDragBounds(
        { x: startCursor.x + i * 3.5, y: startCursor.y + i * 2.2 },
        offset,
        false,
      );
      expect(next.width).toBe(FLOATING_BALL_COLLAPSED_SIZE.width);
      expect(next.height).toBe(FLOATING_BALL_COLLAPSED_SIZE.height);
      expect(next.x).toBe(Math.round(startWin.x + i * 3.5));
      expect(next.y).toBe(Math.round(startWin.y + i * 2.2));
    }

    const expanded = computeFloatingDragBounds({ x: 800, y: 500 }, offset, true);
    expect(expanded.width).toBe(FLOATING_BALL_EXPANDED_SIZE.width);
    expect(expanded.height).toBe(FLOATING_BALL_EXPANDED_SIZE.height);
  });

  it('边界裁剪支持负坐标副屏并按常量尺寸防止甩出可视区', () => {
    const primary = { x: 0, y: 0, width: 2048, height: 1104 };
    expect(clampFloatingBoundsToWorkArea({ x: -300, y: -200 }, false, primary)).toEqual({
      x: -10,
      y: -10,
      width: 172,
      height: 70,
    });
    expect(clampFloatingBoundsToWorkArea({ x: 2500, y: 1500 }, false, primary)).toEqual({
      x: 2048 - 172 + 10,
      y: 1104 - 70 + 10,
      width: 172,
      height: 70,
    });

    const leftMonitor = { x: -1920, y: 0, width: 1920, height: 1040 };
    expect(clampFloatingBoundsToWorkArea({ x: -2400, y: 300 }, false, leftMonitor)).toEqual({
      x: -1930,
      y: 300,
      width: 172,
      height: 70,
    });
  });

  it('展开与收起按贴右/贴左方向锚定且使用固定目标尺寸', () => {
    const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
    // 贴右展开：右边缘保持对齐
    const expandedRight = computeFloatingExpandedBounds({ x: 1700, y: 200 }, true, workArea);
    expect(expandedRight).toEqual({
      x: 1700 + 172 - 304,
      y: 200 + Math.round((70 - 156) / 2),
      width: 304,
      height: 156,
    });
    // 贴左展开：左边缘保持对齐
    const expandedLeft = computeFloatingExpandedBounds({ x: 40, y: 200 }, true, workArea);
    expect(expandedLeft).toEqual({
      x: 40,
      y: 200 + Math.round((70 - 156) / 2),
      width: 304,
      height: 156,
    });
    expect(getFloatingBallTargetSize(false)).toEqual(FLOATING_BALL_COLLAPSED_SIZE);
    expect(getFloatingBallTargetSize(true)).toEqual(FLOATING_BALL_EXPANDED_SIZE);
  });

  it('WindowManager 与 FloatingBallPage 具备主进程拖拽与完整指针中断清理守卫', () => {
    const wm = readFileSync(resolve(rootDir, 'electron/windows/windowManager.ts'), 'utf8');
    const fb = readFileSync(resolve(rootDir, 'src/pages/floating-ball/index.tsx'), 'utf8');

    expect(wm).toContain('screen.getCursorScreenPoint()');
    expect(wm).toContain('getFloatingBallTargetSize(this.floatingExpanded)');
    expect(wm).toContain('startFloatingBallDrag()');
    expect(wm).toContain('dragFloatingBall()');
    expect(wm).toContain('endFloatingBallDrag(');

    expect(fb).toContain('onPointerCancel={onPointerInterrupted}');
    expect(fb).toContain('onLostPointerCapture={onPointerInterrupted}');
    expect(fb).toContain('(e.buttons & 1) === 0');
    expect(fb).toContain('floating.startDrag()');
    expect(fb).toContain('floating.dragMove()');
    expect(fb).toContain('floating.endDrag(');
  });
});
