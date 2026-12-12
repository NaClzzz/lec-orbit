import 'reflect-metadata';
import { expect, test } from 'bun:test';
import { WebSocket } from 'ws';
import { RealtimeHub } from '../src/modules/realtime/realtime.hub.js';

function connect(hub: RealtimeHub, user: string) {
  const messages: { type: string; payload: unknown; seq?: number; domain?: string }[] = [];
  const socket = {
    on() {},
    readyState: WebSocket.OPEN,
    send(raw: string) {
      messages.push(JSON.parse(raw));
    },
  };
  (hub as unknown as { registerClient(user: string, socket: unknown): void }).registerClient(user, socket);
  return messages;
}
test('广播和定向事件保留原载荷，其他用户不会收到私有消息', async () => {
  const hub = new RealtimeHub({} as never, {} as never);
  const a = connect(hub, '甲'),
    b = connect(hub, '乙');
  const pub = { type: 'announcement.created', payload: { id: '公开' } },
    priv = { type: 'notification.created', payload: { id: '私有' } };
  await hub.pushToUser('甲', priv);
  await hub.broadcast(pub);
  const legacy = (frames: typeof a) =>
    frames.filter((e) => e.type !== 'orbit.ready').map(({ type, payload }) => ({ type, payload }));
  expect(legacy(a)).toEqual([priv, pub]);
  expect(legacy(b)).toEqual([pub]);
});

test('每条连接按域独立编号，定向消息与其他域不造成虚假跳号', async () => {
  const hub = new RealtimeHub({} as never, {} as never);
  const a = connect(hub, '甲'),
    b = connect(hub, '乙');
  expect(a[0]).toMatchObject({ type: 'orbit.ready', payload: { domains: ['orbit/center', 'hub/presence'] } });
  await hub.pushToUser('甲', { type: 'notification.created', payload: {} });
  await hub.broadcast({ type: 'hub.presence.updated', payload: {} });
  await hub.broadcast({ type: 'announcement.deleted', payload: {} });
  expect(a.slice(1).map((e) => [e.domain, e.seq])).toEqual([
    ['orbit/center', 1],
    ['hub/presence', 1],
    ['orbit/center', 2],
  ]);
  expect(b.slice(1).map((e) => [e.domain, e.seq])).toEqual([
    ['hub/presence', 1],
    ['orbit/center', 1],
  ]);
});
