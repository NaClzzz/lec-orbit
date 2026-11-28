/**
 * Orbit「今日专注」自由小组件看板领域引擎（纯函数，零 React/DOM 耦合）：
 * - 定义 9 类首页小组件的元数据、必选锁定策略与合法尺寸范围
 * - 根据软件窗口画布尺寸动态计算网格规格（cols × rows）与单元像素尺寸
 * - 提供「比例自适应 + Top-Left 紧致打包 + 行尾空洞自动补齐」的响应式视口投影，
 *   确保窗口任意拉宽、拉窄、拉高时组件饱满规整、不出现锯齿空洞，且拉回原尺寸无损恢复
 */

export type HomeWidgetId =
  | 'punch-timer'
  | 'duty-roster'
  | 'studio-presence'
  | 'weekly-progress'
  | 'team-points'
  | 'focus-reminder'
  | 'today-courses'
  | 'today-agenda'
  | 'weekly-ranking';

export interface HomeWidgetSizePreset {
  label: string;
  w: number;
  h: number;
}

export interface HomeWidgetDefinition {
  id: HomeWidgetId;
  title: string;
  description: string;
  category: 'core' | 'studio' | 'schedule';
  /** 是否为核心必选组件：为 true 时允许移动与缩放，但不可删除。 */
  required: boolean;
  defaultW: number;
  defaultH: number;
  minW: number;
  maxW: number;
  minH: number;
  maxH: number;
  sizePresets: HomeWidgetSizePreset[];
}

export interface HomeWidgetPlacement {
  id: HomeWidgetId;
  /** 逻辑列坐标（0-based） */
  x: number;
  /** 逻辑行坐标（0-based） */
  y: number;
  /** 占据列数 */
  w: number;
  /** 占据行数 */
  h: number;
}

/** 持久化布局文档：记录用户编排时的基准网格规格，供窗口缩放时按比例自适应投影。 */
export interface HomeLayoutDocument {
  version: number;
  baseCols: number;
  baseRows: number;
  items: HomeWidgetPlacement[];
}

export interface HomeGridMetrics {
  cols: number;
  rows: number;
  gap: number;
  cellWidth: number;
  cellHeight: number;
}

export interface ResolvedViewportLayout {
  items: HomeWidgetPlacement[];
  cols: number;
  /** 卡片实际占用的最大行高（日常浏览态据此等分撑满视口高度，杜绝底部大白块） */
  usedRows: number;
  /** 画布总行数：常规等于视口 rows，极小窗口塞不下时按需向下扩行兜底 */
  effectiveRows: number;
  overflowed: boolean;
}

export interface HomeLayoutPreset {
  id: 'balanced' | 'campus' | 'studio';
  name: string;
  description: string;
  baseCols: number;
  baseRows: number;
  items: HomeWidgetPlacement[];
}

export const HOME_GRID_STORAGE_VERSION = 2;
export const HOME_GRID_GAP = 12;
export const HOME_GRID_MIN_COLS = 4;
export const HOME_GRID_MAX_COLS = 10;
export const HOME_GRID_MIN_ROWS = 3;
export const HOME_GRID_MAX_ROWS = 6;
export const DEFAULT_BASE_COLS = 6;
export const DEFAULT_BASE_ROWS = 4;

/** 目标单元基准宽高（px）：窗口拉伸时据此自动增减格子数量，保证每格视觉密度恒定舒适。 */
const TARGET_CELL_WIDTH = 152;
const TARGET_CELL_HEIGHT = 136;

export const HOME_WIDGET_CATALOG: Record<HomeWidgetId, HomeWidgetDefinition> = {
  'punch-timer': {
    id: 'punch-timer',
    title: '专注打卡',
    description: '实时考勤计时器、今日累计时长、一键签到/签退与狂热火焰舞台',
    category: 'core',
    required: true,
    defaultW: 3,
    defaultH: 2,
    minW: 2,
    maxW: 6,
    minH: 2,
    maxH: 4,
    sizePresets: [
      { label: '标准 3×2', w: 3, h: 2 },
      { label: '宽幅 4×2', w: 4, h: 2 },
      { label: '大舞台 3×3', w: 3, h: 3 },
    ],
  },
  'duty-roster': {
    id: 'duty-roster',
    title: '本周值日生',
    description: '展示本周工作室值日排班分组、成员名单与日期周期',
    category: 'core',
    required: true,
    defaultW: 3,
    defaultH: 1,
    minW: 2,
    maxW: 6,
    minH: 1,
    maxH: 2,
    sizePresets: [
      { label: '紧凑 2×1', w: 2, h: 1 },
      { label: '标准 3×1', w: 3, h: 1 },
      { label: '通栏 6×1', w: 6, h: 1 },
    ],
  },
  'studio-presence': {
    id: 'studio-presence',
    title: '工作室实时在岗',
    description: '查看当前正在工作室专注打卡的伙伴，点击头像查看详情与名片',
    category: 'studio',
    required: false,
    defaultW: 3,
    defaultH: 2,
    minW: 2,
    maxW: 8,
    minH: 1,
    maxH: 4,
    sizePresets: [
      { label: '中卡 3×2', w: 3, h: 2 },
      { label: '竖栏 2×3', w: 2, h: 3 },
      { label: '全景 6×2', w: 6, h: 2 },
    ],
  },
  'weekly-progress': {
    id: 'weekly-progress',
    title: '本周考核进度',
    description: '本周累计专注时长、目标完成率与进度条',
    category: 'core',
    required: false,
    defaultW: 2,
    defaultH: 1,
    minW: 2,
    maxW: 4,
    minH: 1,
    maxH: 2,
    sizePresets: [
      { label: '紧凑 2×1', w: 2, h: 1 },
      { label: '宽条 3×1', w: 3, h: 1 },
      { label: '详卡 2×2', w: 2, h: 2 },
    ],
  },
  'team-points': {
    id: 'team-points',
    title: '团队积分',
    description: '查看工作室个人累计团队积分与活跃度',
    category: 'studio',
    required: false,
    defaultW: 1,
    defaultH: 1,
    minW: 1,
    maxW: 3,
    minH: 1,
    maxH: 2,
    sizePresets: [
      { label: '微格 1×1', w: 1, h: 1 },
      { label: '横卡 2×1', w: 2, h: 1 },
    ],
  },
  'focus-reminder': {
    id: 'focus-reminder',
    title: '专注提醒',
    description: '一键开关按日程触发的轻柔桌面通知提醒',
    category: 'core',
    required: false,
    defaultW: 2,
    defaultH: 1,
    minW: 1,
    maxW: 3,
    minH: 1,
    maxH: 2,
    sizePresets: [
      { label: '微格 1×1', w: 1, h: 1 },
      { label: '标准 2×1', w: 2, h: 1 },
    ],
  },
  'today-courses': {
    id: 'today-courses',
    title: '今日课表',
    description: '联动课程表，速览今日上课节次、地点与下一节倒计时',
    category: 'schedule',
    required: false,
    defaultW: 3,
    defaultH: 2,
    minW: 2,
    maxW: 4,
    minH: 1,
    maxH: 4,
    sizePresets: [
      { label: '紧凑 2×2', w: 2, h: 2 },
      { label: '标准 3×2', w: 3, h: 2 },
      { label: '长列 2×3', w: 2, h: 3 },
    ],
  },
  'today-agenda': {
    id: 'today-agenda',
    title: '今日日程与任务',
    description: '汇总今日个人/工作室日程与待办任务，支持首页直接勾选完成',
    category: 'schedule',
    required: false,
    defaultW: 3,
    defaultH: 2,
    minW: 2,
    maxW: 4,
    minH: 1,
    maxH: 4,
    sizePresets: [
      { label: '紧凑 2×2', w: 2, h: 2 },
      { label: '标准 3×2', w: 3, h: 2 },
      { label: '长列 2×3', w: 2, h: 3 },
    ],
  },
  'weekly-ranking': {
    id: 'weekly-ranking',
    title: '本周专注排行',
    description: '实时展示本周工作室专注时长榜单与个人名次',
    category: 'studio',
    required: false,
    defaultW: 3,
    defaultH: 2,
    minW: 2,
    maxW: 4,
    minH: 2,
    maxH: 4,
    sizePresets: [
      { label: '紧凑 2×2', w: 2, h: 2 },
      { label: '标准 3×2', w: 3, h: 2 },
      { label: '长榜 2×3', w: 2, h: 3 },
    ],
  },
};

export const HOME_WIDGET_LIST: HomeWidgetDefinition[] = Object.values(HOME_WIDGET_CATALOG);

export const HOME_LAYOUT_PRESETS: HomeLayoutPreset[] = [
  {
    id: 'balanced',
    name: '均衡默认',
    description: '打卡、考核、积分、值日、在岗伙伴与日程任务一屏尽览',
    baseCols: 6,
    baseRows: 4,
    items: [
      { id: 'punch-timer', x: 0, y: 0, w: 3, h: 2 },
      { id: 'weekly-progress', x: 3, y: 0, w: 2, h: 1 },
      { id: 'team-points', x: 5, y: 0, w: 1, h: 1 },
      { id: 'duty-roster', x: 3, y: 1, w: 3, h: 1 },
      { id: 'studio-presence', x: 0, y: 2, w: 3, h: 2 },
      { id: 'today-agenda', x: 3, y: 2, w: 3, h: 2 },
    ],
  },
  {
    id: 'campus',
    name: '课表学习流',
    description: '突出今日课表与待办任务，兼顾考勤计时与值日提醒',
    baseCols: 6,
    baseRows: 4,
    items: [
      { id: 'punch-timer', x: 0, y: 0, w: 3, h: 2 },
      { id: 'today-courses', x: 3, y: 0, w: 3, h: 2 },
      { id: 'duty-roster', x: 0, y: 2, w: 3, h: 1 },
      { id: 'weekly-progress', x: 0, y: 3, w: 3, h: 1 },
      { id: 'today-agenda', x: 3, y: 2, w: 3, h: 2 },
    ],
  },
  {
    id: 'studio',
    name: '工作室冲榜流',
    description: '聚焦打卡计时、本周专注排行与实时在岗氛围',
    baseCols: 6,
    baseRows: 4,
    items: [
      { id: 'punch-timer', x: 0, y: 0, w: 3, h: 2 },
      { id: 'weekly-ranking', x: 3, y: 0, w: 3, h: 2 },
      { id: 'studio-presence', x: 0, y: 2, w: 3, h: 2 },
      { id: 'weekly-progress', x: 3, y: 2, w: 2, h: 1 },
      { id: 'team-points', x: 5, y: 2, w: 1, h: 1 },
      { id: 'duty-roster', x: 3, y: 3, w: 3, h: 1 },
    ],
  },
];

export const DEFAULT_HOME_LAYOUT: HomeWidgetPlacement[] = HOME_LAYOUT_PRESETS[0]!.items.map(
  (item) => ({ ...item }),
);

export function createDefaultHomeLayoutDocument(): HomeLayoutDocument {
  return {
    version: HOME_GRID_STORAGE_VERSION,
    baseCols: DEFAULT_BASE_COLS,
    baseRows: DEFAULT_BASE_ROWS,
    items: DEFAULT_HOME_LAYOUT.map((item) => ({ ...item })),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function isHomeWidgetId(value: unknown): value is HomeWidgetId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(HOME_WIDGET_CATALOG, value);
}

/**
 * 根据当前画布容器的真实可用宽高动态计算网格列数、行数与每格像素大小。
 * 窗口越小网格越紧凑（下限 4×3），窗口越宽越大则自动扩展更多格子（上限 10×6）。
 */
export function computeGridMetrics(
  width: number,
  height: number,
  gap: number = HOME_GRID_GAP,
): HomeGridMetrics {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 980;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 600;

  const cols = clamp(
    Math.floor((safeWidth + gap) / (TARGET_CELL_WIDTH + gap)),
    HOME_GRID_MIN_COLS,
    HOME_GRID_MAX_COLS,
  );
  const rows = clamp(
    Math.floor((safeHeight + gap) / (TARGET_CELL_HEIGHT + gap)),
    HOME_GRID_MIN_ROWS,
    HOME_GRID_MAX_ROWS,
  );

  const cellWidth = Math.max(88, (safeWidth - gap * (cols - 1)) / cols);
  const cellHeight = Math.max(96, (safeHeight - gap * (rows - 1)) / rows);

  return { cols, rows, gap, cellWidth, cellHeight };
}

/** 矩形相交判定（网格坐标系） */
export function rectsOverlap(
  a: Pick<HomeWidgetPlacement, 'x' | 'y' | 'w' | 'h'>,
  b: Pick<HomeWidgetPlacement, 'x' | 'y' | 'w' | 'h'>,
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function isWithinBounds(
  rect: Pick<HomeWidgetPlacement, 'x' | 'y' | 'w' | 'h'>,
  cols: number,
  rows: number,
): boolean {
  return rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= cols && rect.y + rect.h <= rows;
}

function hasAnyOverlap(
  candidate: Pick<HomeWidgetPlacement, 'x' | 'y' | 'w' | 'h'>,
  placed: readonly HomeWidgetPlacement[],
): boolean {
  return placed.some((other) => rectsOverlap(candidate, other));
}

/**
 * 扫描网格寻找第一个空闲位置（按行优先、从左到右 Top-Left 重力紧致排布），
 * 避免窗口变窄重排时组件偏向一侧造成锯齿大空洞。
 */
function findFirstTopLeftSlot(
  w: number,
  h: number,
  placed: readonly HomeWidgetPlacement[],
  cols: number,
  maxSearchRows = 32,
): { x: number; y: number } {
  const safeW = clamp(w, 1, cols);
  const maxStartX = Math.max(0, cols - safeW);
  for (let y = 0; y < maxSearchRows; y += 1) {
    for (let x = 0; x <= maxStartX; x += 1) {
      if (!hasAnyOverlap({ x, y, w: safeW, h }, placed)) {
        return { x, y };
      }
    }
  }
  const bottom = placed.reduce((acc, item) => Math.max(acc, item.y + item.h), 0);
  return { x: 0, y: bottom };
}

/**
 * 在指定网格范围内，寻找距离期望坐标 `(preferX, preferY)` 最近的合法空位。
 */
export function findNearestAvailableSlot(
  w: number,
  h: number,
  placed: readonly HomeWidgetPlacement[],
  cols: number,
  rows: number,
  preferX = 0,
  preferY = 0,
  allowExtendRows = false,
): { x: number; y: number } | null {
  const safeW = clamp(w, 1, cols);
  const maxStartX = Math.max(0, cols - safeW);

  let best: { x: number; y: number; dist: number } | null = null;
  const maxStartY = rows - h;

  if (maxStartY >= 0) {
    for (let y = 0; y <= maxStartY; y += 1) {
      for (let x = 0; x <= maxStartX; x += 1) {
        if (!hasAnyOverlap({ x, y, w: safeW, h }, placed)) {
          const dist = Math.abs(x - preferX) + Math.abs(y - preferY) * 1.15;
          if (
            !best ||
            dist < best.dist ||
            (dist === best.dist && (y < best.y || (y === best.y && x < best.x)))
          ) {
            best = { x, y, dist };
          }
        }
      }
    }
  }

  if (best) return { x: best.x, y: best.y };
  if (!allowExtendRows) return null;

  return findFirstTopLeftSlot(safeW, h, placed, cols, Math.max(rows + 24, 32));
}

/**
 * 行尾与纵向空洞自动补齐：
 * 当窗口尺寸变化触发响应式重排后：
 * 1) 横向：若某卡片右侧紧邻的格子在其完整高度区间内为空且未达 maxW，自动向右延展填满孤儿空洞；
 * 2) 纵向：若某卡片正下方在 usedRows 范围内的整段宽度为空且未达 maxH，自动向下延展对齐底边，
 *    使窄窗/宽窗下的 Bento 看板四边齐整、零锯齿空洞。
 */
function expandTrailingGaps(
  items: HomeWidgetPlacement[],
  cols: number,
): HomeWidgetPlacement[] {
  const next = items.map((item) => ({ ...item }));

  // 1) 横向补齐：从右往左优先延展靠右卡片吃掉行尾空隙
  const horizOrder = next
    .map((item, idx) => ({ idx, x: item.x, y: item.y }))
    .sort((a, b) => a.y - b.y || b.x - a.x);

  for (const entry of horizOrder) {
    const cur = next[entry.idx]!;
    const def = HOME_WIDGET_CATALOG[cur.id];
    const maxAllowedW = Math.min(def.maxW, cols - cur.x);
    while (cur.w < maxAllowedW) {
      const probe = { x: cur.x + cur.w, y: cur.y, w: 1, h: cur.h };
      const blocked = next.some((other, i) => i !== entry.idx && rectsOverlap(probe, other));
      if (blocked) break;
      cur.w += 1;
    }
  }

  // 2) 纵向补齐（不超出当前 usedRows）：从下往上让靠底卡片自然向下对齐，消灭阶梯状底部空洞
  const usedRows = next.reduce((acc, item) => Math.max(acc, item.y + item.h), 0);
  const vertOrder = next
    .map((item, idx) => ({ idx, bottom: item.y + item.h, x: item.x }))
    .sort((a, b) => b.bottom - a.bottom || a.x - b.x);

  for (const entry of vertOrder) {
    const cur = next[entry.idx]!;
    const def = HOME_WIDGET_CATALOG[cur.id];
    const maxAllowedH = Math.min(def.maxH, usedRows - cur.y);
    while (cur.h < maxAllowedH) {
      const probe = { x: cur.x, y: cur.y + cur.h, w: cur.w, h: 1 };
      const blocked = next.some((other, i) => i !== entry.idx && rectsOverlap(probe, other));
      if (blocked) break;
      cur.h += 1;
    }
  }

  return next;
}

/**
 * 将用户持久化的布局文档无损投影到当前窗口的 `(cols, rows)` 网格中：
 * - 绝不修改原始布局文档；
 * - 若当前列数等于用户编排时的基准列数且所有卡片均在当前视口内无冲突，100% 保持用户原始坐标与留白；
 * - 若窗口宽度变化导致列数改变（变窄如 4 列，或拉宽如 8 列），执行：
 *   1) 按 `cols / baseCols` 比例自适应缩放组件宽度；
 *   2) Top-Left 紧致重力打包（彻底消灭左侧/中间锯齿空洞）；
 *   3) 行尾空洞自动补齐（向右延展吞掉孤儿空白格）。
 */
export function resolveViewportLayout(
  input: HomeLayoutDocument | readonly HomeWidgetPlacement[],
  cols: number,
  rows: number,
): ResolvedViewportLayout {
  const doc: HomeLayoutDocument = Array.isArray(input)
    ? {
        version: HOME_GRID_STORAGE_VERSION,
        baseCols: Math.max(DEFAULT_BASE_COLS, ...input.map((i) => i.x + i.w)),
        baseRows: Math.max(DEFAULT_BASE_ROWS, ...input.map((i) => i.y + i.h)),
        items: [...input],
      }
    : (input as HomeLayoutDocument);

  const ordered = [...doc.items].sort((a, b) => a.y - b.y || a.x - b.x);

  // 情况 A：列数与基准一致，优先 100% 尊重用户原坐标（含用户刻意留出的空位）
  if (cols === doc.baseCols) {
    const exactPlaced: HomeWidgetPlacement[] = [];
    let allFit = true;
    for (const item of ordered) {
      const def = HOME_WIDGET_CATALOG[item.id];
      if (!def) continue;
      const w = clamp(item.w, Math.min(def.minW, cols), Math.min(def.maxW, cols));
      const h = clamp(item.h, def.minH, Math.min(def.maxH, Math.max(rows, def.minH)));
      const direct: HomeWidgetPlacement = { id: item.id, x: item.x, y: item.y, w, h };
      if (isWithinBounds(direct, cols, rows) && !hasAnyOverlap(direct, exactPlaced)) {
        exactPlaced.push(direct);
      } else {
        allFit = false;
        break;
      }
    }
    if (allFit) {
      const usedRows = Math.max(1, exactPlaced.reduce((acc, item) => Math.max(acc, item.y + item.h), 0));
      return {
        items: exactPlaced,
        cols,
        usedRows,
        effectiveRows: Math.max(rows, usedRows),
        overflowed: usedRows > rows,
      };
    }
  }

  // 情况 B：窗口宽高发生变化 → 按宽度比例自适应 + Top-Left 紧致重力打包 + 行尾自动补齐
  const scaleX = cols / Math.max(1, doc.baseCols);
  const packed: HomeWidgetPlacement[] = [];

  for (const item of ordered) {
    const def = HOME_WIDGET_CATALOG[item.id];
    if (!def) continue;

    // 宽度按窗口列数比例弹性缩放，保持每个组件在不同屏幕下的视觉占比稳定
    const proportionalW = Math.round(item.w * scaleX);
    const w = clamp(proportionalW, Math.min(def.minW, cols), Math.min(def.maxW, cols));
    // 高度保持紧凑舒适，极矮窗口时自动夹紧到当前可视行数
    const h = clamp(item.h, Math.min(def.minH, rows), Math.min(def.maxH, Math.max(rows, def.minH)));

    const slot = findFirstTopLeftSlot(w, h, packed, cols);
    packed.push({ id: item.id, x: slot.x, y: slot.y, w, h });
  }

  const balanced = expandTrailingGaps(packed, cols);
  const usedRows = Math.max(1, balanced.reduce((acc, item) => Math.max(acc, item.y + item.h), 0));
  const effectiveRows = Math.max(rows, usedRows);

  return {
    items: balanced,
    cols,
    usedRows,
    effectiveRows,
    overflowed: usedRows > rows,
  };
}

/**
 * 清洗并兜底持久化布局（同时兼容 v1 纯数组和 v2 HomeLayoutDocument）：
 * - 去重、过滤未知 ID、按定义范围修正 w/h；
 * - 强制补回任何缺失的核心必选组件（如打卡计时、本周值日生）。
 */
export function sanitizeHomeLayout(rawItems: unknown): HomeWidgetPlacement[] {
  const seen = new Set<HomeWidgetId>();
  const cleaned: HomeWidgetPlacement[] = [];

  if (Array.isArray(rawItems)) {
    for (const entry of rawItems) {
      if (!entry || typeof entry !== 'object') continue;
      const candidate = entry as Record<string, unknown>;
      if (!isHomeWidgetId(candidate.id) || seen.has(candidate.id)) continue;
      const def = HOME_WIDGET_CATALOG[candidate.id];
      const w = clamp(
        typeof candidate.w === 'number' && Number.isFinite(candidate.w)
          ? Math.round(candidate.w)
          : def.defaultW,
        def.minW,
        def.maxW,
      );
      const h = clamp(
        typeof candidate.h === 'number' && Number.isFinite(candidate.h)
          ? Math.round(candidate.h)
          : def.defaultH,
        def.minH,
        def.maxH,
      );
      const x =
        typeof candidate.x === 'number' && Number.isFinite(candidate.x)
          ? Math.max(0, Math.round(candidate.x))
          : 0;
      const y =
        typeof candidate.y === 'number' && Number.isFinite(candidate.y)
          ? Math.max(0, Math.round(candidate.y))
          : 0;

      seen.add(candidate.id);
      cleaned.push({ id: candidate.id, x, y, w, h });
    }
  }

  if (cleaned.length === 0) {
    return DEFAULT_HOME_LAYOUT.map((item) => ({ ...item }));
  }

  // 确保必选组件永远存在（即使外部手工篡改了 localStorage）
  for (const def of HOME_WIDGET_LIST) {
    if (!def.required || seen.has(def.id)) continue;
    const cols = Math.max(DEFAULT_BASE_COLS, ...cleaned.map((item) => item.x + item.w));
    const slot = findFirstTopLeftSlot(def.defaultW, def.defaultH, cleaned, cols);
    cleaned.push({ id: def.id, x: slot.x, y: slot.y, w: def.defaultW, h: def.defaultH });
    seen.add(def.id);
  }

  return cleaned;
}

/** 清洗完整的持久化布局文档（兼容旧版本纯数组格式自动迁移）。 */
export function sanitizeHomeLayoutDocument(raw: unknown): HomeLayoutDocument {
  if (Array.isArray(raw)) {
    const items = sanitizeHomeLayout(raw);
    return {
      version: HOME_GRID_STORAGE_VERSION,
      baseCols: clamp(
        Math.max(DEFAULT_BASE_COLS, ...items.map((i) => i.x + i.w)),
        HOME_GRID_MIN_COLS,
        HOME_GRID_MAX_COLS,
      ),
      baseRows: clamp(
        Math.max(DEFAULT_BASE_ROWS, ...items.map((i) => i.y + i.h)),
        HOME_GRID_MIN_ROWS,
        HOME_GRID_MAX_ROWS,
      ),
      items,
    };
  }

  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const items = sanitizeHomeLayout(obj.items);
    const maxItemCol = Math.max(HOME_GRID_MIN_COLS, ...items.map((i) => i.x + i.w));
    const maxItemRow = Math.max(HOME_GRID_MIN_ROWS, ...items.map((i) => i.y + i.h));
    const baseCols =
      typeof obj.baseCols === 'number' && Number.isFinite(obj.baseCols)
        ? clamp(Math.round(obj.baseCols), HOME_GRID_MIN_COLS, HOME_GRID_MAX_COLS)
        : clamp(Math.max(DEFAULT_BASE_COLS, maxItemCol), HOME_GRID_MIN_COLS, HOME_GRID_MAX_COLS);
    const baseRows =
      typeof obj.baseRows === 'number' && Number.isFinite(obj.baseRows)
        ? clamp(Math.round(obj.baseRows), HOME_GRID_MIN_ROWS, HOME_GRID_MAX_ROWS)
        : clamp(Math.max(DEFAULT_BASE_ROWS, maxItemRow), HOME_GRID_MIN_ROWS, HOME_GRID_MAX_ROWS);

    return {
      version: HOME_GRID_STORAGE_VERSION,
      baseCols,
      baseRows,
      items,
    };
  }

  return createDefaultHomeLayoutDocument();
}

/**
 * 在编辑态中，将指定组件放置到新矩形 `nextRect`，并对被碰撞组件执行智能互换/避让。
 * 所有组件都能留在当前 `(cols, rows)` 单屏内时返回新布局；否则返回 null 表示当前空位不足。
 */
function placeWithSmartRelocate(
  items: readonly HomeWidgetPlacement[],
  targetId: HomeWidgetId,
  nextRect: HomeWidgetPlacement,
  cols: number,
  rows: number,
): HomeWidgetPlacement[] | null {
  if (!isWithinBounds(nextRect, cols, rows)) return null;

  const original = items.find((item) => item.id === targetId);
  if (!original) return null;

  const untouched: HomeWidgetPlacement[] = [nextRect];
  const displaced: HomeWidgetPlacement[] = [];

  for (const item of items) {
    if (item.id === targetId) continue;
    if (rectsOverlap(item, nextRect)) {
      displaced.push({ ...item });
    } else {
      untouched.push({ ...item });
    }
  }

  if (displaced.length === 0) {
    return untouched;
  }

  // 优先尝试单组件互换：如果只有一个被撞组件且刚好塞得进原位置，直接丝滑对调
  if (displaced.length === 1) {
    const other = displaced[0]!;
    const swapped: HomeWidgetPlacement = {
      ...other,
      x: clamp(original.x, 0, Math.max(0, cols - other.w)),
      y: clamp(original.y, 0, Math.max(0, rows - other.h)),
    };
    if (isWithinBounds(swapped, cols, rows) && !hasAnyOverlap(swapped, untouched)) {
      return [...untouched, swapped];
    }
  }

  // 通用避让：为所有被撞组件寻找离原位置最近的空位，要求全部留在当前视口内（不撑出离屏滚动）
  const placed = [...untouched];
  displaced.sort((a, b) => b.w * b.h - a.w * a.h);
  for (const other of displaced) {
    const slot = findNearestAvailableSlot(other.w, other.h, placed, cols, rows, other.x, other.y, false);
    if (!slot) {
      return null;
    }
    placed.push({ ...other, x: slot.x, y: slot.y });
  }

  return placed;
}

export function moveHomeWidget(
  items: readonly HomeWidgetPlacement[],
  id: HomeWidgetId,
  targetX: number,
  targetY: number,
  cols: number,
  rows: number,
): { ok: boolean; items: HomeWidgetPlacement[] } {
  const current = items.find((item) => item.id === id);
  if (!current) return { ok: false, items: [...items] };

  const clampedX = clamp(Math.round(targetX), 0, Math.max(0, cols - current.w));
  const clampedY = clamp(Math.round(targetY), 0, Math.max(0, rows - current.h));
  if (clampedX === current.x && clampedY === current.y) {
    return { ok: true, items: [...items] };
  }

  const next = placeWithSmartRelocate(
    items,
    id,
    { ...current, x: clampedX, y: clampedY },
    cols,
    rows,
  );

  if (!next) {
    return { ok: false, items: [...items] };
  }
  return { ok: true, items: next };
}

export function resizeHomeWidget(
  items: readonly HomeWidgetPlacement[],
  id: HomeWidgetId,
  rawW: number,
  rawH: number,
  cols: number,
  rows: number,
): { ok: boolean; items: HomeWidgetPlacement[]; reason?: string } {
  const current = items.find((item) => item.id === id);
  const def = HOME_WIDGET_CATALOG[id];
  if (!current || !def) {
    return { ok: false, items: [...items], reason: '未找到该小组件' };
  }

  const nextW = clamp(Math.round(rawW), Math.min(def.minW, cols), Math.min(def.maxW, cols));
  const nextH = clamp(Math.round(rawH), Math.min(def.minH, rows), Math.min(def.maxH, rows));
  const nextX = clamp(current.x, 0, Math.max(0, cols - nextW));
  const nextY = clamp(current.y, 0, Math.max(0, rows - nextH));

  if (nextW === current.w && nextH === current.h && nextX === current.x && nextY === current.y) {
    return { ok: true, items: [...items] };
  }

  const next = placeWithSmartRelocate(
    items,
    id,
    { ...current, x: nextX, y: nextY, w: nextW, h: nextH },
    cols,
    rows,
  );

  if (!next) {
    return {
      ok: false,
      items: [...items],
      reason: '当前画布空间不足以放大该组件，可先缩小/移除其他组件或拉大窗口',
    };
  }

  return { ok: true, items: next };
}

export function addHomeWidget(
  items: readonly HomeWidgetPlacement[],
  id: HomeWidgetId,
  cols: number,
  rows: number,
): { ok: boolean; items: HomeWidgetPlacement[]; reason?: string } {
  const def = HOME_WIDGET_CATALOG[id];
  if (!def) {
    return { ok: false, items: [...items], reason: '未知小组件类型' };
  }
  if (items.some((item) => item.id === id)) {
    return { ok: false, items: [...items], reason: '该小组件已在看板中' };
  }

  const candidates: Array<{ w: number; h: number }> = [
    { w: def.defaultW, h: def.defaultH },
    ...def.sizePresets.map((p) => ({ w: p.w, h: p.h })),
    { w: def.minW, h: def.minH },
  ];

  const tried = new Set<string>();
  for (const cand of candidates) {
    const w = clamp(cand.w, Math.min(def.minW, cols), Math.min(def.maxW, cols));
    const h = clamp(cand.h, Math.min(def.minH, rows), Math.min(def.maxH, rows));
    const key = `${w}x${h}`;
    if (tried.has(key)) continue;
    tried.add(key);

    const slot = findNearestAvailableSlot(w, h, items, cols, rows, 0, 0, false);
    if (slot) {
      return {
        ok: true,
        items: [...items, { id, x: slot.x, y: slot.y, w, h }],
      };
    }
  }

  return {
    ok: false,
    items: [...items],
    reason: `当前 ${cols}×${rows} 画布暂无足够空位，可先缩小/移除其它小组件，或拉大软件窗口获得更多格子`,
  };
}

export function removeHomeWidget(
  items: readonly HomeWidgetPlacement[],
  id: HomeWidgetId,
): { ok: boolean; items: HomeWidgetPlacement[]; reason?: string } {
  const def = HOME_WIDGET_CATALOG[id];
  if (def?.required) {
    return {
      ok: false,
      items: [...items],
      reason: `「${def.title}」为核心必选组件，不可删除`,
    };
  }
  return {
    ok: true,
    items: items.filter((item) => item.id !== id),
  };
}

/** 构造按账号隔离的本地布局存储键 */
export function buildHomeLayoutStorageKey(subject: string | null | undefined): string {
  const safeSubject = subject && subject.trim() ? subject.trim() : 'guest';
  return `orbit:home-widgets:v${HOME_GRID_STORAGE_VERSION}:${safeSubject}`;
}
