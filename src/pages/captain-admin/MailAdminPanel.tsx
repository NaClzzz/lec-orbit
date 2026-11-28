/**
 * 队长专属：招新发信与官方邮件中心协调壳（轻量容器，只负责三大独立子视图的切换与模板列表同步）：
 * - 「发信」：MailComposeView —— 极简发信工作台（单人 / 批量一体 + 动态关键信息 + 实时预览）；
 * - 「模板管理」：MailTemplatesView —— 独立维护模板库（新建 / 编辑 / 复制 / 删除 / 恢复系统默认）；
 * - 「发件箱记录」：MailOutboxView —— 投递审计、失败重投与取消。
 */
import { useCallback, useEffect, useState, type JSX } from 'react';
import { Button, Message, SegmentedControl, Tag } from '@lec-space/liquidglass';
import { RefreshCw } from '@lec-space/icons';
import { Mail } from 'lucide-react';
import {
  deleteOrResetLocalTemplateFallback,
  loadLocalTemplatesFallback,
  saveLocalTemplateFallback,
  SYSTEM_MAIL_TEMPLATES,
  type MailTemplateDefinition,
  type SaveMailTemplatePayload,
} from '@shared/mailTemplates';
import { OrbitHttpError } from '@/services/dutySync';
import {
  orbitServerApi,
  type OrbitMailServiceStatus,
  type OrbitMailStatusCounts,
} from '@/services/orbitServerApi';
import { MailComposeView } from './MailComposeView';
import { MailOutboxView } from './MailOutboxView';
import { MailTemplatesView } from './MailTemplatesView';
import styles from './CaptainAdmin.module.css';

type MailTopView = 'compose' | 'templates' | 'outbox';

const PROVIDER_LABEL: Record<string, string> = {
  'dry-run': '预演模式（不真发）',
  smtp: '阿里云 DirectMail SMTP',
  'aliyun-dm': '阿里云 DirectMail OpenAPI',
};

interface MailAdminPanelProps {
  /** 当进入「所见即所得模板画板」时通知外层隐藏二级导航，进入全宽沉浸态。 */
  onImmersiveChange?: (immersive: boolean) => void;
}

export function MailAdminPanel({ onImmersiveChange }: MailAdminPanelProps): JSX.Element {
  const [topView, setTopView] = useState<MailTopView>('templates');
  const [isTemplateEditorOpen, setIsTemplateEditorOpen] = useState(false);
  const [status, setStatus] = useState<OrbitMailServiceStatus | null>(null);
  const [counts, setCounts] = useState<OrbitMailStatusCounts | null>(null);
  const [loadingInit, setLoadingInit] = useState(true);
  const [serviceNotice, setServiceNotice] = useState<string | null>(null);

  // 模板库数据（服务端优先；若连线上的旧版服务端返回 404，则无缝降级为本地持久化草稿）
  const [templates, setTemplates] = useState<MailTemplateDefinition[]>(() =>
    loadLocalTemplatesFallback(),
  );
  const [isLocalTemplateFallback, setIsLocalTemplateFallback] = useState(false);
  const [selectedTemplateCode, setSelectedTemplateCode] = useState<string>('recruit-offer');
  const [editingTemplateCode, setEditingTemplateCode] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoadingInit(true);
    setServiceNotice(null);

    const [statusResult, templatesResult] = await Promise.allSettled([
      orbitServerApi.getMailStatus(),
      orbitServerApi.listMailTemplates(),
    ]);

    if (statusResult.status === 'fulfilled') {
      setStatus(statusResult.value);
      setCounts(statusResult.value.counts);
    } else {
      const err = statusResult.reason;
      if (err instanceof OrbitHttpError && err.status === 404) {
        setServiceNotice(
          '当前连接的线上服务端尚未升级 MailModule，模板编辑暂存本机、可完整预览排版；升级后自动连通云端与发信队列。',
        );
      } else if (err instanceof OrbitHttpError && err.status === 403) {
        setServiceNotice('仅工作室现任队长有权调用发信接口。');
      } else {
        setServiceNotice(
          err instanceof Error ? err.message : '暂未连接到邮件服务（预览与本地模板编辑可正常使用）',
        );
      }
    }

    if (templatesResult.status === 'fulfilled' && templatesResult.value.length > 0) {
      // 兼容旧后端返回的不完整模板结构：仅当带有完整声明式 bodyTemplate 时才直接采用
      const hasRichSchema = typeof templatesResult.value[0].bodyTemplate === 'string';
      if (hasRichSchema) {
        setTemplates(templatesResult.value);
        setIsLocalTemplateFallback(false);
      } else {
        setTemplates(loadLocalTemplatesFallback());
        setIsLocalTemplateFallback(true);
      }
    } else {
      setTemplates(loadLocalTemplatesFallback());
      setIsLocalTemplateFallback(true);
    }

    setLoadingInit(false);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // 确保发信页选中的模板始终存在于当前模板库
  useEffect(() => {
    if (templates.length > 0 && !templates.some((t) => t.code === selectedTemplateCode)) {
      setSelectedTemplateCode(templates[0].code);
    }
  }, [templates, selectedTemplateCode]);

  const handleSaveTemplate = async (
    mode: 'create' | 'update',
    code: string,
    payload: SaveMailTemplatePayload,
  ): Promise<MailTemplateDefinition> => {
    if (!isLocalTemplateFallback) {
      try {
        const saved =
          mode === 'create'
            ? await orbitServerApi.createMailTemplate(payload)
            : await orbitServerApi.updateMailTemplate(code, payload);
        const latest = await orbitServerApi.listMailTemplates();
        setTemplates(latest.length > 0 ? latest : [...SYSTEM_MAIL_TEMPLATES]);
        return saved;
      } catch (err) {
        if (!(err instanceof OrbitHttpError && err.status === 404)) {
          throw err;
        }
        setIsLocalTemplateFallback(true);
      }
    }

    const savedLocal = saveLocalTemplateFallback(code, payload);
    setTemplates(loadLocalTemplatesFallback());
    return savedLocal;
  };

  const handleDeleteOrResetTemplate = async (code: string): Promise<void> => {
    if (!isLocalTemplateFallback) {
      try {
        await orbitServerApi.deleteOrResetMailTemplate(code);
        const latest = await orbitServerApi.listMailTemplates();
        setTemplates(latest.length > 0 ? latest : [...SYSTEM_MAIL_TEMPLATES]);
        return;
      } catch (err) {
        if (!(err instanceof OrbitHttpError && err.status === 404)) {
          throw err;
        }
        setIsLocalTemplateFallback(true);
      }
    }

    deleteOrResetLocalTemplateFallback(code);
    setTemplates(loadLocalTemplatesFallback());
  };

  const handleEditTemplateFromCompose = (code: string) => {
    setEditingTemplateCode(code);
    setTopView('templates');
  };

  const handleUseTemplateForCompose = (code: string) => {
    setSelectedTemplateCode(code);
    setEditingTemplateCode(null);
    setTopView('compose');
  };

  const handleTemplateEditorOpenChange = useCallback(
    (open: boolean) => {
      setIsTemplateEditorOpen(open);
      onImmersiveChange?.(open);
    },
    [onImmersiveChange],
  );

  const hideTopChrome = topView === 'templates' && isTemplateEditorOpen;

  return (
    <div className={styles.mailWrap}>
      {/* 非画板编辑态：将标题、三视图切换与通道状态压进同一行，最大化首屏内容高度 */}
      {!hideTopChrome && (
        <>
          <div className={styles.statusBar}>
            <div className={styles.statusGroup}>
              <span className={styles.mailCompactTitle}>招新发信</span>
              <SegmentedControl
                value={topView}
                onValueChange={(v) => {
                  const next = v as MailTopView;
                  setTopView(next);
                  if (next !== 'templates') {
                    setEditingTemplateCode(null);
                    handleTemplateEditorOpenChange(false);
                  }
                }}
                items={[
                  { value: 'templates', label: `模板管理 (${templates.length})` },
                  { value: 'compose', label: '发信' },
                  {
                    value: 'outbox',
                    label: counts ? `发件箱记录 (${counts.total})` : '发件箱记录',
                  },
                ]}
              />

              <Tag
                tone={
                  !status
                    ? 'neutral'
                    : status.provider === 'dry-run'
                      ? 'warning'
                      : status.configured
                        ? 'success'
                        : 'danger'
                }
                icon={<Mail size={13} />}
              >
                {status
                  ? (PROVIDER_LABEL[status.provider] ?? status.provider)
                  : loadingInit
                    ? '连接中…'
                    : '本地预览模式'}
              </Tag>

              {status && (
                <span className={styles.statusMeta}>
                  {status.fromAddress} · 24h 已发 {status.sentLast24Hours}
                </span>
              )}
            </div>

            <Button
              variant="glass"
              size="small"
              icon={<RefreshCw size={13} />}
              loading={loadingInit}
              onClick={() => void loadAll()}
            >
              刷新
            </Button>
          </div>

          {serviceNotice && <Message tone="info">{serviceNotice}</Message>}
        </>
      )}

      {topView === 'compose' && templates.length > 0 && (
        <MailComposeView
          templates={templates}
          selectedTemplateCode={selectedTemplateCode}
          onEditTemplate={handleEditTemplateFromCompose}
          onManageTemplates={() => {
            setEditingTemplateCode(null);
            setTopView('templates');
          }}
          serviceStatus={status}
          onSentSuccess={() => void loadAll()}
        />
      )}

      {topView === 'templates' && (
        <MailTemplatesView
          templates={templates}
          editingCode={editingTemplateCode}
          isLocalFallback={isLocalTemplateFallback}
          onStartEdit={setEditingTemplateCode}
          onEditorOpenChange={handleTemplateEditorOpenChange}
          onUseForCompose={handleUseTemplateForCompose}
          onSaveTemplate={handleSaveTemplate}
          onDeleteOrResetTemplate={handleDeleteOrResetTemplate}
        />
      )}

      {topView === 'outbox' && <MailOutboxView onCountsUpdated={setCounts} />}
    </div>
  );
}
