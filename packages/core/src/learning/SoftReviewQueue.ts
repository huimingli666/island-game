/**
 * SoftReviewQueue（简化 Leitner 3 盒）：
 * - Box 1 → nextShowDay +1，命中升 Box 2；
 * - Box 2 → nextShowDay +2，命中升 Box 3；
 * - Box 3 → nextShowDay +4，命中保持 Box 3；
 * - 未命中或走示范退回 Box 1，并在 +1 天后重逢。
 *
 * 间距按“命中时所在盒”的间隔排期，跨两天判断只使用整数 dayIndex（由 IClock 注入）。
 */

export type ReviewBox = 1 | 2 | 3;
export type ReviewOutcome = 'hit' | 'miss' | 'demo';

export interface ReviewEntry {
  nodeId: string;
  box: ReviewBox;
  nextShowDay: number;
}

export type ReviewIntervals = Readonly<Record<ReviewBox, number>>;

export const DEFAULT_REVIEW_INTERVALS: ReviewIntervals = { 1: 1, 2: 2, 3: 4 };

function isReviewBox(value: number): value is ReviewBox {
  return value === 1 || value === 2 || value === 3;
}

export class SoftReviewQueue {
  private readonly intervals: ReviewIntervals;
  private readonly entries = new Map<string, ReviewEntry>();

  constructor(intervals: Partial<ReviewIntervals> = {}) {
    const merged: ReviewIntervals = { ...DEFAULT_REVIEW_INTERVALS, ...intervals };
    for (const box of [1, 2, 3] as const) {
      const value = merged[box];
      if (!Number.isInteger(value) || value < 1) {
        throw new RangeError(`SoftReviewQueue: interval for Box ${box} must be an integer >= 1`);
      }
    }
    this.intervals = merged;
  }

  get size(): number {
    return this.entries.size;
  }

  getEntry(nodeId: string): ReviewEntry | undefined {
    const entry = this.entries.get(nodeId);
    return entry ? { ...entry } : undefined;
  }

  isDue(nodeId: string, currentDayIndex: number): boolean {
    const entry = this.entries.get(nodeId);
    if (!entry) return true;
    return currentDayIndex >= entry.nextShowDay;
  }

  /** 返回当前到期（含从未记录过的新节点需由调用方另行判断）的已排期节点，按 nodeId 排序。 */
  dueNodeIds(currentDayIndex: number): string[] {
    return [...this.entries.values()]
      .filter((entry) => currentDayIndex >= entry.nextShowDay)
      .map((entry) => entry.nodeId)
      .sort();
  }

  recordOutcome(nodeId: string, outcome: ReviewOutcome, currentDayIndex: number): ReviewEntry {
    const existing = this.entries.get(nodeId);
    const currentBox: ReviewBox = existing?.box ?? 1;
    let entry: ReviewEntry;

    if (outcome === 'hit') {
      const interval = this.intervals[currentBox];
      const nextBox: ReviewBox = currentBox === 1 ? 2 : 3;
      entry = { nodeId, box: nextBox, nextShowDay: currentDayIndex + interval };
    } else {
      entry = { nodeId, box: 1, nextShowDay: currentDayIndex + this.intervals[1] };
    }

    this.entries.set(nodeId, entry);
    return { ...entry };
  }

  recordHit(nodeId: string, currentDayIndex: number): ReviewEntry {
    return this.recordOutcome(nodeId, 'hit', currentDayIndex);
  }

  recordMiss(nodeId: string, currentDayIndex: number): ReviewEntry {
    return this.recordOutcome(nodeId, 'miss', currentDayIndex);
  }

  recordDemo(nodeId: string, currentDayIndex: number): ReviewEntry {
    return this.recordOutcome(nodeId, 'demo', currentDayIndex);
  }

  /** 导出快照（按 nodeId 排序），便于存档与跨语言断言。 */
  snapshot(): ReviewEntry[] {
    return [...this.entries.values()]
      .map((entry) => ({ ...entry }))
      .sort((left, right) => left.nodeId.localeCompare(right.nodeId));
  }

  restore(entries: readonly ReviewEntry[]): void {
    this.entries.clear();
    for (const entry of entries) {
      if (typeof entry.nodeId !== 'string' || entry.nodeId.length === 0) {
        throw new Error('SoftReviewQueue: entry.nodeId must be a non-empty string');
      }
      if (!Number.isInteger(entry.box) || !isReviewBox(entry.box)) {
        throw new RangeError('SoftReviewQueue: entry.box must be 1, 2 or 3');
      }
      if (!Number.isFinite(entry.nextShowDay)) {
        throw new RangeError('SoftReviewQueue: entry.nextShowDay must be a finite number');
      }
      this.entries.set(entry.nodeId, {
        nodeId: entry.nodeId,
        box: entry.box,
        nextShowDay: entry.nextShowDay,
      });
    }
  }

  clear(): void {
    this.entries.clear();
  }
}
