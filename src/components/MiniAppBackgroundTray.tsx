import type { JSX } from 'react';
import { Button, Tag } from '@lec-space/liquidglass';
import { Download, Gamepad2, X } from 'lucide-react';
import { MiniAppLaunchProgressBar } from '@/components/MiniAppLaunchProgressModal';
import { cancelHubLaunch, dismissHubLaunchTask, enterHubLaunchTask } from '@/services/hubLaunchFlow';
import { miniAppLaunchStatusLabels, useHubLaunchStore } from '@/stores/useHubLaunchStore';
import styles from './MiniAppBackgroundTray.module.css';

export function MiniAppBackgroundTray({ sidebarCollapsed }: { sidebarCollapsed: boolean }): JSX.Element | null {
  const tasksByAppId = useHubLaunchStore((s) => s.tasksByAppId);
  const openTaskModal = useHubLaunchStore((s) => s.openTaskModal);
  const tasks = [...tasksByAppId.values()].filter((task) => task.status !== 'cancelled');
  const task = tasks.find((item) => item.backgrounded) ?? tasks[0];
  if (!task) return null;

  const { appId, appName, status, percent } = task;
  const ready = status === 'ready';
  const failed = status === 'error';
  const stage = task.cancelling ? '正在中止' : miniAppLaunchStatusLabels[status];
  const summary = `${appName} · ${stage}${percent === null || ready ? '' : ` ${percent}%`}`;
  const label = tasks.length > 1 ? `${summary} · ${tasks.length} 项加载任务` : summary;
  const open = () => openTaskModal(appId);
  if (sidebarCollapsed) {
    return (
      <Button
        variant="glass"
        size="small"
        className={`${styles.rail} orbit-no-drag`}
        aria-label={label}
        title={label}
        icon={ready ? <Gamepad2 size={16} /> : <Download size={16} />}
        onClick={open}
      >
        <span className={styles.dot} data-status={status} aria-hidden="true" />
      </Button>
    );
  }

  return (
    <div className={`${styles.card} orbit-no-drag`}>
      <button type="button" className={styles.summary} aria-label={label} title={label} onClick={open}>
        <span className={styles.heading}>
          <span className={styles.name}>{appName}</span>
          {tasks.length > 1 && <Tag className={styles.count}>{tasks.length}</Tag>}
        </span>
        <span className={styles.stage}>
          {stage}{percent === null || ready ? '' : ` · ${percent}%`}
        </span>
      </button>
      {ready ? (
        <Button variant="filled" size="small" onClick={() => void enterHubLaunchTask(appId)}>立即进入</Button>
      ) : failed ? (
        <Button
          variant="glass"
          size="small"
          icon={<X size={14} />}
          aria-label={`关闭《${appName}》失败提示`}
          title="关闭"
          onClick={() => dismissHubLaunchTask(appId)}
        />
      ) : (
        <Button
          variant="glass"
          size="small"
          destructive
          icon={<X size={14} />}
          aria-label={`中止加载《${appName}》`}
          title="中止加载"
          loading={task.cancelling}
          onClick={() => void cancelHubLaunch(appId)}
        />
      )}
      {!failed && (
        <div className={styles.progress}>
          <MiniAppLaunchProgressBar percent={percent} />
        </div>
      )}
    </div>
  );
}
