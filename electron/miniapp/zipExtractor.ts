/**
 * 零外部依赖的纯 Node ZIP 安全校验与解压器（基于内置 node:zlib + node:crypto）：
 * - 支持 STORED (0) 与 DEFLATE (8) 两种标准压缩方式
 * - 自动防御 Zip Slip（路径穿越）、符号链接逃逸、Zip Bomb（文件数与解压总字节上限）
 * - 智能识别并剥离单层打包目录（例如 macOS 压缩文件夹产生的 `my-app/orbit.manifest.json`）
 * - 内置 SHA256 完整性校验与 `orbit.manifest.json` 强 Schema 校验
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import {
  MINIAPP_MAX_BUNDLE_BYTES,
  MINIAPP_MAX_FILE_COUNT,
  MINIAPP_MAX_UNCOMPRESSED_BYTES,
  OrbitAppManifestSchema,
  type OrbitAppManifest,
} from '../../src/shared/miniapp';

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const MAX_EOCD_BYTES = 65557;
const MAX_MANIFEST_BYTES = 512 * 1024;

export interface ZipEntryMeta {
  rawName: string;
  normalizedName: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  isDirectory: boolean;
  isSymlink: boolean;
}

export interface InspectZipResult {
  manifest: OrbitAppManifest;
  sha256: string;
  compressedBytes: number;
  uncompressedBytes: number;
  fileCount: number;
  stripPrefix: string;
}

export type ExtractZipResult = InspectZipResult;

export interface ExtractZipProgress {
  extractedFiles: number;
  totalFiles: number;
  extractedBytes: number;
  totalBytes: number;
  percent: number;
}

export interface ExtractZipOptions {
  signal?: AbortSignal;
  expectedSha256?: string;
  maxCompressedBytes?: number;
  maxUncompressedBytes?: number;
  maxFileCount?: number;
}

function normalizeEntryPath(raw: string): string {
  // 统一反斜杠为正斜杠，去掉前导 ./
  const replaced = raw.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!replaced || replaced.includes('\0')) {
    throw new Error(`压缩包内包含非法路径：${raw}`);
  }
  if (replaced.startsWith('/') || /^[a-zA-Z]:/.test(replaced)) {
    throw new Error(`压缩包禁止包含绝对路径：${raw}`);
  }
  const parts = replaced.split('/');
  for (const seg of parts) {
    if (seg === '..') {
      throw new Error(`检测到不安全的路径穿越条目：${raw}`);
    }
  }
  return replaced;
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - MAX_EOCD_BYTES);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIGNATURE) {
      return i;
    }
  }
  throw new Error('无效的 ZIP 压缩包：未找到 End-of-Central-Directory 标记');
}

function parseCentralDirectoryEntry(header: Buffer, rawName: string): ZipEntryMeta | undefined {
  // 忽略 macOS Finder 产生的 __MACOSX 与 .DS_Store 噪声条目
  if (rawName.startsWith('__MACOSX/') || rawName === '__MACOSX' || rawName.endsWith('/.DS_Store') || rawName === '.DS_Store') {
    return undefined;
  }

  const normalizedName = normalizeEntryPath(rawName);
  const unixMode = (header.readUInt32LE(38) >>> 16) & 0o170000;
  if (unixMode === 0o120000) {
    throw new Error(`安全校验失败：压缩包禁止包含符号链接 (${rawName})`);
  }

  return {
    rawName,
    normalizedName,
    compressionMethod: header.readUInt16LE(10),
    compressedSize: header.readUInt32LE(20),
    uncompressedSize: header.readUInt32LE(24),
    localHeaderOffset: header.readUInt32LE(42),
    isDirectory: normalizedName.endsWith('/'),
    isSymlink: false,
  };
}

export function parseZipCentralDirectory(buf: Buffer): ZipEntryMeta[] {
  if (buf.length < 22) {
    throw new Error('无效的 ZIP 压缩包：文件过小');
  }
  const eocdOffset = findEocdOffset(buf);
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (cdOffset + cdSize > buf.length) {
    throw new Error('ZIP 中央目录越界，压缩包可能已损坏');
  }

  const entries: ZipEntryMeta[] = [];
  let offset = cdOffset;

  for (let i = 0; i < entryCount; i += 1) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== CD_SIGNATURE) {
      throw new Error('ZIP 中央目录头损坏');
    }
    const header = buf.subarray(offset, offset + 46);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);

    const nameStart = offset + 46;
    const rawName = buf.subarray(nameStart, nameStart + nameLen).toString('utf8');
    offset = nameStart + nameLen + extraLen + commentLen;

    const entry = parseCentralDirectoryEntry(header, rawName);
    if (entry) entries.push(entry);
  }

  return entries;
}

function readZipEntryData(buf: Buffer, entry: ZipEntryMeta, maxBytes: number): Buffer {
  const lh = entry.localHeaderOffset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== LOCAL_HEADER_SIGNATURE) {
    throw new Error(`ZIP 条目本地文件头损坏：${entry.rawName}`);
  }
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) {
    throw new Error(`ZIP 条目数据越界：${entry.rawName}`);
  }
  const rawSlice = buf.subarray(dataStart, dataEnd);

  if (entry.compressionMethod === 0) {
    if (rawSlice.length > maxBytes) {
      throw new Error(`ZIP 条目超出允许体积上限：${entry.rawName}`);
    }
    return Buffer.from(rawSlice);
  }
  if (entry.compressionMethod === 8) {
    const inflated = zlib.inflateRawSync(rawSlice, { maxOutputLength: maxBytes });
    return inflated;
  }
  throw new Error(`不支持的 ZIP 压缩算法 (${entry.compressionMethod})：${entry.rawName}`);
}

function detectStripPrefix(entries: ZipEntryMeta[]): string {
  const fileNames = entries.filter((e) => !e.isDirectory).map((e) => e.normalizedName);
  if (fileNames.includes('orbit.manifest.json')) {
    return '';
  }
  const manifestHits = fileNames.filter((name) => name.endsWith('/orbit.manifest.json'));
  if (manifestHits.length === 1) {
    const candidatePrefix = manifestHits[0]!.slice(0, -'orbit.manifest.json'.length);
    if (fileNames.every((name) => name.startsWith(candidatePrefix))) {
      return candidatePrefix;
    }
  }
  return '';
}

export function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function parseZipManifest(data: Buffer, files: ZipEntryMeta[], stripPrefix: string): OrbitAppManifest {
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(data.toString('utf8'));
  } catch {
    throw new Error('orbit.manifest.json 不是有效的 JSON 文件');
  }
  const manifest = OrbitAppManifestSchema.parse(manifestJson);

  const expectedEntryPath = `${stripPrefix}${manifest.entry.replace(/^\.\//, '')}`;
  if (!files.some((f) => f.normalizedName === expectedEntryPath)) {
    throw new Error(`压缩包中缺少入口文件：${manifest.entry}`);
  }
  return manifest;
}

export function inspectZipBundle(
  zipBuffer: Buffer,
  options: ExtractZipOptions = {},
): { info: InspectZipResult; entries: ZipEntryMeta[] } {
  const maxCompressed = options.maxCompressedBytes ?? MINIAPP_MAX_BUNDLE_BYTES;
  const maxUncompressed = options.maxUncompressedBytes ?? MINIAPP_MAX_UNCOMPRESSED_BYTES;
  const maxFileCount = options.maxFileCount ?? MINIAPP_MAX_FILE_COUNT;

  if (zipBuffer.length > maxCompressed) {
    throw new Error(
      `构建包体积 ${(zipBuffer.length / 1024 / 1024).toFixed(1)} MB 超出上限 ${(maxCompressed / 1024 / 1024).toFixed(0)} MB`,
    );
  }

  const sha256 = sha256Hex(zipBuffer);
  if (options.expectedSha256 && options.expectedSha256.toLowerCase() !== sha256) {
    throw new Error('构建包 SHA256 校验不匹配，已拒绝加载');
  }

  const entries = parseZipCentralDirectory(zipBuffer);
  const files = entries.filter((e) => !e.isDirectory);
  if (files.length === 0) {
    throw new Error('压缩包为空，未包含任何文件');
  }
  if (files.length > maxFileCount) {
    throw new Error(`压缩包文件数 (${files.length}) 超出上限 (${maxFileCount})`);
  }

  let declaredUncompressed = 0;
  for (const f of files) {
    declaredUncompressed += f.uncompressedSize;
    if (declaredUncompressed > maxUncompressed) {
      throw new Error('解压后总体积超出安全上限（防 Zip Bomb）');
    }
  }

  const stripPrefix = detectStripPrefix(entries);
  const manifestEntry = files.find(
    (e) => e.normalizedName === `${stripPrefix}orbit.manifest.json`,
  );
  if (!manifestEntry) {
    throw new Error('压缩包根目录缺少 orbit.manifest.json 清单文件');
  }

  const manifestBuf = readZipEntryData(zipBuffer, manifestEntry, MAX_MANIFEST_BYTES);
  const manifest = parseZipManifest(manifestBuf, files, stripPrefix);

  return {
    info: {
      manifest,
      sha256,
      compressedBytes: zipBuffer.length,
      uncompressedBytes: declaredUncompressed,
      fileCount: files.length,
      stripPrefix,
    },
    entries,
  };
}

/** 安全原子解压 ZIP 到目标目录（先解到临时目录再替换，避免半成品残留）。 */
export function extractZipBundleSafely(
  zipBuffer: Buffer,
  destDir: string,
  options: ExtractZipOptions = {},
): InspectZipResult {
  const { info, entries } = inspectZipBundle(zipBuffer, options);
  const maxUncompressed = options.maxUncompressedBytes ?? MINIAPP_MAX_UNCOMPRESSED_BYTES;

  const parentDir = path.dirname(destDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const stageDir = path.join(
    parentDir,
    `.stage-${path.basename(destDir)}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
  );
  fs.mkdirSync(stageDir, { recursive: true });

  const stageRoot = path.resolve(stageDir);
  const stagePrefix = `${stageRoot}${path.sep}`;
  let writtenBytes = 0;

  try {
    for (const entry of entries) {
      if (entry.isDirectory) continue;
      const rel = info.stripPrefix
        ? entry.normalizedName.slice(info.stripPrefix.length)
        : entry.normalizedName;
      if (!rel || rel.endsWith('/')) continue;

      const targetPath = path.resolve(stageRoot, rel);
      if (!targetPath.startsWith(stagePrefix)) {
        throw new Error(`解压目标路径越界：${entry.rawName}`);
      }

      const remaining = maxUncompressed - writtenBytes;
      if (remaining <= 0) {
        throw new Error('实际解压体积超出安全上限');
      }
      const data = readZipEntryData(zipBuffer, entry, remaining);
      writtenBytes += data.length;
      if (writtenBytes > maxUncompressed) {
        throw new Error('实际解压体积超出安全上限');
      }

      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, data);
    }

    fs.rmSync(destDir, { recursive: true, force: true });
    fs.renameSync(stageDir, destDir);
    return { ...info, uncompressedBytes: writtenBytes };
  } catch (err) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }
}

async function readZipFileAt(
  file: FileHandle, position: number, length: number, signal?: AbortSignal,
): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    signal?.throwIfAborted();
    const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset);
    if (bytesRead === 0) throw new Error('ZIP 文件意外截断');
    offset += bytesRead;
  }
  return buffer;
}

async function readZipFileDirectory(
  file: FileHandle,
  size: number,
  maxFileCount: number,
  maxUncompressed: number,
  signal?: AbortSignal,
): Promise<{ files: ZipEntryMeta[]; totalBytes: number; directoryStart: number }> {
  const tailStart = Math.max(0, size - MAX_EOCD_BYTES);
  const tail = await readZipFileAt(file, tailStart, size - tailStart, signal);
  const eocd = findEocdOffset(tail);
  const entryCount = tail.readUInt16LE(eocd + 10);
  const directoryStart = tail.readUInt32LE(eocd + 16);
  const directoryEnd = directoryStart + tail.readUInt32LE(eocd + 12);
  if (directoryEnd > tailStart + eocd) {
    throw new Error('ZIP 中央目录越界，压缩包可能已损坏');
  }

  const files: ZipEntryMeta[] = [];
  let totalBytes = 0;
  let offset = directoryStart;
  for (let index = 0; index < entryCount; index += 1) {
    signal?.throwIfAborted();
    if (offset + 46 > directoryEnd) throw new Error('ZIP 中央目录头损坏');
    const header = await readZipFileAt(file, offset, 46, signal);
    if (header.readUInt32LE(0) !== CD_SIGNATURE) throw new Error('ZIP 中央目录头损坏');

    const nameLength = header.readUInt16LE(28);
    const nameOffset = offset + 46;
    offset = nameOffset + nameLength + header.readUInt16LE(30) + header.readUInt16LE(32);
    if (offset > directoryEnd) throw new Error('ZIP 中央目录条目越界');

    const name = await readZipFileAt(file, nameOffset, nameLength, signal);
    const entry = parseCentralDirectoryEntry(header, name.toString('utf8'));
    if (!entry || entry.isDirectory) continue;

    files.push(entry);
    if (files.length > maxFileCount) {
      throw new Error(`压缩包文件数超出上限 (${maxFileCount})`);
    }
    totalBytes += entry.uncompressedSize;
    if (totalBytes > maxUncompressed) {
      throw new Error('解压后总体积超出安全上限（防 Zip Bomb）');
    }
  }
  return { files, totalBytes, directoryStart };
}

/** 流式解压到同级临时目录，校验通过后发布安装目录。 */
export async function extractZipFileSafelyAsync(
  zipFilePath: string,
  targetDir: string,
  options: ExtractZipOptions & {
    expectedAppId?: string;
    preverifiedSha256?: string;
    onProgress?: (progress: ExtractZipProgress) => void;
    onBeforeCommit?: (result: ExtractZipResult) => void | Promise<void>;
  } = {},
): Promise<ExtractZipResult> {
  const { signal } = options;
  signal?.throwIfAborted();
  const maxCompressed = options.maxCompressedBytes ?? MINIAPP_MAX_BUNDLE_BYTES;
  const maxUncompressed = options.maxUncompressedBytes ?? MINIAPP_MAX_UNCOMPRESSED_BYTES;
  const maxFileCount = options.maxFileCount ?? MINIAPP_MAX_FILE_COUNT;
  let file: fs.promises.FileHandle | undefined = await fs.promises.open(zipFilePath, 'r');
  try {
    signal?.throwIfAborted();
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 22) throw new Error('无效的 ZIP 压缩包');
    if (stat.size > maxCompressed) {
      throw new Error(`构建包体积超出上限 ${Math.round(maxCompressed / 1024 / 1024)} MB`);
    }

    signal?.throwIfAborted();
    let sha256 = options.preverifiedSha256?.toLowerCase();
    if (!sha256) {
      const hash = crypto.createHash('sha256');
      await pipeline(fs.createReadStream(zipFilePath), new Writable({
        write(chunk: Buffer, _encoding, callback) {
          hash.update(chunk);
          callback();
        },
      }), { signal });
      sha256 = hash.digest('hex');
    }
    if (options.expectedSha256 && options.expectedSha256.toLowerCase() !== sha256) {
      throw new Error('构建包 SHA256 校验不匹配，已拒绝加载');
    }

    const { files, totalBytes, directoryStart } = await readZipFileDirectory(
      file, stat.size, maxFileCount, maxUncompressed, signal,
    );
    signal?.throwIfAborted();
    const stripPrefix = detectStripPrefix(files);
    const manifestEntry = files.find((entry) => entry.normalizedName === `${stripPrefix}orbit.manifest.json`);
    if (!manifestEntry) throw new Error('压缩包根目录缺少 orbit.manifest.json 清单文件');

    const parentDir = path.dirname(path.resolve(targetDir));
    await fs.promises.mkdir(parentDir, { recursive: true });
    const stageDir = await fs.promises.mkdtemp(path.join(parentDir, '.stage-'));
    const stagePrefix = `${stageDir}${path.sep}`;
    let extractedFiles = 0;
    let extractedBytes = 0;
    let lastProgressAt = 0;

    const reportProgress = (force = false) => {
      if (!options.onProgress) return;
      const now = performance.now();
      if (!force && now - lastProgressAt < 150) return;
      lastProgressAt = now;
      const fraction = totalBytes ? extractedBytes / totalBytes : extractedFiles / files.length;
      options.onProgress({
        extractedFiles,
        totalFiles: files.length,
        extractedBytes,
        totalBytes,
        percent: extractedFiles === files.length ? 100 : Math.min(99, Math.floor(fraction * 100)),
      });
    };

    const extractEntry = async (entry: ZipEntryMeta): Promise<string> => {
      signal?.throwIfAborted();
      const rel = entry.normalizedName.slice(stripPrefix.length);
      const destPath = path.resolve(stageDir, rel);
      if (!destPath.startsWith(stagePrefix) || (process.platform === 'win32' && /:|[. ](?:\/|$)/.test(rel))) {
        throw new Error(`解压目标路径越界：${entry.rawName}`);
      }
      if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
        throw new Error(`不支持的 ZIP 压缩算法 (${entry.compressionMethod})：${entry.rawName}`);
      }

      const localOffset = entry.localHeaderOffset;
      if (localOffset + 30 > directoryStart) throw new Error(`ZIP 本地文件头越界：${entry.rawName}`);
      const header = await readZipFileAt(file!, localOffset, 30, signal);
      if (header.readUInt32LE(0) !== LOCAL_HEADER_SIGNATURE) {
        throw new Error(`ZIP 条目本地文件头损坏：${entry.rawName}`);
      }
      const start = localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      const end = start + entry.compressedSize;
      if (end > directoryStart) throw new Error(`ZIP 条目数据越界：${entry.rawName}`);

      await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
      signal?.throwIfAborted();
      const source = entry.compressedSize === 0
        ? Readable.from([])
        : fs.createReadStream(zipFilePath, { start, end: end - 1 });
      let entryBytes = 0;
      const countBytes = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          entryBytes += chunk.length;
          extractedBytes += chunk.length;
          if (extractedBytes > maxUncompressed) {
            callback(new Error('实际解压体积超出安全上限'));
          } else if (entry === manifestEntry && entryBytes > MAX_MANIFEST_BYTES) {
            callback(new Error('orbit.manifest.json 超出允许体积上限'));
          } else {
            try {
              reportProgress();
            } catch (error) {
              callback(error as Error);
              return;
            }
            callback(null, chunk);
          }
        },
      });
      const output = fs.createWriteStream(destPath, { flags: 'wx' });
      if (entry.compressionMethod === 8) {
        await pipeline(source, zlib.createInflateRaw(), countBytes, output, { signal });
      } else {
        await pipeline(source, countBytes, output, { signal });
      }
      if (entryBytes !== entry.uncompressedSize) {
        throw new Error(`ZIP 条目实际解压体积与声明不一致：${entry.rawName}`);
      }
      extractedFiles += 1;
      if (extractedFiles < files.length) reportProgress();
      return destPath;
    };

    let backupDir: string | undefined;
    let swapped = false;
    try {
      signal?.throwIfAborted();
      reportProgress(true);
      const manifestPath = await extractEntry(manifestEntry);
      signal?.throwIfAborted();
      const manifest = parseZipManifest(await fs.promises.readFile(manifestPath, { signal }), files, stripPrefix);
      if (options.expectedAppId && manifest.id !== options.expectedAppId) {
        throw new Error(
          `构建包内 manifest.id (${manifest.id}) 与目标应用 (${options.expectedAppId}) 不一致`,
        );
      }
      for (const entry of files) {
        signal?.throwIfAborted();
        if (entry !== manifestEntry) await extractEntry(entry);
      }

      // Close source ZIP handle before commit hook so callers can delete temp ZIP on Windows.
      await file.close();
      file = undefined;

      reportProgress(true);
      signal?.throwIfAborted();
      const targetStat = await fs.promises.lstat(targetDir).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      signal?.throwIfAborted();
      if (targetStat) {
        const backupPath = `${targetDir}.backup-${crypto.randomBytes(6).toString('hex')}`;
        await fs.promises.rename(targetDir, backupPath);
        backupDir = backupPath;
      }
      signal?.throwIfAborted();
      await fs.promises.rename(stageDir, targetDir);
      swapped = true;
      signal?.throwIfAborted();
      const result: ExtractZipResult = {
        manifest,
        sha256,
        compressedBytes: stat.size,
        uncompressedBytes: extractedBytes,
        fileCount: files.length,
        stripPrefix,
      };
      if (options.onBeforeCommit) {
        await options.onBeforeCommit(result);
      }
      if (backupDir) {
        await fs.promises.rm(backupDir, { recursive: true, force: true }).catch(() => {});
        backupDir = undefined;
      }
      return result;
    } catch (error) {
      await fs.promises.rm(swapped ? targetDir : stageDir, { recursive: true, force: true }).catch(() => {});
      if (backupDir) await fs.promises.rename(backupDir, targetDir).catch(() => {});
      throw error;
    }
  } finally {
    if (file) await file.close();
  }
}
