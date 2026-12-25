/**
 * 时间端口：packages/core 禁止直接调用 Date.now()，
 * 所有计时、犹豫检测与 Leitner 跨天调度都必须通过 IClock 注入。
 * 命名与路径 U（Unity / C#）保持 1:1：IClock.NowMs / TodayIndex。
 */
export interface IClock {
  /** 当前时间，单位毫秒（Unix epoch）。 */
  nowMs(): number;
  /** 当前天数索引（整数），用于复习调度等按天计算。 */
  todayIndex(): number;
}
