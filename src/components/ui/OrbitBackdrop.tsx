import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { BackdropPreset } from '@shared/ipc';
import { backdropPresets, resolveBackdropPreset, spots, type BackdropTheme } from './backdropPresets';
import styles from './OrbitBackdrop.module.css';

const motionQuery = '(prefers-reduced-motion: reduce)';

function subscribeActivity(refresh: () => void) {
  const media = window.matchMedia(motionQuery);
  media.addEventListener('change', refresh);
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('focus', refresh);
  window.addEventListener('blur', refresh);
  return () => {
    media.removeEventListener('change', refresh);
    document.removeEventListener('visibilitychange', refresh);
    window.removeEventListener('focus', refresh);
    window.removeEventListener('blur', refresh);
  };
}

const inactive = () => false;
const unsubscribeNothing = () => () => {};
const isActive = () => document.visibilityState === 'visible' && document.hasFocus() && !matchMedia(motionQuery).matches;

/** 主窗底板和导航玻璃共用前台状态，静态方案和辅助窗无需订阅。 */
export function useBackdropFlow(enabled: boolean) {
  return useSyncExternalStore(enabled ? subscribeActivity : unsubscribeNothing, enabled ? isActive : inactive);
}

function paint(canvas: HTMLCanvasElement, preset: BackdropPreset, theme: BackdropTheme, elapsed: number) {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;
  const safePreset = resolveBackdropPreset(preset);
  const { width, height } = canvas;
  const { base, colors } = backdropPresets[safePreset][theme];
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, width, height);

  if (safePreset === 'grid') {
    // 静态微格使用每个 CSS 像素一个采样点，缩放窗口时仍保持 24px 的间距。
    ctx.fillStyle = colors[0]!;
    for (let x = 0; x < width; x += 24) ctx.fillRect(x, 0, 1, height);
    for (let y = 0; y < height; y += 24) ctx.fillRect(0, y, width, 1);
    const glow = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, width * 0.6);
    glow.addColorStop(0, colors[1]!);
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
    return;
  }

  ctx.save();
  ctx.scale(width, height);
  colors.forEach((color, i) => {
    const spot = spots[i]!;
    const phase = elapsed * 2 * Math.PI / (20000 + 1700 * i);
    const x = spot.x + 0.11 * (Math.sin(phase + i) - Math.sin(i));
    const y = spot.y + 0.18 * (Math.sin(phase - i) + Math.sin(i));
    const radius = spot.radius + 0.04 * Math.sin(phase);
    const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
    light.addColorStop(0, color);
    light.addColorStop(1, color + '00');
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, 1, 1);
  });
  ctx.restore();
}

interface Props {
  preset: BackdropPreset;
  theme: BackdropTheme;
  /** 用户保存的偏好，在静态方案下也可随时调整。 */
  motion: boolean;
  /** 仅在前台且系统允许动画时启动帧循环。 */
  flowing: boolean;
}

export function OrbitBackdrop({ preset, theme, motion, flowing }: Props) {
  const safePreset = resolveBackdropPreset(preset);
  const ref = useRef<HTMLCanvasElement>(null);
  const elapsed = useRef(0);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    let previous = performance.now();
    let animation = 0;
    let refresh = 0;
    function redraw() {
      if (safePreset === 'grid') {
        canvas.width = canvas.clientWidth || 1;
        canvas.height = canvas.clientHeight || 1;
      }
      paint(canvas, safePreset, theme, elapsed.current);
      cancelAnimationFrame(refresh);
      refresh = requestAnimationFrame(() => {
        document.querySelectorAll('[data-glass-host]').forEach(host => host.dispatchEvent(new Event('glass-measure')));
      });
    }
    function tick(now: number) {
      if (now - previous >= 48) {
        elapsed.current += now - previous;
        previous = now;
        paint(canvas, safePreset, theme, elapsed.current);
        // 引擎按需唤醒，底板绘制新帧时仅刷新正在折射它的导航玻璃。
        document.querySelector('[data-orbit-nav-glass][data-glass-host], [data-orbit-nav-glass] > [data-glass-host]')?.dispatchEvent(new Event('glass-measure'));
      }
      animation = requestAnimationFrame(tick);
    }
    redraw();
    if (flowing) animation = requestAnimationFrame(tick);
    if (safePreset === 'grid') window.addEventListener('resize', redraw);
    return () => {
      cancelAnimationFrame(refresh);
      cancelAnimationFrame(animation);
      window.removeEventListener('resize', redraw);
    };
  }, [safePreset, theme, motion, flowing]);

  return <canvas ref={ref} className={styles.backdrop} data-glass-backdrop="" data-preset={safePreset}
    width={safePreset === 'grid' ? undefined : 240} height={safePreset === 'grid' ? undefined : 160} aria-hidden="true" />;
}
