import { describe, expect, test } from 'bun:test';
import { GlobalShortcutBinding } from '../electron/globalShortcutBinding';

const first = 'Control+Shift+K';
const second = 'Control+Shift+L';

function setup() {
  const callbacks = new Map<string, () => void>();
  const events: string[] = [];
  const shortcuts = {
    register(key: string, callback: () => void) {
      events.push(`register ${key}`);
      if (callbacks.has(key)) return false;
      callbacks.set(key, callback);
      return true;
    },
    unregister(key: string) {
      events.push(`unregister ${key}`);
      callbacks.delete(key);
    },
  };
  const binding = new GlobalShortcutBinding(shortcuts, () => events.push('trigger'));
  const persist = () => events.push('persist');
  return { binding, shortcuts, callbacks, events, persist };
}

describe('GlobalShortcutBinding', () => {
  test('启动时把旧版配置原样交给 Electron，不要求旧组合能用新录制器输入', () => {
    const { binding, callbacks, events } = setup();
    binding.restore('');
    binding.restore('Ctrl+Tab');
    callbacks.get('Ctrl+Tab')?.();
    expect(events).toEqual(['register Ctrl+Tab', 'trigger']);
  });

  test('默认和空配置不注册；恢复后同键不重复注册，按键触发回调', () => {
    const { binding, callbacks, events } = setup();
    binding.replace('');
    expect(binding.active).toBe(false);
    expect(events).toEqual([]);

    binding.replace(first);
    binding.replace(first);
    expect(binding.active).toBe(true);
    callbacks.get(first)?.();
    expect(events).toEqual([`register ${first}`, 'trigger']);
  });

  test('换键先注册再保存，最后释放旧键；退出只注销当前键一次', () => {
    const { binding, callbacks, events, persist } = setup();
    binding.replace(first);
    binding.replace(second, persist);
    expect([...callbacks.keys()]).toEqual([second]);
    callbacks.get(second)?.();
    binding.replace('');
    binding.replace('');
    expect(binding.active).toBe(false);
    expect(events).toEqual([
      `register ${first}`, `register ${second}`, 'persist', `unregister ${first}`,
      'trigger', `unregister ${second}`,
    ]);
  });

  test('冲突时不保存，也不注销旧键或被占用的键', () => {
    const { binding, callbacks, events, persist } = setup();
    binding.replace(first);
    callbacks.set(second, () => events.push('other'));
    expect(() => binding.replace(second, persist)).toThrow('占用');
    expect(binding.active).toBe(true);
    callbacks.get(first)?.();
    callbacks.get(second)?.();
    expect(events).toEqual([`register ${first}`, `register ${second}`, 'trigger', 'other']);
  });

  test('注册抛错时提示不支持，不保存并保留旧键', () => {
    const { binding, shortcuts, callbacks, events, persist } = setup();
    binding.replace(first);
    shortcuts.register = () => { throw new Error('unsupported'); };
    expect(() => binding.replace(second, persist)).toThrow('不支持');
    expect(binding.active).toBe(true);
    callbacks.get(first)?.();
    expect(events).toEqual([`register ${first}`, 'trigger']);
  });

  test('启动注册冲突后仍可清空未生效的配置', () => {
    const { binding, callbacks, events, persist } = setup();
    callbacks.set(first, () => {});
    expect(() => binding.replace(first)).toThrow('占用');
    expect(binding.active).toBe(false);
    binding.replace('', persist);
    expect(events).toEqual([`register ${first}`, 'persist']);
  });

  test('换键和清空保存失败均保留旧键，只回滚新注册；重试清空成功后释放旧键', () => {
    const { binding, callbacks, events, persist } = setup();
    const fail = () => { throw new Error('写入失败'); };
    binding.replace(first);
    expect(() => binding.replace(second, fail)).toThrow('写入失败');
    expect(() => binding.replace('', fail)).toThrow('写入失败');
    expect(binding.active).toBe(true);
    expect([...callbacks.keys()]).toEqual([first]);
    binding.replace('', persist);
    expect(binding.active).toBe(false);
    expect(events).toEqual([
      `register ${first}`, `register ${second}`, `unregister ${second}`, 'persist', `unregister ${first}`,
    ]);
  });
});
