import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { ScrollArea } from '@lec-space/ui/scroll-area';
import { PopoverContent, PopoverTrigger } from '@lec-space/ui/plain-popover';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitPopover } from '@/components/ui/OrbitOverlayLayer';
import { addDaysLocal, formatLocalDate, getStartOfWeekLocal, getWeekdayName, parseLocalDate } from '@shared/schedule';
import { buildMonthGrid, eventCoversDate } from '@shared/calendar';
import { formatMinutesToHm, parseHmToMinutes, sliceFreeBusyEventForDate } from '@shared/freeBusy';
import { layoutDayTimedEvents } from '@shared/overlapLayout';
import styles from './Schedule.module.css';

export type ScheduleCalendarView = 'day' | 'week' | 'month';

/** 统一画布接收的课程、日程、订阅和待办投影，时间使用本地日期或本地日期时间。 */
export interface ScheduleEvent {
  id: string;
  title: string;
  start: string;
  end?: string;
  allDay?: boolean;
  color?: string;
  status?: 'accepted' | 'tentative' | 'declined';
  location?: string;
  description?: string;
  attendees?: readonly string[];
}

/** 全天区和月格只回传日期，时间轴额外回传选中的本地时间。 */
export interface ScheduleSlotSelection { date: string; time?: string; allDay: boolean }

/** 工作台控制日期与视图，可复用外部工具栏以接入节次模式。 */
interface CalendarProps {
  view: ScheduleCalendarView;
  date: string;
  today: string;
  events: readonly ScheduleEvent[];
  onViewChange: (view: ScheduleCalendarView) => void;
  onDateChange: (date: string) => void;
  weekStartsOn?: 0 | 1;
  maxEventsPerDay?: number;
  externalToolbar?: boolean;
  nowMinutes?: number;
  onSlotClick: (slot: ScheduleSlotSelection) => void;
  renderEventPopover: (event: ScheduleEvent, helpers: { close: () => void }) => ReactNode;
}

/** 日期加减使用本地日界，周模式与课表共享起始日。 */
export function calendarDates(date: string, view: ScheduleCalendarView, weekStartsOn: 0 | 1) {
  const focus = parseLocalDate(date);
  const startDay = weekStartsOn === 0 ? 7 : 1;
  if (view === 'day') return [date];
  if (view === 'month') return buildMonthGrid(focus.getFullYear(), focus.getMonth() + 1, startDay).map(cell => cell.dateStr);
  const start = formatLocalDate(getStartOfWeekLocal(focus, startDay));
  return Array.from({ length: 7 }, (_, index) => addDaysLocal(start, index));
}

/** 横向按真实时间计算冲突，跨午夜的时段先切到当前日期。 */
export function calendarDay(date: string, events: readonly ScheduleEvent[]) {
  const entries = events.flatMap(event => {
    const [startDate, startTime = '00:00'] = event.start.split('T');
    const [endDate, endTime = startTime] = (event.end ?? event.start).split('T');
    if (!eventCoversDate({ startDate, endDate }, date)) return [];
    if (date === endDate && startDate !== endDate && endTime === '00:00' && !event.allDay && event.start.includes('T')) return [];
    const slice = sliceFreeBusyEventForDate({ startDate, endDate, startTime, endTime, allDay: event.allDay ?? !event.start.includes('T') }, date);
    return [{ event, ...slice }];
  }).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.startTime.localeCompare(b.startTime));
  const timed = entries.filter(entry => !entry.allDay);
  const layout = layoutDayTimedEvents(timed.map(({ event, startTime, endTime }) => ({
    id: event.id, startMinutes: parseHmToMinutes(startTime), endMinutes: parseHmToMinutes(endTime),
  })));
  return { entries, timed, layout };
}

/** 创建按钮直接消费该回调，保证指针、Enter 与空格返回同一槽位契约。 */
export function activateCalendarSlot(date: string, hour: number, onSlotClick: CalendarProps['onSlotClick']) {
  return () => onSlotClick(hour < 0 ? { date, allDay: true } : { date, time: formatMinutesToHm(hour * 60), allDay: false });
}

const views = [{ value: 'day', label: '日' }, { value: 'week', label: '周' }, { value: 'month', label: '月' }] as const;
const hours = Array.from({ length: 24 }, (_, i) => i);

/** 键盘与指针共用真实按钮，日期按列移动，时间按小时移动。 */
function moveSlot(event: KeyboardEvent<HTMLDivElement>, month: boolean) {
  const target = event.target;
  if (!(target instanceof HTMLButtonElement) || !target.dataset.scheduleSlot) return;
  const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: month ? [-7, 0] : [0, -1], ArrowDown: month ? [7, 0] : [0, 1] }[event.key];
  if (!delta) return;
  const [day, hour] = target.dataset.scheduleSlot.split('/').map(Number);
  const next = event.currentTarget.querySelector<HTMLButtonElement>(`[data-schedule-slot="${day + delta[0]}/${hour + delta[1]}"]`);
  if (next) { event.preventDefault(); next.focus(); }
}

export function OrbitScheduleCalendar({ events, date, today, view, weekStartsOn = 0, maxEventsPerDay = 5, onDateChange, onViewChange, onSlotClick, renderEventPopover, externalToolbar, nowMinutes }: CalendarProps) {
  const dates = useMemo(() => calendarDates(date, view, weekStartsOn), [date, view, weekStartsOn]);
  const days = useMemo(() => dates.map(day => calendarDay(day, events)), [dates, events]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const month = view === 'month';
  // 一个视图只留一个可 Tab 进入的空槽，方向键在日期和小时之间移动。
  const [focused, setFocused] = useState<{ date: string; hour: number } | null>(null);
  const focusDate = focused && dates.includes(focused.date) ? focused.date : date;
  const focusHour = month ? -1 : (focused?.hour ?? 9);
  // 视图切换或翻页后旧的源按钮已经卸载，不能再次打开它的详情。
  useEffect(() => {
    setAnchor(null);
    setExpanded(null);
  }, [view, dates]);

  /** 月末导航截断到目标月份的最后一天。 */
  function step(direction: number) {
    if (!month) return onDateChange(addDaysLocal(date, direction * dates.length));
    const d = parseLocalDate(date);
    const end = new Date(d.getFullYear(), d.getMonth() + direction + 1, 0);
    end.setDate(Math.min(d.getDate(), end.getDate()));
    onDateChange(formatLocalDate(end));
  }
  /** 同一格的标签、键盘焦点和创建回调共享日期与小时索引。 */
  function slot(day: number, hour: number, label: string, content?: ReactNode) {
    const dayDate = dates[day];
    return <button key={hour} type="button" className={styles.calSlot} data-schedule-slot={day + '/' + hour}
      tabIndex={dayDate === focusDate && hour === focusHour ? 0 : -1}
      onFocus={() => setFocused({ date: dayDate, hour })}
      aria-label={dayDate + ' ' + label} onClick={activateCalendarSlot(dayDate, hour, onSlotClick)}>{content}</button>;
  }
  /** 用日期区分跨日事件的不同触发器，定位样式只应用到源按钮。 */
  function eventButton(event: ScheduleEvent, dayDate: string, time?: string, positioning?: CSSProperties) {
    const id = dayDate + '/' + event.id;
    const style = { '--event-color': event.color ?? 'var(--lg-brand)', ...positioning } as CSSProperties;
    const close = () => setAnchor(current => current === id ? null : current);
    return <OrbitPopover key={id} avoidNativeView open={anchor === id} onOpenChange={open => open ? setAnchor(id) : close()}>
      <PopoverTrigger render={<button type="button" />} className={styles.calEvent} style={style} data-status={event.status}>
        {time && <small>{time} </small>}{event.title}
      </PopoverTrigger>
      <PopoverContent aria-label={event.title}>{anchor === id && renderEventPopover(event, { close })}</PopoverContent>
    </OrbitPopover>;
  }
  return <div className={styles.calRoot} onKeyDown={e => moveSlot(e, month)}>
    {!externalToolbar && <div className={styles.calTools}>
      <Button aria-label="上一期" onClick={() => step(-1)}>上一期</Button>
      <Button onClick={() => onDateChange(today)}>今天</Button>
      <Button aria-label="下一期" onClick={() => step(1)}>下一期</Button>
      <SegmentedControl aria-label="日历视图" value={view} options={views} onValueChange={onViewChange} />
    </div>}
    <ScrollArea className={styles.calScroll} viewportClassName={month ? styles.monthViewport : undefined} orientation="both">
      <div className={month ? styles.calMonth : styles.calTime} style={{ '--days': dates.length, '--weeks': dates.length / 7 } as CSSProperties}>
        {!month && <div className={styles.calGutter}><div>时间</div><div>全天</div></div>}
        {dates.slice(0, month ? 7 : dates.length).map(day => <div key={day} className={styles.calHeader} data-today={day === today}>
          {getWeekdayName(parseLocalDate(day).getDay() || 7)} {!month && <button type="button" aria-current={day === today ? 'date' : undefined} onClick={() => { onDateChange(day); onViewChange('day'); }}>{Number(day.slice(-2))}</button>}
        </div>)}
        {month ? dates.map((day, i) => {
          const entries = days[i].entries;
          const limit = Math.max(0, maxEventsPerDay);
          return <div key={day} className={styles.calCell} data-outside={day.slice(0, 7) !== date.slice(0, 7)} data-today={day === today} aria-current={day === today ? 'date' : undefined}>
            {slot(i, -1, '全天', Number(day.slice(-2)))}
            {(day === expanded ? entries : entries.slice(0, limit)).map(({ event, allDay, startTime }) => eventButton(event, day, allDay ? undefined : startTime))}
            {entries.length > limit && <Button size="sm" variant="ghost" aria-expanded={day === expanded} onClick={() => setExpanded(day === expanded ? null : day)}>{day === expanded ? '收起' : '还有 ' + (entries.length - limit) + ' 项'}</Button>}
          </div>;
        }) : <>
          {dates.map((day, i) => <div key={day} className={styles.calAllDay}>{slot(i, -1, '全天', '＋')}{days[i].entries.filter(e => e.allDay).map(({ event }) => eventButton(event, day))}</div>)}
          <div className={styles.calHours}>{hours.map(hour => <div key={hour}>{formatMinutesToHm(hour * 60)}</div>)}</div>
          {dates.map((day, i) => <div key={day} className={styles.calColumn}>
            {hours.map(hour => slot(i, hour, formatMinutesToHm(hour * 60)))}
            {days[i].timed.map(({ event, startTime, endTime }) => {
              const box = days[i].layout.get(event.id)!;
              return eventButton(event, day, startTime + '–' + endTime, { position: 'absolute', left: box.leftPercent + '%', width: box.widthPercent + '%', top: box.topPercent + '%', height: box.heightPercent + '%', zIndex: box.zIndex });
            })}
            {day === today && nowMinutes != null && <div className={styles.calNow} style={{ top: (nowMinutes / 1440 * 100) + '%' }} />}
          </div>)}
        </>}
      </div>
    </ScrollArea>
  </div>;
}
