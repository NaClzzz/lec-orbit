import { Card } from '@lec-space/ui/plain-card';
import { LineChart } from '@lec-space/ui/charts/line';
import type { trendHours } from './growthData';
import styles from './PunchGrowth.module.css';

const formatHours = (value: number) => `${Number(value.toFixed(2))} 小时`;
const tableHours = (value: unknown) => typeof value === 'number' ? formatHours(value) : '缺测';

/** 仅比较有观测的周目标。固定目标作为参考线，变动目标按各周快照绘制。 */
export function WeeklyTrend({ rows, onSelectWeek }: {
  rows: ReturnType<typeof trendHours>;
  onSelectWeek: (week: string) => void;
}) {
  const observed = rows.filter(row => row.actual !== null);
  const goal = observed[0]?.goal;
  const fixed = goal != null && observed.every(row => row.goal === goal);
  const first = rows[0].week;
  const last = rows[rows.length - 1].week;
  const missing = rows.length - observed.length;
  const summary = `${first} 至 ${last} · ${observed.length} 周有记录${missing ? `，${missing} 周缺测` : ''}`;
  return <Card className={styles.panel}>
    <LineChart className={styles.trend} data={rows} xKey="week" renderer="svg" curve="linear" zeroBaseline
      title={`近 ${rows.length} 周考核趋势`} summary={summary} unit="小时"
      xAxisLabel="周起始日" yAxisLabel="时长（小时）" ariaLabel={`各周实际与目标时长，${summary}`}
      yAxisSide="right" showSymbols showDataTableToggle
      series={fixed ? [{ key: 'actual', label: '实际时长' }] : [
        { key: 'actual', label: '实际时长' }, { key: 'goal', label: '目标时长', dash: '5 4' },
      ]}
      referenceLines={fixed ? [{ value: goal, label: `目标 ${Number(goal.toFixed(2))}h`, color: 'var(--lg-fg-muted)' }] : undefined}
      dataTableColumns={[
        { key: 'week', label: '周起始日' },
        { key: 'actual', label: '实际时长', numeric: true, format: tableHours },
        { key: 'goal', label: '目标时长', numeric: true, format: tableHours },
      ]}
      valueFormatter={formatHours} onSelectDatum={row => onSelectWeek(String(row.week))} />
  </Card>;
}
