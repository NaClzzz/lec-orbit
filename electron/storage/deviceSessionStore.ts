import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface DeviceSessionRecord {
  version: 1;
  deviceId: string;
  deviceCredential: string;
}

// Match LecSSO's orbit-device-sessions library.
export function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && /^[\da-f]{32}$/.test(value);
}

export function isDeviceCredential(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{43}$/.test(value);
}

export function isDeviceSessionRecord(value: unknown): value is DeviceSessionRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Partial<DeviceSessionRecord>;
  return Object.keys(record).length === 3 &&
    Object.hasOwn(record, 'version') && record.version === 1 &&
    Object.hasOwn(record, 'deviceId') && isDeviceId(record.deviceId) &&
    Object.hasOwn(record, 'deviceCredential') && isDeviceCredential(record.deviceCredential);
}

export class DeviceSessionStore {
  private readonly authDir: string;
  private readonly filePath: string;

  constructor(userDataDir: string) {
    this.authDir = path.join(userDataDir, 'auth');
    this.filePath = path.join(this.authDir, 'device-session.json');
  }

  read(): DeviceSessionRecord | null {
    let json: string;
    try {
      json = fs.readFileSync(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error('无法读取设备登录记录。');
    }

    let record: unknown;
    try {
      record = JSON.parse(json);
    } catch {
      throw new Error('设备登录记录格式无效。');
    }
    if (!isDeviceSessionRecord(record)) throw new Error('设备登录记录格式无效。');
    return record;
  }

  write({ version, deviceId, deviceCredential }: DeviceSessionRecord): void {
    const record = { version, deviceId, deviceCredential };
    if (!isDeviceSessionRecord(record)) throw new Error('设备登录记录格式无效。');

    fs.mkdirSync(this.authDir, { recursive: true, mode: 0o700 });
    if (process.platform === 'linux') fs.chmodSync(this.authDir, 0o700);

    const tmp = `${this.filePath}.${randomUUID()}.tmp`;
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      try {
        if (process.platform === 'linux') fs.fchmodSync(fd, 0o600);
        fs.writeFileSync(fd, JSON.stringify(record), 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, this.filePath);
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      throw error;
    }
  }

  clear(): void {
    fs.rmSync(this.filePath, { force: true });
  }
}
