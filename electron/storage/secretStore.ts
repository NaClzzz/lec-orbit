/**
 * L1 敏感凭据层：使用 Electron safeStorage（macOS Keychain / Windows DPAPI）加密落盘。
 * 绝不以明文形式写入 config.json 或 localStorage。
 */
import { safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

interface SecretBundle {
  refreshTokens: Record<string, string>;
}

export class SecretStore {
  private readonly filePath: string;
  private cache: SecretBundle | null = null;

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, 'secrets.enc');
  }

  /** Query Electron's backend after the app is ready. */
  isAvailable(): boolean {
    return safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text');
  }

  private ensureAvailable(): void {
    if (!this.isAvailable()) {
      throw new Error('系统安全存储不可用，无法安全保存登录凭据。');
    }
  }

  private readBundle(): SecretBundle | null {
    let cipher: Buffer;
    try {
      cipher = fs.readFileSync(this.filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error('无法读取系统安全存储中的登录凭据。');
    }

    this.ensureAvailable();
    let parsed: Partial<SecretBundle> | null;
    try {
      parsed = JSON.parse(safeStorage.decryptString(cipher)) as Partial<SecretBundle> | null;
    } catch {
      throw new Error('无法解密或解析系统安全存储中的登录凭据。');
    }
    const tokens = parsed?.refreshTokens;
    if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens) ||
        Object.values(tokens).some((token) => typeof token !== 'string')) {
      throw new Error('系统安全存储中的登录凭据格式无效。');
    }
    return { refreshTokens: tokens };
  }

  private persist(bundle: SecretBundle): void {
    this.ensureAvailable();
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const encrypted = safeStorage.encryptString(JSON.stringify(bundle));
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, encrypted, { mode: 0o600 });
    if (process.platform !== 'win32') fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, this.filePath);
    this.cache = bundle;
  }

  getRefreshToken(scopeKey: string): string | null {
    const tokens = (this.cache ??= this.readBundle())?.refreshTokens;
    return tokens && Object.hasOwn(tokens, scopeKey) ? tokens[scopeKey] : null;
  }

  setRefreshToken(scopeKey: string, token: string): void {
    // Check the file again before replacing it; a cached read may predate damage to the file.
    const bundle = this.readBundle();
    this.persist({ refreshTokens: { ...bundle?.refreshTokens, [scopeKey]: token } });
  }

  deleteRefreshToken(scopeKey: string): void {
    const bundle = this.readBundle();
    if (!bundle || !Object.hasOwn(bundle.refreshTokens, scopeKey)) return;
    delete bundle.refreshTokens[scopeKey];
    this.persist(bundle);
  }

  clearAll(): void {
    fs.rmSync(this.filePath, { force: true });
    this.cache = null;
  }
}
