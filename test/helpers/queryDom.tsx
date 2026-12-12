import { Window } from 'happy-dom';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { flush } from './orbitQueries';

export function setupDom() {
  const dom = new Window({ url: 'http://localhost/' });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: dom });
  for (const key of Object.getOwnPropertyNames(dom)) {
    if (/^HTML|^SVG/.test(key) || ['Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'Node', 'Element', 'MutationObserver', 'DOMRect', 'CSS', 'ShadowRoot'].includes(key)) {
      Object.defineProperty(globalThis, key, { configurable: true, value: dom[key] });
    }
  }
  Object.assign(globalThis, { document: dom.document, ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom), IS_REACT_ACT_ENVIRONMENT: true });
}

export async function mount(node: ReactNode) {
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  const render = (next: ReactNode) => act(async () => { root.render(next); await flush(); });
  await render(node);
  return { el, render, unmount: () => act(async () => { root.unmount(); el.remove(); }) };
}

