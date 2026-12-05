import { useLayoutEffect, useState } from 'react';
import { Popover, type PopoverProps } from '@lec-space/ui/plain-popover';
import { GlassPopover, type GlassPopoverProps } from '@lec-space/ui/popover';
import { DropdownMenu, type DropdownMenuProps } from '@lec-space/ui/plain-dropdown-menu';
import { GlassDropdownMenu, type GlassDropdownMenuProps } from '@lec-space/ui/dropdown-menu';
import { ContextMenu, type ContextMenuProps } from '@lec-space/ui/context-menu';
import { useOrbitOverlay } from './useOrbitOverlay';

interface NativeViewProps {
  /** 仅在主窗浮层可能盖住原生 WebContentsView 时开启。 */
  avoidNativeView?: boolean;
}

/** SDK 退场动画结束后再恢复原生阅读区。受控开关听从调用方，非受控开关尊重取消事件。 */
function useNativeViewProps<D extends { readonly canceled: boolean }>({
  open, defaultOpen = false, onOpenChange, onOpenChangeComplete, avoidNativeView = false,
}: NativeViewProps & {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean, details: D) => void;
  onOpenChangeComplete?: (open: boolean) => void;
}) {
  const [present, setPresent] = useState(open ?? defaultOpen);
  useLayoutEffect(() => {
    if (open) setPresent(true);
  }, [open]);
  useOrbitOverlay(avoidNativeView && (Boolean(open) || present));
  return {
    onOpenChange(next: boolean, details: D) {
      onOpenChange?.(next, details);
      if (next && open === undefined && !details.canceled) setPresent(true);
    },
    onOpenChangeComplete(next: boolean) {
      if (!next) setPresent(false);
      onOpenChangeComplete?.(next);
    },
  };
}

/** 内容区轻气泡，触发器和内容沿用库的组合方式。 */
export function OrbitPopover({ avoidNativeView, ...props }: PopoverProps & NativeViewProps) {
  const events = useNativeViewProps({ ...props, avoidNativeView });
  return <Popover {...props} {...events} />;
}

/** 液态玻璃气泡面板，在退场动画结束后释放原生视图遮挡。 */
export function OrbitGlassPopover({ avoidNativeView, ...props }: GlassPopoverProps & NativeViewProps) {
  const events = useNativeViewProps({ ...props, avoidNativeView });
  return <GlassPopover {...props} {...events} />;
}

/** 按钮下拉菜单。 */
export function OrbitDropdownMenu({ avoidNativeView, ...props }: DropdownMenuProps & NativeViewProps) {
  const events = useNativeViewProps({ ...props, avoidNativeView });
  return <DropdownMenu {...props} {...events} />;
}

/** 账号菜单在退场动画结束后释放原生视图遮挡。 */
export function OrbitGlassDropdownMenu({ avoidNativeView, ...props }: GlassDropdownMenuProps & NativeViewProps) {
  const events = useNativeViewProps({ ...props, avoidNativeView });
  return <GlassDropdownMenu {...props} {...events} />;
}

/** 桌面右键及键盘上下文菜单。 */
export function OrbitContextMenu({ avoidNativeView, ...props }: ContextMenuProps & NativeViewProps) {
  const events = useNativeViewProps({ ...props, avoidNativeView });
  return <ContextMenu {...props} {...events} />;
}
