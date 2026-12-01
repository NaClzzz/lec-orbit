import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { formatAdminTimeRange } from '../src/shared/punch';

const checkIn = '2026-01-02T03:04:05';
const checkOut = '2026-01-02T15:06:07';

test('同一天的签到签退只展示一次日期', () => {
  expect(formatAdminTimeRange(checkIn, checkOut)).toBe('2026/01/02 03:04:05 - 15:06:07');
});

test('跨天展示完整的签到和签退日期', () => {
  expect(formatAdminTimeRange(checkOut, '2026-01-03T00:01:02'))
    .toBe('2026/01/02 15:06:07 - 2026/01/03 00:01:02');
});

test('带时区的时间按本地日期和时间展示', () => {
  const start = new Date('2026-01-02T00:01:02').toISOString();
  const end = new Date('2026-01-02T23:04:05').toISOString();
  expect(formatAdminTimeRange(start, end)).toBe('2026/01/02 00:01:02 - 23:04:05');
});

test('未签退时以破折号占位', () => {
  expect(formatAdminTimeRange(checkIn, null)).toBe('2026/01/02 03:04:05 - —');
  expect(formatAdminTimeRange(checkIn, undefined)).toBe('2026/01/02 03:04:05 - —');
});

test('缺少签到时保留完整的签退日期', () => {
  expect(formatAdminTimeRange(null, checkOut)).toBe('— - 2026/01/02 15:06:07');
  expect(formatAdminTimeRange(undefined, checkOut)).toBe('— - 2026/01/02 15:06:07');
});

test('两个时间都为空时只展示一个破折号', () => {
  expect(formatAdminTimeRange()).toBe('—');
  expect(formatAdminTimeRange(null, null)).toBe('—');
  expect(formatAdminTimeRange('', '')).toBe('—');
});

test('非法时间按缺失处理', () => {
  expect(formatAdminTimeRange('invalid', 'invalid')).toBe('—');
  expect(formatAdminTimeRange('invalid', checkOut)).toBe('— - 2026/01/02 15:06:07');
  expect(formatAdminTimeRange(checkIn, 'invalid')).toBe('2026/01/02 03:04:05 - —');
});

test('成员打卡记录使用紧凑表格和分页，时间与操作保持单行', () => {
  const source = readFileSync(
    new URL('../src/pages/captain-admin/AttendanceAdminPanel.tsx', import.meta.url),
    'utf8',
  );
  const liquidGlassImports = source.match(/import\s+\{([^}]+)\}\s+from '@lec-space\/liquidglass'/)?.[1] ?? '';
  for (const component of ['Table', 'Pagination', 'Flex']) {
    expect(liquidGlassImports.split(',').map((name) => name.trim())).toContain(component);
  }

  const records = source.slice(source.indexOf('function MemberRecords('));
  expect(records).toContain('data-lg-density="compact"');
  expect(records).toContain('<Table<AdminAttendanceRecord>');
  expect(records).toContain('<Pagination');
  expect(records).toMatch(/<Flex\b[^>]*wrap="nowrap"[^>]*className=\{styles\.recordActions\}/);
  expect(records).toMatch(/<Flex\b[^>]*wrap="nowrap"[^>]*className=\{styles\.recordStatusGroup\}/);
  expect(records).toContain('formatAdminTimeRange(record.checkInAt, record.checkOutAt)');
  expect(records).not.toMatch(/<br\s*\/?>/);
});
