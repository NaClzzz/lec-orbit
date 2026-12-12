const assert = require('node:assert/strict');
const { app, BrowserWindow } = require('electron');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 840, height: 240, show: false });
  await win.loadURL(process.argv.at(-1));
  const evaluate = (script) => win.webContents.executeJavaScript(script);
  for (let i = 0; i < 100 && !await evaluate('!!document.querySelector("output")'); i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  for (const theme of ['light', 'dark']) {
    const result = await evaluate(`(() => {
      document.documentElement.dataset.theme = "${theme}";
      const main = document.querySelector('main');
      return Array.from(main.querySelectorAll(':scope > button, :scope > [role=button]'), el => ({
        cursor: getComputedStyle(el).cursor, ink: getComputedStyle(el).color,
      }));
    })()`);
    assert.deepEqual(result.map(item => item.cursor),
      ['pointer', 'not-allowed', 'pointer', 'pointer', 'not-allowed', 'pointer']);
    assert.equal(result.at(-1).ink, theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(11, 18, 32)');
  }
  await evaluate("document.querySelectorAll('main > button, main > [role=button]').forEach(el => el.click())");
  assert.equal(await evaluate("document.querySelector('output').textContent"), '4');
  console.log('通过明暗两套主题的指针、禁用操作和主按钮文字色检查');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
