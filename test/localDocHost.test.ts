import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { LocalDocHost as DocHost } from '../electron/doc/localDocHost';

mock.module('electron', () => ({
  BrowserWindow: class {},
  nativeTheme: { shouldUseDarkColors: false },
  powerMonitor: {},
  session: {},
  shell: {},
}));
const { LocalDocHost } = await import('../electron/doc/localDocHost');

const DOC_PATH = '/wiki/AbC123xYz9';
const ASSET_PATH = '/assets/app.js';
const ASSET_BODY = 'console.log("LecDoc");';
const UPSTREAM_HTML = '<script>window.CONFIG={"FILE_UPLOAD_SIZE_LIMIT":"120mb","FILE_IMPORT_SIZE_LIMIT":"500mb","COLLAB_URL":"wss://doc.lecspace.top/collab"};</script>';

let upstream: http.Server | undefined;
let host: DocHost | undefined;
let distDir: string | undefined;
let devUrl: string | undefined;

beforeEach(() => {
  devUrl = process.env.ORBIT_DOC_DEV_URL;
  delete process.env.ORBIT_DOC_DEV_URL;
});

afterEach(async () => {
  host?.stop();
  host = undefined;
  if (upstream) {
    const closed = once(upstream, 'close');
    upstream.close();
    upstream.closeAllConnections();
    await closed;
    upstream = undefined;
  }
  if (distDir) {
    fs.rmSync(distDir, { recursive: true, force: true });
    distDir = undefined;
  }
  if (devUrl !== undefined) process.env.ORBIT_DOC_DEV_URL = devUrl;
});

async function startHost(initialConfigWaitTimeoutMs: number, handleUpstream: http.RequestListener): Promise<string> {
  distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-local-doc-host-'));
  fs.writeFileSync(path.join(distDir, 'index.html'), '<html><head></head><body><!--window-config--></body></html>');
  fs.mkdirSync(path.join(distDir, 'assets'));
  fs.writeFileSync(path.join(distDir, ASSET_PATH), ASSET_BODY);

  upstream = http.createServer(handleUpstream);
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('临时上游未监听 TCP 端口');

  host = new LocalDocHost({
    distDir,
    upstreamUrl: `http://127.0.0.1:${address.port}`,
    initialConfigWaitTimeoutMs,
    upstreamConfigRequestTimeoutMs: 2_000,
  });
  const { mode, origin } = await host.start();
  expect(mode).toBe('bundled');
  return origin;
}

async function readLocal(origin: string, pathname = DOC_PATH): Promise<string> {
  const response = await fetch(`${origin}${pathname}`, { signal: AbortSignal.timeout(2_000) });
  expect(response.status).toBe(200);
  return response.text();
}

function expectLimits(html: string, upload: string, importLimit: string): void {
  expect(html).toContain(`"FILE_UPLOAD_SIZE_LIMIT":"${upload}"`);
  expect(html).toContain(`"FILE_IMPORT_SIZE_LIMIT":"${importLimit}"`);
  expect(html).not.toContain('COLLAB_URL');
}

test('上游快速响应时首次打开文档即注入线上上传和导入上限', async () => {
  const origin = await startHost(300, async (_req, res) => {
    await delay(20);
    res.end(UPSTREAM_HTML);
  });

  const startedAt = performance.now();
  expectLimits(await readLocal(origin), '120mb', '500mb');
  expect(performance.now() - startedAt).toBeLessThan(250);
});

test('上游响应超过短等待时先用默认上限，后续加载复用原请求取得的配置', async () => {
  const upstreamResponse = Promise.withResolvers<http.ServerResponse>();
  const origin = await startHost(300, (_req, res) => upstreamResponse.resolve(res));

  const firstStartedAt = performance.now();
  expectLimits(await readLocal(origin), '50mb', '200mb');
  expect(performance.now() - firstStartedAt).toBeLessThan(1_000);

  // 两次加载期间上游始终未发送响应，第二次加载应直接复用已结束的等待。
  const secondStartedAt = performance.now();
  expectLimits(await readLocal(origin), '50mb', '200mb');
  expect(performance.now() - secondStartedAt).toBeLessThan(200);

  const res = await upstreamResponse.promise;
  res.end(UPSTREAM_HTML);

  const deadline = performance.now() + 500;
  let html = await readLocal(origin);
  while (
    performance.now() < deadline &&
    (!html.includes('"FILE_UPLOAD_SIZE_LIMIT":"120mb"') || !html.includes('"FILE_IMPORT_SIZE_LIMIT":"500mb"'))
  ) {
    await delay(10);
    html = await readLocal(origin);
  }
  expectLimits(html, '120mb', '500mb');
});

test('上游返回 HTTP 500 时立即使用默认上限', async () => {
  const origin = await startHost(600, (_req, res) => {
    res.writeHead(500);
    res.end();
  });

  const startedAt = performance.now();
  expectLimits(await readLocal(origin), '50mb', '200mb');
  expect(performance.now() - startedAt).toBeLessThan(250);
});

test('配置请求未完成时静态资源立即返回，停止宿主会关闭上游连接', async () => {
  const upstreamResponse = Promise.withResolvers<http.ServerResponse>();
  const origin = await startHost(600, (_req, res) => upstreamResponse.resolve(res));
  const upstreamRes = await upstreamResponse.promise;

  const startedAt = performance.now();
  expect(await readLocal(origin, ASSET_PATH)).toBe(ASSET_BODY);
  expect(performance.now() - startedAt).toBeLessThan(200);

  const closed = once(upstreamRes.req.socket, 'close');
  host?.stop();
  await closed;
  expect(performance.now() - startedAt).toBeLessThan(400);
});

test('显式指定的空产物目录回退到远程模式', async () => {
  distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-local-doc-host-empty-'));
  const upstreamUrl = 'https://doc.lecspace.top';
  host = new LocalDocHost({ distDir, upstreamUrl });

  expect(await host.start()).toEqual({ mode: 'remote', origin: upstreamUrl });
  expect(host.getLocalOrigin()).toBeNull();
});

test.each([
  ['空字符串', ''],
  ['纯空白', ' \t '],
])('%s作为产物路径时直接回退到远程模式', async (_label, invalidDistDir) => {
  const upstreamUrl = 'http://127.0.0.1:1';
  host = new LocalDocHost({ distDir: invalidDistDir, upstreamUrl });
  const stat = spyOn(fs, 'statSync');

  try {
    expect(await host.start()).toEqual({ mode: 'remote', origin: upstreamUrl });
    expect(stat).not.toHaveBeenCalled();
  } finally {
    stat.mockRestore();
  }
});
