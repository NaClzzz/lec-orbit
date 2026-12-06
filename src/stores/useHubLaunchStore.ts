import { MiniAppInstallStage } from '../shared/business-enums';
import { AppLaunchState } from '../shared/business-enums';
import { create } from 'zustand';
import {
  MINIAPP_INSTALL_CANCELLED_MESSAGE,
  type MiniAppDisplayMode,
  type MiniAppEngine,
  type MiniAppInstallProgress,
  type MiniAppLaunchInput,
  type MiniAppType,
} from '@shared/miniapp';

export type MiniAppLaunchStatus =
  `${AppLaunchState}`;

export interface MiniAppLaunchTask extends Omit<MiniAppInstallProgress, 'stage'> {
  appName: string;
  iconUrl?: string;
  engine?: MiniAppEngine;
  type?: MiniAppType;
  mode?: MiniAppDisplayMode;
  launchInput: MiniAppLaunchInput;
  status: MiniAppLaunchStatus;
  backgrounded: boolean;
  cancelling?: boolean;
  startedAt: number;
}

export type MiniAppLaunchMeta = Pick<MiniAppLaunchTask,
  'appId' | 'appName' | 'version' | 'iconUrl' | 'engine' | 'type' | 'mode' | 'launchInput'>;

export const miniAppLaunchStatusLabels: Record<MiniAppLaunchStatus, string> = {
  preparing: '准备加载',
  downloading: '下载中',
  verifying: '校验中',
  extracting: '解压安装中',
  starting: '启动中',
  ready: '可以进入',
  cancelled: '已中止',
  error: '加载失败',
};

export function isPreparingLaunch(status: MiniAppLaunchStatus): boolean {
  return status === AppLaunchState.Preparing || status === 'downloading' || status === 'verifying' ||
    status === 'extracting';
}

export function isActiveLaunch(status: MiniAppLaunchStatus): boolean {
  return isPreparingLaunch(status) || status === AppLaunchState.Starting;
}

interface HubLaunchState {
  launchingAppIds: ReadonlySet<string>;
  installProgressByAppId: ReadonlyMap<string, MiniAppInstallProgress>;
  tasksByAppId: ReadonlyMap<string, MiniAppLaunchTask>;
  activeModalAppId: string | null;
  startLaunch: (appId: string) => boolean;
  finishLaunch: (appId: string) => void;
  setInstallProgress: (progress: MiniAppInstallProgress) => void;
  registerTask: (meta: MiniAppLaunchMeta, status: MiniAppLaunchStatus) => void;
  updateTask: (appId: string, patch: Partial<MiniAppLaunchTask>) => void;
  completePreparation: (appId: string) => 'ready' | 'starting' | null;
  cancelTask: (appId: string) => void;
  openTaskModal: (appId: string) => void;
  minimizeToBackground: (appId: string) => void;
  dismissTask: (appId: string) => void;
}

function showTaskModal(
  tasksByAppId: Map<string, MiniAppLaunchTask>,
  currentAppId: string | null,
  task: MiniAppLaunchTask,
) {
  if (currentAppId && currentAppId !== task.appId) {
    const previous = tasksByAppId.get(currentAppId);
    if (previous && isActiveLaunch(previous.status)) {
      tasksByAppId.set(currentAppId, { ...previous, backgrounded: true });
    }
  }
  tasksByAppId.set(task.appId, isActiveLaunch(task.status) ? { ...task, backgrounded: false } : task);
  return { tasksByAppId, activeModalAppId: task.appId };
}

export const useHubLaunchStore = create<HubLaunchState>((set, get) => {
  const updateTask = (appId: string, patch: Partial<MiniAppLaunchTask>) => {
    const { tasksByAppId } = get();
    const task = tasksByAppId.get(appId);
    if (task) set({ tasksByAppId: new Map(tasksByAppId).set(appId, { ...task, ...patch }) });
  };

  return {
    launchingAppIds: new Set(),
    installProgressByAppId: new Map(),
    tasksByAppId: new Map(),
    activeModalAppId: null,
    startLaunch: (appId) => {
      const { launchingAppIds } = get();
      if (launchingAppIds.has(appId)) return false;
      set({ launchingAppIds: new Set(launchingAppIds).add(appId) });
      return true;
    },
    finishLaunch: (appId) => {
      const launchingAppIds = new Set(get().launchingAppIds);
      launchingAppIds.delete(appId);
      set({ launchingAppIds });
    },
    setInstallProgress: (progress) => {
      const { appId, version, stage } = progress;
      const { installProgressByAppId: current, tasksByAppId } = get();
      const isTerminal = stage === MiniAppInstallStage.Done || stage === 'cancelled' || stage === 'error';
      const installProgressByAppId = new Map(current);
      if (isTerminal) {
        if (current.get(appId)?.version === version) installProgressByAppId.delete(appId);
      } else {
        installProgressByAppId.set(appId, progress);
      }
      const task = tasksByAppId.get(appId);
      if (task?.version === version && isPreparingLaunch(task.status)) {
        const { percent, receivedBytes, totalBytes, speedBytesPerSec, extractedFiles, totalFiles, message } = progress;
        set({
          installProgressByAppId,
          tasksByAppId: new Map(tasksByAppId).set(appId, {
            ...task, status: isTerminal ? task.status : stage,
            percent, receivedBytes, totalBytes, speedBytesPerSec, extractedFiles, totalFiles, message,
          }),
        });
      } else if (!isTerminal || current.get(appId)?.version === version) {
        set({ installProgressByAppId });
      }
    },
    registerTask: (meta, status) => set((state) => showTaskModal(
      new Map(state.tasksByAppId),
      state.activeModalAppId,
      {
        ...meta, status, backgrounded: false, percent: null, startedAt: Date.now(),
      },
    )),
    updateTask,
    completePreparation: (appId) => {
      const task = get().tasksByAppId.get(appId);
      if (!task) return null;
      if (task.backgrounded) {
        updateTask(appId, { status: AppLaunchState.Ready, percent: 100, cancelling: false });
        return 'ready';
      }
      updateTask(appId, { status: AppLaunchState.Starting, percent: null, message: undefined });
      return 'starting';
    },
    cancelTask: (appId) => set((state) => {
      const tasksByAppId = new Map(state.tasksByAppId);
      const task = tasksByAppId.get(appId);
      if (task) {
        tasksByAppId.set(appId, {
          ...task, status: AppLaunchState.Cancelled, percent: null, cancelling: false,
          message: MINIAPP_INSTALL_CANCELLED_MESSAGE,
        });
      }
      const installProgressByAppId = new Map(state.installProgressByAppId);
      installProgressByAppId.delete(appId);
      return {
        tasksByAppId,
        installProgressByAppId,
        activeModalAppId: state.activeModalAppId === appId ? null : state.activeModalAppId,
      };
    }),
    openTaskModal: (appId) => set((state) => {
      const task = state.tasksByAppId.get(appId);
      if (!task) return state;
      return showTaskModal(new Map(state.tasksByAppId), state.activeModalAppId, task);
    }),
    minimizeToBackground: (appId) => set((state) => {
      const task = state.tasksByAppId.get(appId);
      if (!task) return state;
      return {
        tasksByAppId: new Map(state.tasksByAppId).set(appId, { ...task, backgrounded: true }),
        activeModalAppId: state.activeModalAppId === appId ? null : state.activeModalAppId,
      };
    }),
    dismissTask: (appId) => set((state) => {
      const tasksByAppId = new Map(state.tasksByAppId);
      tasksByAppId.delete(appId);
      return {
        tasksByAppId,
        activeModalAppId: state.activeModalAppId === appId ? null : state.activeModalAppId,
      };
    }),
  };
});
