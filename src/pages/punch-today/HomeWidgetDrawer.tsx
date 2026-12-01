/**
 * 首页小组件库 & 官方预设排版右侧抽屉：
 * 仅在编辑布局态打开，支持一键套用预设排版、向画布添加新小组件，并清晰标注必选核心组件。
 */
import { useEffect, useLayoutEffect, useRef, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { Button, Tag } from '@lec-space/liquidglass';
import { LayoutGrid, Lock, Plus, Sparkles, X } from 'lucide-react';
import {
  HOME_LAYOUT_PRESETS,
  HOME_WIDGET_LIST,
  type HomeLayoutPreset,
  type HomeWidgetId,
} from '@shared/homeWidgets';
import { useOrbitStore } from '@/stores/useOrbitStore';
import styles from './PunchToday.module.css';

interface HomeWidgetDrawerProps {
  open: boolean;
  activeWidgetIds: ReadonlySet<HomeWidgetId>;
  cols: number;
  rows: number;
  onClose: () => void;
  onAddWidget: (id: HomeWidgetId) => void;
  onApplyPreset: (preset: HomeLayoutPreset) => void;
}

const CATEGORY_LABEL: Record<'core' | 'studio' | 'schedule', string> = {
  core: '考勤核心',
  studio: '工作室氛围',
  schedule: '课表与日程',
};

export function HomeWidgetDrawer({
  open,
  activeWidgetIds,
  cols,
  rows,
  onClose,
  onAddWidget,
  onApplyPreset,
}: HomeWidgetDrawerProps): JSX.Element | null {
  const pushOverlay = useOrbitStore((s) => s.pushOverlay);
  const popOverlay = useOrbitStore((s) => s.popOverlay);
  const panelRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    if (!open || !panelRef.current) return;
    const trigger = document.activeElement;
    const root = document.getElementById('root');
    const wasInert = root?.inert ?? false;
    if (root) root.inert = true;
    panelRef.current.querySelector('button')?.focus({ preventScroll: true });
    return () => {
      if (root) root.inert = wasInert;
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open]);

  // 将 overlay 避让与 Esc 监听拆分为独立 Effect，防止父组件每秒计时传入新 onClose 导致伴随栏反复闪动与 IPC 风暴
  useEffect(() => {
    if (!open) return;
    pushOverlay();
    return () => popOverlay();
  }, [open, pushOverlay, popOverlay]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  // 伴随栏打开时主内容区有 layout containment，抽屉须相对整窗定位。
  return createPortal(
    <div className={styles.drawerBackdrop} onMouseDown={onClose}>
      <aside
        ref={panelRef}
        className={styles.drawerPanel}
        role="dialog"
        aria-modal="true"
        aria-label="小组件库与预设排版"
        onKeyDown={(e) => {
          if (e.key !== 'Tab') return;
          const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled');
          const first = buttons[0];
          const last = buttons[buttons.length - 1];
          if (document.activeElement === (e.shiftKey ? first : last)) {
            e.preventDefault();
            (e.shiftKey ? last : first)?.focus();
          }
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className={styles.drawerHeader}>
          <div>
            <h2 className={styles.drawerTitle}>
              <LayoutGrid size={16} /> 小组件库
            </h2>
            <p className={styles.drawerSub}>
              当前窗口 {cols} 列网格 · 保持组件设定尺寸不拉伸，支持向下自由延展
            </p>
          </div>
          <Button variant="glass" size="small" icon={<X size={14} />} onClick={onClose}>
            关闭
          </Button>
        </div>

        <div className={styles.drawerBody}>
          <section className={styles.drawerSection}>
            <div className={styles.drawerSectionHead}>
              <Sparkles size={14} /> 推荐排版方案
            </div>
            <div className={styles.presetList}>
              {HOME_LAYOUT_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={styles.presetCard}
                  onClick={() => onApplyPreset(preset)}
                >
                  <div className={styles.presetCardTitle}>{preset.name}</div>
                  <div className={styles.presetCardDesc}>{preset.description}</div>
                </button>
              ))}
            </div>
          </section>

          <section className={styles.drawerSection}>
            <div className={styles.drawerSectionHead}>全部小组件（{HOME_WIDGET_LIST.length}）</div>
            <div className={styles.catalogList}>
              {HOME_WIDGET_LIST.map((def) => {
                const added = activeWidgetIds.has(def.id);
                return (
                  <div key={def.id} className={styles.catalogItem}>
                    <div className={styles.catalogItemTop}>
                      <div className={styles.catalogItemTitleRow}>
                        <span className={styles.catalogItemTitle}>{def.title}</span>
                        <Tag tone="neutral">{CATEGORY_LABEL[def.category]}</Tag>
                        {def.required && (
                          <Tag tone="info" icon={<Lock size={11} />}>
                            必选
                          </Tag>
                        )}
                      </div>
                      {added ? (
                        <Tag tone="success">已添加</Tag>
                      ) : (
                        <Button
                          variant="filled"
                          size="small"
                          icon={<Plus size={13} />}
                          onClick={() => onAddWidget(def.id)}
                        >
                          添加
                        </Button>
                      )}
                    </div>
                    <p className={styles.catalogItemDesc}>{def.description}</p>
                    <div className={styles.catalogItemSize}>
                      默认 {def.defaultW}×{def.defaultH} 格 · 可调 {def.minW}×{def.minH} 至{' '}
                      {def.maxW}×{def.maxH}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </aside>
    </div>,
    document.body,
  );
}
