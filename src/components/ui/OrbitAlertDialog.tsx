import type { ReactNode } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Alert, AlertAction, AlertActions, AlertBackdrop, AlertContent, AlertDescription, AlertTitle } from '@lec-space/ui/alert';

/** 不可逆操作必须提供具体后果和动作名称，例如“永久删除课程”。 */
export interface OrbitAlertDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  /** 明确取消后的去向，默认显示“取消”。 */
  cancelLabel?: string;
  /** 草稿冲突允许用户选择保留另一个版本。 */
  alternative?: ReactNode;
  /** 表单不满足提交条件时仍可选择取消。 */
  confirmDisabled?: boolean;
  /** 恢复上架等非破坏性操作使用主按钮。 */
  confirmVariant?: 'primary' | 'destructive';
  /** 保留确认窗时就地展示提交失败原因。 */
  error?: string | null;
  /** 由业务处理提交结果并主动关闭；等待期间禁止关闭。 */
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
}

/** 将取消放在首位。提供 busy 时由业务回调决定关闭时机，否则由 Alert 等待异步操作。 */
export function OrbitAlertDialog({ open, onOpenChange, title, description, confirmLabel, alternative, cancelLabel = '取消', confirmDisabled, confirmVariant = 'destructive', error, busy, onConfirm }: OrbitAlertDialogProps) {
  return (
    <Alert open={open} dismissible={!busy} onOpenChange={onOpenChange}>
      <AlertBackdrop />
      <AlertContent>
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>{description}</AlertDescription>
        {error && <p role="alert">{error}</p>}
        <AlertActions>
          <AlertAction disabled={busy}>{cancelLabel}</AlertAction>
          {alternative}
          {busy === undefined ? <AlertAction variant={confirmVariant} disabled={confirmDisabled} action={onConfirm}>{confirmLabel}</AlertAction>
            : <Button variant={confirmVariant} disabled={busy || confirmDisabled} aria-busy={busy} onClick={onConfirm}>{confirmLabel}</Button>}
        </AlertActions>
      </AlertContent>
    </Alert>
  );
}
