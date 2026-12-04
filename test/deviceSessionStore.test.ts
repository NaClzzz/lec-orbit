import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DeviceSessionStore,
  isDeviceCredential,
  isDeviceId,
  type DeviceSessionRecord,
} from '../electron/storage/deviceSessionStore';

const record: DeviceSessionRecord = {
  version: 1,
  deviceId: '0123456789abcdef'.repeat(2),
  deviceCredential: 'A_0-'.repeat(10) + 'xyz',
};
let dir: string;
let authDir: string;
let file: string;
let store: DeviceSessionStore;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-device-session-'));
  authDir = path.join(dir, 'auth');
  file = path.join(authDir, 'device-session.json');
  store = new DeviceSessionStore(dir);
});

afterEach(() => fs.rmSync(dir, { force: true, recursive: true }));

test('matches the LecSSO device ID and credential patterns', () => {
  expect(isDeviceId(record.deviceId)).toBe(true);
  expect(isDeviceId(record.deviceId.toUpperCase())).toBe(false);
  expect(isDeviceId(record.deviceId.slice(1))).toBe(false);
  expect(isDeviceCredential(record.deviceCredential)).toBe(true);
  expect(isDeviceCredential(`${record.deviceCredential}=`)).toBe(false);
  expect(isDeviceCredential(`+${record.deviceCredential.slice(1)}`)).toBe(false);
  expect(isDeviceCredential(record.deviceCredential.slice(1))).toBe(false);
});

test('serial writes replace the record with only its three fields and private Linux modes', () => {
  expect(store.read()).toBeNull();
  fs.mkdirSync(authDir, { mode: 0o755 });
  store.write(record);
  expect(new DeviceSessionStore(dir).read()).toEqual(record);

  const next = { ...record, deviceCredential: 'b'.repeat(43) };
  const withExtra = { ...next, refreshToken: 'not persisted', updatedAt: Date.now() };
  store.write(withExtra);
  expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify(next));
  expect(new DeviceSessionStore(dir).read()).toEqual(next);
  expect(fs.readdirSync(authDir)).toEqual(['device-session.json']);

  if (process.platform === 'linux') {
    expect(fs.statSync(authDir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  }
});

test('does not replace the previous record if flushing the new bytes fails', () => {
  store.write(record);
  const flush = spyOn(fs, 'fsyncSync').mockImplementationOnce(() => {
    throw new Error('flush failed');
  });
  try {
    expect(() => store.write({ ...record, deviceCredential: 'c'.repeat(43) })).toThrow('flush failed');
    expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify(record));
    expect(fs.readdirSync(authDir)).toEqual(['device-session.json']);
  } finally {
    flush.mockRestore();
  }
});

test('distinguishes malformed and unreadable records from an absent record; clear is idempotent', () => {
  store.clear();
  fs.mkdirSync(authDir);
  for (const corrupt of [
    `{${record.deviceCredential}`,
    JSON.stringify({ ...record, version: 2 }),
    JSON.stringify({ ...record, deviceCredential: 'bad' }),
    JSON.stringify({ ...record, extra: true }),
  ]) {
    fs.writeFileSync(file, corrupt);
    expect(() => store.read()).toThrow(/^设备登录记录格式无效。$/);
    expect(fs.readFileSync(file, 'utf8')).toBe(corrupt);
  }
  store.clear();
  store.clear();
  expect(store.read()).toBeNull();

  fs.mkdirSync(file);
  expect(() => store.read()).toThrow(/^无法读取设备登录记录。$/);
  expect(() => store.clear()).toThrow();
  expect(fs.statSync(file).isDirectory()).toBe(true);
});
