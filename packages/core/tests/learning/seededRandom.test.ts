import { describe, expect, it } from 'vitest';
import { SeededRandom } from '../../src/learning/SeededRandom';

describe('SeededRandom', () => {
  it('reproduces the same sequence for the same seed', () => {
    const left = new SeededRandom(42);
    const right = new SeededRandom(42);
    const leftSequence = Array.from({ length: 8 }, () => left.next());
    const rightSequence = Array.from({ length: 8 }, () => right.next());
    expect(leftSequence).toEqual(rightSequence);
    for (const value of leftSequence) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it('differs across seeds and normalizes seed to uint32', () => {
    const a = new SeededRandom(1);
    const b = new SeededRandom(2);
    const first = a.next();
    const second = b.next();
    expect(first).not.toBe(second);
    expect(new SeededRandom(-1).seed).toBe(4294967295);
    expect(new SeededRandom(1.9).seed).toBe(1);
  });

  it('samples inclusive integer ranges', () => {
    const random = new SeededRandom(7);
    const seen = new Set<number>();
    for (let index = 0; index < 100; index += 1) {
      const value = random.nextInt(1, 3);
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(1);
      expect(value).toBeLessThanOrEqual(3);
      seen.add(value);
    }
    expect([...seen].sort()).toEqual([1, 2, 3]);
    expect(random.nextInt(5, 5)).toBe(5);
  });

  it('picks elements and rejects invalid inputs', () => {
    const random = new SeededRandom(99);
    const items = ['a', 'b', 'c'] as const;
    for (let index = 0; index < 20; index += 1) {
      expect(items).toContain(random.pick(items));
    }
    expect(() => random.pick([])).toThrow(RangeError);
    expect(() => random.nextInt(2, 1)).toThrow(RangeError);
    expect(() => random.nextInt(1.5, 3)).toThrow(RangeError);
    expect(() => new SeededRandom(Number.NaN)).toThrow(RangeError);
    expect(() => new SeededRandom(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
