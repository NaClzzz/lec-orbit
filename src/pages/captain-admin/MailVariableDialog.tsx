/**
 * 轻量变量配置弹窗（Loops / Intercom 范式）：
 * - 默认仅露出「变量名称」「预览示例值」「发信必填」3 个最核心属性，英文键自动生成，零工程门槛；
 * - 控件类型（含下拉选项）、提示语、折叠选填、批量列映射与英文键名收纳在「高级设置」折叠区。
 */
import { useEffect, useState, type JSX } from 'react';
import { Button, Dialog, Input, Switch } from '@lec-space/liquidglass';
import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import type { MailTemplateVariableDef } from '@shared/mailTemplates';
import { useOrbitStore } from '@/stores/useOrbitStore';
import styles from './CaptainAdmin.module.css';

interface MailVariableDialogProps {
  open: boolean;
  mode: 'create' | 'edit';
  initial: MailTemplateVariableDef;
  existingKeys: string[];
  onClose: () => void;
  onSave: (next: MailTemplateVariableDef, previousKey?: string) => void;
  onDelete?: (key: string) => void;
}

function generateAutoVarKey(label: string, existingKeys: string[]): string {
  const ascii = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  const base = ascii && /^[a-z]/.test(ascii) ? ascii : 'field';
  let candidate = base;
  let seq = 1;
  const taken = new Set(existingKeys);
  while (taken.has(candidate)) {
    seq += 1;
    candidate = `${base}${seq}`;
  }
  return candidate;
}

export function MailVariableDialog({
  open,
  mode,
  initial,
  existingKeys,
  onClose,
  onSave,
  onDelete,
}: MailVariableDialogProps): JSX.Element {
  const pushOverlay = useOrbitStore((s) => s.pushOverlay);
  const popOverlay = useOrbitStore((s) => s.popOverlay);

  const [form, setForm] = useState<MailTemplateVariableDef>(initial);
  const [optionsRawText, setOptionsRawText] = useState<string>(() => (initial.options ?? []).join(', '));
  const [keyManuallyEdited, setKeyManuallyEdited] = useState(mode === 'edit');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(initial);
    setOptionsRawText((initial.options ?? []).join(', '));
    setKeyManuallyEdited(mode === 'edit');
    setShowAdvanced(false);
    setError(null);
  }, [open, initial, mode]);

  useEffect(() => {
    if (!open) return;
    pushOverlay();
    return () => popOverlay();
  }, [open, pushOverlay, popOverlay]);

  const handleLabelChange = (label: string) => {
    setForm((prev) => ({
      ...prev,
      label,
      key:
        mode === 'create' && !keyManuallyEdited
          ? generateAutoVarKey(label, existingKeys)
          : prev.key,
    }));
    setError(null);
  };

  const handleSubmit = () => {
    const label = form.label.trim();
    if (!label) {
      setError('请填写变量中文名称');
      return;
    }
    const resolvedKey =
      form.key.trim() || generateAutoVarKey(label, existingKeys);
    if (!/^[a-zA-Z0-9_]{1,40}$/.test(resolvedKey)) {
      setError('英文变量键仅支持字母、数字与下划线');
      setShowAdvanced(true);
      return;
    }
    const conflict = existingKeys.some(
      (k) => k === resolvedKey && (mode === 'create' || k !== initial.key),
    );
    if (conflict) {
      setError(`变量键 ${resolvedKey} 已存在，请换一个`);
      setShowAdvanced(true);
      return;
    }

    onSave(
      {
        ...form,
        key: resolvedKey,
        label,
        sample: form.sample,
        placeholder: form.placeholder?.trim() || undefined,
        options:
          form.kind === 'select'
            ? optionsRawText
                .split(/[,，]/)
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined,
      },
      mode === 'edit' ? initial.key : undefined,
    );
    onClose();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={mode === 'create' ? '新建模板变量' : `配置变量：${initial.label || initial.key}`}
    >
      <div className={styles.dialogBody}>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>
            变量名称 <span className={styles.requiredMark}>*</span>
          </span>
          <Input
            variant="fill"
            placeholder="例如：引路学长 / 报到地点"
            value={form.label}
            onValueChange={handleLabelChange}
          />
        </label>

        <label className={styles.field}>
          <span className={styles.fieldLabel}>预览示例值（未填时自动展示该示例）</span>
          <Input
            variant="fill"
            placeholder="例如：张学长 / 明理楼 B305"
            value={form.sample}
            onValueChange={(v) => setForm((p) => ({ ...p, sample: v }))}
          />
        </label>

        <div className={styles.switchRow}>
          <div>
            <div className={styles.fieldLabel}>发信时必须填写</div>
            <span className={styles.fieldHint}>开启后，队长发信若漏填该字段将自动拦下防出错</span>
          </div>
          <Switch
            checked={Boolean(form.required)}
            onCheckedChange={(checked) => setForm((p) => ({ ...p, required: checked }))}
          />
        </div>

        {/* 工程属性统一收纳到高级折叠区，保持默认界面极致清爽 */}
        <button
          type="button"
          className={styles.collapseToggle}
          onClick={() => setShowAdvanced((v) => !v)}
        >
          {showAdvanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span>{showAdvanced ? '收起' : '展开'}高级配置（控件类型、下拉选项、批量列映射、英文键）</span>
        </button>

        {showAdvanced && (
          <div className={styles.advancedBox}>
            <div className={styles.fieldRow}>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>
                  英文变量键{mode === 'edit' ? '（编辑态已锁定，防正文断链）' : ''}
                </span>
                <Input
                  variant="fill"
                  placeholder="自动生成，如 mentor"
                  value={form.key}
                  disabled={mode === 'edit'}
                  onValueChange={(v) => {
                    if (mode === 'edit') return;
                    setKeyManuallyEdited(true);
                    setForm((p) => ({ ...p, key: v }));
                    setError(null);
                  }}
                />
              </label>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>发信页控件类型</span>
                <select
                  className={styles.formSelect}
                  value={form.kind ?? 'text'}
                  onChange={(e) => {
                    const nextKind = e.target.value as MailTemplateVariableDef['kind'];
                    setForm((p) => ({ ...p, kind: nextKind }));
                    if (nextKind === 'select' && !optionsRawText.trim()) {
                      setOptionsRawText(`${form.sample || '选项一'}, 选项二`);
                    }
                  }}
                >
                  <option value="text">单行文本</option>
                  <option value="textarea">多行段落</option>
                  <option value="select">下拉选项</option>
                  <option value="url">链接 URL</option>
                  <option value="boolean">布尔开关</option>
                </select>
              </label>
            </div>

            {form.kind === 'select' && (
              <label className={styles.field}>
                <span className={styles.fieldLabel}>下拉候选项（逗号分隔）</span>
                <Input
                  variant="fill"
                  placeholder="全栈开发方向, 后端方向, 算法方向, AI 工程方向"
                  value={optionsRawText}
                  onValueChange={setOptionsRawText}
                />
              </label>
            )}

            <div className={styles.fieldRow}>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>输入框提示语（选填）</span>
                <Input
                  variant="fill"
                  placeholder="占位提示"
                  value={form.placeholder ?? ''}
                  onValueChange={(v) => setForm((p) => ({ ...p, placeholder: v }))}
                />
              </label>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>批量名单映射</span>
                <select
                  className={styles.formSelect}
                  value={form.batchColumn ?? ''}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      batchColumn: (e.target.value || undefined) as
                        | 'extra1'
                        | 'extra2'
                        | undefined,
                    }))
                  }
                >
                  <option value="">按 CSV 表头自动匹配</option>
                  <option value="extra1">兼作无表头第 3 列</option>
                  <option value="extra2">兼作无表头第 4 列</option>
                </select>
              </label>
            </div>

            <div className={styles.switchRow}>
              <div>
                <div className={styles.fieldLabel}>收纳到发信页「更多选填」折叠区</div>
                <span className={styles.fieldHint}>低频字段勾选后不会占满发信主表单</span>
              </div>
              <Switch
                checked={Boolean(form.advanced)}
                onCheckedChange={(checked) => setForm((p) => ({ ...p, advanced: checked }))}
              />
            </div>
          </div>
        )}

        {error && <div className={styles.messageError}>{error}</div>}

        <div className={styles.dialogFooter}>
          {mode === 'edit' && onDelete && (
            <Button
              variant="glass"
              icon={<Trash2 size={13} />}
              onClick={() => {
                onDelete(initial.key);
                onClose();
              }}
              style={{ marginRight: 'auto' }}
            >
              移除变量
            </Button>
          )}
          <Button variant="glass" onClick={onClose}>
            取消
          </Button>
          <Button variant="filled" onClick={handleSubmit}>
            {mode === 'create' ? '创建并插入' : '保存修改'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
