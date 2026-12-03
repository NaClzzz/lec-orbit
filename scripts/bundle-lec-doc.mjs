/**
 * 将本地 apps/lec-doc/apps/lec-doc 前端构建产物拷贝到 apps/lec-orbit/resources/lec-doc-dist，
 * 供 Orbit 打包（electron-builder extraResources）内置离线秒开。
 *
 * 构建流程与 CI（.github/workflows/release.yml 的 build-lec-doc 作业）保持一致：
 * 优先在 apps/lec-doc/deploy/lec-doc 工作区通过 pnpm 依次构建共享包（base-formula、editor-ext）
 * 与 client（注入 LEC_ORBIT_BUILD=true），避免共享包产物过期或缺失导致打包失败。
 */
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const orbitRoot = path.resolve(__dirname, '..');
const lecDocWorkspaceDir = path.resolve(orbitRoot, '../lec-doc/deploy/lec-doc');
const lecDocClientDir = path.resolve(orbitRoot, '../lec-doc/apps/lec-doc');
const lecDocDistDir = path.join(lecDocClientDir, 'dist');
const targetDir = path.join(orbitRoot, 'resources', 'lec-doc-dist');

const allowMissing = process.argv.includes('--allow-missing');
const skipIfPresent = process.argv.includes('--skip-if-present');

if (skipIfPresent && fs.existsSync(path.join(targetDir, 'index.html'))) {
  console.info(`[bundle:doc] 检测到已存在的内置 LecDoc 产物，跳过重复构建：${targetDir}`);
  process.exit(0);
}

if (!fs.existsSync(lecDocClientDir)) {
  if (allowMissing) {
    fs.mkdirSync(targetDir, { recursive: true });
    console.warn(`[bundle:doc] 未检测到本地 LecDoc 仓库，已创建占位目录（运行时将自动回退远程模式）：${targetDir}`);
    process.exit(0);
  }
  console.error(`[bundle:doc] 未找到本地 LecDoc 前端目录: ${lecDocClientDir}`);
  process.exit(1);
}

function hasPnpm() {
  const probe = spawnSync('pnpm', ['--version'], { stdio: 'ignore', shell: process.platform === 'win32' });
  return probe.status === 0;
}

const skipBuild = process.argv.includes('--skip-build');
if (!skipBuild || !fs.existsSync(path.join(lecDocDistDir, 'index.html'))) {
  const buildEnv = {
    ...process.env,
    APP_URL: process.env.APP_URL || 'https://doc.lecspace.top',
    LEC_SSO_ISSUER: process.env.LEC_SSO_ISSUER || 'https://sso.lecspace.top/oidc',
    LEC_ORBIT_BUILD: 'true',
    NODE_OPTIONS: process.env.NODE_OPTIONS || '--max-old-space-size=4096',
  };

  if (fs.existsSync(path.join(lecDocWorkspaceDir, 'package.json')) && hasPnpm()) {
    console.info('[bundle:doc] 正在按工作区顺序构建新版 LecDoc（base-formula -> editor-ext -> client）...');
    execSync(
      'pnpm --filter @docmost/base-formula build && pnpm --filter @docmost/editor-ext build && pnpm --filter client build',
      {
        cwd: lecDocWorkspaceDir,
        stdio: 'inherit',
        env: buildEnv,
      },
    );
  } else {
    console.info('[bundle:doc] 未检测到 pnpm 工作区环境，回退直接构建本地 LecDoc 前端 (vite build)...');
    const viteBin = path.join(lecDocClientDir, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite');
    const buildCmd = fs.existsSync(viteBin) ? `"${viteBin}" build` : 'npx vite build';
    execSync(buildCmd, {
      cwd: lecDocClientDir,
      stdio: 'inherit',
      env: buildEnv,
    });
  }
}

const indexHtmlPath = path.join(lecDocDistDir, 'index.html');
const assetsDirPath = path.join(lecDocDistDir, 'assets');
if (!fs.existsSync(indexHtmlPath) || !fs.existsSync(assetsDirPath)) {
  console.error(`[bundle:doc] 构建产物不完整（缺少 index.html 或 assets/）: ${lecDocDistDir}`);
  process.exit(1);
}

fs.rmSync(targetDir, { recursive: true, force: true });
fs.mkdirSync(path.dirname(targetDir), { recursive: true });
fs.cpSync(lecDocDistDir, targetDir, { recursive: true });
console.info(`[bundle:doc] 已同步新版 LecDoc 静态包 -> ${targetDir}`);
