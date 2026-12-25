import { describe, expect, it } from 'vitest';
import { DiaryService } from '../../src/states/DiaryService';
import { FakeClock } from '../helpers/fakes';

describe('DiaryService', () => {
  it('aggregates daily learning, snapshots and safety habit streaks', () => {
    const clock = new FakeClock(0, 0);
    const diary = new DiaryService({ clock });
    expect(diary.size).toBe(0);
    expect(diary.getTodaySummary()).toEqual({
      dayIndex: 0,
      learnedCount: 0,
      safetyHabitStreak: 0,
      snapshotRefs: [],
    });
    expect(diary.getEntry(0)).toBeUndefined();
    expect(diary.getEntries()).toEqual([]);
    expect(diary.getCurrentSafetyHabitStreak()).toBe(0);

    diary.recordLearning('node_a');
    diary.recordLearning('node_a');
    diary.recordLearning('node_b');
    expect(diary.recordSafetyHabit().safetyHabitStreak).toBe(1);
    expect(diary.recordSafetyHabit().safetyHabitStreak).toBe(1);
    diary.addSnapshotRef('snap-1');
    diary.addSnapshotRef('snap-1');
    diary.addSnapshotRef('snap-2');
    const today = diary.getTodaySummary();
    expect(today).toEqual({
      dayIndex: 0,
      learnedCount: 2,
      safetyHabitStreak: 1,
      snapshotRefs: ['snap-1', 'snap-2'],
    });
    expect(diary.getCurrentSafetyHabitStreak()).toBe(1);

    clock.setDay(1);
    expect(diary.getTodaySummary().dayIndex).toBe(1);
    expect(diary.recordSafetyHabit().safetyHabitStreak).toBe(2);
    clock.setDay(2);
    expect(diary.recordSafetyHabit().safetyHabitStreak).toBe(3);
    expect(diary.getCurrentSafetyHabitStreak()).toBe(3);
    clock.setDay(5);
    expect(diary.getCurrentSafetyHabitStreak()).toBe(0);
    expect(diary.recordSafetyHabit().safetyHabitStreak).toBe(1);
  });

  it('returns defensive copies from entries', () => {
    const clock = new FakeClock(0, 0);
    const diary = new DiaryService({ clock });
    diary.recordLearning('node_a');
    diary.addSnapshotRef('snap');
    const entry = diary.getEntry(0);
    expect(entry).toEqual({
      dayIndex: 0,
      learnedNodeIds: ['node_a'],
      learnedCount: 1,
      safetyHabitStreak: 0,
      snapshotRefs: ['snap'],
    });
    if (entry) {
      entry.learnedNodeIds.push('node_x');
      entry.snapshotRefs.push('snap-x');
    }
    expect(diary.getEntry(0)?.learnedNodeIds).toEqual(['node_a']);
    expect(diary.getEntry(0)?.snapshotRefs).toEqual(['snap']);
  });

  it('validates inputs and rejects backwards safety-habit days', () => {
    const clock = new FakeClock(0, 0);
    const diary = new DiaryService({ clock });
    expect(() => diary.recordLearning('')).toThrow(/nodeId/);
    expect(() => diary.addSnapshotRef('')).toThrow(/snapshotRef/);
    expect(() => new DiaryService({ clock, retentionDays: 0 })).toThrow(RangeError);
    expect(() => new DiaryService({ clock, retentionDays: 15 })).toThrow(RangeError);
    expect(() => new DiaryService({ clock, retentionDays: 1.5 })).toThrow(RangeError);

    diary.recordSafetyHabit(3);
    expect(() => diary.recordSafetyHabit(2)).toThrow(RangeError);
    expect(() => diary.recordSafetyHabit(3)).not.toThrow();
  });

  it('retains at most the configured number of recent days', () => {
    const clock = new FakeClock(0, 0);
    const diary = new DiaryService({ clock, retentionDays: 3 });
    for (let day = 0; day <= 5; day += 1) {
      clock.setDay(day);
      diary.recordLearning(`node_${day}`, day);
    }
    expect(diary.getEntries().map((entry) => entry.dayIndex)).toEqual([3, 4, 5]);
    expect(diary.getEntry(2)).toBeUndefined();
    expect(diary.size).toBe(3);

    // 时钟跳到更晚日期时，读取操作会清理过期条目
    clock.setDay(10);
    expect(diary.getEntries()).toEqual([]);
    expect(diary.size).toBe(0);

    const oneDay = new DiaryService({ clock, retentionDays: 1 });
    clock.setDay(0);
    oneDay.recordLearning('only_today');
    clock.setDay(1);
    expect(oneDay.getTodaySummary().learnedCount).toBe(0);
    expect(oneDay.getEntries()).toEqual([]);
  });

  it('prunes using default 14-day retention', () => {
    const clock = new FakeClock(0, 0);
    const diary = new DiaryService({ clock });
    diary.recordLearning('day0');
    clock.setDay(13);
    diary.recordLearning('day13');
    expect(diary.getEntry(0)?.learnedCount).toBe(1);
    expect(diary.getEntries().map((entry) => entry.dayIndex)).toEqual([0, 13]);
    clock.setDay(14);
    diary.recordLearning('day14');
    expect(diary.getEntry(0)).toBeUndefined();
    expect(diary.getEntry(13)?.learnedCount).toBe(1);
    expect(diary.getEntries().map((entry) => entry.dayIndex)).toEqual([13, 14]);
  });
});
