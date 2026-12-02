import { expect, spyOn, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MiniAppPackageManager } from '../electron/miniapp/packageManager';
import { LocalDB } from '../electron/storage/localDb';
import type { MiniAppInstallProgress } from '../src/shared/miniapp';
import { buildTestZip, VALID_MANIFEST } from './helpers/miniappZip';

const request = {
  appId: 'demo-game',
  version: '1.0.0',
  bundleUrl: 'https://example.com/demo-game.zip',
};
const zip = new Uint8Array(buildTestZip([
  { name: 'orbit.manifest.json', content: VALID_MANIFEST },
  { name: 'index.html', content: '<h1>ok</h1>', deflate: true },
]));

async function withPackageManager(
  run: (manager: MiniAppPackageManager, db: LocalDB, appsDir: string) => Promise<void>,
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-install-race-'));
  const db = new LocalDB(dir, ':memory:');
  const manager = new MiniAppPackageManager(dir, db, []);
  try {
    await run(manager, db, path.join(dir, 'mini-apps'));
  } finally {
    db.close();
    fs.rmSync(dir, { force: true, recursive: true });
  }
}

test('clearAllCache cancels active and queued installs and holds retries until cleanup', async () => {
  await withPackageManager(async (manager, db, appsDir) => {
    const tempZip = path.join(appsDir, request.appId, `${request.version}.download.tmp`);
    const zipOpened = Promise.withResolvers<void>();
    const removeStarted = Promise.withResolvers<void>();
    const finishRemoving = Promise.withResolvers<void>();
    const originalCreateWriteStream = fs.createWriteStream.bind(fs);
    const originalRm = fs.promises.rm.bind(fs.promises);
    const writes = spyOn(fs, 'createWriteStream').mockImplementation((file, options) => {
      const stream = originalCreateWriteStream(file, options);
      if (file === tempZip) stream.once('open', zipOpened.resolve);
      return stream;
    });
    const removes = spyOn(fs.promises, 'rm').mockImplementation(async (file, options) => {
      if (file === tempZip) {
        removeStarted.resolve();
        await finishRemoving.promise;
      }
      return originalRm(file, options);
    });
    const signals: AbortSignal[] = [];
    const download = spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      signals.push(init!.signal!);
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(zip);
        },
      }));
    });
    const upsert = spyOn(db, 'upsertInstalledApp');
    const terminalEvents: MiniAppInstallProgress[] = [];
    const reportProgress = (event: MiniAppInstallProgress) => {
      if (event.stage === 'error' || event.stage === 'done') terminalEvents.push(event);
    };
    const otherAppStarted = Promise.withResolvers<void>();
    try {
      const installs = Promise.allSettled([
        manager.ensureRemoteInstalled(request, reportProgress),
        manager.ensureRemoteInstalled(request, reportProgress),
        manager.ensureRemoteInstalled(
          { ...request, appId: 'other-game' },
          (event) => {
            if (event.stage === 'downloading') otherAppStarted.resolve();
            reportProgress(event);
          },
        ),
      ]);
      await Promise.all([zipOpened.promise, otherAppStarted.promise]);
      expect(fs.existsSync(tempZip)).toBe(true);

      const clear = manager.clearAllCache();
      download.mockImplementation(async () => new Response(zip));
      const retry = manager.ensureRemoteInstalled(request);
      await removeStarted.promise;

      expect(signals).toHaveLength(2);
      expect(signals.every((signal) => signal.aborted)).toBe(true);
      expect(download).toHaveBeenCalledTimes(2);
      expect(fs.existsSync(tempZip)).toBe(true);
      expect(upsert).not.toHaveBeenCalled();

      finishRemoving.resolve();
      await clear;
      expect(fs.readdirSync(appsDir)).toEqual([]);
      expect(db.listInstalledApps()).toEqual([]);
      expect((await installs).map(({ status }) => status)).toEqual(['rejected', 'rejected', 'rejected']);
      expect(terminalEvents.map(({ stage }) => stage)).toEqual(['error', 'error', 'error']);
      expect(await retry).toMatchObject({ appId: request.appId });
      expect(upsert).toHaveBeenCalledTimes(1);
    } finally {
      finishRemoving.resolve();
      await manager.clearAllCache();
      upsert.mockRestore();
      download.mockRestore();
      removes.mockRestore();
      writes.mockRestore();
    }
  });
});

test('uninstall waits for cleanup when an install has published its directory', async () => {
  await withPackageManager(async (manager, db, appsDir) => {
    const appDir = path.join(appsDir, request.appId);
    const installDir = path.join(appDir, request.version);
    const published = Promise.withResolvers<void>();
    const finishPublishing = Promise.withResolvers<void>();
    const originalRename = fs.promises.rename.bind(fs.promises);
    const rename = spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      await originalRename(from, to);
      if (to === installDir) {
        published.resolve();
        await finishPublishing.promise;
      }
    });
    const upsert = spyOn(db, 'upsertInstalledApp');
    const download = spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(zip));
    let filesAtError: string[] | undefined;
    try {
      const install = manager.ensureRemoteInstalled(request, (event) => {
        if (event.stage === 'error') filesAtError = fs.readdirSync(appDir);
      });
      const settled = Promise.allSettled([install]);
      await published.promise;
      expect(fs.existsSync(path.join(installDir, 'index.html'))).toBe(true);

      const uninstall = manager.uninstall(request.appId);
      finishPublishing.resolve();
      await uninstall;
      expect(await settled).toEqual([
        { status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('安装已取消') }) },
      ]);

      expect(filesAtError).toEqual([]);
      expect(upsert).not.toHaveBeenCalled();
      expect(db.listInstalledApps()).toEqual([]);
      expect(fs.readdirSync(appsDir)).toEqual([]);
    } finally {
      finishPublishing.resolve();
      await manager.clearAllCache();
      upsert.mockRestore();
      download.mockRestore();
      rename.mockRestore();
    }
  });
});
