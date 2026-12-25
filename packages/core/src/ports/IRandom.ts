/**
 * 随机数端口：packages/core 禁止直接调用 Math.random()，
 * 所有题目参数、干扰项与冷却采样必须通过 IRandom 注入，保证可确定性回放测试。
 */
export interface IRandom {
  /** 种子值；相同 seed 的实现必须产生完全一致的序列。 */
  readonly seed: number;
  /** 返回 [0, 1) 区间的浮点数。 */
  next(): number;
  /** 返回 [minInclusive, maxInclusive] 闭区间内的整数。 */
  nextInt(minInclusive: number, maxInclusive: number): number;
  /** 从非空数组中返回一个元素。 */
  pick<T>(items: readonly T[]): T;
}
