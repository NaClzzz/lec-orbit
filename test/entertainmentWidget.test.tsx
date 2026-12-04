import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { HomeWidgetContent, type HomeWidgetRenderContext } from '../src/pages/punch-today/HomeWidgetCards';

function render(week: string, time: string) {
  const ctx = { nowMs: Date.parse(time), cardGame: { week, entertainmentSeconds: 7200, giftDraws: 3 } } as HomeWidgetRenderContext;
  return renderToStaticMarkup(<HomeWidgetContent placement={{ id: 'entertainment-time', x: 0, y: 0, w: 3, h: 1 }} ctx={ctx} />);
}

test('上海周一零点停止展示上周缓存，新周数据到达后恢复时长与抽数', () => {
  const before = render('2026-11-30', '2026-12-06T15:59:59Z');
  expect(before).toContain('+2 小时');
  const after = render('2026-11-30', '2026-12-06T16:00:00Z');
  expect(after).toContain('待同步');
  expect(after).not.toContain('+2 小时');
  expect(after).not.toContain('3 次');
  const refreshed = render('2026-12-07', '2026-12-06T16:00:01Z');
  expect(refreshed).toContain('+2 小时');
  expect(refreshed).toContain('3 次');
});
