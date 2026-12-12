import type { ReactNode } from 'react';
import {
  Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle, type DialogSize,
} from '@lec-space/ui/dialog';

/** 标准模态对话框。footer 由页面提供操作按钮，标题始终可被读屏识别。 */
export interface OrbitModalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  size?: DialogSize;
  /** 业务内容需要宽屏布局时将样式应用到公开面板。 */
  className?: string;
  /** 提交期间阻止关闭按钮、遮罩和 Esc 中断操作。 */
  dismissible?: boolean;
  footer?: ReactNode;
  /** 仅需描述与确认操作的弹窗可以省略正文。 */
  children?: ReactNode;
}

/** 原生视图避让由 Dialog 向 UIProvider 登记，退场结束后自动释放。 */
export function OrbitModalDialog({ open, onOpenChange, title, description, size, className, dismissible = true, footer, children }: OrbitModalDialogProps) {
  return (
    <Dialog open={open} dismissible={dismissible} onOpenChange={onOpenChange}>
      <DialogBackdrop />
      <DialogContent size={size} className={className}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogClose disabled={!dismissible} variant="icon" aria-label="关闭" />
        </DialogHeader>
        {description && <DialogDescription>{description}</DialogDescription>}
        {children}
        {footer && <DialogFooter>{footer}</DialogFooter>}
      </DialogContent>
    </Dialog>
  );
}
