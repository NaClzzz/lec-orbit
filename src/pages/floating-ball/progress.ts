/** 原生胶囊的进度以真实比例绘制；无目标、负值和非有限输入均不画进度。 */
export function floatingProgress(seconds: number, target: number): number {
  return Number.isFinite(seconds) && Number.isFinite(target) && target > 0
    ? Math.min(1, Math.max(0, seconds / target)) : 0;
}
