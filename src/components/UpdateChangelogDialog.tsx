import { DesktopUpdateStage } from '../shared/business-enums';
/** Orbit 更新内容与贡献者弹窗：支持更新前预览、更新后首次自动弹窗（What's New）与设置页回看，所有修复/开发成员自动按 GitHub 绑定展示为可点击的 @成员 胶囊。 */
import { useEffect, useMemo, useState, type JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitModalDialog } from '@/components/ui';
import { Callout } from '@lec-space/ui/callout';
import { Tag } from '@lec-space/ui/tag';
import {
  ArrowRight,
  ArrowUpRight,
  Download,
  ExternalLink,
  GitCommitHorizontal,
  GitCompareArrows,
  Rocket,
  Sparkles,
  Users,
} from 'lucide-react';
import type { UpdateChangelog, UpdateCheckResult } from '@shared/ipc';
import {
  CHANGELOG_CATEGORY_META,
  parseReleaseNotesToChangelog,
} from '@shared/updateChangelog';
import { MemberMention, MemberMentionList } from '@/components/MemberMention';
import { MemberProfileDialog, type MemberProfileSeed } from '@/components/MemberProfileDialog';
import { getOrbitClient } from '@/services/orbitClient';
import { useOrbitStore } from '@/stores/useOrbitStore';
import styles from './UpdateChangelogDialog.module.css';

export interface UpdateChangelogDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** update：发现新版本/下载更新；whats-new：更新完成后首次启动自动弹窗；history：设置页手动查看当前版本日志。 */
  mode: 'update' | 'whats-new' | 'history';
  version: string;
  previousVersion?: string;
  publishedAt?: string;
  releaseUrl?: string;
  rawNotes?: string;
  changelog?: UpdateChangelog | null;
  updateInfo?: UpdateCheckResult | null;
}

export function UpdateChangelogDialog({
  open,
  onOpenChange,
  mode,
  version,
  previousVersion,
  publishedAt,
  releaseUrl,
  rawNotes,
  changelog: providedChangelog,
  updateInfo,
}: UpdateChangelogDialogProps): JSX.Element {
  const studioMembers = useOrbitStore((s) => s.studioMembers);
  const refreshStudioMembers = useOrbitStore((s) => s.refreshStudioMembers);

  const [fetchedChangelog, setFetchedChangelog] = useState<UpdateChangelog | null>(null);
  const [loading, setLoading] = useState(false);
  const [profileSeed, setProfileSeed] = useState<MemberProfileSeed | null>(null);

  useEffect(() => {
    if (!open) return;
    if (studioMembers.length === 0) {
      void refreshStudioMembers();
    }
  }, [open, refreshStudioMembers, studioMembers.length]);

  useEffect(() => {
    if (!open) return;
    if (providedChangelog && (providedChangelog.items.length > 0 || providedChangelog.rawNotes)) {
      setFetchedChangelog(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void getOrbitClient()
      .system.getVersionChangelog(version)
      .then((res) => {
        if (!cancelled && res) {
          setFetchedChangelog(res);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, providedChangelog, version]);

  const resolvedChangelog = useMemo<UpdateChangelog>(() => {
    if (providedChangelog && (providedChangelog.items.length > 0 || providedChangelog.rawNotes)) {
      return providedChangelog;
    }
    if (fetchedChangelog && (fetchedChangelog.items.length > 0 || fetchedChangelog.rawNotes)) {
      return fetchedChangelog;
    }
    return parseReleaseNotesToChangelog({
      version,
      previousVersion,
      publishedAt,
      releaseUrl,
      rawNotes,
    });
  }, [fetchedChangelog, previousVersion, providedChangelog, publishedAt, rawNotes, releaseUrl, version]);

  const cleanVersion = (resolvedChangelog.version || version).replace(/^v/i, '');
  const cleanPrev = (resolvedChangelog.previousVersion || previousVersion)?.replace(/^v/i, '');
  const effectivePublishedAt = resolvedChangelog.publishedAt || publishedAt;
  const effectiveReleaseUrl = resolvedChangelog.releaseUrl || releaseUrl;
  const effectiveCompareUrl = resolvedChangelog.compareUrl;

  const statsSummary = useMemo(() => {
    const featCount = resolvedChangelog.items.filter((i) => i.category === 'feat').length;
    const fixCount = resolvedChangelog.items.filter((i) => i.category === 'fix').length;
    const parts: string[] = [];
    if (featCount > 0) parts.push(`${featCount} 项新功能`);
    if (fixCount > 0) parts.push(`${fixCount} 项修复`);
    if (parts.length === 0 && resolvedChangelog.items.length > 0) {
      parts.push(`${resolvedChangelog.items.length} 项更新`);
    }
    if (resolvedChangelog.contributors.length > 0) {
      parts.push(`${resolvedChangelog.contributors.length} 位伙伴参与`);
    }
    return parts.join(' · ');
  }, [resolvedChangelog.contributors.length, resolvedChangelog.items]);

  const resolveDialogTitle = () => {
    if (mode === 'whats-new') {
      return `Orbit 已更新至 v${cleanVersion}`;
    }
    if (mode === 'history') {
      return `Orbit v${cleanVersion} 更新日志`;
    }
    if (updateInfo?.stage === DesktopUpdateStage.Downloaded) {
      return `Orbit v${cleanVersion} 已下载就绪`;
    }
    return `发现 Orbit 新版本 v${cleanVersion}`;
  };
  const dialogTitle = resolveDialogTitle();

  const resolveDialogDescription = () => {
    if (mode === 'whats-new') {
      return `感谢更新！看看本次版本新增了哪些功能、修复了哪些问题，以及参与本次发布的伙伴。`;
    }
    if (mode === 'history') {
      if (effectivePublishedAt) {
        return `发布于 ${new Date(effectivePublishedAt).toLocaleDateString('zh-CN')}`;
      }
      return '当前客户端版本变更说明与贡献成员';
    }
    return `当前版本 v${updateInfo?.currentVersion ?? previousVersion ?? '0.1.0'}${
            effectivePublishedAt
        ? ` · 发布于 ${new Date(effectivePublishedAt).toLocaleDateString('zh-CN')}`
        : ''
      }`;
  };
  const dialogDescription = resolveDialogDescription();

  const renderDialogActions = () => {
    if (mode === 'update') {
      const renderInstallAction = () => {
        if (updateInfo?.stage === DesktopUpdateStage.Downloaded) {
          return <Button
            variant="primary"
            size="sm"
            onClick={() => void getOrbitClient().system.installUpdate()}
          >
            {updateInfo.canAutoInstall ? '重启以更新' : '打开安装包'}
          </Button>;
        }
        const renderDownloadAction = () => {
          if (updateInfo?.stage === DesktopUpdateStage.Downloading) {
            if ((updateInfo.progressPercent ?? 0) >= 95 && updateInfo.canAutoInstall) {
              return '正在准备更新包…';
            }
            return `下载中 ${updateInfo.progressPercent ?? 0}%`;
          }
          return '应用内下载更新';
        };
        return <Button
          variant="primary"
          size="sm"
          icon={<Download size={14} />}
          disabled={updateInfo?.stage === 'downloading'} aria-busy={updateInfo?.stage === 'downloading'}
          onClick={() => void getOrbitClient().system.downloadUpdate()}
        >
          {renderDownloadAction()}
        </Button>;
      };
      return <>
        <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
          稍后
        </Button>
        {renderInstallAction()}
      </>;
    }
    return <Button variant="primary" size="sm" onClick={() => onOpenChange(false)}>
      {mode === 'whats-new' ? '知道了，开始使用' : '关闭'}
    </Button>;
  };
  const getDownloadProgressLabel = () => {
    if (!updateInfo) return null;
    if ((updateInfo.progressPercent ?? 0) >= 95 && updateInfo.canAutoInstall) {
      return '下载完成，正在校验并准备更新包…';
    }
    return `应用内下载中 ${updateInfo.progressPercent ?? 0}%${
                      updateInfo.assetName ? `（${updateInfo.assetName}）` : ''
      }`;
  };
  const resolveUpdateChangelogDialog = () => {
    if (loading) {
      return <div className={styles.loadingBox}>正在加载本次版本的改动记录与修复成员…</div>;
    }
    if (resolvedChangelog.items.length > 0) {
      return <ul className={styles.changeList}>
        {resolvedChangelog.items.map((item) => {
          const cat = CHANGELOG_CATEGORY_META[item.category] ?? CHANGELOG_CATEGORY_META.other;
          const renderCommitReference = () => {
            if (item.shortSha && item.url) {
              return <button
                type="button"
                className={styles.shaLinkBtn}
                onClick={() => void getOrbitClient().system.openExternal(item.url!)}
              >
                {item.shortSha} <ArrowUpRight size={11} />
              </button>;
            }
            if (item.url) {
              return <button
                type="button"
                className={styles.shaLinkBtn}
                onClick={() => void getOrbitClient().system.openExternal(item.url!)}
              >
                查看提交 <ArrowUpRight size={11} />
              </button>;
            }
            if (item.shortSha) {
              return <span className={styles.shaStatic}>{item.shortSha}</span>;
            }
            return null;
          };
          return (
            <li key={item.id} className={styles.changeItem}>
              <div className={styles.changeHead}>
                <Tag tone={cat.tone === 'info' ? 'brand' : cat.tone}>{cat.label}</Tag>
                {item.scope && <span className={styles.scopeChip}>{item.scope}</span>}
                <span className={styles.changeTitle}>{item.title}</span>
              </div>
              {(item.authorLogin || item.authorName || item.shortSha || item.url) && (
                <div className={styles.changeMeta}>
                  {(item.authorLogin || item.authorName) && (
                    <MemberMention
                      size="sm"
                      githubLogin={item.authorLogin}
                      name={item.authorName}
                      avatar={item.authorAvatar}
                      onSelectMember={setProfileSeed}
                    />
                  )}
                  {renderCommitReference()}
                </div>
              )}
            </li>
          );
        })}
      </ul>;
    }
    if (resolvedChangelog.rawNotes) {
      return <div className={styles.rawNotesBox}>{resolvedChangelog.rawNotes}</div>;
    }
    return <div className={styles.emptyBox}>
      本次版本包含功能优化、稳定性提升及最新内置 LecDoc 前端版本。可点击下方按钮前往 GitHub 查看完整变更记录。
    </div>;
  };
  return (
    <>
      <OrbitModalDialog
        open={open}
        onOpenChange={onOpenChange}
        size="md"
        title={
          <span className={styles.titleRow}>
            <span className={mode === 'whats-new' ? styles.badgeIconCelebrate : styles.badgeIconRocket}>
              {mode === 'whats-new' ? <Sparkles size={15} /> : <Rocket size={15} />}
            </span>
            <span>{dialogTitle}</span>
          </span>
        }
        description={dialogDescription}
      >
        <div className={styles.body}>
          {/* 版本升级路径与汇总概览 */}
          <div className={styles.heroCard}>
            <div className={styles.versionFlow}>
              {cleanPrev && cleanPrev !== cleanVersion ? (
                <>
                  <span className={styles.verChipMuted}>v{cleanPrev}</span>
                  <ArrowRight size={13} className={styles.verArrow} />
                  <span className={styles.verChipActive}>v{cleanVersion}</span>
                </>
              ) : (
                <span className={styles.verChipActive}>v{cleanVersion}</span>
              )}
              {mode === 'whats-new' && <Tag tone="success">已升级完成</Tag>}
              {mode === 'update' && updateInfo?.stage === DesktopUpdateStage.Downloaded && (
                <Tag tone="success">安装包就绪</Tag>
              )}
            </div>
            {statsSummary && <div className={styles.statsSummary}>{statsSummary}</div>}
          </div>

          {/* 参与贡献成员（按 LecSSO 绑定的 GitHub 账号自动映射为工作室 @成员） */}
          {resolvedChangelog.contributors.length > 0 && (
            <div className={styles.section}>
              <div className={styles.sectionTitle}>
                <Users size={14} /> 参与本次更新的成员
              </div>
              <div className={styles.contributorCard}>
                <MemberMentionList
                  size="md"
                  maxVisible={12}
                  hints={resolvedChangelog.contributors.map((c) => ({
                    githubLogin: c.githubLogin,
                    name: c.name,
                    avatar: c.avatar,
                    roleLabel:
                      c.roleLabel ??
                      (c.commits && c.commits > 1 ? `${c.commits} 次提交` : '贡献者'),
                  }))}
                  onSelectMember={setProfileSeed}
                />
                <span className={styles.contributorHint}>
                  已按 LecSSO 绑定的 GitHub 账号自动关联工作室成员，点击胶囊可查看个人名片
                </span>
              </div>
            </div>
          )}

          {/* 结构化变更明细：每条清晰展示改了啥 + 谁修的 */}
          <div className={styles.section}>
            <div className={styles.sectionTitle}>
              <GitCommitHorizontal size={14} /> 本次更新内容
            </div>

            {resolveUpdateChangelogDialog()}
          </div>

          {/* 下载进度条与错误提示（仅更新前模式） */}
          {mode === 'update' && updateInfo?.stage === DesktopUpdateStage.Downloading && (
            <div className={styles.progressWrap}>
              <div className={styles.progressTrack}>
                <div
                  className={styles.progressFill}
                  style={{ width: `${updateInfo.progressPercent ?? 0}%` }}
                />
              </div>
              <span className={styles.progressText}>
                {getDownloadProgressLabel()}
              </span>
            </div>
          )}

          {mode === 'update' && updateInfo?.stage === DesktopUpdateStage.Error && updateInfo.errorMessage && (
            <Callout tone="danger">{updateInfo.errorMessage}</Callout>
          )}

          {/* 底部操作栏 */}
          <div className={styles.footer}>
            <div className={styles.footerLeft}>
              {effectiveCompareUrl && (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<GitCompareArrows size={13} />}
                  onClick={() => void getOrbitClient().system.openExternal(effectiveCompareUrl)}
                >
                  版本 Diff
                </Button>
              )}
              {effectiveReleaseUrl && (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<ExternalLink size={13} />}
                  onClick={() => void getOrbitClient().system.openExternal(effectiveReleaseUrl)}
                >
                  GitHub 发布页
                </Button>
              )}
            </div>

            <div className={styles.footerRight}>
              {renderDialogActions()}
            </div>
          </div>
        </div>
      </OrbitModalDialog>

      <MemberProfileDialog seed={profileSeed} onClose={() => setProfileSeed(null)} />
    </>
  );
}
