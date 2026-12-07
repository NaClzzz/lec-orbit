/**
 * OrbitCompanion 小精灵 SVG 组件：
 * - 渲染与外环同心的纯色球体本体与原创双眼轮廓；
 * - 直接订阅主进程全局光标偏移事件驱动引擎，全程零 React 重渲染，在 active 为 true 时驱动眨眼、视线跟随与偶发小表情。
 */
import { useEffect, useRef, type JSX } from 'react';
import { getOrbitClient } from '@/services/orbitClient';
import { CompanionEngine } from './companionEngine';
import { COMPANION_EYE_SHAPES, eyeLoopToSmoothPath } from './eyeShapes';

/** OrbitCompanion 组件入参。 */
export interface OrbitCompanionProps {
  /** 是否处于可见的小精灵常态（非极简、非 Hover、非提醒、非展开时为 true）。 */
  active: boolean;
}

const INITIAL_LEFT_PATH = eyeLoopToSmoothPath(COMPANION_EYE_SHAPES.idle[0]);
const INITIAL_RIGHT_PATH = eyeLoopToSmoothPath(COMPANION_EYE_SHAPES.idle[1]);

/** 渲染桌面打卡浮窗的原创小精灵角色。 */
export function OrbitCompanion({ active }: OrbitCompanionProps): JSX.Element {
  const leftEyeRef = useRef<SVGPathElement | null>(null);
  const rightEyeRef = useRef<SVGPathElement | null>(null);
  const engineRef = useRef<CompanionEngine | null>(null);

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const engine = new CompanionEngine({
      reducedMotion: media.matches,
      onRender: ({ leftPath, rightPath }) => {
        leftEyeRef.current?.setAttribute('d', leftPath);
        rightEyeRef.current?.setAttribute('d', rightPath);
      },
    });
    engineRef.current = engine;

    const offGaze = getOrbitClient().floating.onCursorGaze((delta) => {
      engine.setCursorDelta(delta.dx, delta.dy);
    });

    const onMediaChange = (event: MediaQueryListEvent) => {
      engine.setReducedMotion(event.matches);
    };
    media.addEventListener('change', onMediaChange);
    return () => {
      offGaze();
      media.removeEventListener('change', onMediaChange);
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setActive(active);
  }, [active]);

  return (
    <svg viewBox="0 0 200 200" role="img" aria-label="Orbit Companion">
      <circle cx="100" cy="100" r="100" fill="var(--orb-body)" />
      <path ref={leftEyeRef} d={INITIAL_LEFT_PATH} fill="var(--orb-eye)" />
      <path ref={rightEyeRef} d={INITIAL_RIGHT_PATH} fill="var(--orb-eye)" />
    </svg>
  );
}
