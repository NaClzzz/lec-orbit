/**
 * OrbitCompanion 轻量级弹簧表情动画引擎：
 * - 锁死球体本体位置与尺寸，只驱动双眼轮廓插值、自然眨眼与全局光标视线跟随；
 * - 隐藏、极简、Hover、提醒或展开时立即暂停 rAF 与调度器，兼顾灵动与零后台功耗。
 */
import {
  COMPANION_EYE_SHAPES,
  COMPANION_TEMP_MOODS,
  eyeLoopToSmoothPath,
  type CompanionMood,
  type EyeLoop,
  type EyePair,
  type Vec2,
} from './eyeShapes';

/** 二阶临界阻尼弹簧状态。 */
interface SpringState {
  x: number;
  v: number;
  target: number;
}

/** 渲染输出回调：传入左右眼的 SVG path d 字符串。 */
export interface CompanionRenderPaths {
  leftPath: string;
  rightPath: string;
}

/** 表情引擎配置项。 */
export interface CompanionEngineOptions {
  /** 是否开启减少动态效果模式（开启后仅绘制静态常态双眼）。 */
  reducedMotion: boolean;
  /** 每帧路径更新回调。 */
  onRender: (paths: CompanionRenderPaths) => void;
}

const GAZE_RANGE_DIP = 50;
const GAZE_SPRING_STIFFNESS = 320;
const GAZE_SPRING_DAMPING = 32;

/** 步进二阶弹簧物理模型（帧间隔较大时自动拆分两步，避免高刚度弹簧数值过冲）。 */
function stepSpring(s: SpringState, stiffness: number, damping: number, dt: number): void {
  const steps = dt > 0.02 ? 2 : 1;
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    const force = (s.target - s.x) * stiffness - s.v * damping;
    s.v += force * h;
    s.x += s.v * h;
  }
}

/** 将数值裁剪在指定区间内。 */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 在两副双眼点集间执行逐点线性插值并叠加视线偏移与眨眼压扁。 */
function transformEyeLoop(
  fromLoop: EyeLoop,
  toLoop: EyeLoop,
  morphT: number,
  gazeX: number,
  gazeY: number,
  blinkScaleY: number,
  centerX: number,
  centerY: number,
): EyeLoop {
  const t = clamp(morphT, 0, 1);
  const out: Vec2[] = [];
  for (let i = 0; i < fromLoop.length; i++) {
    const a = fromLoop[i]!;
    const b = toLoop[i]!;
    const baseX = a[0] + (b[0] - a[0]) * t;
    const baseY = a[1] + (b[1] - a[1]) * t;
    const relX = baseX - centerX;
    const relY = (baseY - centerY) * blinkScaleY;
    out.push([centerX + relX + gazeX, centerY + relY + gazeY]);
  }
  return out;
}

/** OrbitCompanion 自研双眼表情与视线跟随引擎。 */
export class CompanionEngine {
  private readonly onRender: (paths: CompanionRenderPaths) => void;
  private reducedMotion: boolean;

  private active = false;
  private rafId: number | null = null;
  private lastFrameMs = 0;

  private currentMood: CompanionMood = 'idle';
  private lastTempMood: CompanionMood | null = null;
  private fromPair: EyePair = COMPANION_EYE_SHAPES.idle;
  private toPair: EyePair = COMPANION_EYE_SHAPES.idle;

  private readonly morphSpring: SpringState = { x: 1, v: 0, target: 1 };
  private readonly gazeXSpring: SpringState = { x: 0, v: 0, target: 0 };
  private readonly gazeYSpring: SpringState = { x: 0, v: 0, target: 0 };

  private blinkStartMs = 0;
  private blinkDurationMs = 150;
  private nextBlinkMs = 0;
  private pendingDoubleBlink = false;

  private moodTimer: number | null = null;

  constructor(options: CompanionEngineOptions) {
    this.reducedMotion = options.reducedMotion;
    this.onRender = options.onRender;
    this.paintStaticIdle();
  }

  /** 更新减少动态效果偏好。 */
  setReducedMotion(reduced: boolean): void {
    if (this.reducedMotion === reduced) return;
    this.reducedMotion = reduced;
    if (reduced) {
      this.stopLoop();
      this.clearMoodTimer();
      this.paintStaticIdle();
    } else if (this.active) {
      this.startLoop();
      this.scheduleNextTempMood(3500);
    }
  }

  /** 控制引擎激活态（仅浮窗可见且处于小精灵常态时激活）。 */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (!active) {
      this.stopLoop();
      this.clearMoodTimer();
      this.setMood('idle', true);
      return;
    }
    if (this.reducedMotion) {
      this.paintStaticIdle();
      return;
    }
    this.nextBlinkMs = performance.now() + 1800 + Math.random() * 2400;
    this.startLoop();
    this.scheduleNextTempMood(4200);
  }

  /** 根据全局光标相对球心的偏移量（DIP）更新目标视线方向。 */
  setCursorDelta(dx: number, dy: number): void {
    if (this.reducedMotion) return;
    // 采用平滑双曲正切映射，近距离线性跟手、远距离柔和收敛不越出球体
    this.gazeXSpring.target = Math.tanh(dx / GAZE_RANGE_DIP) * 18;
    this.gazeYSpring.target = Math.tanh(dy / GAZE_RANGE_DIP) * 14;
  }

  /** 将视线平滑回中（例如鼠标移入球体触发 Hover 前复位）。 */
  resetGaze(): void {
    this.gazeXSpring.target = 0;
    this.gazeYSpring.target = 0;
  }

  /** 切换当前双眼情绪并触发弹簧形变。 */
  setMood(mood: CompanionMood, immediate = false): void {
    if (this.currentMood === mood && !immediate) return;
    const currentSnapshot = this.sampleCurrentPair();
    this.currentMood = mood;
    this.fromPair = immediate ? COMPANION_EYE_SHAPES[mood] : currentSnapshot;
    this.toPair = COMPANION_EYE_SHAPES[mood];
    if (immediate) {
      this.morphSpring.x = 1;
      this.morphSpring.v = 0;
      this.morphSpring.target = 1;
      this.paintFrame(performance.now());
      return;
    }
    this.morphSpring.x = 0;
    this.morphSpring.v = 0;
    this.morphSpring.target = 1;
  }

  /** 释放 rAF 与全部定时器。 */
  dispose(): void {
    this.active = false;
    this.stopLoop();
    this.clearMoodTimer();
  }

  /** 立即绘制静态常态双眼。 */
  private paintStaticIdle(): void {
    this.onRender({
      leftPath: eyeLoopToSmoothPath(COMPANION_EYE_SHAPES.idle[0]),
      rightPath: eyeLoopToSmoothPath(COMPANION_EYE_SHAPES.idle[1]),
    });
  }

  /** 采样当前插值中的双眼点集作为下一次形变起点。 */
  private sampleCurrentPair(): EyePair {
    const t = clamp(this.morphSpring.x, 0, 1);
    const lerpLoop = (a: EyeLoop, b: EyeLoop): EyeLoop =>
      a.map((pt, idx) => {
        const target = b[idx]!;
        return [pt[0] + (target[0] - pt[0]) * t, pt[1] + (target[1] - pt[1]) * t] as Vec2;
      });
    return [lerpLoop(this.fromPair[0], this.toPair[0]), lerpLoop(this.fromPair[1], this.toPair[1])];
  }

  /** 启动 rAF 动画循环。 */
  private startLoop(): void {
    if (this.rafId !== null) return;
    this.lastFrameMs = performance.now();
    const loop = (now: number) => {
      if (!this.active || this.reducedMotion) {
        this.rafId = null;
        return;
      }
      const dt = clamp((now - this.lastFrameMs) / 1000, 0.001, 0.05);
      this.lastFrameMs = now;
      this.stepPhysics(now, dt);
      this.paintFrame(now);
      this.rafId = window.requestAnimationFrame(loop);
    };
    this.rafId = window.requestAnimationFrame(loop);
  }

  /** 停止 rAF 动画循环。 */
  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /** 清理偶发情绪调度定时器。 */
  private clearMoodTimer(): void {
    if (this.moodTimer !== null) {
      window.clearTimeout(this.moodTimer);
      this.moodTimer = null;
    }
  }

  /** 调度下一次偶发小表情（5~9 秒随机触发，展示 2.6~3.8 秒后丝滑回归 idle）。 */
  private scheduleNextTempMood(delayMs?: number): void {
    this.clearMoodTimer();
    if (!this.active || this.reducedMotion) return;
    const wait = delayMs ?? 5000 + Math.random() * 4000;
    this.moodTimer = window.setTimeout(() => {
      if (!this.active || this.reducedMotion) return;
      const candidates = COMPANION_TEMP_MOODS.filter((m) => m !== this.lastTempMood);
      const next = candidates[Math.floor(Math.random() * candidates.length)] ?? 'confused';
      this.lastTempMood = next;
      this.setMood(next);
      const hold = 2600 + Math.random() * 1200;
      this.moodTimer = window.setTimeout(() => {
        if (!this.active) return;
        this.setMood('idle');
        this.scheduleNextTempMood();
      }, hold);
    }, wait);
  }

  /** 推进视线、表情形变弹簧与自然眨眼计时。 */
  private stepPhysics(now: number, dt: number): void {
    stepSpring(this.morphSpring, 150, 20, dt);
    stepSpring(this.gazeXSpring, GAZE_SPRING_STIFFNESS, GAZE_SPRING_DAMPING, dt);
    stepSpring(this.gazeYSpring, GAZE_SPRING_STIFFNESS, GAZE_SPRING_DAMPING, dt);

    if (this.blinkStartMs === 0 && now >= this.nextBlinkMs) {
      this.blinkStartMs = now;
      this.blinkDurationMs = 145;
      if (!this.pendingDoubleBlink && Math.random() < 0.2) {
        this.pendingDoubleBlink = true;
      }
    } else if (this.blinkStartMs > 0 && now - this.blinkStartMs >= this.blinkDurationMs) {
      this.blinkStartMs = 0;
      if (this.pendingDoubleBlink) {
        this.pendingDoubleBlink = false;
        this.nextBlinkMs = now + 130;
      } else {
        this.nextBlinkMs = now + 2800 + Math.random() * 2800;
      }
    }
  }

  /** 计算当前眨眼垂直缩放系数（1 = 睁眼，0.07 = 闭眼）。 */
  private computeBlinkScaleY(now: number): number {
    if (this.blinkStartMs === 0) return 1;
    const progress = clamp((now - this.blinkStartMs) / this.blinkDurationMs, 0, 1);
    const closed = Math.sin(progress * Math.PI);
    return 1 - closed * 0.93;
  }

  /** 将当前双眼状态绘制为 SVG path 并回调给组件。 */
  private paintFrame(now: number): void {
    const blinkScaleY = this.computeBlinkScaleY(now);
    const gx = this.gazeXSpring.x;
    const gy = this.gazeYSpring.x;
    const leftLoop = transformEyeLoop(
      this.fromPair[0],
      this.toPair[0],
      this.morphSpring.x,
      gx,
      gy,
      blinkScaleY,
      69,
      100,
    );
    const rightLoop = transformEyeLoop(
      this.fromPair[1],
      this.toPair[1],
      this.morphSpring.x,
      gx,
      gy,
      blinkScaleY,
      131,
      100,
    );
    this.onRender({
      leftPath: eyeLoopToSmoothPath(leftLoop),
      rightPath: eyeLoopToSmoothPath(rightLoop),
    });
  }
}
