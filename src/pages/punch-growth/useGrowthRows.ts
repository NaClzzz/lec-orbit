import { useEffect, useState } from 'react';
import type { GrowthResult } from './growthData';

/** 请求身份或范围变化后只展示新请求结果；旧响应不回写页面。 */
export function useGrowthRows<T>(key: string | null, fetchRows: (active: () => boolean) => Promise<T[]>) {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ key: string; attempt: number; result: GrowthResult<T> } | null>(null);
  useEffect(() => {
    if (key === null) return;
    let active = true;
    void fetchRows(() => active).then(rows => {
      if (active) setSettled({ key, attempt, result: { state: 'ready', rows } });
    }, error => {
      if (active) setSettled({ key, attempt, result: { state: 'error', message: error instanceof Error ? error.message : '请求失败' } });
    });
    return () => { active = false; };
  }, [key, attempt, fetchRows]);
  const resolveUseGrowthRows = (): GrowthResult<T> => {
    if (key === null) {
      return { state: 'signed-out' };
    }
    if (settled?.key === key && settled.attempt === attempt) {
      return settled.result;
    }
    return { state: 'loading' };
  };
  const result: GrowthResult<T> = resolveUseGrowthRows();
  return { result, retry: () => setAttempt(count => count + 1) };
}
