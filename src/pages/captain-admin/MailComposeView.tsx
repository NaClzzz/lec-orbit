/**
 * 独立视图 1：发信工作台（只做发信，不掺杂模板维护逻辑）。
 * 设计原则：
 * - 顶部仅一条轻量的模板选择栏（下拉/快速切换模板 + 一键跳转编辑该模板），去掉厚重的模板大卡片；
 * - 左侧仅保留「收件人（单人 / 批量一体）」与「当前模板关键信息（动态按模板变量声明渲染）」；
 * - 右侧常驻零延迟实时预览，未填字段自动以模板示例值展示，批量名单点选任意行即时切换右侧成稿。
 */
import { useEffect, useMemo, useState, type JSX } from 'react';
import {
  Button,
  Card,
  Dialog,
  Input,
  Message,
  SegmentedControl,
  Switch,
  Tag,
  TextArea,
} from '@lec-space/liquidglass';
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Send,
  Sparkles,
  Users,
} from 'lucide-react';
import {
  parseMailBatchRecipients,
  type ParsedBatchRecipient,
} from '@shared/mailBatchParser';
import {
  buildServerVarsForTemplate,
  RECIPIENT_NAME_VAR_KEYS,
  renderTemplatePreview,
  resolveMailBannerPaint,
  type MailTemplateDefinition,
  type MailTemplateVariableDef,
} from '@shared/mailTemplates';
import {
  orbitServerApi,
  type OrbitMailServiceStatus,
  type OrbitMailStatusCounts,
} from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { MailPreviewPane } from './MailPreviewPane';
import styles from './CaptainAdmin.module.css';

type RecipientInputMode = 'single' | 'batch';

const STATUS_LABEL: Record<string, string> = {
  pending: '排队中',
  sending: '发送中',
  sent: '已发送',
  failed: '等待重试',
  dead: '死信失败',
  cancelled: '已取消',
};

interface MailComposeViewProps {
  templates: MailTemplateDefinition[];
  selectedTemplateCode: string;
  onEditTemplate: (code: string) => void;
  onManageTemplates: () => void;
  serviceStatus: OrbitMailServiceStatus | null;
  onSentSuccess: () => void;
}

function defaultIdempotencyKey(templateCode: string, toEmail: string): string {
  const datePart = new Date().toISOString().slice(0, 10);
  const emailPart = toEmail.trim().toLowerCase() || 'recipient';
  return `${templateCode}:${datePart}:${emailPart}`;
}

function buildDefaultBatchKey(templateCode: string): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${templateCode}-${y}-${m}-${d}`;
}

export function MailComposeView({
  templates,
  selectedTemplateCode,
  onEditTemplate,
  onManageTemplates,
  serviceStatus,
  onSentSuccess,
}: MailComposeViewProps): JSX.Element {
  const pushOverlay = useOrbitStore((s) => s.pushOverlay);
  const popOverlay = useOrbitStore((s) => s.popOverlay);

  const activeTemplate = useMemo(
    () => templates.find((t) => t.code === selectedTemplateCode) ?? templates[0],
    [templates, selectedTemplateCode],
  );

  const [recipientMode, setRecipientMode] = useState<RecipientInputMode>('single');
  const [singleName, setSingleName] = useState('');
  const [singleEmail, setSingleEmail] = useState('');
  const [batchRawText, setBatchRawText] = useState('');
  const [selectedBatchIndex, setSelectedBatchIndex] = useState(0);
  const [batchKey, setBatchKey] = useState(() => buildDefaultBatchKey(selectedTemplateCode));
  const [batchKeyManuallyEdited, setBatchKeyManuallyEdited] = useState(false);

  // 切换模板时自动更新默认批次幂等前缀（除非用户手动自定义过），杜绝同日换模板群发被误去重
  useEffect(() => {
    if (!batchKeyManuallyEdited) {
      setBatchKey(buildDefaultBatchKey(activeTemplate.code));
    }
  }, [activeTemplate.code, batchKeyManuallyEdited]);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [subjectOverride, setSubjectOverride] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);

  // 按模板 code 分别记住用户已填变量值，切换模板不丢草稿
  const [valuesByTemplate, setValuesByTemplate] = useState<
    Record<string, Record<string, string | boolean>>
  >({});

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null);
  const [activeBatchCounts, setActiveBatchCounts] = useState<OrbitMailStatusCounts | null>(null);

  useEffect(() => {
    if (!confirmOpen) return;
    pushOverlay();
    return () => popOverlay();
  }, [confirmOpen, pushOverlay, popOverlay]);

  const currentValues = valuesByTemplate[activeTemplate.code] ?? {};

  const updateVarValue = (key: string, value: string | boolean) => {
    setValuesByTemplate((prev) => ({
      ...prev,
      [activeTemplate.code]: {
        ...(prev[activeTemplate.code] ?? {}),
        [key]: value,
      },
    }));
  };

  // 将模板变量拆分为：主表单字段 vs 折叠选填字段（收件人姓名由收件人区直接接管，避免重复填写）
  const { primaryVars, advancedVars, nameVarDef, extra1Var, extra2Var } = useMemo(() => {
    const nameDef = activeTemplate.variables.find((v) => RECIPIENT_NAME_VAR_KEYS.has(v.key)) ?? null;
    const formVars = activeTemplate.variables.filter((v) => !RECIPIENT_NAME_VAR_KEYS.has(v.key));
    return {
      nameVarDef: nameDef,
      primaryVars: formVars.filter((v) => !v.advanced),
      advancedVars: formVars.filter((v) => v.advanced),
      extra1Var: formVars.find((v) => v.batchColumn === 'extra1') ?? null,
      extra2Var: formVars.find((v) => v.batchColumn === 'extra2') ?? null,
    };
  }, [activeTemplate]);

  const requireRecipientName = Boolean(nameVarDef?.required);
  const parsedBatch = useMemo(
    () =>
      parseMailBatchRecipients(batchRawText, activeTemplate.variables, {
        requireName: requireRecipientName,
      }),
    [batchRawText, activeTemplate.variables, requireRecipientName],
  );

  const validIndexByLineNumber = useMemo(() => {
    const map = new Map<number, number>();
    parsedBatch.validRows.forEach((row, idx) => {
      map.set(row.lineNumber, idx);
    });
    return map;
  }, [parsedBatch.validRows]);

  const safeSelectedBatchRow: ParsedBatchRecipient | null = useMemo(() => {
    if (recipientMode !== 'batch' || parsedBatch.validRows.length === 0) return null;
    return (
      parsedBatch.validRows[Math.min(selectedBatchIndex, parsedBatch.validRows.length - 1)] ?? null
    );
  }, [recipientMode, parsedBatch.validRows, selectedBatchIndex]);

  const previewRecipientName =
    recipientMode === 'batch' ? (safeSelectedBatchRow?.name ?? '') : singleName;
  const previewRecipientEmail =
    recipientMode === 'batch'
      ? (safeSelectedBatchRow?.email ?? 'student@qq.com')
      : singleEmail.trim() || 'student@qq.com';

  // 合并收件人姓名与当前选中批量行的个性化覆盖字段（优先支持 CSV 按表头动态映射任意变量）
  const mergedPreviewValues = useMemo(() => {
    const merged: Record<string, string | boolean> = { ...currentValues };
    if (nameVarDef && previewRecipientName.trim()) {
      merged[nameVarDef.key] = previewRecipientName.trim();
    }
    if (safeSelectedBatchRow) {
      for (const [varKey, varVal] of Object.entries(safeSelectedBatchRow.mappedVars)) {
        if (!varVal) continue;
        const def = activeTemplate.variables.find((v) => v.key === varKey);
        if (def?.kind === 'boolean') {
          const lower = varVal.trim().toLowerCase();
          if (['true', '是', '通过', '1'].includes(lower)) merged[varKey] = true;
          else if (['false', '否', '未通过', '0'].includes(lower)) merged[varKey] = false;
        } else {
          merged[varKey] = varVal;
        }
      }
      if (Object.keys(safeSelectedBatchRow.mappedVars).length === 0) {
        if (extra1Var && safeSelectedBatchRow.extra1) {
          merged[extra1Var.key] = safeSelectedBatchRow.extra1;
        }
        if (extra2Var && safeSelectedBatchRow.extra2) {
          merged[extra2Var.key] = safeSelectedBatchRow.extra2;
        }
      }
    }
    return merged;
  }, [
    currentValues,
    nameVarDef,
    previewRecipientName,
    safeSelectedBatchRow,
    activeTemplate.variables,
    extra1Var,
    extra2Var,
  ]);

  const livePreview = useMemo(
    () =>
      renderTemplatePreview(activeTemplate, mergedPreviewValues, {
        subjectOverride,
        useSampleFallback: true,
      }),
    [activeTemplate, mergedPreviewValues, subjectOverride],
  );

  const handleFillSample = () => {
    const sampleMap: Record<string, string | boolean> = {};
    for (const def of activeTemplate.variables) {
      if (RECIPIENT_NAME_VAR_KEYS.has(def.key)) continue;
      sampleMap[def.key] = def.kind === 'boolean' ? def.sample !== 'false' : def.sample;
    }
    setValuesByTemplate((prev) => ({
      ...prev,
      [activeTemplate.code]: sampleMap,
    }));
    if (recipientMode === 'single' && !singleName.trim()) {
      setSingleName(nameVarDef?.sample || '陈同学');
    }
    if (recipientMode === 'batch' && !batchRawText.trim()) {
      const col3 = extra1Var?.label ?? '方向或时间';
      const col4 = extra2Var?.label ?? '备注';
      setBatchRawText(
        `邮箱,姓名,${col3},${col4}\nstudent1@qq.com,陈同学,${extra1Var?.sample || '全栈开发方向'},${extra2Var?.sample || '请周五前加群'}\nstudent2@163.com,李同学,算法与后端方向,带笔记本电脑`,
      );
      setSelectedBatchIndex(0);
    }
    notifyToast({ tone: 'info', title: '已按当前模板填入示例数据' });
  };

  const singleEmailTrimmed = singleEmail.trim();
  const isSingleEmailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(singleEmailTrimmed);
  const canSubmitSend =
    recipientMode === 'single'
      ? Boolean(isSingleEmailValid && (!requireRecipientName || singleName.trim()))
      : Boolean(
          batchKey.trim() &&
            parsedBatch.validRows.length > 0 &&
            parsedBatch.validRows.length <= 1000 &&
            parsedBatch.invalidCount === 0,
        );

  const refreshActiveBatch = async (batchId: string) => {
    try {
      const res = await orbitServerApi.getMailBatch(batchId);
      setActiveBatchCounts(res.counts);
    } catch {
      // 忽略瞬时轮询失败
    }
  };

  const handleRetryBatch = async () => {
    if (!activeBatchId) return;
    try {
      const res = await orbitServerApi.retryMailBatch(activeBatchId);
      notifyToast({ tone: 'success', title: `已重新入队 ${res.retriedCount} 封失败邮件` });
      void refreshActiveBatch(activeBatchId);
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '批次重试失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    }
  };

  const handleConfirmSend = async () => {
    if (sending) return;
    if (recipientMode === 'batch' && parsedBatch.validRows.length > 1000) {
      notifyToast({
        tone: 'error',
        title: '超出单次批量发信上限',
        description: '单次最多支持 1000 位收件人，请分批发送。',
      });
      return;
    }
    // 发前统一校验必填模板变量与 URL 字段格式（批量模式按每条收件人逐行校验，防止部分行空列触发后端整批 400）
    const requiredMissing = new Set<string>();
    for (const def of activeTemplate.variables) {
      if (RECIPIENT_NAME_VAR_KEYS.has(def.key)) continue;
      if (def.kind === 'boolean') continue;
      const rawVal = currentValues[def.key];
      const strVal = typeof rawVal === 'string' ? rawVal.trim() : '';
      if (def.kind === 'url' && strVal && !/^https?:\/\//i.test(strVal)) {
        notifyToast({
          tone: 'error',
          title: `链接字段「${def.label}」格式无效`,
          description: '请填写以 http:// 或 https:// 开头的完整地址。',
        });
        return;
      }
      if (!def.required) continue;
      if (recipientMode === 'single') {
        if (!strVal) requiredMissing.add(def.label);
      } else if (!strVal) {
        // 全局未填时，要求每一条有效收件人行都提供了该变量值
        const missingRow = parsedBatch.validRows.find((row) => {
          const rowVal =
            row.mappedVars[def.key] ||
            (def.batchColumn === 'extra1' ? row.extra1 : def.batchColumn === 'extra2' ? row.extra2 : '');
          return !rowVal || !rowVal.trim();
        });
        if (missingRow) {
          requiredMissing.add(`${def.label}（第 ${missingRow.lineNumber} 行缺失）`);
        }
      }
    }
    if (requiredMissing.size > 0) {
      notifyToast({
        tone: 'error',
        title: '请先补全必填关键信息',
        description: `缺少：${[...requiredMissing].join('、')}`,
      });
      return;
    }

    setSending(true);
    try {
      if (recipientMode === 'single') {
        const vars = buildServerVarsForTemplate(activeTemplate, currentValues, singleName);
        const resolvedKey =
          idempotencyKey.trim() || defaultIdempotencyKey(activeTemplate.code, singleEmail);
        const res = await orbitServerApi.sendMail({
          idempotencyKey: resolvedKey,
          templateId: activeTemplate.code,
          toEmail: singleEmail.trim(),
          toName: singleName.trim() || undefined,
          subjectOverride: subjectOverride.trim() || undefined,
          vars,
        });
        setConfirmOpen(false);
        notifyToast({
          tone: res.deduplicated ? 'info' : 'success',
          title: res.deduplicated ? '幂等命中：未重复发信' : '已加入发信队列',
          description: res.deduplicated
            ? `幂等键 ${resolvedKey} 已存在历史记录（${STATUS_LABEL[res.message.status] ?? res.message.status}）`
            : `发往 ${res.message.toEmail} 的邮件已入队，正在后台投递。`,
        });
      } else {
        const res = await orbitServerApi.sendMailBatch({
          batchKey: batchKey.trim(),
          templateId: activeTemplate.code,
          recipients: parsedBatch.validRows.map((row) => ({
            toEmail: row.email,
            toName: row.name,
            subjectOverride: subjectOverride.trim() || undefined,
            vars: buildServerVarsForTemplate(activeTemplate, currentValues, row.name, {
              extra1: row.extra1,
              extra2: row.extra2,
              mappedVars: row.mappedVars,
            }),
          })),
        });
        setConfirmOpen(false);
        setActiveBatchId(res.batchId);
        notifyToast({
          tone: res.deduplicated > 0 && res.queued === 0 ? 'info' : 'success',
          title: `批量发信已入队（新入队 ${res.queued} 封，去重跳过 ${res.deduplicated} 封）`,
          description:
            res.deduplicated > 0
              ? `批次键 ${batchKey.trim()} 命中 ${res.deduplicated} 条历史幂等记录；若需重发请修改批次幂等前缀。`
              : `批次 ${res.batchId.slice(0, 8)} 正在后台按限速匀速投递。`,
        });
        void refreshActiveBatch(res.batchId);
      }
      onSentSuccess();
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '发信入队失败',
        description: err instanceof Error ? err.message : '请核对收件人与必填关键信息',
      });
    } finally {
      setSending(false);
    }
  };

  const renderVariableField = (def: MailTemplateVariableDef) => {
    if (def.kind === 'boolean') {
      const checked =
        typeof currentValues[def.key] === 'boolean'
          ? (currentValues[def.key] as boolean)
          : def.sample !== 'false';
      return (
        <div key={def.key} className={styles.switchRow}>
          <div>
            <div className={styles.fieldLabel}>{def.label}</div>
            {def.placeholder && <span className={styles.fieldHint}>{def.placeholder}</span>}
          </div>
          <Switch checked={checked} onCheckedChange={(v) => updateVarValue(def.key, v)} />
        </div>
      );
    }

    const val = typeof currentValues[def.key] === 'string' ? (currentValues[def.key] as string) : '';
    const batchHint =
      recipientMode === 'batch' && def.batchColumn
        ? def.batchColumn === 'extra1'
          ? '（名单第 3 列可覆盖）'
          : '（名单第 4 列可覆盖）'
        : '';

    if (def.kind === 'select') {
      const options = def.options ?? [];
      return (
        <label key={def.key} className={styles.field}>
          <span className={styles.fieldLabel}>
            {def.label}
            {batchHint}
            {def.required && <span className={styles.requiredMark}>*</span>}
          </span>
          <select
            className={styles.formSelect}
            value={val}
            onChange={(e) => updateVarValue(def.key, e.target.value)}
          >
            <option value="">{def.placeholder || `请选择${def.label}`}</option>
            {options.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
            {val && !options.includes(val) && <option value={val}>{val}</option>}
          </select>
        </label>
      );
    }

    if (def.kind === 'textarea') {
      return (
        <label key={def.key} className={styles.field}>
          <span className={styles.fieldLabel}>
            {def.label}
            {batchHint}
            {def.required && <span className={styles.requiredMark}>*</span>}
          </span>
          <TextArea
            rows={3}
            placeholder={def.placeholder || def.sample || `填写${def.label}`}
            value={val}
            onValueChange={(v) => updateVarValue(def.key, v)}
          />
        </label>
      );
    }

    return (
      <label key={def.key} className={styles.field}>
        <span className={styles.fieldLabel}>
          {def.label}
          {batchHint}
          {def.required && <span className={styles.requiredMark}>*</span>}
        </span>
        <Input
          variant="fill"
          placeholder={def.placeholder || def.sample || `填写${def.label}`}
          value={val}
          onValueChange={(v) => updateVarValue(def.key, v)}
        />
      </label>
    );
  };

  const handleCopyCsvHeader = async () => {
    const headerCells = [
      '邮箱',
      nameVarDef?.label || '姓名',
      ...primaryVars.map((v) => v.label),
    ];
    const csvHeader = headerCells.join(',');
    try {
      await navigator.clipboard.writeText(csvHeader);
      notifyToast({
        tone: 'success',
        title: '已复制当前模板 CSV 表头',
        description: csvHeader,
      });
    } catch {
      notifyToast({ tone: 'info', title: '表头格式', description: csvHeader });
    }
  };

  const swatchCss = resolveMailBannerPaint(activeTemplate.bannerTheme).swatch;

  return (
    <>
      {/* 顶部当前模板高亮展示条：不做下拉选择，点击高亮模板名直接跳转编辑该模板 */}
      <div className={styles.composeTemplateBar}>
        <div className={styles.composeTemplateLeft}>
          <span className={styles.templateSelectLabel}>当前模板</span>
          <button
            type="button"
            className={styles.templateHighlightBadge}
            onClick={() => onEditTemplate(activeTemplate.code)}
            title="点击前往编辑该模板"
          >
            <span className={styles.templateSwatchDot} style={{ background: swatchCss }} />
            <span>{activeTemplate.name}</span>
            <ArrowUpRight size={13} className={styles.templateHighlightArrow} />
          </button>
          {activeTemplate.description && (
            <span className={styles.composeTemplateDesc}>{activeTemplate.description}</span>
          )}
        </div>

        <div className={styles.actionRow}>
          <Button
            variant="glass"
            size="small"
            icon={<Sparkles size={13} />}
            onClick={handleFillSample}
          >
            填入示例
          </Button>
          <Button
            variant="glass"
            size="small"
            icon={<FileCode2 size={13} />}
            onClick={onManageTemplates}
          >
            切换模板
          </Button>
        </div>
      </div>

      {/* 左右双栏：左填收件人与模板关键信息 / 右常驻实时预览 */}
      <div className={styles.composeGrid}>
        <div className={styles.formStack}>
          <Card
            title="收件人"
            extra={
              <SegmentedControl
                value={recipientMode}
                onValueChange={(v) => setRecipientMode(v as RecipientInputMode)}
                items={[
                  { value: 'single', label: '单个收件人' },
                  { value: 'batch', label: '批量粘贴名单' },
                ]}
              />
            }
          >
            <div className={styles.formStack}>
              {recipientMode === 'single' ? (
                <div className={styles.fieldRow}>
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>
                      {nameVarDef?.label ?? '收件人姓名'}
                      {nameVarDef?.required && <span className={styles.requiredMark}>*</span>}
                    </span>
                    <Input
                      variant="fill"
                      placeholder={nameVarDef?.placeholder || '陈同学'}
                      value={singleName}
                      onValueChange={setSingleName}
                    />
                  </label>
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>
                      收件人邮箱 <span className={styles.requiredMark}>*</span>
                    </span>
                    <Input
                      variant="fill"
                      placeholder="student@qq.com"
                      value={singleEmail}
                      onValueChange={setSingleEmail}
                    />
                  </label>
                </div>
              ) : (
                <>
                  <div className={styles.field}>
                    <div className={styles.fieldLabelRow}>
                      <span className={styles.fieldLabel}>
                        批量粘贴名单（首行写表头即可按中文名或变量键自动匹配任意多列）
                      </span>
                      <Button
                        variant="glass"
                        size="small"
                        icon={<Copy size={12} />}
                        onClick={() => void handleCopyCsvHeader()}
                      >
                        复制表头模板
                      </Button>
                    </div>
                    <TextArea
                      rows={5}
                      placeholder={`邮箱,姓名,${primaryVars.slice(0, 3).map((v) => v.label).join(',') || '备注'}\nstudent1@qq.com,陈同学,${primaryVars.slice(0, 3).map((v) => v.sample || '').join(',')}`}
                      value={batchRawText}
                      onValueChange={(v) => {
                        setBatchRawText(v);
                        setSelectedBatchIndex(0);
                      }}
                    />
                  </div>

                  {parsedBatch.rows.length > 0 && (
                    <>
                      <div className={styles.parseSummaryRow}>
                        <Tag tone="success" icon={<Users size={12} />}>
                          有效 {parsedBatch.validRows.length} 人
                        </Tag>
                        {parsedBatch.matchedColumns.length > 0 && (
                          <Tag tone="info">
                            表头匹配 {parsedBatch.matchedColumns.length} 列：
                            {parsedBatch.matchedColumns.map((c) => c.varLabel).join(' / ')}
                          </Tag>
                        )}
                        {parsedBatch.duplicateCount > 0 && (
                          <Tag tone="warning">去重 {parsedBatch.duplicateCount}</Tag>
                        )}
                        {parsedBatch.invalidCount > 0 && (
                          <Tag tone="danger">异常 {parsedBatch.invalidCount}</Tag>
                        )}
                        {parsedBatch.validRows.length > 1000 && (
                          <Tag tone="danger">
                            超出单批上限（{parsedBatch.validRows.length}/1000），请分批发送
                          </Tag>
                        )}
                        <span className={styles.fieldHint}>点击任意有效行即可在右侧切换预览</span>
                      </div>

                      <div className={styles.tableScroll}>
                        <table className={styles.dataTable}>
                          <thead>
                            <tr>
                              <th>行</th>
                              <th>姓名</th>
                              <th>邮箱</th>
                              {parsedBatch.matchedColumns.length > 0
                                ? parsedBatch.matchedColumns.slice(0, 3).map((col) => (
                                    <th key={col.varKey}>{col.varLabel}</th>
                                  ))
                                : extra1Var && <th>{extra1Var.label}</th>}
                              <th>校验</th>
                            </tr>
                          </thead>
                          <tbody>
                            {parsedBatch.rows.map((row) => {
                              const isValid = !row.error && !row.isDuplicate;
                              const validIdx = isValid
                                ? (validIndexByLineNumber.get(row.lineNumber) ?? -1)
                                : -1;
                              const selected =
                                isValid &&
                                safeSelectedBatchRow?.lineNumber === row.lineNumber;
                              return (
                                <tr
                                  key={`${row.lineNumber}-${row.email}-${row.name}`}
                                  className={
                                    selected
                                      ? styles.rowSelected
                                      : isValid
                                        ? styles.rowClickable
                                        : row.isDuplicate
                                          ? styles.rowDuplicate
                                          : styles.rowError
                                  }
                                  onClick={() => {
                                    if (isValid && validIdx >= 0) {
                                      setSelectedBatchIndex(validIdx);
                                    }
                                  }}
                                >
                                  <td>{row.lineNumber}</td>
                                  <td>{row.name || '—'}</td>
                                  <td>{row.email || '—'}</td>
                                  {parsedBatch.matchedColumns.length > 0
                                    ? parsedBatch.matchedColumns.slice(0, 3).map((col) => (
                                        <td key={col.varKey}>
                                          {row.mappedVars[col.varKey] || '沿用默认'}
                                        </td>
                                      ))
                                    : extra1Var && <td>{row.extra1 || '沿用默认'}</td>}
                                  <td>
                                    {isValid ? (
                                      <Tag tone={selected ? 'info' : 'success'}>
                                        {selected ? '预览中' : '就绪'}
                                      </Tag>
                                    ) : row.isDuplicate ? (
                                      <Tag tone="warning">{row.error || '重复邮箱'}</Tag>
                                    ) : (
                                      <Tag tone="danger">{row.error}</Tag>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </Card>

          <Card title="填写关键信息">
            <div className={styles.formStack}>
              {primaryVars.length > 0 ? (
                <div className={styles.dynamicFieldGrid}>
                  {primaryVars.map((def) => (
                    <div
                      key={def.key}
                      className={
                        def.kind === 'textarea' || def.kind === 'boolean'
                          ? styles.dynamicFieldFull
                          : undefined
                      }
                    >
                      {renderVariableField(def)}
                    </div>
                  ))}
                </div>
              ) : (
                <div className={styles.fieldHint}>
                  当前模板无需额外变量，确认收件人后即可直接发送。
                </div>
              )}

              {/* 低频选填项与幂等配置统一折叠 */}
              <button
                type="button"
                className={styles.collapseToggle}
                onClick={() => setShowAdvanced((v) => !v)}
              >
                {showAdvanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span>
                  {showAdvanced ? '收起' : '展开'}更多选填与发送配置
                  {advancedVars.length > 0 ? `（含 ${advancedVars.length} 项模板选填变量）` : ''}
                </span>
              </button>

              {showAdvanced && (
                <div className={styles.advancedBox}>
                  {advancedVars.map((def) => renderVariableField(def))}

                  <div className={styles.fieldRow}>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>自定义邮件标题（留空按模板生成）</span>
                      <Input
                        variant="fill"
                        placeholder={livePreview.subject}
                        value={subjectOverride}
                        onValueChange={setSubjectOverride}
                      />
                    </label>
                    {recipientMode === 'single' ? (
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>防重发幂等键（选填）</span>
                        <Input
                          variant="fill"
                          placeholder={defaultIdempotencyKey(activeTemplate.code, singleEmail)}
                          value={idempotencyKey}
                          onValueChange={setIdempotencyKey}
                        />
                      </label>
                    ) : (
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>批次幂等前缀（防重发）</span>
                        <Input
                          variant="fill"
                          placeholder="recruit-2026-fall-offer"
                          value={batchKey}
                          onValueChange={(v) => {
                            setBatchKeyManuallyEdited(true);
                            setBatchKey(v);
                          }}
                        />
                      </label>
                    )}
                  </div>
                </div>
              )}

              <div className={styles.actionRow}>
                <Button
                  variant="filled"
                  icon={<Send size={14} />}
                  disabled={!canSubmitSend}
                  onClick={() => setConfirmOpen(true)}
                >
                  {recipientMode === 'single'
                    ? '发送邮件'
                    : `确认并批量入队（${parsedBatch.validRows.length} 人）`}
                </Button>
                {recipientMode === 'batch' && parsedBatch.invalidCount > 0 && (
                  <span className={styles.fieldHint}>
                    请先修正上方 {parsedBatch.invalidCount} 条格式异常的名单行
                  </span>
                )}
              </div>
            </div>
          </Card>

          {activeBatchId && activeBatchCounts && (
            <Card
              title={`最近批次投递进度 · ${activeBatchId.slice(0, 8)}`}
              extra={
                <div className={styles.actionRow}>
                  <Button
                    variant="glass"
                    size="small"
                    onClick={() => void refreshActiveBatch(activeBatchId)}
                  >
                    刷新进度
                  </Button>
                  {activeBatchCounts.failed + activeBatchCounts.dead > 0 && (
                    <Button variant="filled" size="small" onClick={() => void handleRetryBatch()}>
                      重试失败项
                    </Button>
                  )}
                </div>
              }
            >
              <div className={styles.parseSummaryRow}>
                <Tag tone="neutral">总计 {activeBatchCounts.total}</Tag>
                <Tag tone="info">
                  排队/发送中 {activeBatchCounts.pending + activeBatchCounts.sending}
                </Tag>
                <Tag tone="success">已发送 {activeBatchCounts.sent}</Tag>
                <Tag tone="warning">待重试 {activeBatchCounts.failed}</Tag>
                <Tag tone="danger">死信 {activeBatchCounts.dead}</Tag>
              </div>
            </Card>
          )}
        </div>

        <MailPreviewPane
          title="实时邮件预览"
          preview={livePreview}
          fromName={serviceStatus?.fromName}
          fromAddress={serviceStatus?.fromAddress}
          recipientLabel={
            previewRecipientName
              ? `${previewRecipientName} <${previewRecipientEmail}>`
              : previewRecipientEmail
          }
        />
      </div>

      {/* 发前二次确认弹窗 */}
      <Dialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!sending) setConfirmOpen(open);
        }}
        title={recipientMode === 'single' ? '确认发送官方邮件' : '确认批量入队发送'}
      >
        <div className={styles.dialogBody}>
          {recipientMode === 'single' ? (
            <Message tone="info">
              即将使用「{activeTemplate.name}」模板向{' '}
              <strong>{singleName.trim() ? `${singleName.trim()} (${singleEmail.trim()})` : singleEmail.trim()}</strong>{' '}
              投递邮件，邮件标题为「{livePreview.subject}」。
            </Message>
          ) : (
            <Message tone="info">
              即将使用「{activeTemplate.name}」模板向 <strong>{parsedBatch.validRows.length} 位同学</strong>{' '}
              批量入队投递（批次前缀：{batchKey.trim()}）。后台将按每分钟限速匀速发出，重复邮箱与同批次幂等键会自动防重发。
            </Message>
          )}
          <div className={styles.dialogFooter}>
            <Button variant="glass" onClick={() => setConfirmOpen(false)} disabled={sending}>
              取消
            </Button>
            <Button
              variant="filled"
              icon={<Send size={14} />}
              loading={sending}
              disabled={sending}
              onClick={() => void handleConfirmSend()}
            >
              确认入队发送
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
