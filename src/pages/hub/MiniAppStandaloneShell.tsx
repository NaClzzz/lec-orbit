import { WorkspaceDisplayMode } from '../../shared/business-enums';
/**
 * 独立窗口模式下的 38px 液态玻璃顶栏壳（hash 路由 #miniapp-window/<appId>）：
 * - 下方区域由 Electron 主进程直接挂载同一 WebContentsView
 * - 支持一键无损「贴回软件右侧栏」「主区展开」「刷新」「DevTools」「全屏」
 */
import { IconButton, Button } from '@lec-space/ui/plain-button';
import { Tag } from '@lec-space/ui/tag';
import { useEffect, useState, type JSX } from 'react';
import {
  Bug,
  Maximize,
  PanelRight,
  RefreshCw,
  ShieldCheck,
  Square,
} from 'lucide-react';
import { engineDisplayLabel, type RunningMiniAppState } from '@shared/miniapp';
import { getOrbitClient } from '@/services/orbitClient';
import styles from './MiniAppStandaloneShell.module.css';

interface Props {
  appId: string;
}

export function MiniAppStandaloneShell({ appId }: Props): JSX.Element {
  const [appState, setAppState] = useState<RunningMiniAppState | null>(null);
  const isMac = getOrbitClient().platform === 'darwin';

  useEffect(() => {
    const orbit = getOrbitClient();
    const syncFromSnapshot = (apps: RunningMiniAppState[]) => {
      setAppState(apps.find((a) => a.appId === appId) ?? null);
    };
    void orbit.hub.getRuntimeSnapshot().then((snap) => syncFromSnapshot(snap.apps));
    return orbit.hub.onRuntimeChanged((snap) => syncFromSnapshot(snap.apps));
  }, [appId]);

  const canSidepanel = appState?.supportedModes.includes(WorkspaceDisplayMode.Sidepanel) ?? true;
  const canWorkspace = appState?.supportedModes.includes(WorkspaceDisplayMode.Workspace) ?? true;

  return (
    <div className={styles.root}>
      <header className={`${styles.header} ${isMac ? styles.headerMac : styles.headerWin}`}>
        <div className={`${styles.left} orbit-drag`}>
          <span className={styles.title}>{appState?.name ?? appId}</span>
          {appState && (
            <>
              <Tag size="sm">{engineDisplayLabel(appState.engine)}</Tag>
              <span className={styles.version}>v{appState.version}</span>
              {appState.crossOriginIsolated && (
                <span
                  className={styles.isoBadge}
                  title="COOP/COEP 跨源隔离已开启（SharedArrayBuffer 可用）"
                >
                  <ShieldCheck size={11} />
                  SAB
                </span>
              )}
            </>
          )}
        </div>

        <div className={`${styles.dragSpacer} orbit-drag`} />

        <div className={`${styles.actions} orbit-no-drag`}>
          {canSidepanel && (
            <Button size="sm"
              type="button"
              className={`${styles.pillBtn} orbit-no-drag`}
              aria-label="贴回 Orbit 主窗右侧伴随栏（不刷新、保留进度）" title="贴回 Orbit 主窗右侧伴随栏（不刷新、保留进度）"
              onClick={() => void getOrbitClient().hub.switchMode(appId, WorkspaceDisplayMode.Sidepanel)}
            >
              <PanelRight size={13} />
              <span>贴回右侧</span>
            </Button>
          )}
          {canWorkspace && (
            <IconButton size="xs"
              type="button"
              className={`${styles.iconBtn} orbit-no-drag`}
              aria-label="切换至主窗全幅内嵌（不刷新）" title="切换至主窗全幅内嵌（不刷新）"
              onClick={() => void getOrbitClient().hub.switchMode(appId, WorkspaceDisplayMode.Workspace)}
            >
              <Square size={13} />
            </IconButton>
          )}
          <IconButton size="xs"
            type="button"
            className={`${styles.iconBtn} orbit-no-drag`}
            aria-label="刷新" title="刷新"
            onClick={() => void getOrbitClient().hub.reload(appId)}
          >
            <RefreshCw size={13} />
          </IconButton>
          <IconButton size="xs"
            type="button"
            className={`${styles.iconBtn} orbit-no-drag`}
            aria-label="打开 DevTools" title="打开 DevTools"
            onClick={() => void getOrbitClient().hub.openDevTools(appId)}
          >
            <Bug size={13} />
          </IconButton>
          <IconButton size="xs"
            type="button"
            className={`${styles.iconBtn} orbit-no-drag`}
            aria-label="切换全屏" title="切换全屏"
            onClick={() => void getOrbitClient().hub.toggleFullscreen(appId)}
          >
            <Maximize size={13} />
          </IconButton>
        </div>
      </header>
    </div>
  );
}
