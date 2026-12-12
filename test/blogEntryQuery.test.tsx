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

function setInputText(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function mountBlogDialog(initialTags: string[]) {
  setupDom();
  Object.assign(globalThis, {
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  });
  setupOrbit();
  const detail = {
    userId: '甲',
    blogMode: 'HOSTED',
    hostedSlug: 'alice',
    blogUrl: 'https://blog.lecspace.top/u/alice',
    blogTitle: '甲的博客',
    bio: '记录工程实践',
    tags: initialTags,
    status: 'ACTIVE',
  } as never;
  spyOn(blogApi, 'getMyBlog').mockResolvedValue(detail);
  spyOn(blogApi, 'getPublicConfig').mockResolvedValue(null as never);
  const refresh = mock(async () => {});
  useOrbitStore.setState({ auth: member(), ready: true, refreshMemberBlogs: refresh });
  const save = spyOn(blogApi, 'enableHostedBlog').mockImplementation(async (payload) => ({
    ...(detail as object),
    tags: payload.tags,
  } as never));
  const close = mock(() => {});
  spyOn(toasts, 'notifyToast').mockImplementation(() => {});
  const page = await mount(<MyBlogDialog open onOpenChange={close} />);
  const tagInput = document.querySelector<HTMLInputElement>('input[aria-label="技术标签"]')!;
  const form = document.querySelector('form')!;
  return { page, tagInput, form, save, close };
}

test('技术标签输入草稿后直接提交保存，自动合并草稿且不重复', async () => {
  const { page, tagInput, form, save } = await mountBlogDialog(['TypeScript']);
  try {
    await act(async () => {
      tagInput.focus();
      setInputText(tagInput, 'React');
      await flush();
    });
    await act(async () => {
      tagInput.blur();
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0].tags).toEqual(['TypeScript', 'React']);
  } finally {
    await page.unmount();
    state().setAuthState(guest);
    mock.restore();
  }
});

test('技术标签按回车添加后保存，提交完整去重标签列表', async () => {
  const { page, tagInput, form, save } = await mountBlogDialog(['Rust']);
  try {
    await act(async () => {
      setInputText(tagInput, 'Electron');
      await flush();
    });
    await act(async () => {
      tagInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await flush();
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0].tags).toEqual(['Rust', 'Electron']);
  } finally {
    await page.unmount();
    state().setAuthState(guest);
    mock.restore();
  }
});

test('技术标签已有 8 个且保留额外草稿时提交保存，拦截请求并提示超限', async () => {
  const eightTags = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'];
  const { page, tagInput, form, save } = await mountBlogDialog(eightTags);
  try {
    await act(async () => {
      setInputText(tagInput, 'T9');
      await flush();
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    });
    expect(save).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('最多添加 8 个标签');
  } finally {
    await page.unmount();
    state().setAuthState(guest);
    mock.restore();
  }
});
