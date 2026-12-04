/** 在真实构建产物上验证四类窗口的主题、辅助功能偏好与通知避让。 */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { app, BrowserWindow } = require('electron');

const css = readFileSync(require.resolve('@lec-space/ui/styles'), 'utf8');
const tokens = ['--lg-bg', '--lg-surface', '--lg-fg', '--lg-fg-muted', '--lg-muted', '--lg-brand', '--lg-ring', '--lg-ring-width', '--lg-border', '--lg-glass-fallback-bg', '--lg-glass-fallback-border'];
const preferences = [
  ['prefers-reduced-motion', 'reduce'],
  ['prefers-reduced-transparency', 'reduce'],
  ['prefers-contrast', 'more'],
];

/** 用独立文档中的正式库 CSS 作为基准，同时确认 Chromium 实际启用了每一项媒体特性。 */
async function verify({ css, tokens, features, hasToast }) {
  const pause = () => new Promise(resolve => setTimeout(resolve, 25));
  const scheme = features[0].value;
  for (let i = 0; i < 200 && (!document.querySelector('#root > *') || document.documentElement.dataset.theme !== scheme); i++) await pause();
  if (document.documentElement.dataset.theme !== scheme) throw Error('窗口主题未切换到 ' + scheme + '，实际 ' + document.documentElement.dataset.theme + '，页面 ' + document.body.innerText.slice(0, 120));
  for (const { name, value } of features) {
    if (!matchMedia('(' + name + ': ' + value + ')').matches) throw Error('未生效的媒体特性 ' + name + ' ' + value);
  }
  const region = document.querySelector('.orbit-toast-region');
  if (Boolean(region) !== hasToast) throw Error('通知区域与窗口类型不符');
  const target = region ?? document.querySelector('#root > *');
  const frame = document.body.appendChild(document.createElement('iframe'));
  try {
    const doc = frame.contentDocument;
    doc.head.appendChild(doc.createElement('style')).textContent = css;
    doc.documentElement.dataset.theme = scheme;
    const actual = getComputedStyle(target);
    const expected = frame.contentWindow.getComputedStyle(doc.documentElement);
    for (const token of tokens) {
      const value = expected.getPropertyValue(token).trim();
      if (!value || actual.getPropertyValue(token).trim() !== value) throw Error('令牌不匹配 ' + token);
    }
    if (region) {
      for (const width of [0, 320, 400, 640]) {
        document.documentElement.style.setProperty('--orbit-sidepanel-offset', width + 'px');
        if (getComputedStyle(region).right !== (24 + width) + 'px') throw Error('通知避让失败 ' + width);
      }
    }
  } finally {
    frame.remove();
    document.documentElement.style.removeProperty('--orbit-sidepanel-offset');
  }
}
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { partition: 'orbit-ui-tokens', backgroundThrottling: false } });
  const wc = win.webContents;
  wc.session.webRequest.onBeforeRequest((request, done) => done({ cancel: /^https?:/.test(request.url) }));
  wc.debugger.attach('1.3');
  let cases = 0;
  for (const [hash, hasToast] of [['', true], ['floating-ball', false], ['miniapp-window/demo', false], ['approve/demo', true]]) {
    await win.loadURL('about:blank');
    await win.loadFile(resolve(__dirname, '../../out/renderer/index.html'), { hash });
    for (const scheme of ['light', 'dark']) {
      for (let mask = 0; mask < 8; mask++) {
        const features = [{ name: 'prefers-color-scheme', value: scheme }, ...preferences.map(([name, enabled], index) =>
          ({ name, value: mask & (1 << index) ? enabled : 'no-preference' }))];
        await wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features });
        await wc.executeJavaScript('(' + verify + ')(' + JSON.stringify({ css, tokens, features, hasToast }) + ')');
        cases++;
      }
    }
    console.log('通过', hash || '主工作台', '两套主题与八组媒体偏好');
  }
  assert.equal(cases, 64);
  wc.debugger.detach();
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
