/**
 * LecDoc 嵌入式页面路由判定与主题同步脚本工具：
 * 独立为纯函数模块，便于在无 Electron 运行时环境中做单元测试覆盖。
 */

export type OrbitDocTheme = 'light' | 'dark' | 'system';

/**
 * 判断给定 URL（支持绝对 URL 或路径字符串）是否为 LecDoc 文档详情页路由：
 * - 新版乐程云文档统一路由：`/wiki/:pageSlug`（排除 `/wiki` 列表首页本身）
 * - 旧版 Docmost 兼容路由：`/s/:spaceSlug/p/:pageSlug` 或 `/p/:pageSlug`
 */
export function isDocPageRoute(rawUrl: string): boolean {
  if (!rawUrl) return false;
  let pathname = rawUrl;
  try {
    pathname = new URL(rawUrl).pathname;
  } catch {
    pathname = rawUrl.split(/[?#]/)[0] || '';
  }
  return /\/(?:wiki|p)\/[^/]+/.test(pathname);
}

/**
 * 生成注入 LecDoc WebContentsView 的主题预同步脚本：
 * - 同时写入新版 `@lec-space/ui`（`lec-doc-color-scheme` + `data-color-scheme` + `data-theme`）
 *   与旧版 Mantine（`mantine-color-scheme-value` + `data-mantine-color-scheme`），
 *   消除冷启动时 `orbit:doc-bridge:themeChanged` 到达前的主题闪烁。
 */
export function buildDocThemeSyncScript(
  theme: OrbitDocTheme,
  resolved: 'light' | 'dark',
): string {
  const mantinePref = theme === 'system' ? 'auto' : theme;
  return `(() => {
      try {
        window.localStorage.setItem('lec-doc-color-scheme', ${JSON.stringify(theme)});
        document.documentElement.setAttribute('data-color-scheme', ${JSON.stringify(resolved)});
        document.documentElement.setAttribute('data-theme', ${JSON.stringify(resolved)});
        window.localStorage.setItem('mantine-color-scheme-value', ${JSON.stringify(mantinePref)});
        document.documentElement.setAttribute('data-mantine-color-scheme', ${JSON.stringify(resolved)});
        window.dispatchEvent(new StorageEvent('storage', { key: 'lec-doc-color-scheme', newValue: ${JSON.stringify(theme)} }));
        window.dispatchEvent(new StorageEvent('storage', { key: 'mantine-color-scheme-value', newValue: ${JSON.stringify(mantinePref)} }));
      } catch {}
    })();`;
}

const WINDOW_CONFIG_PLACEHOLDER = '<!--window-config-->';

/**
 * 为本地打包态（bundled）的 LecDoc index.html 注入运行时 window.CONFIG：
 * - 生产前端包在 !DEV 模式下从 window.CONFIG 读取 LEC_SSO_ENABLED 与 APP_URL；
 * - 不注入 COLLAB_URL，使协同连接继续走 LocalDocHost 本地 WebSocket 隧道并自动携带 persist:lec-orbit Cookie。
 */
export function injectBundledDocWindowConfig(html: string, upstreamOrigin: string): string {
  if (!html.includes(WINDOW_CONFIG_PLACEHOLDER)) {
    return html;
  }
  const config = {
    ENV: 'production',
    APP_URL: upstreamOrigin,
    CLOUD: false,
    FILE_UPLOAD_SIZE_LIMIT: '50mb',
    FILE_IMPORT_SIZE_LIMIT: '200mb',
    DRAWIO_URL: 'https://embed.diagrams.net',
    LEC_SSO_ENABLED: true,
  };
  const safeJson = JSON.stringify(config).replace(/</g, '\\u003c');
  return html.replace(
    WINDOW_CONFIG_PLACEHOLDER,
    `<script>window.CONFIG=${safeJson};</script>`,
  );
}
