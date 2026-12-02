import { describe, expect, spyOn, test } from 'bun:test';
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

  test('aborts an open entry stream and removes the staging directory', async () => {
    const zip = buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: 'index.html', content: Buffer.alloc(256 * 1024), deflate: true },
    ]);

    await withZipFile(zip, async (zipPath, destDir) => {
      const controller = new AbortController();
      const originalCreateWriteStream = fs.createWriteStream.bind(fs);
      const writes = spyOn(fs, 'createWriteStream').mockImplementation((file, options) => {
        const stream = originalCreateWriteStream(file, options);
        if (path.basename(String(file)) === 'index.html') {
          stream.once('open', () => controller.abort());
        }
        return stream;
      });
      try {
        await expect(extractZipFileSafelyAsync(zipPath, destDir, { signal: controller.signal }))
          .rejects.toHaveProperty('name', 'AbortError');
        expect(await fs.promises.readdir(path.dirname(destDir))).toEqual(['bundle.zip']);
      } finally {
        writes.mockRestore();
      }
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

  test('validates expectedAppId in staging and preserves previous install on mismatch', async () => {
    const goodZip = buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: 'index.html', content: '<h1>v1-good</h1>' },
    ]);
    const wrongAppManifest = VALID_MANIFEST.replace('"demo-game"', '"other-game"');
    const wrongAppZip = buildTestZip([
      { name: 'orbit.manifest.json', content: wrongAppManifest },
      { name: 'index.html', content: '<h1>wrong-app</h1>' },
    ]);

    await withZipFile(goodZip, async (goodZipPath, destDir) => {
      await extractZipFileSafelyAsync(goodZipPath, destDir, { expectedAppId: 'demo-game' });
      expect(await fs.promises.readFile(path.join(destDir, 'index.html'), 'utf8')).toBe('<h1>v1-good</h1>');

      const wrongZipPath = path.join(path.dirname(goodZipPath), 'wrong.zip');
      await fs.promises.writeFile(wrongZipPath, wrongAppZip);
      await expect(extractZipFileSafelyAsync(wrongZipPath, destDir, { expectedAppId: 'demo-game' }))
        .rejects.toThrow(/manifest\.id/);

      // Previous working install MUST still exist intact
      expect(fs.existsSync(destDir)).toBe(true);
      expect(await fs.promises.readFile(path.join(destDir, 'index.html'), 'utf8')).toBe('<h1>v1-good</h1>');
    });
  });

  test('restores previous install directory if swap rename fails', async () => {
    const v1Zip = buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: 'index.html', content: '<h1>v1-working</h1>' },
    ]);
    const v2Zip = buildTestZip([
      { name: 'orbit.manifest.json', content: VALID_MANIFEST },
      { name: 'index.html', content: '<h1>v2-new</h1>' },
    ]);

    await withZipFile(v1Zip, async (v1Path, destDir) => {
      await extractZipFileSafelyAsync(v1Path, destDir, { expectedAppId: 'demo-game' });
      const v2Path = path.join(path.dirname(v1Path), 'v2.zip');
      await fs.promises.writeFile(v2Path, v2Zip);

      const originalRename = fs.promises.rename.bind(fs.promises);
      let renameCall = 0;
      const renameSpy = spyOn(fs.promises, 'rename').mockImplementation(async (oldPath, newPath) => {
        renameCall += 1;
        // 1st rename moves targetDir -> backupDir; fail 2nd rename (stageDir -> targetDir)
        if (renameCall === 2) {
          throw new Error('simulated swap rename failure');
        }
        return originalRename(oldPath, newPath);
      });
      try {
        await expect(extractZipFileSafelyAsync(v2Path, destDir, { expectedAppId: 'demo-game' }))
          .rejects.toThrow(/simulated swap rename failure/);
        expect(fs.existsSync(destDir)).toBe(true);
        expect(await fs.promises.readFile(path.join(destDir, 'index.html'), 'utf8')).toBe('<h1>v1-working</h1>');
      } finally {
        renameSpy.mockRestore();
      }
    });
  });
});
