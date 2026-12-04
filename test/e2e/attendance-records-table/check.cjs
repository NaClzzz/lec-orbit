const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 980,
    height: 760,
    show: false,
    webPreferences: { backgroundThrottling: false },
  });
  const js = (code) => win.webContents.executeJavaScript(code);
  const frame = () => js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');

  await win.loadURL(process.argv.at(-1));
  for (let i = 0; i < 100 && !(await js(`!!document.querySelector('[role=tablist]')`)); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }

  // 切换到「打卡记录核查」
  const switched = await js(`(() => {
    const tab = [...document.querySelectorAll('button, [role=tab]')].find((el) => el.textContent?.trim() === '打卡记录核查');
    if (!tab) return false;
    tab.click();
    return true;
  })()`);
  assert.equal(switched, true, '未找到「打卡记录核查」切换控件');
  await frame();

  // 打开「核查成员」下拉并选中「林清扬」
  for (let i = 0; i < 50 && !(await js(`!!document.querySelector('input[role=combobox], input[placeholder*="成员"], input')`)); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  await js(`(() => {
    const input = document.querySelector('input[role=combobox]') || document.querySelector('input');
    input.focus();
    input.click();
  })()`);
  await frame();
  for (let i = 0; i < 50 && !(await js(`[...document.querySelectorAll('[role=option], button, li')].some((el) => el.textContent?.includes('林清扬'))`)); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  await js(`(() => {
    const opt = [...document.querySelectorAll('[role=option]')].find((el) => el.textContent?.includes('林清扬'));
    opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  })()`);

  for (let i = 0; i < 80 && !(await js(`document.querySelectorAll('table[aria-label="成员打卡记录"] tbody tr').length === 4`)); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(await js(`document.querySelectorAll('table[aria-label="成员打卡记录"] tbody tr').length`), 4, '打卡记录表格未渲染 4 条记录');

  // 断言分页栏存在
  assert.equal(await js(`!!document.querySelector('nav[aria-label="打卡记录分页"]')`), true, '未渲染 打卡记录分页');

  const checkLayout = async (widthPx, expectFineCompact) => {
    await js(`document.querySelector('#stage').style.width = '${widthPx}px'; void 0`);
    await frame();
    return js(`(() => {
      const failures = [];
      const scroll = document.querySelector('table[aria-label="成员打卡记录"]')?.parentElement;
      const rows = [...document.querySelectorAll('table[aria-label="成员打卡记录"] tbody tr')];
      for (const [index, row] of rows.entries()) {
        const rowRect = row.getBoundingClientRect();
        const cells = [...row.querySelectorAll('td')];
        const timeSpan = cells[0]?.querySelector('span');
        const timeStyle = timeSpan ? getComputedStyle(timeSpan) : null;
        const timeRects = timeSpan ? timeSpan.getClientRects() : [];
        if (!timeSpan || timeStyle.whiteSpace !== 'nowrap' || timeRects.length !== 1) {
          failures.push(\`row \${index} time wrapped at \${${widthPx}}px: whiteSpace=\${timeStyle?.whiteSpace}, rects=\${timeRects.length}\`);
        }

        const tags = [...(cells[2]?.querySelectorAll(':scope > span > *') ?? [])];
        if (tags.length >= 2) {
          const [t1, t2] = tags.map((el) => el.getBoundingClientRect());
          if (Math.abs(t1.top - t2.top) > 2 || t2.left < t1.right - 1) {
            failures.push(\`row \${index} status tags wrapped at \${${widthPx}}px: top1=\${t1.top}, top2=\${t2.top}\`);
          }
        }

        const buttons = [...(cells[3]?.querySelectorAll('button') ?? [])];
        if (buttons.length !== 2) {
          failures.push(\`row \${index} expected 2 action buttons, got \${buttons.length}\`);
        } else {
          const [b1, b2] = buttons.map((el) => el.getBoundingClientRect());
          if (Math.abs(b1.top - b2.top) > 1 || b2.left < b1.right - 1) {
            failures.push(\`row \${index} action buttons wrapped at \${${widthPx}}px: top1=\${b1.top}, top2=\${b2.top}\`);
          }
          if (${expectFineCompact}) {
            if (b1.height > 28.5 || b2.height > 28.5) {
              failures.push(\`row \${index} desktop button height too tall: \${b1.height}px, \${b2.height}px\`);
            }
            if (rowRect.height > 44) {
              failures.push(\`row \${index} desktop row height too tall: \${rowRect.height}px\`);
            }
          }
        }
      }
      if (${widthPx} <= 480 && scroll && scroll.scrollWidth <= scroll.clientWidth) {
        failures.push(\`narrow width \${${widthPx}}px expected horizontal scroll container\`);
      }
      return { failures };
    })()`);
  };

  // 1. 宽屏（920px）与窄屏（480px）桌面细指针紧凑布局检查
  for (const width of [920, 480]) {
    const res = await checkLayout(width, true);
    assert.deepEqual(res.failures, [], `width=${width}px 布局校验失败`);
  }

  // 2. 触控设备（pointer: coarse）按钮高度无障碍验证（>= 44px）
  win.webContents.debugger.attach('1.3');
  try {
    await win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
      width: 480,
      height: 800,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 5,
    });
    await frame();

    const coarseCheck = await js(`(() => {
      const coarse = window.matchMedia('(pointer: coarse)').matches;
      const buttons = [...document.querySelectorAll('table[aria-label="成员打卡记录"] tbody tr button')];
      const minHeight = Math.min(...buttons.map((b) => b.getBoundingClientRect().height));
      return { coarse, count: buttons.length, minHeight };
    })()`);
    assert.equal(coarseCheck.coarse, true, '未能模拟 pointer: coarse 媒体特性');
    assert.equal(coarseCheck.count, 8, '操作按钮数量异常');
    assert.ok(coarseCheck.minHeight >= 43.5, `触控模式下按钮高度应 >= 44px，实测 ${coarseCheck.minHeight}px`);

    // 触控窄屏下时间、状态与操作按钮仍保持单行
    const narrowCoarse = await checkLayout(480, false);
    assert.deepEqual(narrowCoarse.failures, [], '触控窄屏下单行布局校验失败');
  } finally {
    win.webContents.debugger.detach();
  }

  // 从分页控件真实发起下一页查询，核对服务端返回的不同时间。
  await js(`[...document.querySelectorAll('nav[aria-label="打卡记录分页"] button')].find(el => el.textContent.trim() === '2').click()`);
  for (let i = 0; i < 100 && !await js("document.querySelector('tbody')?.innerText.includes('2026/10/03')"); i++) {
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  assert.equal(await js("document.querySelector('tbody')?.innerText.includes('2026/10/03')"), true, '第二页记录未加载');
  console.log('PASS attendance records table: compact height, single-line time/status/actions at wide & narrow widths, and >=44px coarse pointer touch targets');
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
