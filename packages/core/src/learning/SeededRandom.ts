import type { IRandom } from '../ports/IRandom';

/**
 * 确定性伪随机数实现（mulberry32），用于题库参数采样与干扰项洗牌。
 * 相同 seed 在 TS 与 C# 两侧必须产生完全一致的序列。
 */
export class SeededRandom implements IRandom {
  readonly seed: number;
  private state: number;

  constructor(seed: number) {
    if (!Number.isFinite(seed)) {
      throw new RangeError('SeededRandom: seed must be a finite number');
    }
    this.seed = seed >>> 0;
    this.state = this.seed;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  nextInt(minInclusive: number, maxInclusive: number): number {
    if (!Number.isInteger(minInclusive) || !Number.isInteger(maxInclusive)) {
      throw new RangeError('SeededRandom.nextInt: bounds must be integers');
    }
    if (minInclusive > maxInclusive) {
      throw new RangeError('SeededRandom.nextInt: min must be <= max');
    }
    const span = maxInclusive - minInclusive + 1;
    return minInclusive + Math.floor(this.next() * span);
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new RangeError('SeededRandom.pick: items must not be empty');
    }
    const index = this.nextInt(0, items.length - 1);
    const value = items[index];
    if (value === undefined) {
      throw new RangeError('SeededRandom.pick: index out of range');
    }
    return value;
  }
}
