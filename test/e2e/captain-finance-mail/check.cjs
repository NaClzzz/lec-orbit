const assert = require('node:assert/strict');
const { app, BrowserWindow } = require('electron');
const { setTimeout: pause } = require('node:timers/promises');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1040, height: 900, webPreferences: { backgroundThrottling: false } });
  const js = code => win.webContents.executeJavaScript(code);
  async function wait(code) {
    for (let i = 0; i < 160; i++) {
      if (await js(code)) return;
      await pause(40);
    }
    throw Error(code + '\n' + await js('document.body.innerText'));
  }
  const button = label => "[...document.querySelectorAll('button')].find(el => el.innerText.trim() === " + JSON.stringify(label) + ')';
  async function click(label) {
    const target = button(label);
    await wait('Boolean(' + target + ')');
    await js(target + '.click()');
  }
  // 定向向隐藏窗口注入 Chromium 键盘事件，避免操作系统前台焦点切换时丢键。
  const debuggerClient = win.webContents.debugger;
  debuggerClient.attach('1.3');
  await win.loadURL(process.argv.at(-1));
  await wait('Boolean(' + button('收支趋势') + ')');
  // 顶栏玻璃可占用共享上下文，SVG 图表自身不应再创建上下文。
  const toolbarContexts = await js('fixture.webgl');
  assert.ok(toolbarContexts <= 1);
  await click('收支趋势');
  const chart = 'document.querySelector("svg[aria-roledescription=chart]")';
  await wait('Boolean(' + chart + ')');
  await js(chart + '.focus()');
  await debuggerClient.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
  await debuggerClient.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
  await wait("document.querySelector('[data-chart-live-region]').textContent.includes('20.75')");
  await click('数据表');
  await wait("[...document.querySelectorAll('tbody tr')].some(row => /2026-12.*-.*20\\.75/s.test(row.innerText))");
  assert.equal(await js('fixture.webgl'), toolbarContexts);
  await click('按日');
  await wait("fixture.requests.at(-1) === 'day'");
  await wait("document.querySelector('svg[aria-roledescription=chart]')?.textContent.includes('12-01')");
  // 通过实际可编辑节点选择文本，再操作格式工具，验证序列化后的邮件正文。
  await wait("!!document.querySelector('[contenteditable=true] p')");
  await js(`const body = document.querySelector('[contenteditable=true]');
    body.focus(); const range = document.createRange(); range.selectNodeContents(body.querySelector('p'));
    getSelection().removeAllRanges(); getSelection().addRange(range); document.dispatchEvent(new Event('selectionchange'));`);
  await pause(80);
  const bold = 'document.querySelector(\'button[aria-label="加粗 (Cmd+B)"]\')';
  await js(bold + '.click()');
  await wait('/<strong>录取通知<\\/strong>/.test(fixture.html)');
  await js(bold + '.focus()');
  await wait("document.querySelector('[role=tooltip]')?.innerText.includes('加粗')");
  console.log('通过：月/日账本、负净额、分转元、键盘读数、等价表格、图表零新增 WebGL2，以及 Tiptap 加粗和提示。');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
