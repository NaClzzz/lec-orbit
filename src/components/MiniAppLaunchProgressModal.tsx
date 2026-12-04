import { Button, Tag } from '@lec-space/liquidglass';
import { Archive, Check, CheckCircle2, CircleAlert, Download, Gamepad2, ShieldCheck } from 'lucide-react';
import { engineDisplayLabel, formatBytesCompact } from '@shared/miniapp';
import { OrbitDialog } from '@/components/OrbitDialog';
import { cancelHubLaunch, dismissHubLaunchTask, enterHubLaunchTask } from '@/services/hubLaunchFlow';
import { isActiveLaunch, miniAppLaunchStatusLabels, useHubLaunchStore } from '@/stores/useHubLaunchStore';
import styles from './MiniAppLaunchProgressModal.module.css';

const steps = [
  { status: 'downloading', label: '下载资源', Icon: Download },
  { status: 'verifying', label: '校验文件', Icon: ShieldCheck },
  { status: 'extracting', label: '解压安装', Icon: Archive },
  { status: 'starting', label: '启动游戏', Icon: Gamepad2 },
] as const;

export function MiniAppLaunchProgressBar({ percent, label }: { percent: number | null; label?: string }) {
  return (
    <div className={styles.track} role="progressbar" aria-label={label} aria-valuenow={percent ?? undefined}>
      <div className={styles.fill} style={percent === null ? undefined : { width: `${percent}%` }} />
    </div>
  );
}

export function MiniAppLaunchProgressModal() {
  const activeModalAppId = useHubLaunchStore((state) => state.activeModalAppId);
  const tasksByAppId = useHubLaunchStore((state) => state.tasksByAppId);
  const openTaskModal = useHubLaunchStore((state) => state.openTaskModal);
  const minimizeToBackground = useHubLaunchStore((state) => state.minimizeToBackground);
  const task = activeModalAppId === null ? undefined : tasksByAppId.get(activeModalAppId);
  if (!task || task.status === 'cancelled') return null;

  const visibleTasks = [...tasksByAppId.values()].filter((item) => item.status !== 'cancelled');

  const { appId, status, percent, receivedBytes, totalBytes, speedBytesPerSec, extractedFiles, totalFiles } = task;
  const active = isActiveLaunch(status);
  const ready = status === 'ready';
  const failed = status === 'error';
  const label = miniAppLaunchStatusLabels[status];
  const stepIndex = status === 'preparing' ? 0 : ready ? 3 : steps.findIndex((step) => step.status === status);
  const close = () => {
    if (failed) dismissHubLaunchTask(appId);
    else minimizeToBackground(appId);
  };

  return (
    <OrbitDialog
      open
      onOpenChange={(open) => { if (!open) close(); }}
      title={(
        <span className={styles.header}>
          <span className={styles.appIcon} aria-hidden="true">
            <Gamepad2 size={23} />
            {task.iconUrl && (
              <img key={task.iconUrl} src={task.iconUrl} alt="" onError={(event) => {
                event.currentTarget.hidden = true;
              }} />
            )}
          </span>
          <span className={styles.appName}>{task.appName}</span>
        </span>
      )}
      footer={(
        <div className={styles.actions}>
          <Button variant="glass" onClick={close}>
            {active ? '后台加载' : ready ? '稍后进入' : '关闭'}
          </Button>
          {active ? (
            <Button variant="glass" destructive loading={Boolean(task.cancelling)} onClick={() => void cancelHubLaunch(appId)}>
              中止加载
            </Button>
          ) : (
            <Button variant="filled" onClick={() => void enterHubLaunchTask(appId)}>
              {ready ? '立即进入' : '重试'}
            </Button>
          )}
        </div>
      )}
    >
      <div className={styles.body}>
        {visibleTasks.length > 1 && (
          <div className={styles.taskTabs} role="tablist" aria-label="切换加载任务">
            {visibleTasks.map((item) => {
              const selected = item.appId === appId;
              return (
                <button
                  key={item.appId}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={styles.taskTab}
                  data-active={selected}
                  onClick={() => openTaskModal(item.appId)}
                >
                  <span>{item.appName}</span>
                  <span className={styles.taskTabMeta}>
                    {item.status === 'ready'
                      ? '就绪'
                      : item.status === 'error'
                        ? '失败'
                        : item.percent === null
                          ? miniAppLaunchStatusLabels[item.status]
                          : `${item.percent}%`}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <div className={styles.meta}>
          <Tag tone="neutral">v{task.version.replace(/^v/i, '')}</Tag>
          {task.engine && <Tag tone="neutral">{engineDisplayLabel(task.engine)}</Tag>}
          <div className={styles.status} role="status">
            <Tag tone={failed ? 'danger' : ready ? 'success' : 'info'}>{task.cancelling ? '正在中止' : label}</Tag>
          </div>
        </div>

        <div className={styles.progressCard}>
          <ol className={styles.steps}>
            {steps.map(({ status: stepStatus, label: stepLabel, Icon }, index) => {
              const current = active && index === stepIndex;
              const complete = index < stepIndex;
              return (
                <li key={stepStatus} aria-current={current ? 'step' : undefined} data-complete={complete}>
                  <span className={styles.stepIcon} aria-hidden="true">
                    {complete ? <Check size={15} /> : <Icon size={15} />}
                  </span>
                  {stepLabel}
                </li>
              );
            })}
          </ol>

          {!failed && (
            <>
              <MiniAppLaunchProgressBar percent={percent} label={label} />
              <div className={styles.stats}>
                <span>{percent === null ? label : `${percent}%`}</span>
                {status === 'downloading' && receivedBytes !== undefined && (
                  <span>{formatBytesCompact(receivedBytes)}{totalBytes !== undefined && ` / ${formatBytesCompact(totalBytes)}`}</span>
                )}
                {status === 'downloading' && speedBytesPerSec !== undefined && (
                  <span>{formatBytesCompact(speedBytesPerSec)}/s</span>
                )}
                {status === 'extracting' && extractedFiles !== undefined && totalFiles !== undefined && (
                  <span>{extractedFiles} / {totalFiles} 个文件</span>
                )}
              </div>
            </>
          )}
        </div>

        {failed && (
          <div className={styles.notice} data-tone="error" role="alert">
            <CircleAlert size={16} />
            <span>{task.message || '游戏加载失败，请重试。'}</span>
          </div>
        )}
        {ready && (
          <div className={styles.notice} data-tone="success">
            <CheckCircle2 size={16} />
            <span>资源已准备就绪，也可以稍后从侧栏进入游戏。</span>
          </div>
        )}
      </div>
    </OrbitDialog>
  );
}
