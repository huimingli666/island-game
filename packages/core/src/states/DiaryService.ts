import type { IClock } from '../ports/IClock';

/**
 * 探险日记服务：聚合当日学习数、安全习惯连续次数与快照引用，仅保留最近 ≤14 天。
 * 使用注入的 IClock 取当天 dayIndex，不直接读取系统时间。
 */

export interface DiaryDayEntry {
  dayIndex: number;
  learnedNodeIds: string[];
  learnedCount: number;
  safetyHabitStreak: number;
  snapshotRefs: string[];
}

export interface DiaryDaySummary {
  dayIndex: number;
  learnedCount: number;
  safetyHabitStreak: number;
  snapshotRefs: string[];
}

export interface DiaryServiceOptions {
  clock: IClock;
  /** 保留天数，默认 14，允许 1..14。 */
  retentionDays?: number;
}

export const DEFAULT_DIARY_RETENTION_DAYS = 14;

interface InternalEntry {
  dayIndex: number;
  learnedNodeIds: string[];
  safetyHabitStreak: number;
  snapshotRefs: string[];
}

export class DiaryService {
  private readonly clock: IClock;
  private readonly retentionDays: number;
  private readonly entries = new Map<number, InternalEntry>();
  private lastSafetyDayIndex: number | null = null;
  private currentSafetyStreak = 0;

  constructor(options: DiaryServiceOptions) {
    this.clock = options.clock;
    const retentionDays = options.retentionDays ?? DEFAULT_DIARY_RETENTION_DAYS;
    if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 14) {
      throw new RangeError('DiaryService: retentionDays must be an integer within 1..14');
    }
    this.retentionDays = retentionDays;
  }

  get size(): number {
    return this.entries.size;
  }

  recordLearning(nodeId: string, dayIndex?: number): DiaryDayEntry {
    if (typeof nodeId !== 'string' || nodeId.length === 0) {
      throw new Error('DiaryService: nodeId must be a non-empty string');
    }
    const day = dayIndex ?? this.clock.todayIndex();
    this.prune(day);
    const entry = this.ensureEntry(day);
    if (!entry.learnedNodeIds.includes(nodeId)) {
      entry.learnedNodeIds.push(nodeId);
    }
    return toEntry(entry);
  }

  /** 记录当天完成安全习惯；连续天数按自然日连续累加，中断后从 1 重新开始。 */
  recordSafetyHabit(dayIndex?: number): DiaryDayEntry {
    const day = dayIndex ?? this.clock.todayIndex();
    if (this.lastSafetyDayIndex !== null && day < this.lastSafetyDayIndex) {
      throw new RangeError('DiaryService: safety habit dayIndex moved backwards');
    }
    this.prune(day);
    if (this.lastSafetyDayIndex === day) {
      // 当天重复记录不重复累加。
    } else if (this.lastSafetyDayIndex !== null && day === this.lastSafetyDayIndex + 1) {
      this.currentSafetyStreak += 1;
    } else {
      this.currentSafetyStreak = 1;
    }
    this.lastSafetyDayIndex = day;
    const entry = this.ensureEntry(day);
    entry.safetyHabitStreak = this.currentSafetyStreak;
    return toEntry(entry);
  }

  addSnapshotRef(snapshotRef: string, dayIndex?: number): DiaryDayEntry {
    if (typeof snapshotRef !== 'string' || snapshotRef.length === 0) {
      throw new Error('DiaryService: snapshotRef must be a non-empty string');
    }
    const day = dayIndex ?? this.clock.todayIndex();
    this.prune(day);
    const entry = this.ensureEntry(day);
    if (!entry.snapshotRefs.includes(snapshotRef)) {
      entry.snapshotRefs.push(snapshotRef);
    }
    return toEntry(entry);
  }

  /** 当前连续安全习惯天数；若最近一次记录早于昨天则视为中断返回 0。 */
  getCurrentSafetyHabitStreak(): number {
    if (this.lastSafetyDayIndex === null) return 0;
    const today = this.clock.todayIndex();
    if (today - this.lastSafetyDayIndex > 1) return 0;
    return this.currentSafetyStreak;
  }

  getEntry(dayIndex: number): DiaryDayEntry | undefined {
    this.prune(this.clock.todayIndex());
    const entry = this.entries.get(dayIndex);
    return entry ? toEntry(entry) : undefined;
  }

  getEntries(): DiaryDayEntry[] {
    this.prune(this.clock.todayIndex());
    return [...this.entries.values()]
      .sort((left, right) => left.dayIndex - right.dayIndex)
      .map(toEntry);
  }

  getTodaySummary(): DiaryDaySummary {
    const today = this.clock.todayIndex();
    this.prune(today);
    const entry = this.entries.get(today);
    if (!entry) {
      return {
        dayIndex: today,
        learnedCount: 0,
        safetyHabitStreak: 0,
        snapshotRefs: [],
      };
    }
    return {
      dayIndex: today,
      learnedCount: entry.learnedNodeIds.length,
      safetyHabitStreak: entry.safetyHabitStreak,
      snapshotRefs: [...entry.snapshotRefs],
    };
  }

  private ensureEntry(dayIndex: number): InternalEntry {
    let entry = this.entries.get(dayIndex);
    if (!entry) {
      entry = {
        dayIndex,
        learnedNodeIds: [],
        safetyHabitStreak: 0,
        snapshotRefs: [],
      };
      this.entries.set(dayIndex, entry);
    }
    return entry;
  }

  private prune(currentDayIndex: number): void {
    const minRetainedDay = currentDayIndex - (this.retentionDays - 1);
    for (const dayIndex of [...this.entries.keys()]) {
      if (dayIndex < minRetainedDay) {
        this.entries.delete(dayIndex);
      }
    }
  }
}

function toEntry(entry: InternalEntry): DiaryDayEntry {
  return {
    dayIndex: entry.dayIndex,
    learnedNodeIds: [...entry.learnedNodeIds],
    learnedCount: entry.learnedNodeIds.length,
    safetyHabitStreak: entry.safetyHabitStreak,
    snapshotRefs: [...entry.snapshotRefs],
  };
}
