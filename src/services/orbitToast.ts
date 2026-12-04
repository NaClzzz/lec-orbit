import { toast, type ToastType } from '@lec-space/ui/toast';

/** 新代码可直接使用命令式通知，包括 loading / update / dismiss。 */
export { toast };
export const notifyLoading = toast.loading;

/** 兼容现有页面的语气、持续时间及操作按钮。duration 为 0 时保持显示。 */
export interface OrbitToastOptions {
  title: string;
  description?: string;
  tone?: 'info' | 'success' | 'warning' | 'danger' | 'error';
  duration?: number;
  /** 可撤销操作携带不同快照，不能按相同文案吞掉新回调。 */
  deduplicate?: boolean;
  action?: { label: string; onClick: () => void };
  onDismiss?: () => void;
}

const recentFingerprints = new Map<string, number>();
const duplicateWindowMs = 3000;

/** 仅记录最近三秒内已展示的内容，防止高频推送刷屏和长时间运行后缓存累积。 */
export function notifyToast({ tone = 'info', title, description, duration = 4500, deduplicate = true, action, onDismiss }: OrbitToastOptions): void {
  const type: ToastType = tone === 'danger' ? 'error' : tone;
  const key = JSON.stringify([type, title, description ?? '']);
  const now = Date.now();
  for (const [fingerprint, shownAt] of recentFingerprints) {
    if (now - shownAt < duplicateWindowMs) break;
    recentFingerprints.delete(fingerprint);
  }
  if (deduplicate && recentFingerprints.has(key)) return;
  if (deduplicate) recentFingerprints.set(key, now);
  toast({
    type, title, description, onDismiss,
    duration: duration === 0 ? Infinity : duration,
    action: action && { label: action.label, onAction: action.onClick },
  });
}
