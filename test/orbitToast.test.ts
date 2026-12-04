import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { notifyLoading, notifyToast, toast } from '../src/services/orbitToast';

afterEach(() => toast.dismiss());

test('同一内容三秒内只出现一次，边界时刻可再次展示', () => {
  const now = Date.now();
  const clock = spyOn(Date, 'now').mockReturnValue(now);
  const options = { title: '去重通知', description: '同一操作' };
  try {
    notifyToast(options);
    clock.mockReturnValue(now + 2999);
    notifyToast(options);
    expect(toast.toasts()).toHaveLength(1);
    clock.mockReturnValue(now + 3000);
    notifyToast(options);
    notifyToast({ ...options, description: '另一操作' });
    expect(toast.toasts()).toHaveLength(3);
  } finally {
    clock.mockRestore();
  }
});

test('所有旧语气均转为新库通知类型', () => {
  for (const tone of ['info', 'success', 'warning', 'danger', 'error'] as const) {
    notifyToast({ title: tone, tone });
    expect(toast.toasts()[0]?.type).toBe(tone === 'danger' ? 'error' : tone);
  }
  notifyToast({ title: '默认语气' });
  expect(toast.toasts()[0]).toMatchObject({ type: 'info', duration: 4500 });
});

test('操作、关闭回调和常驻时长保留，加载通知可以按 ID 更新', () => {
  const onClick = mock(() => {});
  const onDismiss = mock(() => {});
  notifyToast({ title: '操作通知', duration: 0, action: { label: '撤销', onClick }, onDismiss });
  const item = toast.toasts()[0]!;
  expect(item.duration).toBe(Infinity);
  expect(item.action?.label).toBe('撤销');
  expect(item.action?.onAction).toBe(onClick);
  Reflect.apply(item.action!.onAction!, undefined, []);
  expect(onClick).toHaveBeenCalledTimes(1);
  toast.dismiss(item.id);
  expect(onDismiss).toHaveBeenCalledTimes(1);
  const id = notifyLoading('正在保存');
  expect(toast.update(id, { title: '已保存', type: 'success' })).toBe(true);
  expect(toast.toasts()[0]?.type).toBe('success');
});
