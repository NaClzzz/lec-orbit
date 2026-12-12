"use client";

import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";

/** 火焰色彩渲染模式：auto 自动按背景亮度判断、glow 暗底发光、ink 亮底墨迹。 */
export type GlyphEmberMode = "auto" | "glow" | "ink";

/** GlyphEmber 对外暴露的命令式句柄。 */
export interface GlyphEmberHandle {
  /** 在归一化水平位置 x（0~1）处煽动一次火焰并迸发火星。 */
  stoke: (x?: number) => void;
}

/** GlyphEmber 符文火焰组件属性，与原 WebGL 版本保持完全兼容。 */
export interface GlyphEmberProps {
  colors?: [string, string];
  backgroundColor?: string;
  mode?: GlyphEmberMode;
  charset?: string;
  fontFamily?: string;
  glyphSize?: number;
  spacing?: number;
  height?: number;
  fuel?: number;
  turbulence?: number;
  wind?: number;
  flicker?: number;
  sparks?: number;
  smoke?: number;
  pulse?: number;
  speed?: number;
  glow?: number;
  intensity?: number;
  interactive?: boolean;
  snuff?: boolean;
  snuffRadius?: number;
  snuffStrength?: number;
  clickStoke?: boolean;
  stokeStrength?: number;
  paused?: boolean;
  quality?: number;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

/** 内部规范化后的运行时渲染参数。 */
interface Settings {
  colors: [string, string];
  rawBackgroundColor: string;
  backgroundColor: string;
  mode: GlyphEmberMode;
  charset: string;
  fontFamily: string;
  glyphSize: number;
  spacing: number;
  height: number;
  fuel: number;
  turbulence: number;
  wind: number;
  flicker: number;
  sparks: number;
  smoke: number;
  pulse: number;
  speed: number;
  glow: number;
  intensity: number;
  interactive: boolean;
  snuff: boolean;
  snuffRadius: number;
  snuffStrength: number;
  clickStoke: boolean;
  stokeStrength: number;
  paused: boolean;
  quality: number;
  reduced: boolean;
}

/** Canvas 2D 火焰控制器生命周期接口。 */
interface Controller {
  /** 同步最新 React props 到渲染器并按需重绘。 */
  sync: () => void;
  /** 销毁动画循环、事件监听与画布资源。 */
  destroy: () => void;
  /** 在归一化水平位置 x（0~1）触发一次火焰煽动。 */
  stoke: (x: number) => void;
}

/** 单次火焰煽动脉冲记录。 */
interface StokePulse {
  x: number;
  time: number;
  strength: number;
  width: number;
}

/** 火焰物理模拟网格双缓冲数据。 */
interface SimulationGrid {
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
  heatCurr: Float32Array;
  heatNext: Float32Array;
  smokeCurr: Float32Array;
  smokeNext: Float32Array;
  sparks: Float32Array;
  stokeRow: Float32Array;
}

/** 预计算的火星粒子种子数据。 */
interface SparkSeed {
  kind: number;
  lagIndex: number;
  s1: number;
  s2: number;
}

/** 预计算的火焰/火星/烟雾调色板缓存，避免逐格重复做 Oklab 变换。 */
interface ColorPalette {
  key: string;
  ink: boolean;
  backgroundCss: string;
  flameRgb: string[];
  flameAlpha: Float32Array;
  sparkRgb: string[];
  sparkAlpha: Float32Array;
  smokeRgb: string;
  smokeAlpha: Float32Array;
}

const STOKES = 4;
const IDLE_SPARKS = 72;
const BURST_SPARKS = 42;
const SIM_STEP = 1 / 30;
const TARGET_FRAME_MS = 1000 / 30;
const MAX_GRID_CELLS = 7200;
const WARMUP_TOTAL_STEPS = 30;
const WARMUP_MAX_STEPS_PER_FRAME = 6;
const WARMUP_BUDGET_MS = 4;
const PALETTE_STEPS = 128;
const SPARK_PALETTE_STEPS = 32;
const SMOKE_PALETTE_STEPS = 32;
const SPARK_GLYPHS = ["·", "+", "*"] as const;
const DEFAULT_CHARSET = " .'`^\",:;Il!i><~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$";
const DEFAULT_FONT = 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

/** 订阅系统“减少动态效果”媒体查询变化。 */
const subscribeToMotion = (notify: () => void) => {
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
};

/** 读取当前系统是否偏好减少动态效果。 */
const readMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** 将数值限制在 [min, max] 区间内。 */
const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/** GLSL 等价小数部分函数 fract(x) = x - floor(x)。 */
const fract = (value: number) => value - Math.floor(value);

/** GLSL 等价平滑阶跃函数 smoothstep(edge0, edge1, x)。 */
const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** 线性插值。 */
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** 复用离屏 2D 上下文用于规范化解析任意 CSS 颜色字符串。 */
let colorContext: CanvasRenderingContext2D | null = null;

/** 将 CSS 颜色字符串解析为归一化 sRGB 三元组 [r, g, b]。 */
const parseColor = (value: string, fallback: [number, number, number]): [number, number, number] => {
  if (!colorContext) colorContext = document.createElement("canvas").getContext("2d");
  if (!colorContext) return fallback;
  colorContext.fillStyle = "#010203";
  colorContext.fillStyle = value;
  const read = String(colorContext.fillStyle);
  if (read === "#010203" && value.trim().toLowerCase() !== "#010203") return fallback;
  if (read.startsWith("#")) {
    const hex = read.slice(1);
    return [
      parseInt(hex.slice(0, 2), 16) / 255,
      parseInt(hex.slice(2, 4), 16) / 255,
      parseInt(hex.slice(4, 6), 16) / 255,
    ];
  }
  const parts = read.match(/[\d.]+/g);
  if (!parts || parts.length < 3) return fallback;
  if (parts.length >= 4 && Number(parts[3]) === 0) return fallback;
  return [Number(parts[0]) / 255, Number(parts[1]) / 255, Number(parts[2]) / 255];
};

/** sRGB 通道值转线性光空间。 */
const toLinear = (value: number) =>
  value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);

/** 线性光空间通道值编码回 sRGB（0~1）。 */
const linearToSrgb = (value: number) => {
  const c = clamp(value, 0, 1);
  return c < 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
};

/** sRGB 三元组转 Oklab 色彩空间。 */
const toOklab = ([r, g, b]: [number, number, number]): [number, number, number] => {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};

/** Oklab 色彩空间转线性 RGB 三元组。 */
const labToLinear = (L: number, a: number, b: number): [number, number, number] => {
  let l = L + 0.3963377774 * a + 0.2158037573 * b;
  let m = L - 0.1055613458 * a - 0.0638541728 * b;
  let s = L - 0.0894841775 * a - 1.291485548 * b;
  l = l * l * l;
  m = m * m * m;
  s = s * s * s;
  return [
    Math.max(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, 0),
    Math.max(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, 0),
    Math.max(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s, 0),
  ];
};

/** 将归一化 sRGB 通道（0~1）格式化为整数 rgb() 字符串。 */
const formatRgb = (r: number, g: number, b: number) =>
  `rgb(${Math.round(clamp(r, 0, 1) * 255)}, ${Math.round(clamp(g, 0, 1) * 255)}, ${Math.round(clamp(b, 0, 1) * 255)})`;

/** 2D 确定性伪随机哈希，对应原 GLSL hash(vec2)。 */
const hash2 = (px: number, py: number) => {
  let x = fract(px * 0.1031);
  let y = fract(py * 0.1031);
  let z = fract(px * 0.1031);
  const d = x * (y + 33.33) + y * (z + 33.33) + z * (x + 33.33);
  x += d;
  y += d;
  z += d;
  return fract((x + y) * z);
};

/** 3D 确定性伪随机哈希，对应原 GLSL hash(vec3) 用于字符闪烁抖动。 */
const hash3 = (px: number, py: number, pz: number) => {
  let x = fract(px * 0.1031);
  let y = fract(py * 0.103);
  let z = fract(pz * 0.0973);
  const d = x * (y + 33.33) + y * (x + 33.33) + z * (z + 33.33);
  x += d;
  y += d;
  z += d;
  return fract((x + y) * z);
};

/** 2D 五次平滑价值噪声，对应原 GLSL noise(vec2)。 */
const noise2 = (px: number, py: number) => {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return mix(mix(a, b, ux), mix(c, d, ux), uy);
};

/** 两倍频分形布朗运动噪声，对应原 GLSL fbm(vec2)。 */
const fbm2 = (px: number, py: number) =>
  0.66 * noise2(px, py) + 0.34 * noise2(px * 2.07 + 13.1, py * 2.07 + 13.1);

/** 按字符实际墨水面积从小到大排序字符表，低温用稀疏符号、高温用致密符号。 */
const sortCharsetByInk = (charset: string, fontFamily: string): string[] => {
  const ramp = Array.from(new Set(Array.from(charset))).slice(0, 180);
  if (ramp.length < 2) ramp.push(".", "#");
  const cell = 24;
  const measure = document.createElement("canvas");
  measure.width = cell;
  measure.height = cell;
  const probe = measure.getContext("2d", { willReadFrequently: true });
  if (!probe) return ramp;
  const font = `600 ${Math.round(cell * 0.8)}px ${fontFamily}`;
  probe.textAlign = "center";
  probe.textBaseline = "middle";
  probe.font = font;

  const weighted = ramp.map((character) => {
    probe.fillStyle = "#000000";
    probe.fillRect(0, 0, cell, cell);
    probe.fillStyle = "#ffffff";
    probe.fillText(character, cell / 2, cell / 2);
    const data = probe.getImageData(0, 0, cell, cell).data;
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) ink += data[i];
    return { character, ink };
  });
  weighted.sort((a, b) => a.ink - b.ink);
  return weighted.map((item) => item.character);
};

/** 生成与原 WebGL 版本同源的火星粒子随机种子序列。 */
const buildSparkSeeds = (): SparkSeed[] => {
  let state = 131;
  const nextRand = () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
  const seeds: SparkSeed[] = [];
  const pushGroup = (kind: number, count: number) => {
    for (let i = 0; i < count; i++) {
      const s1 = nextRand();
      const s2 = nextRand();
      seeds.push({ kind, lagIndex: 0, s1, s2 });
      seeds.push({ kind, lagIndex: 1, s1, s2 });
    }
  };
  pushGroup(0, IDLE_SPARKS);
  for (let k = 1; k <= STOKES; k++) pushGroup(k, BURST_SPARKS);
  return seeds;
};

/** 在 Oklab 色彩空间插值计算指定热力等级 t（0~1）的线性火焰色。 */
const sampleFlameLinear = (
  t: number,
  body: [number, number, number],
  core: [number, number, number],
  ink: boolean,
): [number, number, number] => {
  const deepL = body[0] * 0.38;
  const deepA = body[1] * 0.8;
  const deepB = body[2] * 0.8;
  const whiteL = ink ? core[0] * 0.75 : 0.97;
  const whiteA = ink ? core[1] * 1.1 : core[1] * 0.22;
  const whiteB = ink ? core[2] * 1.1 : core[2] * 0.22;

  let L: number;
  let a: number;
  let b: number;
  if (t < 0.45) {
    const k = smoothstep(0, 0.45, t);
    L = mix(deepL, body[0], k);
    a = mix(deepA, body[1], k);
    b = mix(deepB, body[2], k);
  } else if (t < 0.86) {
    const k = smoothstep(0.45, 0.86, t);
    L = mix(body[0], core[0], k);
    a = mix(body[1], core[1], k);
    b = mix(body[2], core[2], k);
  } else {
    const k = smoothstep(0.86, 1, t);
    L = mix(core[0], whiteL, k);
    a = mix(core[1], whiteA, k);
    b = mix(core[2], whiteB, k);
  }
  return labToLinear(L, a, b);
};

/** 将线性色与能量值按 glow（曝光漂白）或 ink（墨迹覆盖）模式转换为 sRGB 颜色与不透明度。 */
const toneMapGlyph = (
  linearColor: [number, number, number],
  energy: number,
  exposure: number,
  ink: boolean,
): { rgb: string; alpha: number } => {
  if (ink) {
    const cover = clamp(1 - Math.exp(-energy * exposure * 1.4), 0, 0.95);
    const r = linearToSrgb(clamp(linearColor[0] * 0.85, 0, 1));
    const g = linearToSrgb(clamp(linearColor[1] * 0.85, 0, 1));
    const b = linearToSrgb(clamp(linearColor[2] * 0.85, 0, 1));
    return { rgb: formatRgb(r, g, b), alpha: cover };
  }
  const lr = linearColor[0] * energy * exposure;
  const lg = linearColor[1] * energy * exposure;
  const lb = linearColor[2] * energy * exposure;
  let er = 1 - Math.exp(-lr);
  let eg = 1 - Math.exp(-lg);
  let eb = 1 - Math.exp(-lb);
  const peak = Math.max(er, eg, eb);
  const whiten = smoothstep(0.75, 1, peak) * 0.35;
  er = mix(er, peak, whiten);
  eg = mix(eg, peak, whiten);
  eb = mix(eb, peak, whiten);
  return {
    rgb: formatRgb(linearToSrgb(er), linearToSrgb(eg), linearToSrgb(eb)),
    alpha: 1,
  };
};

/** 解析背景色（支持 CSS var()，并在主题切换后读取元素当前真实计算背景色）。 */
const resolveBackgroundColor = (root: HTMLDivElement | null, rawColor: string) => {
  if (!rawColor.startsWith("var(") || !root) return rawColor;
  const computed = getComputedStyle(root).backgroundColor;
  return computed || rawColor;
};

/** 计算调色板缓存键，命中时跳过整张 Oklab 调色板重建。 */
const getPaletteKey = (settings: Settings) =>
  [
    settings.colors[0],
    settings.colors[1],
    settings.backgroundColor,
    settings.mode,
    clamp(settings.intensity, 0, 4).toFixed(3),
  ].join("|");

/** 基于当前主题、颜色和曝光参数预计算整张渲染调色板 LUT。 */
const buildColorPalette = (settings: Settings, key: string): ColorPalette => {
  const fallbackBg: [number, number, number] = settings.mode === "ink" ? [1, 1, 1] : [0.04, 0.04, 0.04];
  const background = parseColor(settings.backgroundColor, fallbackBg);
  const luminance = 0.2126 * background[0] + 0.7152 * background[1] + 0.0722 * background[2];
  const ink = settings.mode === "ink" || (settings.mode === "auto" && luminance > 0.5);
  const exposure = (ink ? 5 : 1.05) * clamp(settings.intensity, 0, 4);

  const body = toOklab(parseColor(settings.colors[0], [0.48, 0.24, 1]));
  const core = toOklab(parseColor(settings.colors[1], [1, 0.5, 0.85]));

  const flameRgb: string[] = new Array(PALETTE_STEPS);
  const flameAlpha = new Float32Array(PALETTE_STEPS);
  for (let i = 0; i < PALETTE_STEPS; i++) {
    const level = i / (PALETTE_STEPS - 1);
    const linear = sampleFlameLinear(level, body, core, ink);
    const energy = smoothstep(0.05, 0.12, level) * (0.1 + 1.1 * Math.pow(level, 1.8));
    const mapped = toneMapGlyph(linear, energy, exposure, ink);
    flameRgb[i] = mapped.rgb;
    flameAlpha[i] = mapped.alpha;
  }

  const sparkBaseLinear = ink
    ? sampleFlameLinear(0.7, body, core, true)
    : labToLinear(Math.min(core[0] + 0.12, 0.98), core[1] * 0.6, core[2] * 0.6);
  const sparkRgb: string[] = new Array(SPARK_PALETTE_STEPS);
  const sparkAlpha = new Float32Array(SPARK_PALETTE_STEPS);
  for (let i = 0; i < SPARK_PALETTE_STEPS; i++) {
    const spark = (i / (SPARK_PALETTE_STEPS - 1)) * 1.4;
    const energy = spark * 1.25;
    const mapped = toneMapGlyph(sparkBaseLinear, energy, exposure, ink);
    sparkRgb[i] = mapped.rgb;
    sparkAlpha[i] = mapped.alpha;
  }

  const smokeLinear = labToLinear(ink ? 0.45 : 0.62, body[1] * 0.16, body[2] * 0.16);
  const smokeRgb = ink
    ? formatRgb(
        linearToSrgb(clamp(smokeLinear[0] * 0.85, 0, 1)),
        linearToSrgb(clamp(smokeLinear[1] * 0.85, 0, 1)),
        linearToSrgb(clamp(smokeLinear[2] * 0.85, 0, 1)),
      )
    : formatRgb(
        linearToSrgb(smokeLinear[0]),
        linearToSrgb(smokeLinear[1]),
        linearToSrgb(smokeLinear[2]),
      );
  const smokeAlpha = new Float32Array(SMOKE_PALETTE_STEPS);
  for (let i = 0; i < SMOKE_PALETTE_STEPS; i++) {
    const haze = (i / (SMOKE_PALETTE_STEPS - 1)) * 0.42;
    const energy = haze * 0.6;
    if (ink) {
      smokeAlpha[i] = clamp(1 - Math.exp(-energy * exposure * 1.4), 0, 0.95);
    } else {
      smokeAlpha[i] = clamp(1 - Math.exp(-energy * exposure * 1.15), 0, 0.85);
    }
  }

  return {
    key,
    ink,
    backgroundCss: formatRgb(background[0], background[1], background[2]),
    flameRgb,
    flameAlpha,
    sparkRgb,
    sparkAlpha,
    smokeRgb,
    smokeAlpha,
  };
};

/** 对浮点场做 ClampToEdge 双线性采样，与 WebGL LinearFilter 纹理采样保持一致。 */
const sampleBilinear = (
  field: Float32Array,
  cols: number,
  rows: number,
  x: number,
  y: number,
) => {
  const sx = clamp(x, 0, cols - 1);
  const sy = clamp(y, 0, rows - 1);
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const x1 = x0 + 1 < cols ? x0 + 1 : x0;
  const y1 = y0 + 1 < rows ? y0 + 1 : y0;
  const tx = sx - x0;
  const ty = sy - y0;
  const row0 = y0 * cols;
  const row1 = y1 * cols;
  const top = field[row0 + x0] + (field[row0 + x1] - field[row0 + x0]) * tx;
  const bottom = field[row1 + x0] + (field[row1 + x1] - field[row1 + x0]) * tx;
  return top + (bottom - top) * ty;
};

/** 创建纯 Canvas 2D 符文火焰渲染控制器。 */
const createEmber = (
  root: HTMLDivElement,
  settingsRef: { current: Settings },
): Controller | null => {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.position = "absolute";
  canvas.style.inset = "0";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  canvas.style.pointerEvents = "none";

  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return null;
  root.prepend(canvas);

  const glyphCanvas = document.createElement("canvas");
  const glyphCtx = glyphCanvas.getContext("2d");
  const bloomNearCanvas = document.createElement("canvas");
  const bloomNearCtx = bloomNearCanvas.getContext("2d");
  const bloomFarCanvas = document.createElement("canvas");
  const bloomFarCtx = bloomFarCanvas.getContext("2d");

  const sparkSeeds = buildSparkSeeds();
  const stokes: StokePulse[] = Array.from({ length: STOKES }, () => ({
    x: 0,
    time: -100,
    strength: 0,
    width: 1,
  }));
  const hover = {
    x: -100,
    y: -100,
    vx: 0,
    vy: 0,
    goalX: -100,
    goalY: -100,
    amount: 0,
    inside: false,
    placed: false,
  };

  let grid: SimulationGrid | null = null;
  let gridKey = "";
  let glyphs: string[] = [];
  let glyphKey = "";
  let palette: ColorPalette | null = null;
  let destroyed = false;
  let raf = 0;
  let warmupRaf = 0;
  let warmupRemaining = 0;
  let lastTick = 0;
  let lastFrame = 0;
  let visible = true;
  let sized = false;
  let simTime = 30;
  let carry = 0;
  let width = 1;
  let height = 1;
  let pixelRatio = 1;
  let canvasW = 1;
  let canvasH = 1;
  let stokeSlot = 0;

  /** 确保按墨水密度排序后的字符集与当前字体/字符集配置同步。 */
  const ensureGlyphs = () => {
    const settings = settingsRef.current;
    const charset = String(settings.charset ?? "") || DEFAULT_CHARSET;
    const font = String(settings.fontFamily ?? "") || DEFAULT_FONT;
    const key = `${charset}|${font}`;
    if (key === glyphKey && glyphs.length > 0) return;
    glyphKey = key;
    glyphs = sortCharsetByInk(charset, font);
  };

  /** 确保颜色调色板 LUT 与当前主题、色值及曝光参数同步。 */
  const ensurePalette = () => {
    const settings = settingsRef.current;
    const key = getPaletteKey(settings);
    if (palette && palette.key === key) return;
    palette = buildColorPalette(settings, key);
  };

  /** 计算火焰上升速度、冷却率、侧风与湍流系数。 */
  const computePhysics = () => {
    const settings = settingsRef.current;
    const rows = grid ? grid.rows : 1;
    const reach = clamp(settings.height, 0.1, 1.2) * rows;
    const rise = (reach / 1.15) * clamp(settings.speed, 0, 4);
    return {
      rise,
      cool: (2.6 * rise) / Math.max(reach, 1),
      wind: clamp(settings.wind, -1, 1) * rise * 0.55,
      turbulence: clamp(settings.turbulence, 0, 2) * rise * 0.9,
    };
  };

  /** 推进一步热力与烟雾平流流体模拟。 */
  const simulate = (dt: number) => {
    if (!grid) return;
    const settings = settingsRef.current;
    const motion = computePhysics();
    const { cols, rows, heatCurr, heatNext, smokeCurr, smokeNext, stokeRow } = grid;
    const breath =
      1 +
      clamp(settings.pulse, 0, 1) *
        0.35 *
        Math.sin(simTime * 0.9) *
        Math.sin(simTime * 0.37 + 1.3);
    const fuel = clamp(settings.fuel, 0, 2) * breath;
    const smokeRate = clamp(settings.smoke, 0, 1) * 0.22;
    const smokeDecay = Math.exp(-dt * 0.55);
    const snuffRadius = Math.max(clamp(settings.snuffRadius, 10, 400) / grid.cellH, 1);
    const snuffStrength = hover.amount * clamp(settings.snuffStrength, 0, 1);
    const hasSnuff = snuffStrength > 1e-4;
    const driftY = -simTime * 0.55;
    const patchTimeShift = simTime * motion.rise * 0.075;
    const grainBucket = Math.floor(simTime * 30);

    // 预计算每一列的煽动强度，避免在二维循环内重复遍历 STOKES。
    for (let col = 0; col < cols; col++) {
      const px = col + 0.5;
      let total = 0;
      for (let k = 0; k < STOKES; k++) {
        const s = stokes[k];
        if (s.strength <= 0) continue;
        const age = simTime - s.time;
        if (age < 0 || age > 4) continue;
        const g = (px - s.x) / s.width;
        total += s.strength * Math.exp(-g * g) * smoothstep(0, 0.12, age) * Math.exp(-age / 0.9);
      }
      stokeRow[col] = total;
    }

    for (let row = 0; row < rows; row++) {
      const py = row + 0.5;
      const rowOffset = row * cols;

      if (py < 2) {
        // 底部两行作为火床热源。
        for (let col = 0; col < cols; col++) {
          const px = col + 0.5;
          const bed = 0.52 + 0.62 * fbm2(px * 0.05 + simTime * 0.22, simTime * 0.4);
          const grain = hash2(px, grainBucket);
          const nextHeat = fuel * bed * (0.82 + 0.36 * grain) * (1 + 0.25 * stokeRow[col]);
          heatNext[rowOffset + col] = nextHeat > 1 ? 1 : nextHeat;
          smokeNext[rowOffset + col] = 0;
        }
        continue;
      }

      const gust = 0.75 + 0.5 * noise2(simTime * 0.18, py * 0.015);
      const baseWind = motion.wind * gust;
      const pyScaled = py * 0.075;
      const pyCurl = pyScaled + driftY;
      const pyPatch = pyScaled - patchTimeShift;

      for (let col = 0; col < cols; col++) {
        const idx = rowOffset + col;
        const px = col + 0.5;
        const stoke = stokeRow[col];
        const lift = stoke < 1.5 ? stoke : 1.5;
        const warm = clamp(heatCurr[idx], 0, 1.2);
        const pxScaled = px * 0.075;

        // 旋度湍流 curl(p * 0.075, uTime)。
        const n = fbm2(pxScaled, pyCurl + 0.5);
        const s = fbm2(pxScaled, pyCurl - 0.5);
        const r = fbm2(pxScaled + 0.5, pyCurl);
        const l = fbm2(pxScaled - 0.5, pyCurl);
        const swirlScale = motion.turbulence * (0.35 + 0.65 * warm) * (1 + 0.7 * lift);
        const vx = baseWind + (n - s) * swirlScale;
        const vy = motion.rise * (0.55 + 0.6 * warm) * (1 + 1.1 * lift) + (l - r) * swirlScale;

        const srcX = col - vx * dt;
        const srcY = row - vy * dt;
        let heat = sampleBilinear(heatCurr, cols, rows, srcX, srcY);
        let smoke = sampleBilinear(smokeCurr, cols, rows, srcX, srcY);

        const patches = fbm2(pxScaled, pyPatch);
        const cool = (motion.cool * mix(0.4, 2.3, smoothstep(0.32, 0.78, patches))) / (1 + 0.45 * lift);
        const cooled = heat * (1 - Math.exp(-cool * dt));
        heat -= cooled;
        smoke += cooled * smokeRate;

        if (hasSnuff) {
          const dx = px - hover.x;
          const dy = py - hover.y;
          const dist = Math.hypot(dx, dy) / snuffRadius;
          const douse = snuffStrength * Math.exp(-dist * dist);
          const doused = heat * (1 - Math.exp(-douse * 9 * dt));
          heat -= doused;
          smoke += doused * 0.85;
        }

        const decayedSmoke = smoke * smokeDecay;
        heatNext[idx] = heat > 0 ? heat : 0;
        smokeNext[idx] = decayedSmoke > 1 ? 1 : decayedSmoke;
      }
    }

    // 交换双缓冲引用。
    grid.heatCurr = heatNext;
    grid.heatNext = heatCurr;
    grid.smokeCurr = smokeNext;
    grid.smokeNext = smokeCurr;
  };

  /** 取消挂起中的分帧预热任务。 */
  const cancelWarmup = () => {
    if (warmupRaf) {
      cancelAnimationFrame(warmupRaf);
      warmupRaf = 0;
    }
  };

  /** 为首次创建的模拟网格填充单遍解析近似初始火场，避免首帧空白。 */
  const seedInitialFlame = (target: SimulationGrid) => {
    const settings = settingsRef.current;
    const { cols, rows, heatCurr, smokeCurr } = target;
    const reachRows = Math.max(clamp(settings.height, 0.1, 1.2) * rows, 2);
    const fuel = clamp(settings.fuel, 0, 2);
    const smokeRate = clamp(settings.smoke, 0, 1) * 0.22;

    for (let row = 0; row < rows; row++) {
      const rowOffset = row * cols;
      const heightRatio = row / reachRows;
      for (let col = 0; col < cols; col++) {
        const wave = 0.62 + 0.56 * fbm2(col * 0.08 + simTime * 0.2, row * 0.06);
        const decay = Math.exp(-heightRatio * (2.2 / Math.max(wave, 0.45)));
        const heat =
          row < 2
            ? clamp(fuel * (0.65 + 0.35 * wave), 0, 1)
            : clamp(fuel * decay * wave, 0, 1);
        heatCurr[rowOffset + col] = heat;
        smokeCurr[rowOffset + col] =
          row >= 2 ? clamp((1 - heat) * decay * smokeRate * 1.4, 0, 0.45) : 0;
      }
    }
  };

  /** 在容器缩放重建网格时双线性重采样保留原有热力与烟雾场，避免重跑预热。 */
  const resampleGrid = (prev: SimulationGrid, next: SimulationGrid) => {
    const maxNextCol = Math.max(next.cols - 1, 1);
    const maxNextRow = Math.max(next.rows - 1, 1);
    const maxPrevCol = Math.max(prev.cols - 1, 0);
    const maxPrevRow = Math.max(prev.rows - 1, 0);

    for (let row = 0; row < next.rows; row++) {
      const srcY = (row / maxNextRow) * maxPrevRow;
      const rowOffset = row * next.cols;
      for (let col = 0; col < next.cols; col++) {
        const srcX = (col / maxNextCol) * maxPrevCol;
        next.heatCurr[rowOffset + col] = sampleBilinear(prev.heatCurr, prev.cols, prev.rows, srcX, srcY);
        next.smokeCurr[rowOffset + col] = sampleBilinear(prev.smokeCurr, prev.cols, prev.rows, srcX, srcY);
      }
    }
  };

  /** 在单帧时间预算内分片推进预热步数，避免主线程长任务阻塞。 */
  const advanceWarmupSlice = (budgetMs: number, maxSteps: number) => {
    if (!grid || warmupRemaining <= 0) return 0;
    const start = performance.now();
    let steps = 0;
    while (warmupRemaining > 0 && steps < maxSteps) {
      simTime += SIM_STEP;
      simulate(SIM_STEP);
      warmupRemaining -= 1;
      steps += 1;
      if (performance.now() - start >= budgetMs) break;
    }
    return steps;
  };

  /** 在暂停或减少动态模式下，将剩余预热拆到后续帧执行并随时可取消。 */
  const scheduleWarmup = () => {
    const settings = settingsRef.current;
    const animating = !settings.paused && !settings.reduced;
    if (destroyed || animating || warmupRaf || warmupRemaining <= 0 || !sized || !visible || document.hidden) {
      return;
    }
    warmupRaf = requestAnimationFrame(() => {
      warmupRaf = 0;
      if (destroyed || !sized || !visible || document.hidden || warmupRemaining <= 0) return;
      const moved = advanceWarmupSlice(WARMUP_BUDGET_MS, WARMUP_MAX_STEPS_PER_FRAME);
      if (moved > 0) render();
      if (warmupRemaining > 0) scheduleWarmup();
    });
  };

  /** 根据画布尺寸与字号初始化或重建模拟网格，缩放时重采样续接并分帧完成预热。 */
  const ensureGrid = () => {
    const settings = settingsRef.current;
    let size = clamp(settings.glyphSize, 5, 48) * pixelRatio;
    let cellH = size * 1.02;
    let cellW = size * 0.62 * clamp(settings.spacing, 0.6, 3);
    let cols = Math.max(1, Math.ceil(canvasW / cellW));
    let rows = Math.max(1, Math.ceil(canvasH / cellH));

    // 超大卡片/全屏时适度缩放网格上限，避免 CPU 模拟超时。
    if (cols * rows > MAX_GRID_CELLS) {
      const scale = Math.sqrt((cols * rows) / MAX_GRID_CELLS);
      size *= scale;
      cellH *= scale;
      cellW *= scale;
      cols = Math.max(1, Math.ceil(canvasW / cellW));
      rows = Math.max(1, Math.ceil(canvasH / cellH));
    }

    const key = [cols, rows, cellW.toFixed(3), cellH.toFixed(3)].join("|");
    if (key === gridKey && grid) return;
    gridKey = key;

    // 尺寸连续变化时立即取消旧的挂起预热。
    cancelWarmup();
    const prevGrid = grid;
    const total = cols * rows;
    grid = {
      cols,
      rows,
      cellW,
      cellH,
      heatCurr: new Float32Array(total),
      heatNext: new Float32Array(total),
      smokeCurr: new Float32Array(total),
      smokeNext: new Float32Array(total),
      sparks: new Float32Array(total),
      stokeRow: new Float32Array(cols),
    };

    if (prevGrid) {
      resampleGrid(prevGrid, grid);
      warmupRemaining = Math.min(warmupRemaining, WARMUP_MAX_STEPS_PER_FRAME);
    } else {
      seedInitialFlame(grid);
      warmupRemaining = WARMUP_TOTAL_STEPS;
      advanceWarmupSlice(WARMUP_BUDGET_MS, 4);
    }

    if (warmupRemaining > 0) {
      scheduleWarmup();
    }
  };

  /** 将常驻火星与煽动爆发火星光栅化到网格缓冲中。 */
  const updateSparks = () => {
    if (!grid) return;
    const settings = settingsRef.current;
    const { cols, rows, sparks } = grid;
    sparks.fill(0);
    if (settings.reduced) return;

    const amount = clamp(settings.sparks, 0, 1);
    const motion = computePhysics();
    for (let i = 0; i < sparkSeeds.length; i++) {
      const seed = sparkSeeds[i];
      const lag = seed.lagIndex * 0.07;
      let px = -10;
      let py = -10;
      let bright = 0;

      if (seed.kind === 0) {
        if (amount <= 0) continue;
        const period = 1.8 + 1.8 * seed.s1;
        const phase = (simTime + seed.s2 * 17 * period) / period;
        const cycle = Math.floor(phase);
        const age = (phase - cycle) * period - lag;
        if (age < 0) continue;
        const alive = hash2(seed.s1 * 91, cycle) <= amount * 0.8;
        if (!alive) continue;
        const x0 = hash2(cycle * 1.7, seed.s2 * 53) * cols;
        const lift = motion.rise * (1.1 + 0.9 * seed.s2) * 1.5;
        py = 1.5 + lift * (1 - Math.exp(-age / 1.5));
        px =
          x0 +
          motion.wind * age * 1.1 +
          Math.sin(age * (2 + 3 * seed.s2) + seed.s1 * 6.2831853) * (0.6 + age);
        bright = (1 - age / period) * smoothstep(0, 0.08, age);
      } else {
        const stoke = stokes[seed.kind - 1];
        const age = simTime - stoke.time - lag;
        if (stoke.strength <= 0 || age <= 0 || age >= 2.6) continue;
        const angle = (seed.s1 - 0.5) * 1.4;
        const lift = motion.rise * (1.4 + 1.9 * seed.s2) * (0.7 + 0.3 * stoke.strength) * 1.2;
        const travel = lift * (1 - Math.exp(-age / 1.2));
        px = stoke.x + (seed.s2 - 0.5) * stoke.width * 0.9 + Math.sin(angle) * travel + motion.wind * age;
        py = 1.5 + Math.cos(angle) * travel;
        bright = (1 - age / 2.6) * smoothstep(0, 0.05, age) * Math.min(stoke.strength, 1.5);
      }

      const vBright = bright * (1 - seed.lagIndex * 0.45);
      if (vBright <= 0.01) continue;
      const col = Math.floor(px);
      const row = Math.floor(py);
      if (col < 0 || col >= cols || row < 0 || row >= rows) continue;
      sparks[row * cols + col] += vBright;
    }
  };

  /** 渲染清晰字符层、双级低分辨率泛光层并合成到主画布。 */
  const render = () => {
    if (!glyphCtx || !sized) return;
    ensureGlyphs();
    ensureGrid();
    ensurePalette();
    if (!grid || !palette) return;

    updateSparks();
    const settings = settingsRef.current;
    const { cols, rows, cellW, cellH, heatCurr, smokeCurr, sparks } = grid;
    const flicker = settings.reduced ? 0 : clamp(settings.flicker, 0, 1);
    const beat = Math.floor(simTime * (3 + 21 * flicker));
    const jitterAmp = 0.06 + 0.3 * flicker;
    const glyphCount = glyphs.length;
    const fontFamily = String(settings.fontFamily ?? "") || DEFAULT_FONT;
    const fontPx = Math.max(7, Math.round(cellH * 1.02));

    // 1. 绘制透明背景的清晰字符层。
    glyphCtx.clearRect(0, 0, canvasW, canvasH);
    glyphCtx.font = `600 ${fontPx}px ${fontFamily}`;
    glyphCtx.textAlign = "center";
    glyphCtx.textBaseline = "middle";

    let lastFill = "";
    let lastAlpha = -1;
    const setPaint = (rgb: string, alpha: number) => {
      if (rgb !== lastFill) {
        glyphCtx.fillStyle = rgb;
        lastFill = rgb;
      }
      if (alpha !== lastAlpha) {
        glyphCtx.globalAlpha = alpha;
        lastAlpha = alpha;
      }
    };

    const reachSpan = Math.max(clamp(settings.height, 0.1, 1.2) * 1.25, 0.25);
    const maxRowIndex = Math.max(rows - 1, 1);

    for (let row = 0; row < rows; row++) {
      const rowOffset = row * cols;
      // 模拟坐标 row=0 在底部，映射到 Canvas 2D 底部往上生长。
      const drawY = canvasH - (row + 0.5) * cellH;
      // 浅色模式按火焰高度从下往上平滑衰减透明度，使火焰顶部自然羽化融入卡片底色。
      let inkFade = 1;
      let inkSparkFade = 1;
      if (palette.ink) {
        const heightProgress = clamp(row / maxRowIndex / reachSpan, 0, 1);
        inkFade = 0.05 + 0.95 * Math.pow(1 - heightProgress, 1.45);
        inkSparkFade = 0.12 + 0.88 * inkFade;
      }

      for (let col = 0; col < cols; col++) {
        const idx = rowOffset + col;
        const spark = sparks[idx];
        const heat = heatCurr[idx] > 0 ? heatCurr[idx] : 0;
        const drawX = (col + 0.5) * cellW;

        if (spark > 0.12) {
          const sparkGlyphIdx = Math.min(2, Math.max(0, Math.floor(spark * 3)));
          const palIdx = Math.min(
            SPARK_PALETTE_STEPS - 1,
            Math.max(0, Math.round((Math.min(spark, 1.4) / 1.4) * (SPARK_PALETTE_STEPS - 1))),
          );
          const alpha = palette.sparkAlpha[palIdx] * inkSparkFade;
          if (alpha > 0.015) {
            setPaint(palette.sparkRgb[palIdx], alpha);
            glyphCtx.fillText(SPARK_GLYPHS[sparkGlyphIdx], drawX, drawY);
          }
          continue;
        }

        const jitter = heat >= 0.04 ? (hash3(col, row, beat) - 0.5) * jitterAmp : 0;
        const level = clamp(heat + jitter, 0, 1);
        if (level > 0.05) {
          const glyphIdx = Math.min(
            glyphCount - 1,
            Math.max(1, Math.floor(Math.pow(level, 0.85) * (glyphCount - 1) + 0.5)),
          );
          const palIdx = Math.min(
            PALETTE_STEPS - 1,
            Math.max(0, Math.round(level * (PALETTE_STEPS - 1))),
          );
          const alpha = palette.flameAlpha[palIdx] * inkFade;
          if (alpha > 0.015) {
            setPaint(palette.flameRgb[palIdx], alpha);
            glyphCtx.fillText(glyphs[glyphIdx], drawX, drawY);
          }
          continue;
        }

        const smoke = smokeCurr[idx] > 0 ? smokeCurr[idx] * (1 - smoothstep(0.04, 0.2, heat)) : 0;
        const haze = clamp(smoke * 0.6, 0, 0.42);
        if (haze > 0.05) {
          const glyphIdx = Math.min(
            glyphCount - 1,
            Math.max(1, Math.floor(haze * (glyphCount - 1) + 0.5)),
          );
          const palIdx = Math.min(
            SMOKE_PALETTE_STEPS - 1,
            Math.max(0, Math.round((haze / 0.42) * (SMOKE_PALETTE_STEPS - 1))),
          );
          const alpha = palette.smokeAlpha[palIdx] * inkFade;
          if (alpha > 0.015) {
            setPaint(palette.smokeRgb, alpha);
            glyphCtx.fillText(glyphs[glyphIdx], drawX, drawY);
          }
        }
      }
    }
    glyphCtx.globalAlpha = 1;

    // 2. 用背景底色填充主画布。
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.backgroundCss;
    ctx.fillRect(0, 0, canvasW, canvasH);

    // 3. 构建双级低分辨率泛光层（由浏览器 Skia GPU 加速，不占用 WebGL 上下文）。
    const glowAmount = clamp(settings.glow, 0, 3);
    const hasBloom = glowAmount > 0.01 && bloomNearCtx && bloomFarCtx;
    if (hasBloom) {
      const nw = bloomNearCanvas.width;
      const nh = bloomNearCanvas.height;
      bloomNearCtx.clearRect(0, 0, nw, nh);
      bloomNearCtx.filter = palette.ink
        ? "blur(2px) saturate(1.65) contrast(1.15)"
        : "blur(2.5px) saturate(1.25) brightness(1.4)";
      bloomNearCtx.drawImage(glyphCanvas, 0, 0, nw, nh);
      bloomNearCtx.filter = "none";

      const fw = bloomFarCanvas.width;
      const fh = bloomFarCanvas.height;
      bloomFarCtx.clearRect(0, 0, fw, fh);
      bloomFarCtx.filter = palette.ink
        ? "blur(4.5px) saturate(1.5)"
        : "blur(5.5px) saturate(1.2) brightness(1.3)";
      bloomFarCtx.drawImage(bloomNearCanvas, 0, 0, fw, fh);
      bloomFarCtx.filter = "none";
    }

    // 4. 按暗底 glow / 亮底 ink 模式合成泛光层与清晰字形层。
    if (palette.ink) {
      if (hasBloom) {
        ctx.globalCompositeOperation = "multiply";
        ctx.globalAlpha = clamp(glowAmount * 1.4, 0, 0.8);
        ctx.drawImage(bloomFarCanvas, 0, 0, canvasW, canvasH);
        ctx.globalAlpha = clamp(glowAmount * 2.1, 0, 0.95);
        ctx.drawImage(bloomNearCanvas, 0, 0, canvasW, canvasH);
        ctx.globalCompositeOperation = "source-over";
      }
      ctx.globalAlpha = 1;
      ctx.drawImage(glyphCanvas, 0, 0);
      if (hasBloom) {
        ctx.globalCompositeOperation = "multiply";
        ctx.globalAlpha = clamp(glowAmount * 0.75, 0, 0.45);
        ctx.drawImage(bloomNearCanvas, 0, 0, canvasW, canvasH);
        ctx.globalCompositeOperation = "source-over";
      }
    } else {
      if (hasBloom) {
        ctx.globalCompositeOperation = "screen";
        ctx.globalAlpha = clamp(glowAmount * 1.45, 0, 1);
        ctx.drawImage(bloomFarCanvas, 0, 0, canvasW, canvasH);
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = clamp(glowAmount * 1.25, 0, 0.9);
        ctx.drawImage(bloomNearCanvas, 0, 0, canvasW, canvasH);
      }
      ctx.globalCompositeOperation = "screen";
      ctx.globalAlpha = 1;
      ctx.drawImage(glyphCanvas, 0, 0);
      if (hasBloom) {
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = clamp(glowAmount * 0.45, 0, 0.35);
        ctx.drawImage(bloomNearCanvas, 0, 0, canvasW, canvasH);
      }
      ctx.globalCompositeOperation = "source-over";
    }
  };

  /** 按经过时间 dt 推进鼠标熄灭弹簧与流体模拟步进。 */
  const step = (dt: number) => {
    const settings = settingsRef.current;
    const goal = hover.inside && settings.interactive && settings.snuff && !settings.reduced ? 1 : 0;
    hover.amount += (goal - hover.amount) * (1 - Math.exp(-dt / 0.3));
    const omega = 10;
    hover.vx += (omega * omega * (hover.goalX - hover.x) - 2 * omega * hover.vx) * dt;
    hover.vy += (omega * omega * (hover.goalY - hover.y) - 2 * omega * hover.vy) * dt;
    hover.x += hover.vx * dt;
    hover.y += hover.vy * dt;

    if (!sized || settings.paused || settings.reduced) return;
    ensureGlyphs();
    ensureGrid();
    if (warmupRemaining > 0) {
      advanceWarmupSlice(WARMUP_BUDGET_MS, WARMUP_MAX_STEPS_PER_FRAME);
    }
    carry = Math.min(carry + dt, SIM_STEP * 2);
    while (carry >= SIM_STEP) {
      carry -= SIM_STEP;
      simTime += SIM_STEP;
      simulate(SIM_STEP);
    }
  };

  /** 取消当前排队中的动画帧。 */
  const cancelLoop = () => {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };

  /** 动画主循环，节流至约 30fps 以兼顾流畅度与低功耗。 */
  const tick = (now: number) => {
    raf = 0;
    if (destroyed) return;
    const settings = settingsRef.current;
    const animating = !settings.paused && !settings.reduced;
    if (!visible || document.hidden) return;

    if (now - lastFrame >= TARGET_FRAME_MS - 2) {
      const dt = Math.min(0.08, Math.max(0, (now - lastTick) / 1000));
      lastTick = now;
      lastFrame = now;
      step(dt);
      render();
    }

    if (visible && !document.hidden && animating) {
      raf = requestAnimationFrame(tick);
    }
  };

  /** 在可见且未暂停时唤醒动画循环。 */
  const wake = () => {
    const settings = settingsRef.current;
    if (destroyed || raf || !sized || !visible || document.hidden || settings.paused || settings.reduced) return;
    const now = performance.now();
    lastTick = now;
    lastFrame = now - TARGET_FRAME_MS;
    raf = requestAnimationFrame(tick);
  };

  /** 响应容器尺寸或清晰度变化，同步主画布与离屏泛光画布分辨率。 */
  const resize = () => {
    const rect = root.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) {
      sized = false;
      cancelLoop();
      cancelWarmup();
      return;
    }
    sized = true;
    width = rect.width;
    height = rect.height;
    pixelRatio = Math.min(window.devicePixelRatio || 1, 2) * clamp(settingsRef.current.quality, 0.25, 1);
    canvasW = Math.max(1, Math.round(width * pixelRatio));
    canvasH = Math.max(1, Math.round(height * pixelRatio));

    canvas.width = canvasW;
    canvas.height = canvasH;
    glyphCanvas.width = canvasW;
    glyphCanvas.height = canvasH;
    bloomNearCanvas.width = Math.max(8, Math.round(canvasW * 0.25));
    bloomNearCanvas.height = Math.max(8, Math.round(canvasH * 0.25));
    bloomFarCanvas.width = Math.max(8, Math.round(canvasW * 0.125));
    bloomFarCanvas.height = Math.max(8, Math.round(canvasH * 0.125));

    render();
    wake();
  };

  /** 将指针客户端坐标换算为火焰模拟网格坐标（底部为 y=0）。 */
  const toCells = (event: PointerEvent) => {
    const rect = root.getBoundingClientRect();
    const cellW = grid ? grid.cellW : 1;
    const cellH = grid ? grid.cellH : 1;
    return [
      ((event.clientX - rect.left) * pixelRatio) / cellW,
      ((rect.height - (event.clientY - rect.top)) * pixelRatio) / cellH,
    ] as const;
  };

  /** 处理指针移动以更新熄灭交互点位置。 */
  const onMove = (event: PointerEvent) => {
    if (event.pointerType === "touch" || !settingsRef.current.interactive) return;
    const [x, y] = toCells(event);
    hover.goalX = x;
    hover.goalY = y;
    if (!hover.placed) {
      hover.x = x;
      hover.y = y;
      hover.placed = true;
    }
    if (!hover.inside) {
      hover.inside = true;
      wake();
    }
  };

  /** 指针离开容器时平滑收起熄灭交互效果。 */
  const onLeave = () => {
    hover.inside = false;
    hover.placed = false;
    wake();
  };

  /** 在指定网格横坐标处触发火焰煽动与火星喷发。 */
  const stokeAtCell = (x: number) => {
    const settings = settingsRef.current;
    if (settings.reduced || settings.paused || !grid) return;
    stokeSlot = (stokeSlot + 1) % STOKES;
    stokes[stokeSlot] = {
      x,
      time: simTime,
      strength: clamp(settings.stokeStrength, 0, 3),
      width: Math.max(1, grid.cols * 0.085),
    };
    wake();
  };

  /** 处理左键点击触发火焰煽动。 */
  const onDown = (event: PointerEvent) => {
    const settings = settingsRef.current;
    if (event.button !== 0 || !settings.interactive || !settings.clickStoke) return;
    const [x] = toCells(event);
    stokeAtCell(x);
  };

  root.addEventListener("pointermove", onMove);
  root.addEventListener("pointerleave", onLeave);
  root.addEventListener("pointercancel", onLeave);
  root.addEventListener("pointerdown", onDown);

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(root);

  const intersection = new IntersectionObserver(
    (entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      if (visible) {
        wake();
        scheduleWarmup();
      } else {
        cancelLoop();
        cancelWarmup();
      }
    },
    { rootMargin: "80px" },
  );
  intersection.observe(root);

  const onVisibility = () => {
    if (document.hidden) {
      cancelLoop();
      cancelWarmup();
    } else {
      wake();
      scheduleWarmup();
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  /** 当根元素 data-theme 或系统配色变化时，重新解析 CSS 变量背景色并刷新画面。 */
  const refreshThemeBackground = () => {
    const settings = settingsRef.current;
    if (!settings.rawBackgroundColor.startsWith("var(")) return;
    const nextBg = resolveBackgroundColor(root, settings.rawBackgroundColor);
    if (nextBg !== settings.backgroundColor) {
      settings.backgroundColor = nextBg;
      if (sized) render();
    }
  };

  const themeObserver = new MutationObserver(refreshThemeBackground);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "class", "style"],
  });
  const colorSchemeMedia = window.matchMedia("(prefers-color-scheme: dark)");
  colorSchemeMedia.addEventListener("change", refreshThemeBackground);

  // 初始化阶段先解析一次背景色，再通过 resize 按真实尺寸单次预热渲染。
  settingsRef.current.backgroundColor = resolveBackgroundColor(root, settingsRef.current.rawBackgroundColor);
  resize();

  return {
    sync: () => {
      const settings = settingsRef.current;
      settings.backgroundColor = resolveBackgroundColor(root, settings.rawBackgroundColor);
      if (settings.paused || settings.reduced || document.hidden || !visible) {
        cancelLoop();
        if (document.hidden || !visible) {
          cancelWarmup();
        } else if (sized) {
          render();
          scheduleWarmup();
        }
        return;
      }
      cancelWarmup();
      if (!sized) {
        resize();
        return;
      }
      const ratio = Math.min(window.devicePixelRatio || 1, 2) * clamp(settings.quality, 0.25, 1);
      if (Math.abs(ratio - pixelRatio) > 1e-3) resize();
      else render();
      wake();
    },
    destroy: () => {
      destroyed = true;
      warmupRemaining = 0;
      cancelLoop();
      cancelWarmup();
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerleave", onLeave);
      root.removeEventListener("pointercancel", onLeave);
      root.removeEventListener("pointerdown", onDown);
      document.removeEventListener("visibilitychange", onVisibility);
      themeObserver.disconnect();
      colorSchemeMedia.removeEventListener("change", refreshThemeBackground);
      resizeObserver.disconnect();
      intersection.disconnect();
      glyphCanvas.width = 0;
      glyphCanvas.height = 0;
      bloomNearCanvas.width = 0;
      bloomNearCanvas.height = 0;
      bloomFarCanvas.width = 0;
      bloomFarCanvas.height = 0;
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
    },
    stoke: (x: number) => stokeAtCell(clamp(x, 0, 1) * (grid ? grid.cols : 0)),
  };
};

/** 基于纯 Canvas 2D 的 ASCII 符文火焰背景组件（无需 WebGL，不与液态玻璃引擎冲突）。 */
const GlyphEmber = memo(forwardRef<GlyphEmberHandle, GlyphEmberProps>(function GlyphEmber(
  {
    colors = ["#7B3DFF", "#FF7AD9"],
    backgroundColor = "#0A0A0A",
    mode = "auto",
    charset = DEFAULT_CHARSET,
    fontFamily = DEFAULT_FONT,
    glyphSize = 11,
    spacing = 1,
    height = 0.45,
    fuel = 1,
    turbulence = 0.6,
    wind = 0.15,
    flicker = 0.5,
    sparks = 0.5,
    smoke = 0.35,
    pulse = 0,
    speed = 1,
    glow = 0.35,
    intensity = 1,
    interactive = true,
    snuff = true,
    snuffRadius = 70,
    snuffStrength = 0.8,
    clickStoke = true,
    stokeStrength = 1,
    paused = false,
    quality = 1,
    className,
    style,
    children,
  },
  ref,
) {
  const rootRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<Controller | null>(null);
  const reduced = useSyncExternalStore(subscribeToMotion, readMotion, () => false);
  const settingsRef = useRef<Settings>({
    colors,
    rawBackgroundColor: backgroundColor,
    backgroundColor,
    mode,
    charset,
    fontFamily,
    glyphSize,
    spacing,
    height,
    fuel,
    turbulence,
    wind,
    flicker,
    sparks,
    smoke,
    pulse,
    speed,
    glow,
    intensity,
    interactive,
    snuff,
    snuffRadius,
    snuffStrength,
    clickStoke,
    stokeStrength,
    paused,
    quality,
    reduced,
  });

  const colorPrimary = colors[0];
  const colorSecondary = colors[1];

  useEffect(() => {
    settingsRef.current = {
      colors: [colorPrimary, colorSecondary],
      rawBackgroundColor: backgroundColor,
      // 主题切换时解析一次 CSS 变量，并由 MutationObserver 在父组件更新 data-theme 后立即重同步。
      backgroundColor: resolveBackgroundColor(rootRef.current, backgroundColor),
      mode,
      charset,
      fontFamily,
      glyphSize,
      spacing,
      height,
      fuel,
      turbulence,
      wind,
      flicker,
      sparks,
      smoke,
      pulse,
      speed,
      glow,
      intensity,
      interactive,
      snuff,
      snuffRadius,
      snuffStrength,
      clickStoke,
      stokeStrength,
      paused,
      quality,
      reduced,
    };
    controllerRef.current?.sync();
  }, [
    colorPrimary,
    colorSecondary,
    backgroundColor,
    mode,
    charset,
    fontFamily,
    glyphSize,
    spacing,
    height,
    fuel,
    turbulence,
    wind,
    flicker,
    sparks,
    smoke,
    pulse,
    speed,
    glow,
    intensity,
    interactive,
    snuff,
    snuffRadius,
    snuffStrength,
    clickStoke,
    stokeStrength,
    paused,
    quality,
    reduced,
  ]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const controller = createEmber(root, settingsRef);
    if (!controller) return;
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      stoke: (x = 0.5) => controllerRef.current?.stoke(x),
    }),
    [],
  );

  return (
    <div
      ref={rootRef}
      className={["glyph-ember", className].filter(Boolean).join(" ")}
      style={{ backgroundColor, ...style }}
    >
      {children && <div className="glyph-ember__content">{children}</div>}
    </div>
  );
}));

GlyphEmber.displayName = "GlyphEmber";

export { GlyphEmber };
export default GlyphEmber;
