import { useId, useLayoutEffect, useRef } from 'react';
import { Calendar } from '@lec-space/ui/calendar';
import styles from './PunchGrowth.module.css';

/** SDK 管理日期名称、选中和方向键焦点；分钟数作为日期单元格的额外可读说明。 */
function Day({ date, minutes, pending }: { date: string; minutes?: number; pending: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const descriptionId = useId();
  useLayoutEffect(() => {
    const cell = ref.current?.closest('td, [role="gridcell"]');
    cell?.setAttribute('aria-describedby', descriptionId);
    return () => cell?.removeAttribute('aria-describedby');
  }, [descriptionId]);
  const resolveDescription = () => {
    if (pending) {
      return '时长待同步';
    }
    if (minutes === undefined) {
      return '无打卡记录';
    }
    return `专注 ${minutes} 分钟`;
  };
  const description = resolveDescription();
  const resolveDataHeat = () => {
    if (minutes === undefined) {
      return 'none';
    }
    if (minutes === 0) {
      return 'zero';
    }
    if (minutes < 60) {
      return 'low';
    }
    if (minutes < 180) {
      return 'medium';
    }
    return 'high';
  };
  return <span ref={ref} className={styles.heatDay} data-growth-day={date}
    data-heat={resolveDataHeat()}
    title={`${date} · ${description}`}>
    {Number(date.slice(-2))}<span className={styles.srOnly} id={descriptionId}>{description}</span>
  </span>;
}

/** 月份和选日分开控制；重复激活已经选中的日期也能再次打开明细。 */
export function GrowthCalendar({ month, selected, minutes, today, onMonth, onSelect }: {
  month: string; selected: string; minutes?: Map<string, number>; today: string;
  onMonth: (month: string) => void; onSelect: (date: string) => void;
}) {
  const reopen = (target: EventTarget) => {
    if (!(target instanceof Element)) return;
    const date = target.closest('td, [role="gridcell"]')?.querySelector<HTMLElement>('[data-growth-day]')?.dataset.growthDay;
    if (date === selected) onSelect(date);
  };
  return <div onClickCapture={event => reopen(event.target)} onKeyDownCapture={event => {
    if (event.key === 'Enter' || event.key === ' ') reopen(event.target);
  }}>
    <Calendar className={styles.calendar} bordered={false} fixedWeeks={false} month={month} value={selected} onMonthChange={onMonth} today={today} timeZone="Asia/Shanghai"
      aria-label="月度专注日历" onValueChange={value => { if (typeof value === 'string') onSelect(value); }}
      renderDay={cell => <Day date={cell.date} minutes={minutes?.get(cell.date)} pending={!minutes} />} />
  </div>;
}
