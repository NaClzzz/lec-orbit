const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 960, height: 720, show: false, titleBarStyle: 'hidden',
    ...(process.platform === 'win32' && { titleBarOverlay: { height: 36 } }),
    webPreferences: { backgroundThrottling: false } });
  const tabWarnings = [];
  win.webContents.on('console-message', ({ message }) => {
    if (/got `?value`? and `?defaultValue`?/i.test(message)) tabWarnings.push(message);
  });
  const js = code => win.webContents.executeJavaScript(code);
  const frame = () => js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  await win.loadURL(process.argv.at(-1));
  for (let i = 0; i < 100 && !await js(`!!document.querySelector('[role=tab]')`); i++) {
    await new Promise(r => setTimeout(r, 100));
  }
  await js(`window.settings = document.querySelector('[role=group][aria-label="Wi-Fi 指纹设置"]');
    window.groups = [...document.querySelectorAll('[role=tablist]')];
    window.dialog = () => document.querySelector('[role=dialog]'); void 0`);
  assert.equal(await js('groups.length'), 2);
  const failures = [];
  for (const zoom of [0.8, 1, 1.25]) {
    win.webContents.setZoomFactor(zoom);
    await frame();
    for (const width of [320, 261, 260, 242, 226, 200, 180]) {
      const excess = await js(`settings.style.width = '${width}px';
        Math.max(...groups.map(g => g.getBoundingClientRect().right - settings.getBoundingClientRect().right))`);
      if (excess > 1) failures.push(`threshold overflow ${excess}px at ${width}px / ${zoom}`);
      if (!await js(`groups.every(g => [...g.querySelectorAll('button')].every(b => {
        const range=document.createRange(); range.selectNodeContents(b); const r=range.getBoundingClientRect(), s=b.getBoundingClientRect();
        return r.left>=s.left-1 && r.right<=s.right+1 && r.top>=s.top-1 && r.bottom<=s.bottom+1;
      }))`)) failures.push(`label overflow at ${width}px / ${zoom}`);
    }
    for (const platform of ['win32', 'darwin']) {
      await js(`document.documentElement.dataset.platform = '${platform}'; { const b=document.querySelector('#open'); b.focus(); b.click(); }`);
      await frame();
      const {top, env, focused, hit} = await js(`(() => { const d = dialog(), back = document.querySelector('[class*="drawerBackdrop"]');
        const p = document.createElement('div'); p.style.height = 'calc(env(titlebar-area-y,0px) + env(titlebar-area-height,0px))'; document.body.append(p);
        const env = p.getBoundingClientRect().height; p.remove(); const top = back.getBoundingClientRect().top;
        return {top, env, focused:d.contains(document.activeElement), hit: document.elementFromPoint(3, Math.ceil(top)+1) === back}; })()`);
      if (Math.abs(top - Math.max(platform === 'win32' ? 36 : 0, env)) > 1 || !hit) failures.push(`backdrop at ${top}, env ${env}, hit=${hit} / ${platform} / ${zoom}`);
      if (!focused) failures.push(`focus outside drawer / ${platform} / ${zoom}`);
      if (focused) {
        assert.equal(await js(`(() => { const buttons=dialog().querySelectorAll('button:enabled');
          buttons[0].focus(); const tab = shiftKey => document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{ key:'Tab', shiftKey, bubbles:true, cancelable:true }));
          tab(true); const wrapped = document.activeElement === buttons[buttons.length-1]; tab(false);
          return wrapped && document.activeElement === buttons[0] && !!document.querySelector('#open').closest('[inert]'); })()`), true);
      }
      await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await frame();
      for (let attempt = 0; attempt < 25 && await js('!!dialog()'); attempt++) await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(await js(`!dialog() && document.activeElement.id === 'open'`), true);
    }
  }
  await js(`groups[0].querySelector('button').click()`); await frame();
  await js(`groups[1].querySelector('button').click()`); await frame();
  if (await js('fixture.writes.length') !== 1) failures.push('second stale configuration submitted during pending save');
  await js('fixture.release()'); await frame();
  if (await js('fixture.writes.length') === 1) {
    await js(`groups[1].querySelector('button').click()`); await frame();
    assert.deepEqual(await js('fixture.writes.map(({minMatchCount,minRssi})=>[minMatchCount,minRssi])'), [[1,-82],[1,-75]]);
    await js('fixture.release()'); await frame();
  }
  assert.deepEqual(tabWarnings, [], '受控分段选择器重复传入了默认值');
  assert.deepEqual(failures, []);
  console.log('PASS responsive panels: zoom, containment, platform offsets, narrow widths, modal focus and pending writes');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
