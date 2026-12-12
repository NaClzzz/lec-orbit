import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveAutoLaunch } from '../electron/autoLaunch';
import { OrbitConfigPatchSchema } from '../src/shared/ipc';

function loginApp(enabled: boolean) {
  return {
    isPackaged: true,
    reads: 0,
    writes: [] as { openAtLogin: boolean; enabled?: boolean }[],
    getLoginItemSettings() {
      this.reads++;
      return { openAtLogin: true, executableWillLaunchAtLogin: enabled };
    },
    setLoginItemSettings(settings: { openAtLogin: boolean; enabled?: boolean }) {
      this.writes.push(settings);
      enabled = settings.openAtLogin;
    },
  };
}

test('Windows 读取和无关补丁以系统为准，任务管理器禁用时不按注册项或缓存重新启用', () => {
  const disabled = loginApp(false);
  assert.equal(resolveAutoLaunch(disabled, 'win32', true), false);
  assert.deepEqual(disabled.writes, []);

  const enabled = loginApp(true);
  const patch = OrbitConfigPatchSchema.parse({ theme: 'dark' });
  assert.equal(resolveAutoLaunch(enabled, 'win32', false, patch.autoLaunch), true);
  assert.deepEqual(enabled.writes, []);
});

test('Windows 显式开关与缓存相同但与系统不同时，写入并回读；系统已符合时不重写', () => {
  for (const requested of [true, false]) {
    const app = loginApp(!requested);
    assert.equal(resolveAutoLaunch(app, 'win32', requested, requested), requested);
    assert.equal(app.reads, 2);
    assert.equal(resolveAutoLaunch(app, 'win32', !requested, requested), requested);
    assert.deepEqual(app.writes, [{ openAtLogin: requested, enabled: requested }]);
  }
});

test('Windows 写入未生效或回读异常时拒绝返回待保存值', () => {
  const app = loginApp(false);
  app.setLoginItemSettings = () => {};
  assert.throws(() => resolveAutoLaunch(app, 'win32', false, true), /开机自启设置未生效/);

  const cause = new Error('read failed');
  app.setLoginItemSettings = () => {
    app.getLoginItemSettings = () => { throw cause; };
  };
  assert.throws(() => resolveAutoLaunch(app, 'win32', false, true), { message: /无法确认 Windows 开机自启/, cause });
});

test('Windows 只读异常时告警并返回不可用，不以缓存冒充系统状态；显式修改仍报错且不盲写', () => {
  const app = loginApp(false);
  const cause = new Error('read failed');
  app.getLoginItemSettings = () => { throw cause; };
  const warnings: unknown[][] = [];
  const warn = console.warn;
  try {
    console.warn = (...args) => { warnings.push(args); };
    assert.equal(resolveAutoLaunch(app, 'win32', true), undefined);
    assert.equal(resolveAutoLaunch(app, 'win32', false), undefined);
  } finally {
    console.warn = warn;
  }
  assert.equal(warnings.length, 2);
  assert.equal(warnings[0][1], cause);
  assert.throws(() => resolveAutoLaunch(app, 'win32', false, true), { message: /无法确认 Windows 开机自启/, cause });
  assert.deepEqual(app.writes, []);
});

test('开发版不访问系统；macOS 打包版沿用本地配置，仅开关变更时写入 openAtLogin', () => {
  const app = loginApp(false);
  app.isPackaged = false;
  assert.equal(resolveAutoLaunch(app, 'win32', true), true);
  assert.equal(resolveAutoLaunch(app, 'win32', true, false), false);
  assert.deepEqual(app.writes, []);

  app.isPackaged = true;
  assert.equal(resolveAutoLaunch(app, 'darwin', true), true);
  assert.equal(resolveAutoLaunch(app, 'darwin', true, true), true);
  assert.equal(resolveAutoLaunch(app, 'darwin', true, false), false);
  assert.deepEqual(app.writes, [{ openAtLogin: false }]);
  assert.equal(app.reads, 0);
});
