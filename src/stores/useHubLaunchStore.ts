import { create } from 'zustand';
import type { MiniAppInstallProgress } from '@shared/miniapp';

interface HubLaunchState {
  launchingAppIds: ReadonlySet<string>;
  installProgressByAppId: ReadonlyMap<string, MiniAppInstallProgress>;
  startLaunch: (appId: string) => boolean;
  finishLaunch: (appId: string) => void;
  setInstallProgress: (progress: MiniAppInstallProgress) => void;
}

export const useHubLaunchStore = create<HubLaunchState>((set, get) => ({
  launchingAppIds: new Set(),
  installProgressByAppId: new Map(),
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
    const { appId, stage } = progress;
    const current = get().installProgressByAppId;
    const isTerminal = stage === 'done' || stage === 'error';
    if (isTerminal && !current.has(appId)) return;

    const installProgressByAppId = new Map(current);
    if (isTerminal) {
      installProgressByAppId.delete(appId);
    } else {
      installProgressByAppId.set(appId, progress);
    }
    set({ installProgressByAppId });
  },
}));
