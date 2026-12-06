import { expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import { MyBlogDialog } from '../src/pages/blog-hub/MyBlogDialog';
import { useOrbitStore } from '../src/stores/useOrbitStore';
import * as toasts from '../src/services/orbitToast';
import { BlogHubPage } from '../src/pages/blog-hub';
import { mount, setupDom } from './helpers/queryDom';
import { flush, guest, member, setupOrbit, state } from './helpers/orbitQueries';
import { blogApi } from '../src/services/blogApi';

test('提前切入博客且网络先于组件挂载完成，只消费同一批结果', async () => {
  setupDom(); const f = setupOrbit();
  f.blogs.mockResolvedValue([]);
  spyOn(blogApi, 'getPublicConfig').mockResolvedValue(null as never);
  await state().bootstrap(); state().setActiveTab('blogs'); await flush();
  expect(f.blogs).toHaveBeenCalledTimes(1);
  const page = await mount(<BlogHubPage />);
  try { expect(f.blogs).toHaveBeenCalledTimes(1); }
  finally { await page.unmount(); state().setAuthState(guest); mock.restore(); }
});


for (const [label, mode, method] of [
  ['托管博客', 'HOSTED', 'enableHostedBlog'], ['外部博客', 'EXTERNAL', 'upsertMyBlog'],
] as const) {
  test(`${label}保存中注销，迟到结果不能改写博客、刷新目录或关闭弹窗`, async () => {
    setupDom();
    Object.assign(globalThis, { requestAnimationFrame: window.requestAnimationFrame.bind(window),
      cancelAnimationFrame: window.cancelAnimationFrame.bind(window) });
    setupOrbit();
    const detail = { userId: '甲', blogMode: mode, hostedSlug: 'alice', blogUrl: 'https://example.com',
      blogTitle: '甲的博客', bio: '', tags: [], status: 'ACTIVE' } as never;
    spyOn(blogApi, 'getMyBlog').mockResolvedValue(detail);
    spyOn(blogApi, 'getPublicConfig').mockResolvedValue(null as never);
    const refresh = mock(async () => {});
    useOrbitStore.setState({ auth: member(), ready: true, refreshMemberBlogs: refresh });
    const gate = Promise.withResolvers<never>();
    const save = spyOn(blogApi, method).mockReturnValue(gate.promise);
    const close = mock(() => {});
    const toast = spyOn(toasts, 'notifyToast').mockImplementation(() => {});
    const page = await mount(<MyBlogDialog open onOpenChange={close} />);
    try {
      await act(async () => {
        document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await flush();
      });
      expect(save).toHaveBeenCalledTimes(1);
      await act(async () => { state().setAuthState(guest); await flush(); });
      expect(state().myBlog).toBeNull();
      await act(async () => { gate.resolve(detail); await flush(); });
      expect(state().myBlog).toBeNull();
      expect(refresh).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      expect(toast).not.toHaveBeenCalled();
    } finally { await page.unmount(); mock.restore(); }
  });
}
