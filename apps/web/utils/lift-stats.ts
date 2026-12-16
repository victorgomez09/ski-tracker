import type { Lift } from '../models/ski-resort.model';

export function getLiftStats(
  byType: Record<string, { count?: number } | null> | null | undefined,
  totalLifts: number | null | undefined,
  lifts: Lift[] | null | undefined,
): { totalLifts: number; liftTypeCounts: Record<string, number> } {
  const entries = byType ? Object.entries(byType) : [];
  if (entries.length > 0) {
    const liftTypeCounts: Record<string, number> = {};
    let total = 0;
    let complete = true;
    for (const [type, data] of entries) {
      const count = data?.count;
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
        complete = false;
        break;
      }
      total += count;
      if (count > 0) liftTypeCounts[type] = count;
    }
    if (complete) return { totalLifts: total, liftTypeCounts };
    console.warn('Incomplete lift statistics; using the resort lift count.');
  }
  const listedCount = lifts?.length ?? 0;
  const validTotal = typeof totalLifts === 'number' && Number.isInteger(totalLifts) && totalLifts >= 0;
  return {
    totalLifts: validTotal && (totalLifts > 0 || listedCount === 0) ? totalLifts : listedCount,
    liftTypeCounts: {},
  };
}
