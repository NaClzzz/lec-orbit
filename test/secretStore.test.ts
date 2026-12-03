import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const safeStorage = {
  isEncryptionAvailable: mock(() => true),
  getSelectedStorageBackend: mock(() => 'gnome_libsecret'),
  encryptString: mock((plain: string) => Buffer.from(`encrypted:${plain}`)),
  decryptString: mock((cipher: Buffer) => {
    const text = cipher.toString();
    if (!text.startsWith('encrypted:')) throw new Error(`Cannot decrypt ${text}`);
    return text.slice('encrypted:'.length);
  }),
};
mock.module('electron', () => ({ safeStorage }));
const { SecretStore } = await import('../electron/storage/secretStore');

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-secret-store-'));
  file = path.join(dir, 'secrets.enc');
  safeStorage.encryptString.mockClear();
});

afterEach(() => fs.rmSync(dir, { force: true, recursive: true }));

test.skipIf(process.platform !== 'linux')('rejects the Linux basic_text backend', () => {
  const store = new SecretStore(dir);
  expect(store.isAvailable()).toBe(true);
  safeStorage.getSelectedStorageBackend.mockReturnValueOnce('basic_text');
  expect(store.isAvailable()).toBe(false);
  safeStorage.getSelectedStorageBackend.mockReturnValueOnce('basic_text');
  expect(() => store.setRefreshToken('scope', 'test-token')).toThrow('系统安全存储不可用');
  expect(safeStorage.encryptString).not.toHaveBeenCalled();
  expect(fs.existsSync(file)).toBe(false);
});

test('corrupt and invalid encrypted data surfaces an error and is not replaced', () => {
  const store = new SecretStore(dir);
  expect(store.getRefreshToken('scope')).toBeNull();
  for (const [corrupt, error] of [
    ['undecryptable-test-token', /^无法解密或解析系统安全存储中的登录凭据。$/],
    ['encrypted:{malformed-test-token', /^无法解密或解析系统安全存储中的登录凭据。$/],
    ['encrypted:{"refreshTokens":{"scope":null}}', /^系统安全存储中的登录凭据格式无效。$/],
  ] as const) {
    fs.writeFileSync(file, corrupt);
    expect(() => store.getRefreshToken('scope')).toThrow(error);
    expect(() => store.setRefreshToken('scope', 'replacement')).toThrow(error);
    expect(fs.readFileSync(file, 'utf8')).toBe(corrupt);
  }
  expect(safeStorage.encryptString).not.toHaveBeenCalled();
});

test('refuses to replace damaged or unreadable data after a cached read', () => {
  const store = new SecretStore(dir);
  store.setRefreshToken('scope', 'original');
  const corrupt = 'damaged-test-token';
  fs.writeFileSync(file, corrupt);
  expect(() => store.setRefreshToken('scope', 'replacement')).toThrow(/^无法解密或解析系统安全存储中的登录凭据。$/);
  expect(fs.readFileSync(file, 'utf8')).toBe(corrupt);

  fs.unlinkSync(file);
  fs.mkdirSync(file);
  expect(() => new SecretStore(dir).getRefreshToken('scope')).toThrow(/^无法读取系统安全存储中的登录凭据。$/);
  expect(() => store.setRefreshToken('scope', 'replacement')).toThrow(/^无法读取系统安全存储中的登录凭据。$/);
  expect(fs.statSync(file).isDirectory()).toBe(true);
});

test('a failed disk write, delete or clear does not change cached credentials', () => {
  const store = new SecretStore(dir);
  store.setRefreshToken('scope', 'original');
  const stored = fs.readFileSync(file);
  const rename = spyOn(fs, 'renameSync').mockImplementation(() => {
    throw new Error('rename failed');
  });
  try {
    expect(() => store.setRefreshToken('scope', 'replacement')).toThrow('rename failed');
    expect(store.getRefreshToken('scope')).toBe('original');
    expect(() => store.deleteRefreshToken('scope')).toThrow('rename failed');
    expect(store.getRefreshToken('scope')).toBe('original');
    expect(fs.readFileSync(file)).toEqual(stored);
  } finally {
    rename.mockRestore();
  }

  const remove = spyOn(fs, 'rmSync').mockImplementationOnce(() => {
    throw new Error('remove failed');
  });
  try {
    expect(() => store.clearAll()).toThrow('remove failed');
    expect(store.getRefreshToken('scope')).toBe('original');
    expect(fs.readFileSync(file)).toEqual(stored);
  } finally {
    remove.mockRestore();
  }
});
