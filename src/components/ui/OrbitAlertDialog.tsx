import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { GlassSlideToConfirm } from '@lec-space/ui/slide-to-confirm';
import styles from './OrbitAlertDialog.module.css';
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
  /** 高危操作必须滑到末端或使用键盘完成确认。 */
  requireSlideToConfirm?: boolean;
  pendingLabel?: string;
  successLabel?: string;
  errorLabel?: string;
  onConfirm: () => void | Promise<void>;
}

/** 将取消放在首位。提供 busy 时由业务回调决定关闭时机，否则由 Alert 等待异步操作。 */
export function OrbitAlertDialog({ open, onOpenChange, title, description, confirmLabel, alternative, cancelLabel = '取消', confirmDisabled, confirmVariant = 'destructive', error, busy,
  requireSlideToConfirm = false, pendingLabel = '执行中…', successLabel = '已完成',
  errorLabel = '未完成，滑动重试', onConfirm }: OrbitAlertDialogProps) {
  const [slideState, setSlideState] = useState<'idle' | 'pending' | 'success'>('idle');
  const [slideError, setSlideError] = useState('');
  const locked = busy || slideState !== 'idle';

  useEffect(() => {
    if (!open) {
      setSlideState('idle');
      setSlideError('');
    }
  }, [open]);

  const closeAfterSuccess = useEffectEvent(() => onOpenChange(false));
  useEffect(() => {
    if (!open || slideState !== 'success') return;
    const timer = window.setTimeout(closeAfterSuccess, 600);
    return () => window.clearTimeout(timer);
  }, [open, slideState]);

  const submitSlide = async () => {
    setSlideError('');
    setSlideState('pending');
    try {
      await onConfirm();
      setSlideState('success');
    } catch (cause) {
      setSlideState('idle');
      setSlideError(cause instanceof Error ? cause.message : errorLabel);
      throw cause;
    }
  };

  const resolveOrbitAlertDialog = () => {
    if (requireSlideToConfirm) {
      return <GlassSlideToConfirm className={styles.slide} fillClassName={styles.dangerFill}
        disabled={confirmDisabled || (busy && slideState === 'idle')} pendingLabel={pendingLabel} successLabel={successLabel}
        errorLabel={errorLabel} onConfirm={submitSlide}>{`滑动以${confirmLabel}`}</GlassSlideToConfirm>;
    }
    if (busy === undefined) {
      return <AlertAction variant={confirmVariant} disabled={confirmDisabled} action={onConfirm}>{confirmLabel}</AlertAction>;
    }
    return <Button variant={confirmVariant} disabled={busy || confirmDisabled} aria-busy={busy} onClick={onConfirm}>{confirmLabel}</Button>;
  };
  return (
    <Alert open={open} dismissible={!locked} onOpenChange={onOpenChange}>
      <AlertBackdrop />
      <AlertContent>
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>{description}</AlertDescription>
        {(error || slideError) && <p role="alert">{error || slideError}</p>}
        <AlertActions>
          <AlertAction disabled={locked}>{cancelLabel}</AlertAction>
          {alternative}
          {resolveOrbitAlertDialog()}
        </AlertActions>
      </AlertContent>
    </Alert>
  );
}
