import { expect, test } from 'bun:test';
import { formatShortcut, normalizeShortcut, shortcutFromEvent } from '../src/shared/shortcuts';

const key = { key: 'k', code: 'KeyK', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, repeat: false };

test('组合键录制区分主键区、小键盘与 macOS 修饰键', () => {
  expect(shortcutFromEvent({ ...key, ctrlKey: true, shiftKey: true }, 'win32')).toBe('Ctrl+Shift+K');
  expect(shortcutFromEvent({ ...key, ctrlKey: true, key: 'a', code: 'KeyQ' }, 'win32')).toBe('Ctrl+A');
  expect(shortcutFromEvent({ ...key, ctrlKey: true, shiftKey: true, key: '!', code: 'Digit1' }, 'win32')).toBe('Ctrl+Shift+1');
  expect(shortcutFromEvent({ ...key, altKey: true, key: '1', code: 'Numpad1' }, 'win32')).toBe('Alt+num1');
  expect(shortcutFromEvent({ ...key, key: 'F12', code: 'F12' }, 'linux')).toBe('F12');
  expect(shortcutFromEvent({ ...key, key: '˚', metaKey: true, altKey: true }, 'darwin')).toBe('Alt+Super+K');
  expect(formatShortcut('Alt+Super+K', 'darwin')).toBe('Option+⌘+K');
  expect(formatShortcut('Super+F12', 'win32')).toBe('Win+F12');
  expect(normalizeShortcut('Shift+CommandOrControl+K', 'darwin')).toBe('Shift+Super+K');
  expect(normalizeShortcut('CommandOrControl+Shift+K', 'win32')).toBe('Ctrl+Shift+K');
});

test('跳过修饰键、输入法和长按重复事件，拒绝普通输入、无效组合及快捷命令键', () => {
  expect(shortcutFromEvent({ ...key, key: 'Control', ctrlKey: true }, 'win32')).toBeNull();
  expect(shortcutFromEvent({ ...key, nativeEvent: { isComposing: true } }, 'win32')).toBeNull();
  expect(shortcutFromEvent({ ...key, repeat: true }, 'win32')).toBeNull();
  for (const invalid of ['K', 'Shift+K', 'Ctrl+', 'Ctrl+Alt', 'Ctrl+Ctrl+Y', 'Ctrl+F25', 'Command+K', null]) {
    expect(() => normalizeShortcut(invalid, 'win32')).toThrow();
  }
  expect(() => normalizeShortcut('Ctrl+K', 'win32')).toThrow('快捷命令');
  expect(() => normalizeShortcut('CommandOrControl+K', 'darwin')).toThrow('快捷命令');
  expect(normalizeShortcut('', 'win32')).toBe('');
});
