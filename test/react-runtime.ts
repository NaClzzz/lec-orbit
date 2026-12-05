import { mock } from 'bun:test';
import { createRequire } from 'node:module';

const orbit = createRequire(import.meta.url);
const ui = createRequire(orbit.resolve('@lec-space/ui/engine'));

// Bun 的 SSR 测试直接执行组件库源码，与 Vite 渲染进程一样复用宿主的 React 实例。
for (const name of ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom']) {
  const runtime = orbit(name);
  const path = ui.resolve(name);
  if (path !== orbit.resolve(name)) mock.module(path, () => runtime);
}
