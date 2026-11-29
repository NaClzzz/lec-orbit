/**
 * 头封色彩选择器（支持官方预设 + 自定义纯色 + 任意多色渐变 + 直接粘贴/手写 CSS 渐变表达式自动解析）：
 * - 画板头封右上角以精简圆点条展示，点彩虹调色盘圆点展开悬浮取色气泡（点外部或 Esc 自动关闭）；
 * - 支持直接填写 `linear-gradient(135deg, #18c8c5 0%, #1677ff 56%, #3556d4 100%)` 或 `#18c8c5, #1677ff, #7c3aed` 自动解析。
 */
import { useEffect, useRef, useState, type JSX } from 'react';
import { Palette, Plus, Trash2, X } from 'lucide-react';
import {
  isValidBannerThemeValue,
  MAIL_BANNER_THEMES,
  resolveMailBannerPaint,
  type MailPresetBannerTheme,
} from '@shared/mailTemplates';
import styles from './CaptainAdmin.module.css';

const PRESET_KEYS: MailPresetBannerTheme[] = ['ocean', 'cobalt', 'emerald', 'amber', 'slate'];
const ANGLE_PRESETS = [90, 125, 135, 180];
const HEX_6_RE = /^#[0-9a-fA-F]{6}$/;

function normalizeHexDraft(input: string, allowShortHex = false): string | null {
  const trimmed = input.trim();
  const withHash = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
  if (HEX_6_RE.test(withHash)) return withHash.toLowerCase();
  if (allowShortHex && /^#[0-9a-fA-F]{3}$/.test(withHash)) {
    const [, r, g, b] = withHash;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return null;
}

function buildLinearGradientExpr(angle: number, stops: string[]): string {
  const safeStops = stops.length >= 2 ? stops : ['#18c8c5', '#1677ff'];
  const parts = safeStops.map(
    (hex, i) => `${hex.toLowerCase()} ${Math.round((i / (safeStops.length - 1)) * 100)}%`,
  );
  return `linear-gradient(${angle}deg, ${parts.join(', ')})`;
}

interface ColorControlsProps {
  value: string;
  onChange: (nextTheme: string) => void;
  onClose?: () => void;
}

function CustomColorControls({ value, onChange, onClose }: ColorControlsProps): JSX.Element {
  const paint = resolveMailBannerPaint(value);
  const [customMode, setCustomMode] = useState<'solid' | 'gradient'>(paint.customMode);
  const [solidHex, setSolidHex] = useState((paint.stops[0] ?? paint.fallbackColor).toUpperCase());
  const [stops, setStops] = useState<string[]>(
    paint.stops.length >= 2 ? paint.stops : ['#18c8c5', '#1677ff', '#3556d4'],
  );
  const [angle, setAngle] = useState<number>(paint.angle);
  const [exprText, setExprText] = useState<string>(paint.gradientCss ?? paint.css);
  const [exprError, setExprError] = useState<string | null>(null);
  // 记录最近一次本控件主动提交的值，避免受控回流覆写用户正在输入的 HEX/多色草稿
  const lastEmittedRef = useRef<string | null>(null);

  const emitChange = (nextTheme: string) => {
    lastEmittedRef.current = nextTheme === value ? null : nextTheme;
    onChange(nextTheme);
  };

  useEffect(() => {
    if (lastEmittedRef.current !== null && value === lastEmittedRef.current) {
      // 命中一次受控回流即重置，防止后续外部改回同值时误跳过同步
      lastEmittedRef.current = null;
      return;
    }
    // 外部直接变更 value 时同步清零过期 ref，避免 A → B → A 切回误跳过同步
    lastEmittedRef.current = null;
    const p = resolveMailBannerPaint(value);
    setSolidHex((p.stops[0] ?? p.fallbackColor).toUpperCase());
    if (p.stops.length >= 2) {
      setStops(p.stops);
    }
    setAngle(p.angle);
    setExprText(p.gradientCss ?? p.css);
    setExprError(null);
    if (p.isCustom) {
      setCustomMode(p.customMode);
    }
  }, [value]);

  const commitStops = (nextAngle: number, nextStops: string[]) => {
    const sanitized = nextStops.map((s) => normalizeHexDraft(s, true) ?? '#3556D4');
    setAngle(nextAngle);
    setStops(sanitized);
    const expr = buildLinearGradientExpr(nextAngle, sanitized);
    setExprText(expr);
    setExprError(null);
    emitChange(expr);
  };

  const handleUpdateStop = (idx: number, rawHex: string) => {
    const next = [...stops];
    next[idx] = rawHex;
    setStops(next);
    // 手输过程中仅在全部色标为完整 6 位 HEX 时提交，防止刚输到第 3 位就被强行展开覆盖
    const parsedAll = next.map((s) => normalizeHexDraft(s, false));
    if (parsedAll.every(Boolean)) {
      const normalized = parsedAll as string[];
      const expr = buildLinearGradientExpr(angle, normalized);
      setExprText(expr);
      setExprError(null);
      emitChange(expr);
    }
  };

  const handleAddStop = () => {
    if (stops.length >= 6) return;
    const last = normalizeHexDraft(stops[stops.length - 1] ?? '#3556d4', true) ?? '#3556d4';
    commitStops(angle, [...stops, last]);
  };

  const handleRemoveStop = (idx: number) => {
    if (stops.length <= 2) return;
    commitStops(
      angle,
      stops.filter((_, i) => i !== idx),
    );
  };

  const handleExprChange = (raw: string) => {
    setExprText(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      setExprError(null);
      return;
    }
    if (isValidBannerThemeValue(trimmed)) {
      setExprError(null);
      const parsed = resolveMailBannerPaint(trimmed);
      if (parsed.stops.length >= 2) {
        setStops(parsed.stops);
      }
      setAngle(parsed.angle);
      emitChange(trimmed);
    } else {
      setExprError('支持 linear-gradient(...)、radial-gradient(...) 或多个 #HEX 逗号分隔');
    }
  };

  return (
    <div className={styles.colorPickerPanel}>
      <div className={styles.colorPickerHead}>
        <div className={styles.colorModeTabs}>
          <button
            type="button"
            className={`${styles.colorModeBtn} ${customMode === 'solid' ? styles.colorModeBtnActive : ''}`}
            onClick={() => {
              setCustomMode('solid');
              const c = normalizeHexDraft(solidHex, true) ?? paint.fallbackColor;
              emitChange(c);
            }}
          >
            纯色
          </button>
          <button
            type="button"
            className={`${styles.colorModeBtn} ${customMode === 'gradient' ? styles.colorModeBtnActive : ''}`}
            onClick={() => {
              setCustomMode('gradient');
              const nextStops = stops.length >= 2 ? stops : ['#18c8c5', '#1677ff', '#3556d4'];
              commitStops(angle, nextStops);
            }}
          >
            多色渐变
          </button>
        </div>
        {onClose && (
          <button type="button" className={styles.ttPopoverCloseBtn} onClick={onClose} title="关闭">
            <X size={12} />
          </button>
        )}
      </div>

      {customMode === 'solid' ? (
        <label className={styles.colorInputRow}>
          <span className={styles.colorInputLabel}>主题色</span>
          <input
            type="color"
            className={styles.nativeColorInput}
            value={normalizeHexDraft(solidHex, true) ?? paint.fallbackColor}
            onChange={(e) => {
              const picked = e.target.value.toLowerCase();
              setSolidHex(picked.toUpperCase());
              emitChange(picked);
            }}
          />
          <input
            type="text"
            className={styles.hexTextInput}
            placeholder="#1677FF"
            maxLength={7}
            value={solidHex}
            onChange={(e) => {
              setSolidHex(e.target.value);
              const parsed = normalizeHexDraft(e.target.value, false);
              if (parsed) emitChange(parsed);
            }}
            onBlur={() => {
              const parsed = normalizeHexDraft(solidHex, true);
              const finalHex = parsed ?? paint.fallbackColor;
              setSolidHex(finalHex.toUpperCase());
              if (parsed) emitChange(parsed);
            }}
          />
        </label>
      ) : (
        <div className={styles.colorInputStack}>
          {/* 直接填写或粘贴完整 CSS 渐变值，自动解析 */}
          <label className={styles.colorExprField}>
            <span className={styles.colorExprLabel}>直接输入 / 粘贴 CSS 渐变值（自动解析）</span>
            <textarea
              className={styles.colorExprTextarea}
              rows={2}
              placeholder="linear-gradient(135deg, #18c8c5 0%, #1677ff 56%, #3556d4 100%) 或 #18c8c5, #1677ff, #7c3aed"
              value={exprText}
              onChange={(e) => handleExprChange(e.target.value)}
            />
            {exprError && <span className={styles.colorExprError}>{exprError}</span>}
          </label>

          {/* 角度快捷选择 */}
          <div className={styles.colorAngleRow}>
            <span className={styles.colorInputLabel}>角度</span>
            <div className={styles.colorAngleGroup}>
              {ANGLE_PRESETS.map((deg) => (
                <button
                  key={deg}
                  type="button"
                  className={`${styles.colorAngleBtn} ${angle === deg ? styles.colorAngleBtnActive : ''}`}
                  onClick={() => commitStops(deg, stops)}
                >
                  {deg}°
                </button>
              ))}
            </div>
          </div>

          {/* 多色标自由增删取色 */}
          {stops.map((stopHex, idx) => {
            const validHex = normalizeHexDraft(stopHex) ?? '#1677ff';
            return (
              <div key={idx} className={styles.colorInputRow}>
                <span className={styles.colorInputLabel}>色标 {idx + 1}</span>
                <input
                  type="color"
                  className={styles.nativeColorInput}
                  value={validHex}
                  onChange={(e) => handleUpdateStop(idx, e.target.value.toUpperCase())}
                />
                <input
                  type="text"
                  className={styles.hexTextInput}
                  maxLength={7}
                  value={stopHex.toUpperCase()}
                  onChange={(e) => handleUpdateStop(idx, e.target.value)}
                  onBlur={() => {
                    const normalized = normalizeHexDraft(stopHex, true) ?? validHex.toUpperCase();
                    const next = [...stops];
                    next[idx] = normalized;
                    commitStops(angle, next);
                  }}
                />
                {stops.length > 2 && (
                  <button
                    type="button"
                    className={styles.ttPopoverCloseBtn}
                    onClick={() => handleRemoveStop(idx)}
                    title="移除该色标"
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            );
          })}

          {stops.length < 6 && (
            <button type="button" className={styles.colorAddStopBtn} onClick={handleAddStop}>
              <Plus size={12} />
              <span>添加色标（最多 6 色）</span>
            </button>
          )}
        </div>
      )}

      {/* 官方预设快捷切换 */}
      <div className={styles.colorPresetRow}>
        {PRESET_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            className={`${styles.colorPresetChip} ${value === key ? styles.colorPresetChipActive : ''}`}
            onClick={() => onChange(key)}
            title={MAIL_BANNER_THEMES[key].label}
          >
            <span
              className={styles.templateSwatchDot}
              style={{ background: MAIL_BANNER_THEMES[key].swatch }}
            />
            <span>{MAIL_BANNER_THEMES[key].label}</span>
          </button>
        ))}
      </div>

      <div className={styles.colorFallbackTip}>
        老旧邮箱纯色兜底：<code>{paint.fallbackColor.toUpperCase()}</code>
      </div>
    </div>
  );
}

/** 置于画板头封右上角的紧凑色点 + 自由取色弹出气泡。 */
export function BannerColorPopover({
  value,
  onChange,
}: {
  value: string;
  onChange: (nextTheme: string) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const paint = resolveMailBannerPaint(value);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as globalThis.Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className={styles.canvasBannerSwatches} aria-label="切换横幅主题色">
      {PRESET_KEYS.map((key) => (
        <button
          key={key}
          type="button"
          className={`${styles.canvasBannerDot} ${value === key ? styles.canvasBannerDotActive : ''}`}
          style={{ background: MAIL_BANNER_THEMES[key].swatch }}
          title={MAIL_BANNER_THEMES[key].label}
          onClick={() => onChange(key)}
        />
      ))}
      <button
        type="button"
        className={`${styles.canvasBannerCustomBtn} ${
          paint.isCustom || open ? styles.canvasBannerDotActive : ''
        }`}
        title="自定义取色 / 多色渐变 / 手写 CSS 渐变"
        onClick={() => setOpen((o) => !o)}
      >
        <Palette size={10} />
      </button>

      {open && (
        <div className={styles.bannerColorPopover}>
          <CustomColorControls value={value} onChange={onChange} onClose={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

/** 置于右侧「模板设置」中的内联头封配色面板。 */
export function BannerColorInlinePicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (nextTheme: string) => void;
}): JSX.Element {
  return <CustomColorControls value={value} onChange={onChange} />;
}
