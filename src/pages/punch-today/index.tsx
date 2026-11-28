/**
 * LecPunch 今日专注主屏（自由小组件单屏看板）：
 * - 画布严格锁死在视口内，根据软件窗口大小通过 ResizeObserver 动态计算网格规格（cols × rows）
 * - 支持编辑态拖拽换位、右下角跨格缩放、快捷尺寸切换、小组件库自由增删与官方排版预设
 * - 核心必选组件（专注打卡、本周值日生）支持调位置和大小但不可删除
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Avatar, Button, Tag } from '@lec-space/liquidglass';
import { RefreshCw, ShieldCheck } from '@lec-space/icons';
import {
  Award,
  Check,
  GripVertical,
  IdCard,
  LayoutGrid,
  Lock,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Wifi,
  X,
} from 'lucide-react';
import {
  formatReadableDuration,
  getCurrentIsoWeek,
  type TeamActiveMember,
} from '@shared/punch';
import {
  HOME_GRID_GAP,
  HOME_WIDGET_CATALOG,
  addHomeWidget,
  buildHomeLayoutStorageKey,
  computeGridMetrics,
  createDefaultHomeLayoutDocument,
  moveHomeWidget,
  removeHomeWidget,
  resizeHomeWidget,
  resolveViewportLayout,
  sanitizeHomeLayout,
  sanitizeHomeLayoutDocument,
  type HomeGridMetrics,
  type HomeLayoutDocument,
  type HomeLayoutPreset,
  type HomeWidgetId,
  type HomeWidgetPlacement,
} from '@shared/homeWidgets';
import { dutyWeek, type DutySchedule } from '@shared/duty';
import { MemberProfileDialog, type MemberProfileSeed } from '@/components/MemberProfileDialog';
import { TitleBadgeList } from '@/components/TitleBadge';
import { getOrbitClient } from '@/services/orbitClient';
import { orbitServerApi } from '@/services/orbitServerApi';
import { dutyRefreshFailure } from '@/services/dutySync';
import { notifyToast } from '@/services/orbitToast';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { useScheduleStore } from '@/stores/useScheduleStore';
import { useCalendarStore } from '@/stores/useCalendarStore';
import { HomeWidgetContent, type HomeWidgetRenderContext } from './HomeWidgetCards';
import { HomeWidgetDrawer } from './HomeWidgetDrawer';
import styles from './PunchToday.module.css';

interface DragInteraction {
  mode: 'move' | 'resize';
  id: HomeWidgetId;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  deltaX: number;
  deltaY: number;
  origin: HomeWidgetPlacement;
  preview: HomeWidgetPlacement;
  valid: boolean;
  /** 操作期间使用的有效行数，防止拖拽中途改变网格行高 */
  rows: number;
  baseItems: HomeWidgetPlacement[];
}

/** 跟随 Orbit 外观配置与系统深浅色解析当前生效主题，避免特效背景硬编码浅底。 */
function useResolvedTheme(preference: 'system' | 'light' | 'dark'): 'light' | 'dark' {
  const [systemDark, setSystemDark] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches,
  );

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return preference === 'system' ? (systemDark ? 'dark' : 'light') : preference;
}

function readStoredLayout(storageKey: string): HomeLayoutDocument {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return createDefaultHomeLayoutDocument();
    const parsed = JSON.parse(raw) as unknown;
    return sanitizeHomeLayoutDocument(parsed);
  } catch {
    return createDefaultHomeLayoutDocument();
  }
}

function saveStoredLayout(storageKey: string, doc: HomeLayoutDocument): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(doc));
  } catch {
    // 忽略受限环境下的本地存储异常
  }
}

export function PunchTodayPage(): JSX.Element {
  const auth = useOrbitStore((s) => s.auth);
  const config = useOrbitStore((s) => s.config);
  const attendance = useOrbitStore((s) => s.attendance);
  const networkStatus = useOrbitStore((s) => s.networkStatus);
  const teamActive = useOrbitStore((s) => s.teamActive);
  const frenzyActive = useOrbitStore((s) => s.feverActive);
  const weeklyStats = useOrbitStore((s) => s.weeklyStats);
  const points = useOrbitStore((s) => s.points);
  const teamRanking = useOrbitStore((s) => s.teamRanking);
  const myTitles = useOrbitStore((s) => s.myTitles);
  const toggleCheckInOut = useOrbitStore((s) => s.toggleCheckInOut);
  const refreshNetworkStatus = useOrbitStore((s) => s.refreshNetworkStatus);
  const openTitleCabinet = useOrbitStore((s) => s.openTitleCabinet);
  const updateConfig = useOrbitStore((s) => s.updateConfig);
  const setLoginModalOpen = useOrbitStore((s) => s.setLoginModalOpen);
  const setActiveTab = useOrbitStore((s) => s.setActiveTab);

  // 课表与日程/任务数据（供首页课表与日程任务小组件直接消费）
  const scheduleLoaded = useScheduleStore((s) => s.loaded);
  const scheduleLoading = useScheduleStore((s) => s.loading);
  const scheduleDetail = useScheduleStore((s) => s.activeDetail);
  const loadScheduleAll = useScheduleStore((s) => s.loadAll);

  const calendarLoaded = useCalendarStore((s) => s.loaded);
  const calendarLoading = useCalendarStore((s) => s.loading);
  const calendarEvents = useCalendarStore((s) => s.events);
  const studioEvents = useCalendarStore((s) => s.studioEvents);
  const calendarTasks = useCalendarStore((s) => s.tasks);
  const loadCalendarSnapshot = useCalendarStore((s) => s.loadSnapshot);
  const toggleCalendarTask = useCalendarStore((s) => s.toggleTask);

  const resolvedTheme = useResolvedTheme(config.theme);
  const storageKey = useMemo(
    () => buildHomeLayoutStorageKey(auth.authenticated ? auth.profile?.subject : null),
    [auth.authenticated, auth.profile?.subject],
  );

  const [storedLayout, setStoredLayout] = useState<HomeLayoutDocument>(() =>
    readStoredLayout(storageKey),
  );
  const [editMode, setEditMode] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // 切换账号时同步读取对应账号的专属布局
  useEffect(() => {
    setStoredLayout(readStoredLayout(storageKey));
  }, [storageKey]);

  // 监听主画布真实尺寸，随软件窗口大小动态计算网格规格 (cols × rows)
  const boardRef = useRef<HTMLDivElement | null>(null);
  const [gridMetrics, setGridMetrics] = useState<HomeGridMetrics>(() =>
    computeGridMetrics(980, 600, HOME_GRID_GAP),
  );

  const commitLayout = useCallback(
    (next: HomeWidgetPlacement[], baseCols = gridMetrics.cols, baseRows = gridMetrics.rows) => {
      const sanitized = sanitizeHomeLayout(next);
      const doc: HomeLayoutDocument = {
        version: 2,
        baseCols,
        baseRows,
        items: sanitized,
      };
      setStoredLayout(doc);
      saveStoredLayout(storageKey, doc);
    },
    [storageKey, gridMetrics.cols, gridMetrics.rows],
  );

  // 首次打开首页时按需预加载课表与日程快照，保证小组件开屏即有真实数据
  useEffect(() => {
    if (!scheduleLoaded && !scheduleLoading) {
      void loadScheduleAll();
    }
  }, [scheduleLoaded, scheduleLoading, loadScheduleAll]);

  useEffect(() => {
    if (!calendarLoaded && !calendarLoading) {
      void loadCalendarSnapshot({
        syncStudio: auth.authenticated && auth.isStudioMember,
        subject: auth.profile?.subject ?? null,
      });
    }
  }, [
    calendarLoaded,
    calendarLoading,
    loadCalendarSnapshot,
    auth.authenticated,
    auth.isStudioMember,
    auth.profile?.subject,
  ]);

  useEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const next = computeGridMetrics(rect.width, rect.height, HOME_GRID_GAP);
      setGridMetrics((prev) =>
        prev.cols === next.cols &&
        prev.rows === next.rows &&
        Math.abs(prev.cellWidth - next.cellWidth) < 1 &&
        Math.abs(prev.cellHeight - next.cellHeight) < 1
          ? prev
          : next,
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const resolvedLayout = useMemo(
    () => resolveViewportLayout(storedLayout, gridMetrics.cols, gridMetrics.rows),
    [storedLayout, gridMetrics.cols, gridMetrics.rows],
  );

  const [dragState, setDragState] = useState<DragInteraction | null>(null);
  const dragStateRef = useRef<DragInteraction | null>(null);
  dragStateRef.current = dragState;

  // 实时计时与值日排班状态
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [{ schedule, message: dutyMessage }, setDuty] = useState<{
    schedule: DutySchedule | null;
    message: string;
  }>({ schedule: null, message: '' });

  useEffect(() => {
    setDuty({ schedule: null, message: '' });
    if (!auth.authenticated || !auth.isStudioMember) return;
    let active = true;
    const load = () =>
      orbitServerApi
        .getDutySchedule()
        .then((next) => {
          if (active) setDuty({ schedule: next, message: '' });
        })
        .catch((error) => {
          if (active) setDuty((prev) => dutyRefreshFailure(prev.schedule, error));
        });
    void load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [auth.authenticated, auth.isStudioMember, auth.profile?.subject]);

  const duty = dutyWeek(nowMs, schedule);
  const [busy, setBusy] = useState(false);
  const [recheckingEnv, setRecheckingEnv] = useState(false);
  const [selectedMember, setSelectedMember] = useState<TeamActiveMember | null>(null);
  const [profileSeed, setProfileSeed] = useState<MemberProfileSeed | null>(null);
  const [popoverPos, setPopoverPos] = useState<{
    left: number;
    top: number;
    placement: 'top' | 'bottom';
  } | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const liveSessionSeconds = useMemo(() => {
    if (!attendance?.isCheckedIn) return 0;
    if (attendance.checkedInAt) {
      const start = Date.parse(attendance.checkedInAt);
      if (!Number.isNaN(start)) {
        return Math.max(0, Math.floor((nowMs - start) / 1000));
      }
    }
    return attendance.currentSessionSeconds ?? 0;
  }, [attendance, nowMs]);

  const todayTotalSeconds = (attendance?.todayDurationSeconds ?? 0) + liveSessionSeconds;
  const weekTotalSeconds =
    (weeklyStats?.totalDurationSeconds ?? attendance?.weekDurationSeconds ?? 0) + liveSessionSeconds;
  const weekTargetSeconds =
    weeklyStats?.targetDurationSeconds ?? attendance?.weekTargetSeconds ?? 18 * 3600;
  const weekPercent = Math.min(
    100,
    Math.round((weekTotalSeconds / Math.max(1, weekTargetSeconds)) * 100),
  );

  // 同步系统托盘实时计时
  useEffect(() => {
    void getOrbitClient().system.updateTrayPunch({
      checkedIn: Boolean(attendance?.isCheckedIn),
      elapsedSeconds: liveSessionSeconds,
      statusLabel: auth.authenticated ? '未在打卡' : '未登录',
    });
  }, [attendance?.isCheckedIn, liveSessionSeconds, auth.authenticated]);

  const handleRecheckEnvironment = async () => {
    if (!auth.authenticated || recheckingEnv) return;
    setRecheckingEnv(true);
    const next = await refreshNetworkStatus(true);
    setRecheckingEnv(false);
    if (!next) return;
    if (next.wifiFingerprintEnabled) {
      notifyToast({
        tone: next.allowed ? 'success' : 'info',
        title: next.allowed ? '已识别工作室环境' : '未识别到工作室环境',
        description: next.allowed
          ? `命中 ${next.matchedCount ?? 0} 个工作室信号点，可正常签到 / 签退。`
          : next.scanError || next.reason || '请确认身处工作室并开启本机 Wi-Fi 后重试。',
      });
    } else {
      notifyToast({
        tone: next.allowed ? 'success' : 'info',
        title: next.allowed ? '当前网络允许签到' : '当前网络禁止签到',
        description: next.clientIp ? `出口 IP：${next.clientIp}` : next.reason,
      });
    }
  };

  const handleTogglePunch = useCallback(async () => {
    if (!auth.authenticated) {
      setLoginModalOpen(true);
      return;
    }
    setBusy(true);
    const res = await toggleCheckInOut();
    setBusy(false);
    notifyToast({
      tone: res.ok ? 'success' : 'error',
      title: res.ok ? (attendance?.isCheckedIn ? '已结束本次专注' : '签到成功') : '考勤操作失败',
      description: res.message,
      action:
        res.status === 401
          ? { label: '重新登录', onClick: () => setLoginModalOpen(true) }
          : undefined,
    });
  }, [auth.authenticated, attendance?.isCheckedIn, setLoginModalOpen, toggleCheckInOut]);

  const openMemberDetail = useCallback(
    (member: TeamActiveMember, e: ReactMouseEvent<HTMLButtonElement>) => {
      if (editMode) return;
      if (selectedMember?.userId === member.userId) {
        setSelectedMember(null);
        setPopoverPos(null);
        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const cardWidth = 272;
      const cardHeight = 166;
      const margin = 14;
      const centerX = rect.left + rect.width / 2;
      const left = Math.max(
        margin,
        Math.min(centerX - cardWidth / 2, window.innerWidth - cardWidth - margin),
      );
      const placeAbove = rect.top > cardHeight + 24;
      const top = placeAbove ? rect.top - 10 : rect.bottom + 10;
      setSelectedMember(member);
      setPopoverPos({ left, top, placement: placeAbove ? 'top' : 'bottom' });
    },
    [editMode, selectedMember?.userId],
  );

  useEffect(() => {
    if (!selectedMember) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (popoverRef.current?.contains(target)) return;
      if (target?.closest('[data-presence-chip="true"]')) return;
      setSelectedMember(null);
      setPopoverPos(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelectedMember(null);
        setPopoverPos(null);
      }
    };
    const onDismiss = () => {
      setSelectedMember(null);
      setPopoverPos(null);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onDismiss);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onDismiss);
    };
  }, [selectedMember]);

  // 拖拽移动与跨格缩放全局指针监听
  useEffect(() => {
    if (!dragState) return;

    const onPointerMove = (e: PointerEvent) => {
      const cur = dragStateRef.current;
      if (!cur || e.pointerId !== cur.pointerId) return;

      const deltaX = e.clientX - cur.startClientX;
      const deltaY = e.clientY - cur.startClientY;
      const stepX = gridMetrics.cellWidth + gridMetrics.gap;
      const stepY = gridMetrics.cellHeight + gridMetrics.gap;

      if (cur.mode === 'move') {
        const dxCols = Math.round(deltaX / stepX);
        const dyRows = Math.round(deltaY / stepY);
        const nextX = Math.max(0, Math.min(gridMetrics.cols - cur.origin.w, cur.origin.x + dxCols));
        const nextY = Math.max(0, Math.min(cur.rows - cur.origin.h, cur.origin.y + dyRows));
        const result = moveHomeWidget(
          cur.baseItems,
          cur.id,
          nextX,
          nextY,
          gridMetrics.cols,
          cur.rows,
        );
        setDragState({
          ...cur,
          deltaX,
          deltaY,
          preview: { ...cur.origin, x: nextX, y: nextY },
          valid: result.ok,
        });
      } else {
        const def = HOME_WIDGET_CATALOG[cur.id];
        const dw = Math.round(deltaX / stepX);
        const dh = Math.round(deltaY / stepY);
        const targetW = Math.max(
          Math.min(def.minW, gridMetrics.cols),
          Math.min(Math.min(def.maxW, gridMetrics.cols - cur.origin.x), cur.origin.w + dw),
        );
        const targetH = Math.max(
          Math.min(def.minH, cur.rows),
          Math.min(Math.min(def.maxH, cur.rows - cur.origin.y), cur.origin.h + dh),
        );
        const result = resizeHomeWidget(
          cur.baseItems,
          cur.id,
          targetW,
          targetH,
          gridMetrics.cols,
          cur.rows,
        );
        setDragState({
          ...cur,
          deltaX,
          deltaY,
          preview: { ...cur.origin, w: targetW, h: targetH },
          valid: result.ok,
        });
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const cur = dragStateRef.current;
      if (!cur || e.pointerId !== cur.pointerId) return;

      if (cur.mode === 'move') {
        const res = moveHomeWidget(
          cur.baseItems,
          cur.id,
          cur.preview.x,
          cur.preview.y,
          gridMetrics.cols,
          cur.rows,
        );
        if (res.ok) {
          commitLayout(res.items);
        } else {
          notifyToast({
            tone: 'info',
            title: '该位置空间不足',
            description: '目标区域与其他组件冲突，可先挪出空位或缩小组件再试。',
          });
        }
      } else {
        const res = resizeHomeWidget(
          cur.baseItems,
          cur.id,
          cur.preview.w,
          cur.preview.h,
          gridMetrics.cols,
          cur.rows,
        );
        if (res.ok) {
          commitLayout(res.items);
        } else if (res.reason) {
          notifyToast({
            tone: 'info',
            title: '无法调整到该尺寸',
            description: res.reason,
          });
        }
      }
      setDragState(null);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [dragState !== null, gridMetrics, commitLayout]);

  const startDrag = (
    mode: 'move' | 'resize',
    item: HomeWidgetPlacement,
    e: ReactPointerEvent<HTMLElement>,
  ) => {
    if (!editMode || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (mode === 'move' && target?.closest('[data-widget-control="true"]')) return;
    e.preventDefault();
    e.stopPropagation();

    setDragState({
      mode,
      id: item.id,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      deltaX: 0,
      deltaY: 0,
      origin: { ...item },
      preview: { ...item },
      valid: true,
      rows: resolvedLayout.effectiveRows,
      baseItems: resolvedLayout.items.map((p) => ({ ...p })),
    });
  };

  const handleQuickResize = (id: HomeWidgetId, w: number, h: number) => {
    const res = resizeHomeWidget(
      resolvedLayout.items,
      id,
      w,
      h,
      gridMetrics.cols,
      resolvedLayout.effectiveRows,
    );
    if (res.ok) {
      commitLayout(res.items);
    } else {
      notifyToast({
        tone: 'info',
        title: '无法切换到该尺寸',
        description: res.reason || '当前画布空位不足，可先调整其他小组件或拉大窗口。',
      });
    }
  };

  const handleRemoveWidget = (id: HomeWidgetId) => {
    const res = removeHomeWidget(resolvedLayout.items, id);
    if (res.ok) {
      commitLayout(res.items);
    } else if (res.reason) {
      notifyToast({
        tone: 'info',
        title: '核心组件已锁定',
        description: res.reason,
      });
    }
  };

  const handleAddWidget = (id: HomeWidgetId) => {
    const res = addHomeWidget(
      resolvedLayout.items,
      id,
      gridMetrics.cols,
      resolvedLayout.effectiveRows,
    );
    if (res.ok) {
      commitLayout(res.items);
      notifyToast({
        tone: 'success',
        title: `已添加「${HOME_WIDGET_CATALOG[id].title}」`,
        description: '可直接拖动调整位置，或拖动右下角手柄缩放尺寸。',
      });
    } else {
      notifyToast({
        tone: 'info',
        title: '当前空位不足',
        description: res.reason,
      });
    }
  };

  const handleApplyPreset = (preset: HomeLayoutPreset) => {
    commitLayout(
      preset.items.map((item) => ({ ...item })),
      preset.baseCols,
      preset.baseRows,
    );
    notifyToast({
      tone: 'success',
      title: `已切换「${preset.name}」排版`,
      description: preset.description,
    });
  };

  const handleResetLayout = () => {
    const defDoc = createDefaultHomeLayoutDocument();
    commitLayout(defDoc.items, defDoc.baseCols, defDoc.baseRows);
    notifyToast({
      tone: 'success',
      title: '已恢复默认排版',
    });
  };

  const todayLabel = useMemo(
    () =>
      new Intl.DateTimeFormat('zh-CN', {
        month: 'long',
        day: 'numeric',
        weekday: 'long',
      }).format(new Date(nowMs)),
    [Math.floor(nowMs / 60_000)],
  );

  const activeWidgetIds = useMemo(
    () => new Set<HomeWidgetId>(resolvedLayout.items.map((item) => item.id)),
    [resolvedLayout.items],
  );

  const renderContext: HomeWidgetRenderContext = {
    nowMs,
    authenticated: auth.authenticated,
    isStudioMember: auth.isStudioMember,
    currentSubject: auth.profile?.subject ?? null,
    currentUsername: auth.profile?.username ?? null,
    resolvedTheme,
    editMode,
    attendance,
    liveSessionSeconds,
    todayTotalSeconds,
    weekTotalSeconds,
    weekTargetSeconds,
    weekPercent,
    frenzyActive,
    frenzyFlamesEnabled: config.frenzyFlamesEnabled,
    networkStatus,
    punchBusy: busy,
    onTogglePunch: () => void handleTogglePunch(),
    points,
    remindersEnabled: config.remindersEnabled,
    onToggleReminders: (checked) => void updateConfig({ remindersEnabled: checked }),
    teamActive,
    selectedMemberId: selectedMember?.userId ?? null,
    onSelectMember: openMemberDetail,
    duty,
    dutySchedule: schedule,
    dutyMessage,
    scheduleDetail,
    calendarEvents,
    studioEvents,
    calendarTasks,
    onToggleTask: (taskId, completed) => void toggleCalendarTask(taskId, completed),
    teamRanking,
    onNavigateTab: setActiveTab,
  };

  // 日常态按实际占用行数均匀撑满视口（避免底部大片空白），编辑态展示完整有效行数以便拖拽到空行
  const renderRows = editMode
    ? resolvedLayout.effectiveRows
    : Math.min(resolvedLayout.effectiveRows, Math.max(1, resolvedLayout.usedRows));
  const totalSlotCount = gridMetrics.cols * renderRows;

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerLeft}>
          <div className={styles.headingRow}>
            <h1 className={styles.heading}>今日专注</h1>
            {myTitles && myTitles.displayTitles.length > 0 && (
              <TitleBadgeList
                titles={myTitles.displayTitles}
                size="sm"
                maxVisible={3}
                onBadgeClick={() => openTitleCabinet()}
              />
            )}
            {auth.authenticated && (
              <Button
                variant="glass"
                size="small"
                icon={<Award size={13} />}
                onClick={() => openTitleCabinet()}
              >
                称号图鉴
                {myTitles
                  ? ` ${myTitles.catalog.filter((c) => c.unlocked).length}/${myTitles.catalog.length}`
                  : ''}
              </Button>
            )}
            <span className={styles.datePill}>
              {todayLabel} · {getCurrentIsoWeek()}
            </span>
          </div>
        </div>

        <div className={styles.headerActions}>
          {editMode ? (
            <>
              <span
                className={styles.gridSpecBadge}
                title="网格行列会随软件窗口尺寸自动适配"
              >
                <LayoutGrid size={13} /> {gridMetrics.cols} × {resolvedLayout.effectiveRows} 格
              </span>
              <Button
                variant="glass"
                size="small"
                icon={<Plus size={13} />}
                onClick={() => setDrawerOpen(true)}
              >
                小组件库
              </Button>
              <Button
                variant="glass"
                size="small"
                icon={<RotateCcw size={13} />}
                onClick={handleResetLayout}
              >
                重置
              </Button>
              <Button
                variant="filled"
                size="small"
                icon={<Check size={13} />}
                onClick={() => {
                  setEditMode(false);
                  setDrawerOpen(false);
                }}
              >
                完成布局
              </Button>
            </>
          ) : (
            <>
              {networkStatus ? (
                <button
                  type="button"
                  className={styles.statusTrigger}
                  onClick={() => void handleRecheckEnvironment()}
                  disabled={recheckingEnv}
                  title={networkStatus.scanError || networkStatus.reason || '点击重新检测当前工作室环境'}
                >
                  <Tag
                    tone={networkStatus.allowed ? 'success' : 'warning'}
                    icon={
                      recheckingEnv ? (
                        <RefreshCw size={13} className={styles.spinIcon} />
                      ) : networkStatus.wifiFingerprintEnabled ? (
                        <Wifi size={13} />
                      ) : (
                        <ShieldCheck size={13} />
                      )
                    }
                  >
                    {recheckingEnv
                      ? '正在检测环境…'
                      : networkStatus.wifiFingerprintEnabled
                        ? networkStatus.allowed
                          ? `工作室环境（${networkStatus.matchedCount ?? 0} 信号）`
                          : '未在工作室环境内（点此重扫）'
                        : networkStatus.allowed
                          ? `允许签到网络`
                          : '当前网络禁止签到'}
                  </Tag>
                </button>
              ) : (
                <Tag tone="neutral">同步网络策略中</Tag>
              )}
              <Button
                variant="glass"
                size="small"
                icon={<SlidersHorizontal size={13} />}
                onClick={() => {
                  setSelectedMember(null);
                  setPopoverPos(null);
                  setEditMode(true);
                }}
              >
                自定义看板
              </Button>
            </>
          )}
        </div>
      </header>

      <div
        ref={boardRef}
        className={`${styles.boardViewport} ${
          resolvedLayout.overflowed ? styles.boardViewportScrollable : ''
        }`}
      >
        <div
          className={styles.boardGrid}
          style={{
            gridTemplateColumns: `repeat(${gridMetrics.cols}, minmax(0, 1fr))`,
            gridTemplateRows: resolvedLayout.overflowed
              ? `repeat(${renderRows}, ${Math.round(gridMetrics.cellHeight)}px)`
              : `repeat(${renderRows}, minmax(0, 1fr))`,
            gap: `${HOME_GRID_GAP}px`,
          }}
        >
          {/* 编辑态背景虚线网格槽位：直观呈现当前窗口自动生成的格子数量 */}
          {editMode && (
            <div
              className={styles.gridBackdrop}
              aria-hidden="true"
              style={{
                gridTemplateColumns: `repeat(${gridMetrics.cols}, minmax(0, 1fr))`,
                gridTemplateRows: resolvedLayout.overflowed
                  ? `repeat(${renderRows}, ${Math.round(gridMetrics.cellHeight)}px)`
                  : `repeat(${renderRows}, minmax(0, 1fr))`,
                gap: `${HOME_GRID_GAP}px`,
              }}
            >
              {Array.from({ length: totalSlotCount }).map((_, idx) => (
                <div key={idx} className={styles.gridSlotCell} />
              ))}
            </div>
          )}

          {/* 拖拽移动或跨格缩放时的实时磁吸落点预览框 */}
          {dragState && (
            <div
              className={`${styles.dropPreview} ${
                dragState.valid ? styles.dropPreviewValid : styles.dropPreviewInvalid
              }`}
              style={{
                gridColumn: `${dragState.preview.x + 1} / span ${dragState.preview.w}`,
                gridRow: `${dragState.preview.y + 1} / span ${dragState.preview.h}`,
              }}
            >
              <span className={styles.dropPreviewLabel}>
                {dragState.preview.w} × {dragState.preview.h}
                {!dragState.valid ? ' · 空位不足' : ''}
              </span>
            </div>
          )}

          {/* 渲染每一个小组件卡片 */}
          {resolvedLayout.items.map((item) => {
            const def = HOME_WIDGET_CATALOG[item.id];
            const isDragging = dragState?.id === item.id;
            const moveTransform =
              isDragging && dragState.mode === 'move'
                ? `translate3d(${dragState.deltaX}px, ${dragState.deltaY}px, 0) scale(1.015)`
                : undefined;

            return (
              <section
                key={item.id}
                className={`${styles.widgetCard} ${editMode ? styles.widgetCardEditable : ''} ${
                  isDragging ? styles.widgetCardDragging : ''
                }`}
                style={{
                  gridColumn: `${item.x + 1} / span ${item.w}`,
                  gridRow: `${item.y + 1} / span ${item.h}`,
                  transform: moveTransform,
                }}
                onPointerDown={(e) => startDrag('move', item, e)}
              >
                {editMode && (
                  <div className={styles.widgetEditBar}>
                    <div className={styles.widgetEditLeft}>
                      <GripVertical size={13} className={styles.dragGripIcon} />
                      <span className={styles.widgetEditName}>{def.title}</span>
                      {def.required && (
                        <span className={styles.requiredLockBadge} title="核心必选组件不可删除">
                          <Lock size={10} /> 必选
                        </span>
                      )}
                    </div>

                    <div className={styles.widgetEditRight} data-widget-control="true">
                      <div className={styles.sizePresetGroup}>
                        {def.sizePresets
                          .filter((p) => p.w <= gridMetrics.cols && p.h <= resolvedLayout.effectiveRows)
                          .map((preset) => {
                            const active = item.w === preset.w && item.h === preset.h;
                            return (
                              <button
                                key={`${preset.w}x${preset.h}`}
                                type="button"
                                className={`${styles.sizePresetBtn} ${
                                  active ? styles.sizePresetBtnActive : ''
                                }`}
                                onClick={() => handleQuickResize(item.id, preset.w, preset.h)}
                              >
                                {preset.w}×{preset.h}
                              </button>
                            );
                          })}
                      </div>

                      {!def.required && (
                        <button
                          type="button"
                          className={styles.widgetRemoveBtn}
                          title={`移除「${def.title}」`}
                          onClick={() => handleRemoveWidget(item.id)}
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div className={`${styles.widgetInner} ${editMode ? styles.widgetInnerEditing : ''}`}>
                  <HomeWidgetContent placement={item} ctx={renderContext} />
                </div>

                {editMode && (
                  <div
                    role="separator"
                    aria-label={`拖动调整${def.title}尺寸`}
                    data-widget-control="true"
                    className={styles.resizeHandle}
                    title="拖拽调整组件大小"
                    onPointerDown={(e) => startDrag('resize', item, e)}
                  />
                )}
              </section>
            );
          })}
        </div>
      </div>

      <HomeWidgetDrawer
        open={drawerOpen}
        activeWidgetIds={activeWidgetIds}
        cols={gridMetrics.cols}
        rows={resolvedLayout.effectiveRows}
        onClose={() => setDrawerOpen(false)}
        onAddWidget={handleAddWidget}
        onApplyPreset={handleApplyPreset}
      />

      {selectedMember && popoverPos && (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="成员在岗详情"
          className={`${styles.memberPopover} ${
            popoverPos.placement === 'top' ? styles.memberPopoverTop : styles.memberPopoverBottom
          }`}
          style={{ left: popoverPos.left, top: popoverPos.top }}
        >
          <div className={styles.popoverHeader}>
            <Avatar
              src={selectedMember.avatar}
              name={selectedMember.realName || selectedMember.displayName}
              size="regular"
            />
            <div className={styles.popoverTitleWrap}>
              <div className={styles.popoverNameRow}>
                <h3 className={styles.popoverTitle}>{selectedMember.displayName}</h3>
                <span className={styles.popoverLiveBadge}>专注中</span>
              </div>
              <p className={styles.popoverSub}>{selectedMember.teamName || 'LEC 工作室正式成员'}</p>
            </div>
          </div>

          {selectedMember.titles && selectedMember.titles.length > 0 && (
            <div className={styles.popoverTitles}>
              <TitleBadgeList titles={selectedMember.titles} size="xs" maxVisible={4} />
            </div>
          )}

          <div className={styles.popoverRows}>
            <div className={styles.popoverInfoRow}>
              <span>签到时间</span>
              <strong>{new Date(selectedMember.checkedInAt).toLocaleTimeString('zh-CN')}</strong>
            </div>
            {typeof selectedMember.durationSeconds === 'number' && (
              <div className={styles.popoverInfoRow}>
                <span>本次已专注</span>
                <strong>{formatReadableDuration(selectedMember.durationSeconds)}</strong>
              </div>
            )}
          </div>

          <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
            <Button
              variant="glass"
              size="small"
              icon={<IdCard size={13} />}
              onClick={() => {
                const target = selectedMember;
                setSelectedMember(null);
                setPopoverPos(null);
                setProfileSeed({
                  id: target.userId,
                  username: target.username,
                  displayName: target.displayName,
                  realName: target.realName,
                  nickname: target.nickname,
                  avatar: target.avatar,
                  teamName: target.teamName,
                  titles: target.titles,
                  active: target,
                });
              }}
            >
              查看个人名片
            </Button>
          </div>
        </div>
      )}

      <MemberProfileDialog seed={profileSeed} onClose={() => setProfileSeed(null)} />
    </div>
  );
}
