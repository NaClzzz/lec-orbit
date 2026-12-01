// Run with: bun run test:e2e:invites (requires a desktop session).
// The fixture loads the production card and design system; no SSO account is used.
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'electron';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const suite = process.argv[2] === 'responsive-panels' ? 'responsive-panels' : 'invite-ui';
const profile = await mkdtemp(path.join(tmpdir(), `orbit-${suite}-`));
const server = await createServer({ configFile: false, plugins: [react()],
  resolve: { alias: { '@': path.resolve('src'), '@shared': path.resolve('src/shared') }, dedupe: ['react', 'react-dom'] },
  server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
try {
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}/test/e2e/${suite}/index.html`;
  const args = [`--user-data-dir=${profile}`, `test/e2e/${suite}/check.cjs`, url];
  if (process.env.ORBIT_E2E_NO_SANDBOX === '1') args.unshift('--no-sandbox');
  const child = spawn(electron, args, { stdio: 'inherit' });
  const timer = setTimeout(() => child.kill(), 60000);
  try { process.exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject); child.on('exit', code => resolve(code ?? 1));
  }); } finally { clearTimeout(timer); }
} finally {
  await server.close();
  await rm(profile, {recursive: true, force: true, maxRetries: 5});
}
