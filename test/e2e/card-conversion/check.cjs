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
  assert.equal(await js("Boolean(workshopButton('批量融卡'))"), false);
  await js("workshopButton('第一张卡', false).click()");
  await wait("workshopButton('拆卡')");
  await js("workshopButton('拆卡').click()");
  await wait("workshopButton('确认拆卡')");
  await js("workshopButton('确认拆卡').click()");
  await wait('cardConversion.requests.length === 14');
  await js("cardConversion.reject(13, 400, '第一张卡拆卡失败')");
  await wait("document.querySelector('[role=dialog][data-open]')?.textContent.includes('第一张卡拆卡失败')");
  await js("workshopButton('使用卡牌').click();");
  await wait("workshopButton('发动卡牌')");
  await js("workshopButton('拆卡').click()");
  await wait("workshopButton('确认拆卡')");
  assert.equal(await js("document.body.textContent.includes('第一张卡拆卡失败')"), false);

  await js("workshopButton('确认拆卡').click()");
  await wait('cardConversion.requests.length === 15');
  await js("cardConversion.reject(14, 400, '关闭后不应显示的报错')");
  await wait("document.querySelector('[role=dialog][data-open]')?.textContent.includes('关闭后不应显示的报错')");
  await js("document.querySelector('[role=dialog][data-open] button[aria-label=关闭]').click()");
  await wait("!document.querySelector('[role=dialog][data-open]')");
  assert.equal(await js("document.body.textContent.includes('关闭后不应显示的报错')"), false);
  await js("workshopButton('第二张卡', false).click()");
  await wait("workshopButton('发动卡牌')");
  await js("workshopButton('发动卡牌').click()");
  await wait('cardConversion.requests.length === 16');
  assert.equal(await js("Boolean(workshopButton('关闭'))"), false);
  assert.equal(await js("document.querySelector('[role=dialog][data-open] button[aria-label=关闭]').disabled"), true);
  assert.equal(await js("Boolean(document.querySelector('[role=dialog][data-open] button[aria-label=关闭]:not(:disabled)'))"), false);
  await js("document.querySelector('[role=dialog][data-open] button[aria-label=关闭]').click()");
  assert.equal(await js("Boolean(document.querySelector('[role=dialog][data-open]'))"), true);
  await js("cardConversion.reject(15, 400)");
  await wait("!document.querySelector('[role=dialog][data-open] button[aria-label=关闭]').disabled");
  await js("workshopButton('拆卡').click()");
  await wait("workshopButton('确认拆卡')");
  assert.equal(await js("document.querySelector('[role=dialog][data-open]').textContent.includes('关闭后不应显示的报错')"), false);

  // 付费档选择、余额不足禁用与二档提交校验
  await js(`window.tierRadio = label => [...document.querySelectorAll('[role=dialog][data-open] [role="radio"]')]
    .find(button => button.textContent.includes(label));
    cardConversion.setWorkshopBalance(4);
    void 0;`);
  await wait("tierRadio('三档')?.disabled === true");
  assert.equal(await js("tierRadio('免费').getAttribute('aria-checked')"), 'true');
  assert.equal(await js("tierRadio('一档').disabled"), false);
  assert.equal(await js("tierRadio('二档').disabled"), false);
  assert.equal(await js("tierRadio('三档').disabled"), true);

  await js("tierRadio('二档').click()");
  await wait("workshopButton('确认拆卡 · 4 乐币')");
  assert.equal(await js("tierRadio('二档').getAttribute('aria-checked')"), 'true');
  assert.equal(await js("document.querySelector('[role=dialog][data-open]').textContent.includes('97%')"), true);

  // 已选二档后余额回落至不足时禁用提交并提示，恢复余额后正常携带 boostTier=2 提交
  await js('cardConversion.setWorkshopBalance(3)');
  await wait("workshopButton('确认拆卡 · 4 乐币')?.disabled === true");
  assert.equal(await js("document.querySelector('[role=dialog][data-open]').textContent.includes('可用乐币 3，二档加成需要 4 乐币')"), true);
  assert.equal(await js("tierRadio('二档').disabled"), false);
  await js('cardConversion.setWorkshopBalance(4)');
  await wait("!workshopButton('确认拆卡 · 4 乐币')?.disabled");
  await js("workshopButton('确认拆卡 · 4 乐币').click()");
  await wait('cardConversion.requests.length === 17');
  const tier2Submit = await js('cardConversion.requests[16]');
  assert.equal(tier2Submit.method, 'POST');
  assert.equal(tier2Submit.input.action, 'split');
  assert.equal(tier2Submit.input.cardId, 'r-1');
  assert.equal(tier2Submit.input.boost, true);
  assert.equal(tier2Submit.input.boostTier, 2);
  assert.equal(tier2Submit.pendingAtSend?.request.boost, true);
  assert.equal(tier2Submit.pendingAtSend?.request.boostTier, 2);
  assert.equal(tier2Submit.pendingAtSend?.request.requestKey, tier2Submit.input.requestKey);
  await js("cardConversion.resolve(16, '二档拆卡成功')");
  await wait("cardConversion.readPending('workshop') === null && document.body.textContent.includes('二档拆卡成功') && workshopButton('太棒了')");
  await js("workshopButton('太棒了').click()");
  await wait("!document.querySelector('[role=dialog][data-open]')");

  // 三档提交后模拟断网与重新挂载页面，确认恢复后仍保留原档位与原请求编号
  await js("cardConversion.setWorkshopBalance(12); workshopButton('第一张卡', false).click()");
  await wait("workshopButton('拆卡')");
  await js("workshopButton('拆卡').click()");
  await wait("tierRadio('三档') && !tierRadio('三档').disabled");
  await js("tierRadio('三档').click()");
  await wait("workshopButton('确认拆卡 · 5 乐币')");
  assert.equal(await js("tierRadio('三档').getAttribute('aria-checked')"), 'true');
  await js("workshopButton('确认拆卡 · 5 乐币').click()");
  await wait('cardConversion.requests.length === 18');
  const tier3First = await js('cardConversion.requests[17]');
  assert.equal(tier3First.method, 'POST');
  assert.equal(tier3First.input.action, 'split');
  assert.equal(tier3First.input.cardId, 'r-0');
  assert.equal(tier3First.input.boost, true);
  assert.equal(tier3First.input.boostTier, 3);
  assert.equal(tier3First.pendingAtSend?.request.boost, true);
  assert.equal(tier3First.pendingAtSend?.request.boostTier, 3);
  assert.equal(tier3First.pendingAtSend?.request.requestKey, tier3First.input.requestKey);

  await js('cardConversion.reject(17)');
  await wait('cardConversion.requests.length === 19');
  const tier3Lookup1 = await js('cardConversion.requests[18]');
  assert.equal(tier3Lookup1.method, 'GET');
  assert.equal(tier3Lookup1.requestKey, tier3First.input.requestKey);
  await js('cardConversion.reject(18, 404)');
  await wait("workshopButton('重试结算') && !workshopButton('重试结算').disabled");

  await js('cardConversion.mountWorkshop(12)');
  await wait('cardConversion.requests.length === 20');
  const tier3ReloadLookup = await js('cardConversion.requests[19]');
  assert.equal(tier3ReloadLookup.method, 'GET');
  assert.equal(tier3ReloadLookup.requestKey, tier3First.input.requestKey);
  assert.equal(tier3ReloadLookup.pendingAtSend?.request.boost, true);
  assert.equal(tier3ReloadLookup.pendingAtSend?.request.boostTier, 3);
  assert.equal(tier3ReloadLookup.pendingAtSend?.request.requestKey, tier3First.input.requestKey);
  await js('cardConversion.reject(19, 404)');
  await wait("workshopButton('重试结算') && !workshopButton('重试结算').disabled");
  await js("workshopButton('重试结算').click()");
  await wait('cardConversion.requests.length === 21');
  const tier3Retry = await js('cardConversion.requests[20]');
  assert.equal(tier3Retry.method, 'POST');
  assert.deepEqual(tier3Retry.input, tier3First.input);
  await js("cardConversion.resolve(20, '三档拆卡重试成功')");
  await wait("cardConversion.readPending('workshop') === null && document.body.textContent.includes('三档拆卡重试成功')");

  // 窄窗中的批量自动选材、余额反馈，以及重挂载后查询原回执。
  win.setContentSize(400, 700);
  await js('cardConversion.mountWorkshop(24, true)');
  await wait("workshopButton('批量融卡') && !workshopButton('批量融卡').disabled");
  await js("workshopButton('批量融卡').click()");
  await wait("workshopButton('最大') && !workshopButton('最大').disabled");
  await js("workshopButton('最大').click()");
  await wait("document.querySelector('[role=dialog][data-open] output')?.textContent.includes('3 / 3 组')");
  assert.equal(await js("tierRadio('一档').disabled"), true);
  assert.equal(await js("workshopButton('确认批量融卡').disabled"), false);
  const preview = await js("document.querySelector('[role=dialog][data-open]').textContent");
  assert.match(preview, /第一张卡 ×5/);
  assert.match(preview, /第二张卡 ×1/);
  assert.match(preview, /12 乐币\/组 · 共 36 乐币/);
  await js('cardConversion.setWorkshopBalance(36)');
  await wait("!tierRadio('一档').disabled");
  await js("tierRadio('一档').click();");
  await wait("tierRadio('一档').getAttribute('aria-checked') === 'true'");
  await js("workshopButton('确认批量融卡').click()");
  await wait('cardConversion.requests.length === 22');
  const batch = await js('cardConversion.requests[21]');
  const { conversionScope, requestKey: batchKey, ...batchInput } = batch.input;
  assert.equal(conversionScope, 'workshop');
  assert.deepEqual(batchInput, {
    action: 'fuse-batch', rarity: 'R', boostTier: 1,
    pairs: [
      { cardId: 'r-0', secondCardId: 'r-0' },
      { cardId: 'r-0', secondCardId: 'r-0' },
      { cardId: 'r-0', secondCardId: 'r-1' },
    ],
  });
  assert.deepEqual(batch.pendingAtSend?.request, { ...batchInput, requestKey: batchKey });
  // 已明确拒绝的请求不应重置用户选择的组数和档位。
  await js("cardConversion.reject(21, 400, '余额不足')");
  await wait("document.querySelector('[role=dialog][data-open]')?.textContent.includes('余额不足') && !workshopButton('确认批量融卡').disabled");
  assert.match(await js("document.querySelector('[role=dialog][data-open] output').textContent"), /3 \/ 3 组/);
  assert.equal(await js("tierRadio('一档').getAttribute('aria-checked')"), 'true');
  await js("workshopButton('确认批量融卡').click()");
  await wait('cardConversion.requests.length === 23');
  const nextKey = await js('cardConversion.requests[22].input.requestKey');
  assert.notEqual(nextKey, batchKey);
  await js('cardConversion.mountWorkshop(36, true)');
  await wait('cardConversion.requests.length === 24');
  const batchLookup = await js('cardConversion.requests[23]');
  assert.equal(batchLookup.method, 'GET');
  assert.equal(batchLookup.requestKey, nextKey);
  assert.equal(await js("workshopButton('批量融卡').disabled"), true);
  const material = { id: 'r-0', name: '第一张卡', rarity: 'R' };
  const gainedCard = { id: 'sr-1', name: '融合产物', rarity: 'SR' };
  const success = { success: true, successRate: 45, gainedCard, consumedCards: [material, material] };
  await js(`cardConversion.resolve(23, ${JSON.stringify({
    action: 'fuse-batch', message: '批量融卡成功 2 组，失败 1 组', gainedCardIds: ['sr-1', 'sr-1'], spentCoins: 36,
    batchConversion: { rarity: 'R', outputRarity: 'SR', successCount: 2, failCount: 1,
      groups: [success, success, { success: false, successRate: 45, consumedCards: [material] }] },
  })})`);
  await wait("document.querySelector('[role=dialog][data-open]')?.textContent.includes('批量融卡结果')");
  const result = await js("document.querySelector('[role=dialog][data-open]').textContent");
  assert.match(result, /成功 2 组，失败 1 组/);
  assert.match(result, /第一张卡 ×5/);
  assert.match(result, /消耗乐币\s*36/);
  const rewardNames = await js(`Array.from(document.querySelectorAll(
    '[role=dialog][data-open] [role="list"][aria-label="获得的卡牌"] > [role="listitem"]'
  ), card => card.getAttribute('aria-label'))`);
  assert.deepEqual(rewardNames, ['融合产物', '融合产物']);
  assert.equal(await js("cardConversion.readPending('workshop')"), null);

  console.log('PASS Electron card conversion: receipts, account isolation, expiry, storage recovery, boost tiers, error feedback and dialog');
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
