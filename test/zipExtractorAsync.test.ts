import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractZipFileSafelyAsync, sha256Hex, type ExtractZipProgress } from '../electron/miniapp/zipExtractor';
import { buildTestZip, VALID_MANIFEST } from './helpers/miniappZip';

async function withZipFile(zip: Buffer, run: (zipPath: string, destDir: string) => Promise<void>): Promise<void> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-zip-async-'));
  const zipPath = path.join(dir, 'bundle.zip');
  try {
    await fs.promises.writeFile(zipPath, zip);
    await run(zipPath, path.join(dir, 'install'));
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

describe('extractZipFileSafelyAsync', () => {
  test('extracts DEFLATE, STORED, and empty entries and reports progress', async () => {
    const html = '<h1>ok</h1>';
    const asset = Buffer.from([1, 2, 3, 4]);
    const totalBytes = Buffer.byteLength(VALID_MANIFEST) + Buffer.byteLength(html) + asset.length;
    const zip = buildTestZip([
      { name: 'my-folder/orbit.manifest.json', content: VALID_MANIFEST, deflate: true },
      { name: 'my-folder/index.html', content: html, deflate: true },
      { name: 'my-folder/Build/game.wasm', content: asset },
      { name: 'my-folder/empty.txt', content: '' },
    ]);
    const expectedSha256 = sha256Hex(zip);

    await withZipFile(zip, async (zipPath, destDir) => {
      const progress: ExtractZipProgress[] = [];
      const result = await extractZipFileSafelyAsync(zipPath, destDir, {
        expectedSha256,
        preverifiedSha256: expectedSha256.toUpperCase(),
        maxUncompressedBytes: totalBytes,
        onProgress: (event) => progress.push(event),
      });
      expect(result.manifest.id).toBe('demo-game');
      expect(result.sha256).toBe(expectedSha256);
      expect(result.stripPrefix).toBe('my-folder/');
      expect(result.uncompressedBytes).toBe(totalBytes);
      expect(await fs.promises.readFile(path.join(destDir, 'index.html'), 'utf8')).toBe(html);
      expect(await fs.promises.readFile(path.join(destDir, 'Build', 'game.wasm'))).toEqual(asset);
      expect((await fs.promises.stat(path.join(destDir, 'empty.txt'))).size).toBe(0);
      expect(progress[0]).toEqual({ extractedFiles: 0, extractedBytes: 0, totalFiles: 4, totalBytes, percent: 0 });
      expect(progress.at(-1)).toEqual({ extractedFiles: 4, extractedBytes: totalBytes, totalFiles: 4, totalBytes, percent: 100 });
    });
  });

  test('rejects a mismatched SHA256, including a mismatched preverified digest', async () => {
    const zip = buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: 'index.html', content: '<h1>ok</h1>' },
    ]);
    await withZipFile(zip, async (zipPath, destDir) => {
      const expectedSha256 = '0'.repeat(64);
      await expect(extractZipFileSafelyAsync(zipPath, destDir, { expectedSha256 })).rejects.toThrow(/SHA256/);
      await expect(extractZipFileSafelyAsync(zipPath, destDir, {
        expectedSha256,
        preverifiedSha256: sha256Hex(zip),
      })).rejects.toThrow(/SHA256/);
      expect(fs.existsSync(destDir)).toBe(false);
    });
  });

  test('rejects Zip Slip paths before writing files', async () => {
    const zip = buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: '../outside.txt', content: 'outside' },
    ]);
    await withZipFile(zip, async (zipPath, destDir) => {
      await expect(extractZipFileSafelyAsync(zipPath, destDir)).rejects.toThrow(/路径穿越/);
      expect(await fs.promises.readdir(path.dirname(destDir))).toEqual(['bundle.zip']);
    });
  });

  test('enforces the uncompressed byte limit even when ZIP metadata understates the output', async () => {
    const zip = buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: 'index.html', content: Buffer.alloc(256 * 1024), deflate: true, declaredSize: 1 },
    ]);
    await withZipFile(zip, async (zipPath, destDir) => {
      await expect(extractZipFileSafelyAsync(zipPath, destDir, { maxUncompressedBytes: 32 * 1024 }))
        .rejects.toThrow(/实际解压体积超出安全上限/);
      expect(await fs.promises.readdir(path.dirname(destDir))).toEqual(['bundle.zip']);
    });
  });
});
