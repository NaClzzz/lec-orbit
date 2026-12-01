const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false, offscreen: true } });
  const js = code => win.webContents.executeJavaScript(code);
  async function wait(condition) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (await js(`Boolean(${condition})`)) return;
      await delay(25);
    }
    throw new Error(`融拆卡状态未就绪: ${condition}`);
  }

  const draft = { action: 'split', cardId: 'r-card', boost: true };
  const submit = `cardConversion.recovery.submit(${JSON.stringify(draft)})`;
  await win.loadURL(process.argv.at(-1));
  await wait('window.cardConversion?.recovery?.ready');

  // 响应丢失后先查原编号，查不到回执时也要保留待确认记录。
  const beforeSubmit = Date.now();
  await js(`${submit}; ${submit}`);
  await wait('cardConversion.requests.length === 1');
  const first = await js('cardConversion.requests[0]');
  assert.equal(first.method, 'POST');
  const requestKey = first.input.requestKey;
  assert.equal(first.pendingAtSend?.request.requestKey, requestKey);
  const day = 24 * 60 * 60 * 1000;
  assert.ok(first.pendingAtSend.expiresAt >= beforeSubmit + day);
  assert.ok(first.pendingAtSend.expiresAt <= Date.now() + day);
  await js('cardConversion.reject(0)');
  await wait('cardConversion.requests.length === 2');
  const lookup = await js('cardConversion.requests[1]');
  assert.equal(lookup.method, 'GET');
  assert.equal(lookup.scope, 'alice');
  assert.equal(lookup.requestKey, requestKey);
  assert.deepEqual(lookup.pendingAtSend, first.pendingAtSend);
  await js('cardConversion.reject(1, 404)');
  await wait('cardConversion.recovery.missing && !cardConversion.recovery.busy');
  assert.deepEqual(await js("cardConversion.readPending('alice')"), first.pendingAtSend);
  await js(submit);
  assert.equal(await js('cardConversion.requests.length'), 2);

  await js('cardConversion.recovery.retry(); cardConversion.recovery.retry()');
  await wait('cardConversion.requests.length === 3');
  const retry = await js('cardConversion.requests[2]');
  assert.deepEqual(retry, first);
  assert.deepEqual(await js("cardConversion.readPending('alice')"), first.pendingAtSend);
  await js("cardConversion.resolve(2, '补发回执')");
  await wait('cardConversion.settled.length === 1 && !cardConversion.recovery.busy');
  assert.equal(await js("cardConversion.readPending('alice')"), null);
  assert.equal(await js('cardConversion.requests.length'), 3);

  // 查询期间切换账号，旧回执不能覆盖新账号的操作或清除任何本地记录。
  const oldRecord = {
    request: { ...draft, requestKey: 'c75c8bba-62ff-4850-8261-7d94efc69ddd' },
    expiresAt: Date.now() + 60_000,
  };
  await js(`cardConversion.seedPending('bob', ${JSON.stringify(oldRecord)}); cardConversion.switchAccount('bob')`);
  await wait('cardConversion.requests.length === 4');
  assert.equal(await js('cardConversion.requests[3].requestKey'), oldRecord.request.requestKey);
  await js("cardConversion.switchAccount('carol')");
  await wait("cardConversion.scope === 'carol' && cardConversion.recovery.ready");
  await js(submit);
  await wait('cardConversion.requests.length === 5');
  const newRecord = await js("cardConversion.readPending('carol')");
  await js("cardConversion.resolve(3, '旧账号回执')");
  assert.deepEqual(await js('cardConversion.settled'), ['补发回执']);
  assert.deepEqual(await js("cardConversion.readPending('bob')"), oldRecord);
  assert.deepEqual(await js("cardConversion.readPending('carol')"), newRecord);
  await js("cardConversion.resolve(4, '新账号回执')");
  await wait('cardConversion.settled.length === 2 && !cardConversion.recovery.busy');
  assert.deepEqual(await js('cardConversion.settled'), ['补发回执', '新账号回执']);
  assert.equal(await js("cardConversion.readPending('carol')"), null);

  // 过期记录可以继续查回执，但即便直接调用重试也不能发出 POST。
  const expired = {
    request: { ...draft, requestKey: '9cccbd24-8eba-4bff-9c3b-e3726be11c8f' },
    expiresAt: Date.now() - 1,
  };
  await js(`cardConversion.seedPending('dora', ${JSON.stringify(expired)}); cardConversion.switchAccount('dora')`);
  await wait('cardConversion.requests.length === 6');
  assert.equal(await js('cardConversion.requests[5].requestKey'), expired.request.requestKey);
  await js('cardConversion.reject(5, 404)');
  await wait('cardConversion.recovery.expired && cardConversion.recovery.missing && !cardConversion.recovery.busy');
  await js('cardConversion.recovery.retry()');
  assert.equal(await js('cardConversion.requests.length'), 6);
  assert.deepEqual(await js("cardConversion.readPending('dora')"), expired);
  await js('cardConversion.recovery.check()');
  await wait('cardConversion.requests.length === 7');
  const expiredLookup = await js('cardConversion.requests[6]');
  assert.equal(expiredLookup.method, 'GET');
  assert.equal(expiredLookup.requestKey, expired.request.requestKey);
  await js("cardConversion.resolve(6, '过期记录的回执')");
  await wait('cardConversion.settled.length === 3 && !cardConversion.recovery.busy');
  assert.equal(await js("cardConversion.readPending('dora')"), null);

  await js("cardConversion.corruptPending('corrupt'); cardConversion.switchAccount('corrupt')");
  await wait("cardConversion.scope === 'corrupt' && cardConversion.recovery.ready");
  assert.equal(await js("cardConversion.hasPendingData('corrupt')"), false);
  assert.equal(await js('cardConversion.requests.length'), 7);
  await js("cardConversion.blockPendingRead('blocked'); cardConversion.switchAccount('blocked')");
  await wait("cardConversion.scope === 'blocked' && cardConversion.recovery.error.includes('无法读取')");
  await js('cardConversion.recovery.clearError()');
  assert.equal(await js('cardConversion.recovery.ready'), false);
  assert.match(await js('cardConversion.recovery.error'), /无法读取/);
  await js("cardConversion.restoreStorage(); cardConversion.switchAccount('feedback')");
  await wait("cardConversion.scope === 'feedback' && cardConversion.recovery.ready");

  await js(submit);
  for (const [index, status, message] of [[7, 503, '服务暂不可用'], [9, 408, '请求超时']]) {
    await wait(`cardConversion.requests.length === ${index + 1}`);
    await js(`cardConversion.reject(${index}, ${status}, ${JSON.stringify(message)})`);
    await wait(`cardConversion.requests.length === ${index + 2}`);
    await js(`cardConversion.reject(${index + 1}, 404)`);
    await wait('cardConversion.recovery.missing && !cardConversion.recovery.busy');
    assert.equal(await js('cardConversion.recovery.error'), message);
    assert.ok(await js("cardConversion.readPending('feedback')"));
    await js('cardConversion.recovery.retry()');
  }
  await wait('cardConversion.requests.length === 12');
  await js("cardConversion.reject(11, 400, '并发请求期间的错误')");
  await wait('cardConversion.requests.length === 13');
  await js("cardConversion.resolve(12, '回查找回回执')");
  await wait('cardConversion.settled.length === 4 && !cardConversion.recovery.busy');
  assert.equal(await js('cardConversion.recovery.error'), '');
  assert.equal(await js("cardConversion.readPending('feedback')"), null);

  await js(`cardConversion.mountWorkshop();
    window.workshopButton = (label, exact = true) => [...document.querySelectorAll('button')]
      .find(button => exact ? button.textContent.trim() === label : button.textContent.includes(label));
    void 0;`);
  await wait("workshopButton('第一张卡', false)");
  await js("workshopButton('第一张卡', false).click()");
  await wait("workshopButton('拆卡')");
  await js("workshopButton('拆卡').click()");
  await wait("workshopButton('确认拆卡')");
  await js("workshopButton('确认拆卡').click()");
  await wait('cardConversion.requests.length === 14');
  await js("cardConversion.reject(13, 400, '第一张卡拆卡失败')");
  await wait("document.querySelector('dialog[open]')?.textContent.includes('第一张卡拆卡失败')");
  await js("workshopButton('使用卡牌').click();");
  await wait("workshopButton('发动卡牌')");
  await js("workshopButton('拆卡').click()");
  await wait("workshopButton('确认拆卡')");
  assert.equal(await js("document.body.textContent.includes('第一张卡拆卡失败')"), false);

  await js("workshopButton('确认拆卡').click()");
  await wait('cardConversion.requests.length === 15');
  await js("cardConversion.reject(14, 400, '关闭后不应显示的报错')");
  await wait("document.querySelector('dialog[open]')?.textContent.includes('关闭后不应显示的报错')");
  await js("workshopButton('关闭').click()");
  await wait("!document.querySelector('dialog[open]')");
  assert.equal(await js("document.body.textContent.includes('关闭后不应显示的报错')"), false);
  await js("workshopButton('第二张卡', false).click()");
  await wait("workshopButton('发动卡牌')");
  await js("workshopButton('发动卡牌').click()");
  await wait('cardConversion.requests.length === 16');
  assert.equal(await js("workshopButton('关闭').disabled"), true);
  assert.equal(await js("Boolean(document.querySelector('dialog[open] header button'))"), false);
  await js("workshopButton('关闭').click()");
  assert.equal(await js("Boolean(document.querySelector('dialog[open]'))"), true);
  await js("cardConversion.reject(15, 400)");
  await wait("!workshopButton('关闭').disabled");
  await js("workshopButton('拆卡').click()");
  await wait("workshopButton('确认拆卡')");
  assert.equal(await js("document.querySelector('dialog[open]').textContent.includes('关闭后不应显示的报错')"), false);

  console.log('PASS Electron card conversion: receipts, account isolation, expiry, storage recovery, error feedback and dialog');
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
