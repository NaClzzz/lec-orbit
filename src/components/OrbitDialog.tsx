import { useLayoutEffect, type ComponentProps } from 'react';
import { Dialog } from '@lec-space/liquidglass';
import { useOrbitStore } from '@/stores/useOrbitStore';

/**
 * 弹窗打开期间通知主进程隐藏右侧工坊伴随栏（原生 WebContentsView），
 * 关闭或组件卸载时成对递减覆盖层计数，防止原生视图遮挡网页弹窗并拦截点击。
 */
export function useOrbitOverlay(open = true): void {
  const pushOverlay = useOrbitStore((state) => state.pushOverlay);
  const popOverlay = useOrbitStore((state) => state.popOverlay);
  useLayoutEffect(() => {
    if (!open) return;
    pushOverlay();
    return () => popOverlay();
  }, [open, pushOverlay, popOverlay]);
}

export function OrbitDialog(props: ComponentProps<typeof Dialog> & { open: boolean }) {
  useOrbitOverlay(props.open);
  return <Dialog {...props} />;
}
