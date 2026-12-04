import { PasswordInput } from '@lec-space/ui/password-input';
import { Tag } from '@lec-space/ui/tag';
import { Switch } from '@lec-space/ui/plain-switch';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Callout } from '@lec-space/ui/callout';
import { Input } from '@lec-space/ui/input';
import { OrbitModalDialog } from '@/components/ui';
import { Card } from '@lec-space/ui/plain-card';
import { Button } from '@lec-space/ui/plain-button';
import { Avatar } from '@lec-space/ui/avatar';
/** 偏好设置页：账号与身份管理（复用 Logto Account API 换头像与改密码）、外观主题、托盘与缓存更新。 */
import { SubmitReportDialog } from '@/components/SubmitReportDialog';
import { useState, type FormEvent, type JSX } from 'react';

import {
  Download,
  LogOut,
  RefreshCw,
  Trash2,
  Upload,
} from '@lec-space/icons';
import { Camera, KeyRound, ShieldCheck, Sparkles } from 'lucide-react';
import { getOrbitEndpoints } from '@shared/env';
import type { ThemePreference } from '@shared/ipc';
import { UpdateChangelogDialog } from '@/components/UpdateChangelogDialog';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { SocialBindingsCard } from './SocialBindingsCard';
import { StudioInvitesCard } from './StudioInvitesCard';
import styles from './Settings.module.css';

export function SettingsPage(): JSX.Element {
  const auth = useOrbitStore((s) => s.auth);
  const config = useOrbitStore((s) => s.config);
  const feverThreshold = useOrbitStore((s) => s.feverThreshold);
  const updateConfig = useOrbitStore((s) => s.updateConfig);
  const setAuthState = useOrbitStore((s) => s.setAuthState);
  const signOut = useOrbitStore((s) => s.signOut);
  const setLoginModalOpen = useOrbitStore((s) => s.setLoginModalOpen);
  const setActiveTab = useOrbitStore((s) => s.setActiveTab);

  const updateInfo = useOrbitStore((s) => s.updateInfo);
  const setUpdateInfo = useOrbitStore((s) => s.setUpdateInfo);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [changelogDialogOpen, setChangelogDialogOpen] = useState(false);

  const safeUpdateConfig = async (patch: Parameters<typeof updateConfig>[0]) => {
    try {
      await updateConfig(patch);
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '保存偏好设置失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    }
  };

  const handleInstallUpdate = async () => {
    try {
      await getOrbitClient().system.installUpdate();
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '启动更新安装失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    }
  };

  const handleDownloadUpdate = async () => {
    try {
      await getOrbitClient().system.downloadUpdate();
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '下载更新包失败',
        description: err instanceof Error ? err.message : '请检查网络后重试',
      });
    }
  };

  // 更换头像弹窗状态
  const [avatarDialogOpen, setAvatarDialogOpen] = useState(false);
  const [avatarUrlInput, setAvatarUrlInput] = useState('');
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);

  // 修改密码弹窗状态
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);


  const openAvatarDialog = () => {
    setAvatarUrlInput(auth.profile?.avatar ?? '');
    setAvatarError(null);
    setAvatarDialogOpen(true);
  };

  const openPasswordDialog = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError(null);
    setPasswordDialogOpen(true);
  };

  const handleUploadLocalAvatar = async () => {
    setAvatarBusy(true);
    setAvatarError(null);
    try {
      const res = await getOrbitClient().auth.pickAndUploadAvatar();
      if (res.cancelled) return;
      if (res.ok) {
        if (res.auth) setAuthState(res.auth);
        setAvatarDialogOpen(false);
        notifyToast({
          tone: 'success',
          title: '头像已更新',
          description: res.message || '新头像已同步至 LecSSO 统一身份中心。',
        });
        return;
      }
      setAvatarError(res.message || '上传头像失败，请重试。');
    } catch (err) {
      setAvatarError(err instanceof Error ? err.message : '上传头像失败，请重试。');
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleSaveAvatarUrl = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = avatarUrlInput.trim();
    if (!trimmed) {
      setAvatarError('请输入有效的 HTTP/HTTPS 图片链接，或直接点击上方上传本地图片。');
      return;
    }
    setAvatarBusy(true);
    setAvatarError(null);
    try {
      const res = await getOrbitClient().auth.updateAvatarUrl({ avatarUrl: trimmed });
      if (res.ok) {
        if (res.auth) setAuthState(res.auth);
        setAvatarDialogOpen(false);
        notifyToast({
          tone: 'success',
          title: '头像已更新',
          description: res.message || '新头像已同步至 LecSSO 统一身份中心。',
        });
        return;
      }
      setAvatarError(res.message || '更新头像链接失败。');
    } catch (err) {
      setAvatarError(err instanceof Error ? err.message : '更新头像链接失败。');
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleClearAvatar = async () => {
    setAvatarBusy(true);
    setAvatarError(null);
    try {
      const res = await getOrbitClient().auth.updateAvatarUrl({ avatarUrl: null });
      if (res.ok) {
        if (res.auth) setAuthState(res.auth);
        setAvatarDialogOpen(false);
        notifyToast({
          tone: 'info',
          title: '已恢复默认头像',
          description: 'LecSSO 头像已清空，将显示姓名首字头像。',
        });
        return;
      }
      setAvatarError(res.message || '清空头像失败。');
    } catch (err) {
      setAvatarError(err instanceof Error ? err.message : '清空头像失败。');
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (!currentPassword) {
      setPasswordError('请输入当前密码。');
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError('新密码长度至少 8 位。');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('两次输入的新密码不一致，请重新确认。');
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordError('新密码不能与当前密码相同。');
      return;
    }
    setPasswordBusy(true);
    setPasswordError(null);
    try {
      const res = await getOrbitClient().auth.changePassword({ currentPassword, newPassword });
      if (res.ok) {
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        setPasswordDialogOpen(false);
        notifyToast({
          tone: 'success',
          title: '密码已修改',
          description: res.message || '新密码已同步至 LecSSO 统一身份中心。',
        });
        return;
      }
      setPasswordError(res.message || '修改密码失败，请核对当前密码与密码复杂度要求。');
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : '修改密码失败，请重试。');
    } finally {
      setPasswordBusy(false);
    }
  };

  const handleClearCache = async () => {
    try {
      await getOrbitClient().storage.clearUserCache();
      notifyToast({
        tone: 'success',
        title: '本地缓存已清理',
        description: '已清空接口缓存与文档访问记录，周报草稿保持完好。',
      });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '清理本地缓存失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
    }
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      const res = await getOrbitClient().system.checkUpdate();
      setUpdateInfo(res);
      if (res.stage === 'error') {
        notifyToast({
          tone: 'error',
          title: '检查更新失败',
          description: '无法连接更新源，请检查网络后稍后重试。',
        });
      } else if (res.available) {
        notifyToast({
          tone: 'info',
          title: `发现新版本 v${res.latestVersion}`,
          description: '可在下方点击下载并在完成后重启安装。',
        });
      } else {
        notifyToast({
          tone: 'success',
          title: '已是最新版本',
          description: `当前版本 v${res.currentVersion}`,
        });
      }
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '检查更新失败',
        description: err instanceof Error ? err.message : '无法连接更新源，请稍后重试。',
      });
    } finally {
      setCheckingUpdate(false);
    }
  };

  const endpoints = getOrbitEndpoints();
  const displayName = auth.profile?.name || auth.profile?.username || '未登录';

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerText}>
          <h1 className={styles.heading}>设置</h1>
          <p className={styles.subheading}>账号与身份、外观主题、系统托盘行为与本地存储管理</p>
        </div>
        {auth.authenticated && <SubmitReportDialog />}
        {auth.authenticated && auth.isAdmin && (
          <Button
            variant="default"
            size="sm"
            icon={<ShieldCheck size={14} />}
            onClick={() => setActiveTab('captain-admin')}
          >
            前往队长管理
          </Button>
        )}
      </header>

      <div className={styles.sectionStack}>
        <Card>
          <div className={styles.accountRow}>
            <div className={styles.accountLeft}>
              {auth.authenticated ? (
                <button
                  type="button"
                  className={styles.avatarButton}
                  title="点击更换头像"
                  onClick={openAvatarDialog}
                >
                  <Avatar src={auth.profile?.avatar} alt={displayName} fallback={displayName.slice(0, 1)} size="lg" />
                  <span className={styles.avatarBadge} aria-hidden="true">
                    <Camera size={12} />
                  </span>
                </button>
              ) : (
                <Avatar alt="未登录" fallback={("未登录").slice(0, 1)} size="lg" />
              )}
              <div>
                <div className={styles.accountNameRow}>
                  <span className={styles.accountName}>
                    {auth.authenticated ? displayName : '尚未登录'}
                  </span>
                  <Tag tone={auth.authenticated ? 'brand' : 'neutral'}>LecSSO</Tag>
                </div>
                <div className={styles.accountMeta}>
                  {auth.authenticated
                    ? `${auth.profile?.username ?? auth.profile?.subject ?? ''} · ${
                        auth.isStudioMember ? 'lec-studio 正式成员' : '外部账号 / Applicant'
                      }`
                    : `身份中心：${endpoints.ssoEndpoint}`}
                </div>
              </div>
            </div>
            {auth.authenticated ? (
              <div className={styles.accountActions}>
                <Button
                  variant="default"
                  size="sm"
                  icon={<Camera size={14} />}
                  onClick={openAvatarDialog}
                >
                  更换头像
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  icon={<KeyRound size={14} />}
                  onClick={openPasswordDialog}
                >
                  修改密码
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  icon={<LogOut size={14} />}
                  onClick={() => void signOut()}
                >
                  退出登录
                </Button>
              </div>
            ) : (
              <Button variant="primary" onClick={() => setLoginModalOpen(true)}>
                立即登录
              </Button>
            )}
          </div>
        </Card>

        {auth.authenticated && (
          <SocialBindingsCard key={auth.profile?.subject ?? 'guest'} />
        )}
        {auth.authenticated && auth.isStudioMember && auth.isAdmin && auth.profile && (
          <StudioInvitesCard key={auth.profile.subject} />
        )}

        <Card title="外观与桌面行为">
          <div className={styles.settingGrid}>
            <div className={styles.settingTile}>
              <div className={styles.settingTileInfo}>
                <div className={styles.settingTitle}>界面主题</div>
                <div className={styles.settingDesc}>跟随系统或固定浅色 / 深色玻璃外观</div>
              </div>
              <SegmentedControl aria-label="界面主题"
                value={config.theme}
                onValueChange={(v) => void safeUpdateConfig({ theme: v as ThemePreference })}
                options={[
                  { value: 'system', label: '跟随' },
                  { value: 'light', label: '浅色' },
                  { value: 'dark', label: '深色' },
                ]}
              />
            </div>

            <div className={styles.settingTile}>
              <div className={styles.settingTileInfo}>
                <div className={styles.settingTitle}>狂热打卡符文火焰</div>
                <div className={styles.settingDesc}>
                  同时在岗达 {feverThreshold} 人时显示动画，关闭不影响加成
                </div>
              </div>
              <Switch
                aria-label="狂热打卡符文火焰"
                checked={config.frenzyFlamesEnabled}
                onCheckedChange={(checked) =>
                  void safeUpdateConfig({ frenzyFlamesEnabled: checked })
                }
              />
            </div>

            <div className={styles.settingTile}>
              <div className={styles.settingTileInfo}>
                <div className={styles.settingTitle}>桌面打卡悬浮球</div>
                <div className={styles.settingDesc}>切至后台或最小化时浮现，回主窗自动收起</div>
              </div>
              <Switch
                aria-label="桌面打卡悬浮球" checked={config.floatingBallEnabled}
                onCheckedChange={(checked) =>
                  void safeUpdateConfig({ floatingBallEnabled: checked })
                }
              />
            </div>

            <div className={styles.settingTile}>
              <div className={styles.settingTileInfo}>
                <div className={styles.settingTitle}>专注日程提醒</div>
                <div className={styles.settingDesc}>按打卡时长与日程发送轻柔桌面通知</div>
              </div>
              <Switch
                aria-label="专注日程提醒" checked={config.remindersEnabled}
                onCheckedChange={(checked) => void safeUpdateConfig({ remindersEnabled: checked })}
              />
            </div>

            <div className={styles.settingTile}>
              <div className={styles.settingTileInfo}>
                <div className={styles.settingTitle}>关闭时最小化到托盘</div>
                <div className={styles.settingDesc}>保持打卡计时与通知常驻后台运行</div>
              </div>
              <Switch
                aria-label="关闭时最小化到托盘" checked={config.closeToTray}
                onCheckedChange={(checked) => void safeUpdateConfig({ closeToTray: checked })}
              />
            </div>

            <div className={styles.settingTile}>
              <div className={styles.settingTileInfo}>
                <div className={styles.settingTitle}>开机自动启动</div>
                <div className={styles.settingDesc}>打包安装后生效，便于日常考勤与 SSO 授权</div>
              </div>
              <Switch
                aria-label="开机自动启动" checked={config.autoLaunch}
                onCheckedChange={(checked) => void safeUpdateConfig({ autoLaunch: checked })}
              />
            </div>
          </div>
        </Card>

        <Card>
          <div className={styles.footerRow}>
            <div className={styles.footerLeft}>
              <span className={styles.footerLabel}>存储与版本</span>
              <Tag tone="neutral">v{updateInfo?.currentVersion ?? '0.1.0'}</Tag>
              {updateInfo?.checked && (
                <Tag tone={updateInfo.available ? 'brand' : 'success'}>
                  {updateInfo.available ? `发现新版本 v${updateInfo.latestVersion}` : '已是最新版本'}
                </Tag>
              )}
            </div>
            <div className={styles.footerRight}>
              <Button
                variant="default"
                size="sm"
                icon={<Sparkles size={14} />}
                onClick={() => setChangelogDialogOpen(true)}
              >
                {updateInfo?.available ? `v${updateInfo.latestVersion} 改了啥` : '更新日志'}
              </Button>
              <Button
                variant="default"
                size="sm"
                icon={<Trash2 size={14} />}
                onClick={() => void handleClearCache()}
              >
                清理缓存
              </Button>
              {updateInfo?.stage === 'downloaded' ? (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleInstallUpdate()}
                >
                  {updateInfo.canAutoInstall ? '重启以更新' : '打开安装包更新'}
                </Button>
              ) : updateInfo?.available ? (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Download size={14} />}
                  aria-busy={updateInfo.stage === 'downloading'} disabled={updateInfo.stage === 'downloading'}
                  onClick={() => void handleDownloadUpdate()}
                >
                  {updateInfo.stage === 'downloading'
                    ? (updateInfo.progressPercent ?? 0) >= 95 && updateInfo.canAutoInstall
                      ? '准备更新包…'
                      : `下载中 ${updateInfo.progressPercent ?? 0}%`
                    : `下载 v${updateInfo.latestVersion}`}
                </Button>
              ) : (
                <Button
                  variant="default"
                  size="sm"
                  icon={<RefreshCw size={14} />}
                  aria-busy={checkingUpdate} disabled={checkingUpdate}
                  onClick={() => void handleCheckUpdate()}
                >
                  检查更新
                </Button>
              )}
            </div>
          </div>
        </Card>
      </div>

      <UpdateChangelogDialog
        open={changelogDialogOpen}
        onOpenChange={setChangelogDialogOpen}
        mode={updateInfo?.available ? 'update' : 'history'}
        version={
          updateInfo?.available && updateInfo.latestVersion
            ? updateInfo.latestVersion
            : (updateInfo?.currentVersion ?? '0.2.0')
        }
        previousVersion={updateInfo?.available ? updateInfo.currentVersion : undefined}
        publishedAt={updateInfo?.publishedAt}
        releaseUrl={updateInfo?.releaseUrl}
        rawNotes={updateInfo?.releaseNotes}
        changelog={updateInfo?.available ? updateInfo.changelog : undefined}
        updateInfo={updateInfo?.available ? updateInfo : undefined}
      />

      <OrbitModalDialog
        open={avatarDialogOpen} dismissible={!avatarBusy}
        onOpenChange={setAvatarDialogOpen}
        size="sm"
        title="更换 LecSSO 头像"
        description="上传后的头像会通过 LecSSO Account API 同步至 Orbit、LecPunch 与工作室其他应用。"
      >
        <div className={styles.dialogBody}>
          <div className={styles.avatarPreviewRow}>
            <Avatar
              src={avatarUrlInput.trim() || auth.profile?.avatar}
              alt={displayName} fallback={displayName.slice(0, 1)}
              size="lg"
            />
            <div className={styles.avatarPreviewMeta}>
              <Button
                variant="primary"
                icon={<Upload size={15} />}
                aria-busy={avatarBusy} disabled={avatarBusy}
                onClick={() => void handleUploadLocalAvatar()}
              >
                选择本地图片上传
              </Button>
              <span className={styles.dialogHint}>支持 PNG / JPG / WEBP / GIF，最大 10MB</span>
            </div>
          </div>

          <form className={styles.dialogForm} onSubmit={handleSaveAvatarUrl}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>或填写头像图片链接（HTTPS）</span>
              <Input
                placeholder="https://..."
                value={avatarUrlInput}
                onValueChange={setAvatarUrlInput}
                disabled={avatarBusy}
              />
            </label>
            {avatarError && <Callout tone="danger">{avatarError}</Callout>}
            <div className={styles.dialogFooter}>
              {auth.profile?.avatar ? (
                <Button
                  variant="default"
                  size="sm"
                  type="button"

                  disabled={avatarBusy}
                  onClick={() => void handleClearAvatar()}
                >
                  恢复默认
                </Button>
              ) : (
                <span />
              )}
              <div className={styles.dialogFooterRight}>
                <Button
                  variant="default"
                  size="sm"
                  type="button"
                  disabled={avatarBusy}
                  onClick={() => setAvatarDialogOpen(false)}
                >
                  取消
                </Button>
                <Button variant="primary" size="sm" type="submit" aria-busy={avatarBusy} disabled={avatarBusy}>
                  保存链接
                </Button>
              </div>
            </div>
          </form>
        </div>
      </OrbitModalDialog>

      <OrbitModalDialog
        open={passwordDialogOpen} dismissible={!passwordBusy}
        onOpenChange={setPasswordDialogOpen}
        size="sm"
        title="修改 LecSSO 登录密码"
        description="将先校验当前密码，再按 LecSSO 安全策略更新你的统一身份密码。"
      >
        <form className={styles.dialogForm} onSubmit={handleChangePassword}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>当前密码</span>
            <PasswordInput

placeholder="输入当前登录密码"
              value={currentPassword}
              onValueChange={setCurrentPassword}
              autoComplete="current-password"
              disabled={passwordBusy}
            />
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>新密码</span>
            <PasswordInput

placeholder="至少 8 位，建议包含字母与数字"
              value={newPassword}
              onValueChange={setNewPassword}
              autoComplete="new-password"
              disabled={passwordBusy}
            />
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>确认新密码</span>
            <PasswordInput

placeholder="再次输入新密码"
              value={confirmPassword}
              onValueChange={setConfirmPassword}
              autoComplete="new-password"
              disabled={passwordBusy}
            />
          </label>
          {passwordError && <Callout tone="danger">{passwordError}</Callout>}
          <div className={styles.dialogFooter}>
            <span />
            <div className={styles.dialogFooterRight}>
              <Button
                variant="default"
                size="sm"
                type="button"
                disabled={passwordBusy}
                onClick={() => setPasswordDialogOpen(false)}
              >
                取消
              </Button>
              <Button variant="primary" size="sm" type="submit" aria-busy={passwordBusy} disabled={passwordBusy}>
                确认修改
              </Button>
            </div>
          </div>
        </form>
      </OrbitModalDialog>
    </div>
  );
}
