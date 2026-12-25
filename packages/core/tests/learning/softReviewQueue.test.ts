import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REVIEW_INTERVALS,
  SoftReviewQueue,
  type ReviewEntry,
} from '../../src/learning/SoftReviewQueue';

describe('SoftReviewQueue', () => {
  it('advances Leitner boxes with 1/2/4 day intervals', () => {
    const queue = new SoftReviewQueue();
    expect(DEFAULT_REVIEW_INTERVALS).toEqual({ 1: 1, 2: 2, 3: 4 });
    expect(queue.isDue('node_a', 0)).toBe(true);
    expect(queue.getEntry('node_a')).toBeUndefined();
    expect(queue.size).toBe(0);

    expect(queue.recordOutcome('node_a', 'hit', 0)).toEqual({
      nodeId: 'node_a',
      box: 2,
      nextShowDay: 1,
    });
    expect(queue.recordHit('node_a', 1)).toEqual({
      nodeId: 'node_a',
      box: 3,
      nextShowDay: 3,
    });
    expect(queue.recordHit('node_a', 3)).toEqual({
      nodeId: 'node_a',
      box: 3,
      nextShowDay: 7,
    });
    expect(queue.size).toBe(1);
  });

  it('resets to Box 1 on miss or demo with a 1 day interval', () => {
    const queue = new SoftReviewQueue();
    queue.recordHit('node_a', 0);
    queue.recordHit('node_a', 1);
    expect(queue.recordMiss('node_a', 5)).toEqual({
      nodeId: 'node_a',
      box: 1,
      nextShowDay: 6,
    });
    queue.recordHit('node_a', 6);
    expect(queue.recordDemo('node_a', 7)).toEqual({
      nodeId: 'node_a',
      box: 1,
      nextShowDay: 8,
    });
  });

  it('reports due entries sorted by nodeId', () => {
    const queue = new SoftReviewQueue();
    queue.recordHit('node_c', 0);
    queue.recordMiss('node_a', 0);
    queue.recordHit('node_b', 1);
    expect(queue.dueNodeIds(0)).toEqual([]);
    expect(queue.dueNodeIds(1)).toEqual(['node_a', 'node_c']);
    expect(queue.dueNodeIds(2)).toEqual(['node_a', 'node_b', 'node_c']);
    expect(queue.isDue('node_a', 0)).toBe(false);
    expect(queue.isDue('node_a', 1)).toBe(true);
    expect(queue.isDue('node_b', 1)).toBe(false);
    expect(queue.isDue('node_b', 2)).toBe(true);
  });

  it('returns defensive copies and snapshots sorted by nodeId', () => {
    const queue = new SoftReviewQueue();
    queue.recordMiss('node_b', 2);
    queue.recordHit('node_a', 0);
    const entry = queue.getEntry('node_a');
    expect(entry).toEqual({ nodeId: 'node_a', box: 2, nextShowDay: 1 });
    if (entry) entry.box = 3;
    expect(queue.getEntry('node_a')?.box).toBe(2);
    expect(queue.snapshot()).toEqual([
      { nodeId: 'node_a', box: 2, nextShowDay: 1 },
      { nodeId: 'node_b', box: 1, nextShowDay: 3 },
    ]);
  });

  it('restores snapshots and validates entries', () => {
    const queue = new SoftReviewQueue();
    const entries: ReviewEntry[] = [
      { nodeId: 'node_b', box: 3, nextShowDay: 10 },
      { nodeId: 'node_a', box: 1, nextShowDay: 2 },
    ];
    queue.restore(entries);
    expect(queue.snapshot()).toEqual([
      { nodeId: 'node_a', box: 1, nextShowDay: 2 },
      { nodeId: 'node_b', box: 3, nextShowDay: 10 },
    ]);
    expect(queue.getEntry('node_b')?.box).toBe(3);
    queue.clear();
    expect(queue.size).toBe(0);

    expect(() => queue.restore([{ nodeId: '', box: 1, nextShowDay: 0 }])).toThrow(/nodeId/);
    expect(() =>
      queue.restore([{ nodeId: 'x', box: 4 as unknown as 1, nextShowDay: 0 }]),
    ).toThrow(/box/);
    expect(() =>
      queue.restore([{ nodeId: 'x', box: 1, nextShowDay: Number.NaN }]),
    ).toThrow(/nextShowDay/);
  });

  it('supports custom intervals and rejects invalid ones', () => {
    const queue = new SoftReviewQueue({ 1: 2, 2: 4, 3: 8 });
    expect(queue.recordHit('node_a', 0)).toEqual({
      nodeId: 'node_a',
      box: 2,
      nextShowDay: 2,
    });
    expect(queue.recordHit('node_a', 2)).toEqual({
      nodeId: 'node_a',
      box: 3,
      nextShowDay: 6,
    });
    expect(queue.recordHit('node_a', 6)).toEqual({
      nodeId: 'node_a',
      box: 3,
      nextShowDay: 14,
    });
    expect(() => new SoftReviewQueue({ 1: 0 })).toThrow(RangeError);
    expect(() => new SoftReviewQueue({ 2: 1.5 })).toThrow(RangeError);
  });
});
