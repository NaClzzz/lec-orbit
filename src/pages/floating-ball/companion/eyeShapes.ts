/**
 * OrbitCompanion 原创双眼矢量关键帧轮廓（viewBox 0 0 200 200，球心 100,100）：
 * - 每只眼睛由固定 16 个闭合采样点构成，确保任意两种表情之间可直接做逐点平滑插值；
 * - 全部点集为原创参数化生成，零第三方几何依赖。
 */

/** 二维点坐标 [x, y]。 */
export type Vec2 = readonly [number, number];

/** 单只眼睛的闭合采样点序列（固定 16 点）。 */
export type EyeLoop = readonly Vec2[];

/** 双眼轮廓对 [左眼, 右眼]。 */
export type EyePair = readonly [EyeLoop, EyeLoop];

/** 支持的小精灵表情类型。 */
export type CompanionMood = 'idle' | 'angry' | 'confused' | 'bored';

/** 偶发小表情候选列表。 */
export const COMPANION_TEMP_MOODS: readonly CompanionMood[] = ['angry', 'confused', 'bored'];

/** 每只眼睛的统一顶点数量。 */
export const EYE_POINT_COUNT = 16;

/** 根据圆心、半轴与超椭圆指数生成 16 点闭合眼形轮廓。 */
function createSuperellipseEye(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  power = 2.4,
  options?: {
    topFlatRatio?: number;
    browSlope?: number;
    tiltRad?: number;
  },
): EyeLoop {
  const pts: Vec2[] = [];
  const exp = 2 / power;
  const topFlatRatio = options?.topFlatRatio ?? 0;
  const browSlope = options?.browSlope ?? 0;
  const tilt = options?.tiltRad ?? 0;
  const cosT = Math.cos(tilt);
  const sinT = Math.sin(tilt);

  for (let i = 0; i < EYE_POINT_COUNT; i++) {
    const theta = (i / EYE_POINT_COUNT) * Math.PI * 2;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    let lx = Math.sign(c) * Math.pow(Math.abs(c), exp) * rx;
    let ly = Math.sign(s) * Math.pow(Math.abs(s), exp) * ry;

    // 压平上眼睑（用于 bored 半睁眼效果）
    if (topFlatRatio > 0 && ly < -ry * (1 - topFlatRatio)) {
      ly = -ry * (1 - topFlatRatio);
    }

    // 上眼睑斜切（用于 angry 皱眉效果，正值左高右低，负值右高左低）
    if (browSlope !== 0 && ly < 0) {
      const slopeLimit = browSlope * (lx / Math.max(1, rx)) * ry * 0.65 - ry * 0.25;
      if (ly < slopeLimit) {
        ly = slopeLimit;
      }
    }

    const rxPt = lx * cosT - ly * sinT;
    const ryPt = lx * sinT + ly * cosT;
    pts.push([Number((cx + rxPt).toFixed(2)), Number((cy + ryPt).toFixed(2))]);
  }
  return pts;
}

/** 各类情绪对应的原创双眼轮廓映射。 */
export const COMPANION_EYE_SHAPES: Record<CompanionMood, EyePair> = {
  // 常态：端正饱满的竖圆角胶囊双眼
  idle: [
    createSuperellipseEye(69, 100, 15.5, 25, 2.5),
    createSuperellipseEye(131, 100, 15.5, 25, 2.5),
  ],
  // 轻微生气：内侧眉峰下压、外侧上扬
  angry: [
    createSuperellipseEye(69, 102, 16.5, 22, 2.3, { browSlope: 0.72, tiltRad: 0.08 }),
    createSuperellipseEye(131, 102, 16.5, 22, 2.3, { browSlope: -0.72, tiltRad: -0.08 }),
  ],
  // 困惑：左眼略大圆润、右眼微微眯起形成趣味反差
  confused: [
    createSuperellipseEye(68, 97, 17, 25.5, 2.2),
    createSuperellipseEye(132, 103, 18, 11.5, 2.8, { tiltRad: -0.06 }),
  ],
  // 发呆/无聊：双眼半睁、上眼睑水平压平
  bored: [
    createSuperellipseEye(69, 103, 17.5, 19.5, 2.6, { topFlatRatio: 0.72 }),
    createSuperellipseEye(131, 103, 17.5, 19.5, 2.6, { topFlatRatio: 0.72 }),
  ],
};

/** 将闭合采样点序列转换为平滑的二次贝塞尔 SVG path 字符串。 */
export function eyeLoopToSmoothPath(loop: EyeLoop): string {
  const n = loop.length;
  if (n === 0) return '';
  const parts: string[] = [];
  const last = loop[n - 1]!;
  const first = loop[0]!;
  const startX = (last[0] + first[0]) / 2;
  const startY = (last[1] + first[1]) / 2;
  parts.push(`M ${startX.toFixed(2)} ${startY.toFixed(2)}`);

  for (let i = 0; i < n; i++) {
    const cur = loop[i]!;
    const next = loop[(i + 1) % n]!;
    const midX = (cur[0] + next[0]) / 2;
    const midY = (cur[1] + next[1]) / 2;
    parts.push(`Q ${cur[0].toFixed(2)} ${cur[1].toFixed(2)} ${midX.toFixed(2)} ${midY.toFixed(2)}`);
  }
  parts.push('Z');
  return parts.join(' ');
}
