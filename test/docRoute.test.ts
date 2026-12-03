import { describe, expect, test } from 'bun:test';
import {
  buildDocThemeSyncScript,
  injectBundledDocWindowConfig,
  isDocPageRoute,
} from '../electron/doc/docRoute';

describe('LecDoc 页面路由判定（isDocPageRoute）', () => {
  test.each([
    'https://doc.lecspace.top/wiki/dbcuh6B1Se',
    'http://127.0.0.1:51234/wiki/abc123?tab=comments#heading-1',
    'https://doc.lecspace.top/s/engineering/p/architecture-8a9b',
    'http://127.0.0.1:51234/p/legacy-doc',
    '/wiki/my-doc',
  ])('识别为文档详情页：%s', (url) => {
    expect(isDocPageRoute(url)).toBe(true);
  });

  test.each([
    '',
    'https://doc.lecspace.top/',
    'https://doc.lecspace.top/home',
    'https://doc.lecspace.top/wiki',
    'https://doc.lecspace.top/wiki/',
    'https://doc.lecspace.top/wiki?filter=recent',
    'https://doc.lecspace.top/s/engineering',
    'https://doc.lecspace.top/spaces',
    'https://doc.lecspace.top/favorites',
    'https://doc.lecspace.top/templates',
    'https://doc.lecspace.top/settings/account/profile',
  ])('识别为非文档详情页：%s', (url) => {
    expect(isDocPageRoute(url)).toBe(false);
  });
});

describe('LecDoc 主题预同步脚本（buildDocThemeSyncScript）', () => {
  test('同时同步新版 @lec-space/ui 与旧版 Mantine 主题键值', () => {
    const script = buildDocThemeSyncScript('dark', 'dark');
    expect(script).toContain("'lec-doc-color-scheme', \"dark\"");
    expect(script).toContain("'data-color-scheme', \"dark\"");
    expect(script).toContain("'data-theme', \"dark\"");
    expect(script).toContain("'mantine-color-scheme-value', \"dark\"");
    expect(script).toContain("'data-mantine-color-scheme', \"dark\"");
  });

  test('跟随系统模式时新版写入 system、旧版映射为 auto', () => {
    const script = buildDocThemeSyncScript('system', 'light');
    expect(script).toContain("'lec-doc-color-scheme', \"system\"");
    expect(script).toContain("'data-color-scheme', \"light\"");
    expect(script).toContain("'mantine-color-scheme-value', \"auto\"");
    expect(script).toContain("'data-mantine-color-scheme', \"light\"");
  });
});

describe('本地打包态 LecDoc window.CONFIG 注入（injectBundledDocWindowConfig）', () => {
  test('将 <!--window-config--> 替换为含 LEC_SSO_ENABLED 与 APP_URL 的运行时配置', () => {
    const html = '<html><body><div id="root"></div><!--window-config--></body></html>';
    const out = injectBundledDocWindowConfig(html, 'https://doc.lecspace.top');
    expect(out).not.toContain('<!--window-config-->');
    expect(out).toContain('<script>window.CONFIG=');
    expect(out).toContain('"APP_URL":"https://doc.lecspace.top"');
    expect(out).toContain('"LEC_SSO_ENABLED":true');
    expect(out).not.toContain('"COLLAB_URL"');
  });

  test('不含占位符时原样返回，避免重复注入', () => {
    const html = '<html><body><script>window.CONFIG={};</script></body></html>';
    expect(injectBundledDocWindowConfig(html, 'https://doc.lecspace.top')).toBe(html);
  });
});
