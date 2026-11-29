import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { INITIAL_SWPU_IMPORT_STATE } from '../src/shared/schedule';
import { useScheduleStore } from '../src/stores/useScheduleStore';
import { useCalendarStore } from '../src/stores/useCalendarStore';

const rootDir = resolve(import.meta.dir, '..');
const originalWindow = (globalThis as { window?: unknown }).window;

afterEach(() => {
  useScheduleStore.getState().reset();
  useCalendarStore.getState().reset();
  if (originalWindow === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    (globalThis as { window?: unknown }).window = originalWindow;
  }
});

describe('PR #27 评审修复回归测试', () => {
  it('useScheduleStore 加载失败时记录 loadError 且不置 loaded=true，重试成功后清空 loadError', async () => {
    let shouldFail = true;
    (globalThis as { window?: unknown }).window = {
      orbit: {
        auth: {
          getState: async () => ({ authenticated: true, profile: { subject: 'sub-1' } }),
        },
        schedule: {
          listSchedules: async () => {
            if (shouldFail) throw new Error('SQLite 课表库暂时不可用');
            return [];
          },
          listTimetables: async () => [],
          getDetail: async () => null,
          getImportState: async () => INITIAL_SWPU_IMPORT_STATE,
        },
      },
    };

    await useScheduleStore.getState().loadAll();
    const failedState = useScheduleStore.getState();
    expect(failedState.loading).toBe(false);
    expect(failedState.loaded).toBe(false);
    expect(failedState.loadError).toBe('SQLite 课表库暂时不可用');

    shouldFail = false;
    await useScheduleStore.getState().loadAll();
    const okState = useScheduleStore.getState();
    expect(okState.loading).toBe(false);
    expect(okState.loaded).toBe(true);
    expect(okState.loadError).toBeNull();
  });

  it('useCalendarStore 加载失败时记录 loadError 且不置 loaded=true，重试成功后清空 loadError', async () => {
    let shouldFail = true;
    (globalThis as { window?: unknown }).window = {
      orbit: {
        auth: {
          getState: async () => ({ authenticated: false, profile: null }),
          getApiToken: async () => null,
        },
        storage: {
          getCache: async () => null,
        },
        calendar: {
          getSnapshot: async () => {
            if (shouldFail) throw new Error('SQLite 日程库读取异常');
            return {
              categories: [],
              events: [],
              tasks: [],
              subscriptions: [],
              subscriptionItems: [],
            };
          },
        },
      },
    };

    await useCalendarStore.getState().loadSnapshot({ syncStudio: false, subject: null });
    const failedState = useCalendarStore.getState();
    expect(failedState.loading).toBe(false);
    expect(failedState.loaded).toBe(false);
    expect(failedState.loadError).toBe('SQLite 日程库读取异常');

    shouldFail = false;
    await useCalendarStore.getState().loadSnapshot({ syncStudio: false, subject: null });
    const okState = useCalendarStore.getState();
    expect(okState.loading).toBe(false);
    expect(okState.loaded).toBe(true);
    expect(okState.loadError).toBeNull();
  });

  it('钱包弹窗、反馈弹窗与队长管理中心新增弹窗均接入伴随栏覆盖层避让', () => {
    const dialogFiles = [
      'src/components/EconomyWalletDialog.tsx',
      'src/components/SubmitReportDialog.tsx',
      'src/pages/captain-admin/adminPanelShared.tsx',
      'src/pages/captain-admin/TeamEventsAdminPanel.tsx',
      'src/pages/captain-admin/WeeklyReportsAdminPanel.tsx',
      'src/pages/captain-admin/LedgerAdminPanel.tsx',
      'src/pages/captain-admin/EconomyAdminPanel.tsx',
    ];
    for (const rel of dialogFiles) {
      const source = readFileSync(resolve(rootDir, rel), 'utf8');
      expect(source).toContain('useOrbitOverlay');
    }
  });
});
