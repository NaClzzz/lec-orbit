import { useState } from 'react';
import { OrbitAlertDialog } from '@/components/ui/OrbitAlertDialog';

/** 固定用户点选时的目标和操作，防止切换日期或列表刷新后删除另一项。 */
interface Confirmation {
  label: string;
  description: string;
  action: () => void | Promise<void>;
}

/** 由发起页面持有确认窗，轻弹层关闭后仍可完成确认或取消。 */
export function useScheduleConfirmation() {
  const [pending, setPending] = useState<Confirmation | null>(null);
  const [error, setError] = useState<string | null>(null);
  function confirm(label: string, description: string, action: Confirmation['action']) {
    setError(null);
    setPending({ label, description, action });
  }
  const dialog = pending && <OrbitAlertDialog open title={pending.label} description={pending.description}
    confirmLabel={pending.label} error={error} onOpenChange={open => { if (!open) setPending(null); }}
    onConfirm={async () => {
      try { await pending.action(); }
      catch (cause) {
        setError(cause instanceof Error ? cause.message : '操作失败，请重试');
        throw cause;
      }
    }} />;
  return { confirm, dialog };
}
