import { describe, expect, it, mock } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { activateCalendarSlot, calendarDates, calendarDay, OrbitScheduleCalendar, type ScheduleCalendarView } from '../src/pages/schedule/OrbitScheduleCalendar';

const date = '2026-12-02';
const events = [
  { id: 'a', title: '课程', start: date + 'T09:00', end: date + 'T11:00' },
  { id: 'b', title: '组会', start: date + 'T10:00', end: date + 'T12:00' },
];

describe('组合式排程器', () => {
  it('切换日、周、月受控视图时切换槽位数量，月格显示折叠入口', () => {
    const render = (view: ScheduleCalendarView) => renderToStaticMarkup(createElement(OrbitScheduleCalendar, {
      view, date, today: date, events, maxEventsPerDay: 1, onSlotClick() {}, onViewChange() {}, onDateChange() {}, renderEventPopover: e => e.title,
    }));
    expect(render('day').match(/data-schedule-slot=/g)).toHaveLength(25);
    expect(render('week').match(/data-schedule-slot=/g)).toHaveLength(175);
    expect(render('month').match(/data-schedule-slot=/g)).toHaveLength(42);
    expect(render('month')).toContain('还有 1 项');
  });
  it('跨月周按课表设置从周日或周一开始', () => {
    expect(calendarDates(date, 'week', 0)[0]).toBe('2026-11-29');
    expect(calendarDates(date, 'week', 1)[0]).toBe('2026-11-30');
    expect(calendarDates(date, 'month', 1)[0]).toBe('2026-11-30');
  });
  it('跨日切片与重叠时间段按实际起止分列', () => {
    const result = calendarDay(date, [...events, { id: 'overnight', title: '夜班', start: '2026-12-01T23:00', end: date + 'T08:00' }]);
    expect(result.layout.get('a')).toMatchObject({ leftPercent: 0, widthPercent: 50, topPercent: 37.5 });
    expect(result.layout.get('b')).toMatchObject({ leftPercent: 50, widthPercent: 50 });
    expect(result.layout.get('overnight')).toMatchObject({ leftPercent: 0, widthPercent: 100, topPercent: 0 });
  });
  it('具体时间、全天和午夜槽回调保持本地日期', () => {
    const clicked = mock(() => {});
    for (const hour of [9, -1, 0]) activateCalendarSlot(date, hour, clicked)();
    expect(clicked.mock.calls).toEqual([[{ date, time: '09:00', allDay: false }], [{ date, allDay: true }], [{ date, time: '00:00', allDay: false }]]);
  });
});
