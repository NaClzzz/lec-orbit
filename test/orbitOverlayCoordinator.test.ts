import { expect, mock, test } from 'bun:test';
import { useOrbitStore } from '../src/stores/useOrbitStore';

/** 主窗的四种遮挡来源共用一次 IPC 状态切换，首次同步还需纠正重载前的原生状态。 */
test('登录、命令面板、手工浮层和新库模态按合成状态同步', async () => {
  const previousWindow = globalThis.window;
  const initialState = useOrbitStore.getState();
  const setOverlayVisible = mock(async (_visible: boolean) => {});
  Object.defineProperty(globalThis, 'window', {
    configurable: true, writable: true,
    value: { orbit: { doc: { setOverlayVisible, listRecents: async () => [] } } },
  });
  try {
    useOrbitStore.setState({ ready: true });
    const s = useOrbitStore.getState();
    s.setLoginModalOpen(false);
    s.setLoginModalOpen(false);
    expect(setOverlayVisible.mock.calls).toEqual([[false]]);
    s.setLoginModalOpen(true);
    s.setCommandPaletteOpen(true);
    s.pushOverlay();
    s.pushOverlay();
    s.setUiProviderOverlayCount(2);
    s.setUiProviderOverlayCount(2);
    s.setLoginModalOpen(false);
    s.popOverlay();
    s.setCommandPaletteOpen(false);
    s.setUiProviderOverlayCount(1);
    s.popOverlay();
    expect(setOverlayVisible.mock.calls).toEqual([[false], [true]]);
    s.setUiProviderOverlayCount(0);
    s.popOverlay();
    s.setUiProviderOverlayCount(0);
    expect(setOverlayVisible.mock.calls).toEqual([[false], [true], [false]]);

    // 每种来源也可独立占用和释放原生视图。
    for (const toggle of [
      s.setCommandPaletteOpen,
      (open: boolean) => s.setUiProviderOverlayCount(open ? 1 : 0),
      (open: boolean) => open ? s.pushOverlay() : s.popOverlay(),
      s.setLoginModalOpen,
    ]) {
      setOverlayVisible.mockClear();
      toggle(true);
      toggle(false);
      expect(setOverlayVisible.mock.calls).toEqual([[true], [false]]);
    }
    // 等待命令面板的最近文档刷新后再还原 Store。
    await Promise.resolve();
  } finally {
    useOrbitStore.setState(initialState, true);
    if (previousWindow === undefined) Reflect.deleteProperty(globalThis, 'window');
    else globalThis.window = previousWindow;
  }
});
