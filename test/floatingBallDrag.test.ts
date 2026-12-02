import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { EventEmitter } from 'node:events';
import {
  FLOATING_BALL_COLLAPSED_SIZE,
  FLOATING_BALL_EXPANDED_SIZE,
  clampFloatingBoundsToWorkArea,
  computeFloatingDragBounds,
  computeFloatingDragOffset,
  computeFloatingExpandedBounds,
  getFloatingBallTargetSize,
} from '../electron/windows/floatingBallGeometry';
import {
  createFloatingDragController,
  type FloatingPointerEventLike,
  type FloatingPointerTarget,
} from '../src/pages/floating-ball/floatingDragController';

interface MockBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

const mockWorkArea: MockBounds = { x: 0, y: 0, width: 1920, height: 1040 };
let mockSystemCursor = { x: 0, y: 0 };
let simulateWinDpiInflation = false;
let latestFloatingWin: FakeBrowserWindow | null = null;

class FakeWebContents extends EventEmitter {
  destroyed = false;
  sent: Array<{ channel: string; args: unknown[] }> = [];
  isDestroyed() { return this.destroyed; }
  send(channel: string, ...args: unknown[]) {
    this.sent.push({ channel, args });
  }
}

class FakeBrowserWindow extends EventEmitter {
  bounds: MockBounds;
  setBoundsHistory: MockBounds[] = [];
  destroyed = false;
  webContents = new FakeWebContents();

  constructor(options: { x?: number; y?: number; width?: number; height?: number }) {
    super();
    this.bounds = {
      x: options.x ?? 0,
      y: options.y ?? 0,
      width: options.width ?? 172,
      height: options.height ?? 70,
    };
    latestFloatingWin = this;
  }

  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; }
  hide() {}
  showInactive() {}
  setAlwaysOnTop() {}
  setVisibleOnAllWorkspaces() {}
  async loadURL() {}
  async loadFile() {}

  getBounds(): MockBounds {
    if (simulateWinDpiInflation) {
      // 模拟 Windows 125% DPI 下 getBounds 向上取整导致的 +1px 偏差
      return {
        x: this.bounds.x,
        y: this.bounds.y,
        width: this.bounds.width + 1,
        height: this.bounds.height + 1,
      };
    }
    return { ...this.bounds };
  }

  setBounds(next: MockBounds) {
    this.setBoundsHistory.push({ ...next });
    this.bounds = { ...next };
  }
}

mock.module('electron', () => ({
  app: { getPath: () => '.', isPackaged: false },
  BrowserWindow: FakeBrowserWindow,
  nativeTheme: { shouldUseDarkColors: false, themeSource: 'system' },
  powerMonitor: { on: () => undefined, removeListener: () => undefined },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString('utf8'),
  },
  net: { fetch: async () => new Response() },
  screen: {
    getPrimaryDisplay: () => ({ workArea: mockWorkArea, bounds: mockWorkArea, scaleFactor: 1.25 }),
    getAllDisplays: () => [{ workArea: mockWorkArea, bounds: mockWorkArea, scaleFactor: 1.25 }],
    getDisplayMatching: () => ({ workArea: mockWorkArea, bounds: mockWorkArea, scaleFactor: 1.25 }),
    getCursorScreenPoint: () => ({ ...mockSystemCursor }),
  },
  shell: { openExternal: async () => undefined },
  session: {
    fromPartition: () => ({
      setPermissionCheckHandler: () => undefined,
      setPermissionRequestHandler: () => undefined,
      on: () => undefined,
    }),
  },
  WebContentsView: class {},
}));

const { WindowManager } = await import('../electron/windows/windowManager');

function createFloatingWindowManager(initialPos = { x: 100, y: 200 }) {
  const savedConfigs: Array<Record<string, unknown>> = [];
  const config = {
    floatingBallEnabled: true,
    floatingBallPosition: initialPos,
    theme: 'light' as const,
  };
  const configStore = {
    get: () => config,
    update: (patch: Record<string, unknown>) => {
      savedConfigs.push(patch);
      Object.assign(config, patch);
      return config;
    },
  };
  const wm = new WindowManager(
    configStore as never,
    {} as never,
    () => 'scope-test',
    () => true,
    '',
    '',
    {} as never,
    { htmlPath: 'index.html' },
  );
  wm.ensureFloatingBallWindow();
  const win = latestFloatingWin!;
  win.setBoundsHistory.length = 0;
  savedConfigs.length = 0;
  return { wm, win, savedConfigs };
}

function makePointerEvent(
  overrides: Partial<FloatingPointerEventLike> = {},
): FloatingPointerEventLike {
  return {
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    button: 0,
    buttons: 1,
    screenX: 120,
    screenY: 220,
    currentTarget: null,
    ...overrides,
  };
}

function createFakeTarget(): FloatingPointerTarget & { captured: Set<number> } {
  const captured = new Set<number>();
  return {
    captured,
    setPointerCapture: (id) => { captured.add(id); },
    hasPointerCapture: (id) => captured.has(id),
    releasePointerCapture: (id) => { captured.delete(id); },
  };
}

describe('打卡悬浮窗 DPI 固定尺寸与几何计算', () => {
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
    const expandedRight = computeFloatingExpandedBounds({ x: 1700, y: 200 }, true, workArea);
    expect(expandedRight).toEqual({
      x: 1700 + 172 - 304,
      y: 200 + Math.round((70 - 156) / 2),
      width: 304,
      height: 156,
    });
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
});

describe('WindowManager 悬浮窗真实行为测试（延迟 IPC 与 DPI 防膨胀）', () => {
  beforeEach(() => {
    mockSystemCursor = { x: 0, y: 0 };
    simulateWinDpiInflation = false;
    latestFloatingWin = null;
  });

  it('延迟 IPC 场景：按下/松手后系统光标继续移走时，仍严格落在实际按下与松手事件位置', () => {
    const { wm, win, savedConfigs } = createFloatingWindowManager({ x: 100, y: 200 });

    // 按下在 x=120，但异步 startDrag 到达时系统光标已提前移到 x=180
    mockSystemCursor = { x: 180, y: 260 };
    wm.startFloatingBallDrag({ x: 120, y: 220 });

    // 拖至 x=320 -> 窗口应精准位于 x=300（不丢起始位移）
    mockSystemCursor = { x: 360, y: 260 };
    wm.dragFloatingBall({ x: 320, y: 220 });
    expect(win.bounds).toEqual({ x: 300, y: 200, width: 172, height: 70 });

    // 在 x=320 松手后，用户立刻把鼠标甩到 x=420，随后异步 endDrag(true, {x:320,y:220}) 才到达
    mockSystemCursor = { x: 420, y: 310 };
    wm.endFloatingBallDrag(true, { x: 320, y: 220 });

    // 窗口必须停留在松手位置 x=300，绝不漂移到 x=400
    expect(win.bounds).toEqual({ x: 300, y: 200, width: 172, height: 70 });
    expect(savedConfigs.at(-1)).toEqual({ floatingBallPosition: { x: 300, y: 200 } });
  });

  it('模拟 Windows 125% DPI getBounds 向上取整：连续拖拽 40 帧窗口尺寸零膨胀', () => {
    simulateWinDpiInflation = true;
    const { wm, win } = createFloatingWindowManager({ x: 200, y: 200 });

    wm.startFloatingBallDrag({ x: 240, y: 230 });
    for (let i = 1; i <= 40; i++) {
      wm.dragFloatingBall({ x: 240 + i * 4, y: 230 + i * 2 });
    }

    expect(win.setBoundsHistory).toHaveLength(40);
    for (const rect of win.setBoundsHistory) {
      expect(rect.width).toBe(172);
      expect(rect.height).toBe(70);
    }
    expect(win.bounds).toEqual({ x: 360, y: 280, width: 172, height: 70 });
  });

  it('endFloatingBallDrag(false) 仅清偏移不移动窗口；异常中断后的 snapToEdge 保留当前位置不跟光标', () => {
    const { wm, win, savedConfigs } = createFloatingWindowManager({ x: 100, y: 200 });

    wm.startFloatingBallDrag({ x: 120, y: 220 });
    wm.endFloatingBallDrag(false);
    expect(win.setBoundsHistory).toHaveLength(0);
    expect(savedConfigs).toHaveLength(0);

    // 拖到 x=260 后异常中断（先 endDrag(false) 再 snapToEdge），即使此时光标已移到 x=900 也保留 x=260
    wm.startFloatingBallDrag({ x: 120, y: 220 });
    wm.dragFloatingBall({ x: 280, y: 220 });
    mockSystemCursor = { x: 900, y: 700 };
    wm.endFloatingBallDrag(false);
    wm.snapFloatingBallToEdge();

    expect(win.bounds).toEqual({ x: 260, y: 200, width: 172, height: 70 });
    expect(savedConfigs.at(-1)).toEqual({ floatingBallPosition: { x: 260, y: 200 } });
  });
});

describe('createFloatingDragController 渲染层行为回归', () => {
  function createHarness() {
    const events: string[] = [];
    const scheduled = new Map<number, () => void>();
    let nextRafId = 1;
    let windowHandlers: { onRelease: (id: number) => void; onBlur: () => void } | null = null;
    let windowListenersActive = 0;

    const controller = createFloatingDragController({
      thresholdPx: 6,
      startDrag: (pt) => events.push(`start:${pt.x},${pt.y}`),
      dragMove: (pt) => events.push(`move:${pt.x},${pt.y}`),
      endDrag: (commit, pt) =>
        events.push(pt ? `end:${commit}:${pt.x},${pt.y}` : `end:${commit}`),
      snapToEdge: () => events.push('snap'),
      onDragEnd: () => events.push('dragEnd'),
      onToggleExpand: () => events.push('toggle'),
      requestFrame: (cb) => {
        const id = nextRafId++;
        scheduled.set(id, cb);
        return id;
      },
      cancelFrame: (id) => {
        scheduled.delete(id);
      },
      subscribeWindowInterrupts: (handlers) => {
        windowHandlers = handlers;
        windowListenersActive += 1;
        return () => {
          windowHandlers = null;
          windowListenersActive -= 1;
        };
      },
    });

    const flushFrames = () => {
      for (const [id, cb] of [...scheduled.entries()]) {
        scheduled.delete(id);
        cb();
      }
    };

    return {
      controller,
      events,
      scheduled,
      flushFrames,
      getWindowHandlers: () => windowHandlers,
      getWindowListenersActive: () => windowListenersActive,
    };
  }

  it('正常拖拽松手提交精确末帧事件坐标，并取消已排队的过期 rAF 移动', () => {
    const h = createHarness();
    const target = createFakeTarget();

    h.controller.onPointerDown(makePointerEvent({ screenX: 120, screenY: 220, currentTarget: target }));
    h.controller.onPointerMove(makePointerEvent({ screenX: 200, screenY: 240, currentTarget: target }));
    h.flushFrames();
    // 再次移动排队 rAF，但在 rAF 执行前直接松手
    h.controller.onPointerMove(makePointerEvent({ screenX: 310, screenY: 260, currentTarget: target }));
    expect(h.scheduled.size).toBe(1);

    h.controller.onPointerUp(
      makePointerEvent({ screenX: 320, screenY: 265, buttons: 0, currentTarget: target }),
      true,
    );
    // 已排队 rAF 已被取消，flushFrames 不会补发过期 move
    expect(h.scheduled.size).toBe(0);
    h.flushFrames();

    expect(h.events).toEqual([
      'start:120,220',
      'move:200,240',
      'dragEnd',
      'end:true:320,265',
    ]);
    expect(target.captured.size).toBe(0);
    expect(h.getWindowListenersActive()).toBe(0);
  });

  it('未达拖拽阈值的单击结束偏移并触发 toggleExpand', () => {
    const h = createHarness();
    const target = createFakeTarget();

    h.controller.onPointerDown(makePointerEvent({ screenX: 120, screenY: 220, currentTarget: target }));
    h.controller.onPointerMove(makePointerEvent({ screenX: 122, screenY: 221, currentTarget: target }));
    h.controller.onPointerUp(makePointerEvent({ screenX: 122, screenY: 221, buttons: 0, currentTarget: target }), true);

    expect(h.events).toEqual(['start:120,220', 'end:false', 'toggle']);
    expect(h.getWindowListenersActive()).toBe(0);
  });

  it('快拖误判回归：无中间 move 直接 up 越过阈值，或末次 move 未越过阈值而 up 越过阈值，均按拖拽提交且不触发 toggle', () => {
    // 1. down(x=100) -> up(x=140)，无任何中间 pointermove
    const h1 = createHarness();
    const t1 = createFakeTarget();
    h1.controller.onPointerDown(makePointerEvent({ screenX: 100, screenY: 200, currentTarget: t1 }));
    h1.controller.onPointerUp(makePointerEvent({ screenX: 140, screenY: 200, buttons: 0, currentTarget: t1 }), true);
    expect(h1.events).toEqual(['start:100,200', 'dragEnd', 'end:true:140,200']);
    expect(t1.captured.size).toBe(0);
    expect(h1.getWindowListenersActive()).toBe(0);

    // 2. down(x=100) -> move(x=103 未达 6px) -> up(x=112 越过 6px)
    const h2 = createHarness();
    const t2 = createFakeTarget();
    h2.controller.onPointerDown(makePointerEvent({ screenX: 100, screenY: 200, currentTarget: t2 }));
    h2.controller.onPointerMove(makePointerEvent({ screenX: 103, screenY: 200, currentTarget: t2 }));
    h2.controller.onPointerUp(makePointerEvent({ screenX: 112, screenY: 200, buttons: 0, currentTarget: t2 }), true);
    expect(h2.events).toEqual(['start:100,200', 'dragEnd', 'end:true:112,200']);
    expect(t2.captured.size).toBe(0);
    expect(h2.getWindowListenersActive()).toBe(0);

    // 3. 对照：取消事件（pointercancel）即便坐标跨过阈值也不升格为拖拽提交
    const h3 = createHarness();
    const t3 = createFakeTarget();
    h3.controller.onPointerDown(makePointerEvent({ screenX: 100, screenY: 200, currentTarget: t3 }));
    h3.controller.onPointerInterrupted(makePointerEvent({ screenX: 140, screenY: 200, currentTarget: t3 }));
    expect(h3.events).toEqual(['start:100,200', 'end:false']);
  });

  it('拖拽被 pointercancel / 鼠标松键回移 / 窗口 blur 中断时取消待执行移动并就地收口，不误展开也不跳坐标', () => {
    // 1. pointercancel 中断
    const h1 = createHarness();
    const t1 = createFakeTarget();
    h1.controller.onPointerDown(makePointerEvent({ screenX: 120, screenY: 220, currentTarget: t1 }));
    h1.controller.onPointerMove(makePointerEvent({ screenX: 200, screenY: 240, currentTarget: t1 }));
    expect(h1.scheduled.size).toBe(1);
    h1.controller.onPointerInterrupted(makePointerEvent({ screenX: 500, screenY: 500, currentTarget: t1 }));
    expect(h1.scheduled.size).toBe(0);
    h1.flushFrames();
    expect(h1.events).toEqual(['start:120,220', 'dragEnd', 'end:false', 'snap']);

    // 2. 鼠标窗口外松手后以 buttons=0 移回
    const h2 = createHarness();
    const t2 = createFakeTarget();
    h2.controller.onPointerDown(makePointerEvent({ screenX: 120, screenY: 220, currentTarget: t2 }));
    h2.controller.onPointerMove(makePointerEvent({ screenX: 180, screenY: 240, buttons: 1, currentTarget: t2 }));
    h2.flushFrames();
    h2.controller.onPointerMove(makePointerEvent({ screenX: 600, screenY: 600, buttons: 0, currentTarget: t2 }));
    h2.flushFrames();
    expect(h2.events).toEqual(['start:120,220', 'move:180,240', 'dragEnd', 'end:false', 'snap']);

    // 3. 窗口 blur 中断（未达拖拽阈值时不调用 snap，不触发 toggle）
    const h3 = createHarness();
    const t3 = createFakeTarget();
    h3.controller.onPointerDown(makePointerEvent({ screenX: 120, screenY: 220, currentTarget: t3 }));
    h3.getWindowHandlers()?.onBlur();
    expect(h3.events).toEqual(['start:120,220', 'end:false']);
    expect(h3.getWindowListenersActive()).toBe(0);
  });

  it('触屏/触控笔走事件自身坐标路径，且次级非主指针绝不中断主指针拖拽', () => {
    const h = createHarness();
    const target = createFakeTarget();

    // 主手指（touch, isPrimary=true, pointerId=10）按下并开始拖拽
    h.controller.onPointerDown(
      makePointerEvent({
        pointerId: 10,
        pointerType: 'touch',
        isPrimary: true,
        button: 0,
        buttons: 1,
        screenX: 150,
        screenY: 260,
        currentTarget: target,
      }),
    );
    h.controller.onPointerMove(
      makePointerEvent({
        pointerId: 10,
        pointerType: 'touch',
        isPrimary: true,
        buttons: 1,
        screenX: 210,
        screenY: 290,
        currentTarget: target,
      }),
    );
    h.flushFrames();

    // 第二根手指（isPrimary=false, pointerId=11）按下、移动、抬起、取消均应完全忽略
    h.controller.onPointerDown(
      makePointerEvent({
        pointerId: 11,
        pointerType: 'touch',
        isPrimary: false,
        buttons: 1,
        screenX: 700,
        screenY: 700,
        currentTarget: target,
      }),
    );
    h.controller.onPointerMove(
      makePointerEvent({
        pointerId: 11,
        pointerType: 'touch',
        isPrimary: false,
        buttons: 1,
        screenX: 760,
        screenY: 760,
        currentTarget: target,
      }),
    );
    h.controller.onPointerUp(
      makePointerEvent({
        pointerId: 11,
        pointerType: 'touch',
        isPrimary: false,
        buttons: 0,
        screenX: 760,
        screenY: 760,
        currentTarget: target,
      }),
      true,
    );
    h.controller.onPointerInterrupted(
      makePointerEvent({
        pointerId: 11,
        pointerType: 'touch',
        isPrimary: false,
        screenX: 760,
        screenY: 760,
        currentTarget: target,
      }),
    );

    // 主手指继续拖拽并抬起 -> 完整提交主手指松手坐标
    h.controller.onPointerMove(
      makePointerEvent({
        pointerId: 10,
        pointerType: 'touch',
        isPrimary: true,
        buttons: 1,
        screenX: 320,
        screenY: 340,
        currentTarget: target,
      }),
    );
    h.flushFrames();
    h.controller.onPointerUp(
      makePointerEvent({
        pointerId: 10,
        pointerType: 'touch',
        isPrimary: true,
        buttons: 0,
        screenX: 330,
        screenY: 350,
        currentTarget: target,
      }),
      true,
    );

    expect(h.events).toEqual([
      'start:150,260',
      'move:210,290',
      'move:320,340',
      'dragEnd',
      'end:true:330,350',
    ]);
  });
});
