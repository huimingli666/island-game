import type { IClock, IEventBus, IRandom } from '../../src/ports/index';

/** 可手动推进的测试时钟（避免真实时间与 Date.now）。 */
export class FakeClock implements IClock {
  private now: number;
  private day: number;

  constructor(nowMs = 0, todayIndex = 0) {
    this.now = nowMs;
    this.day = todayIndex;
  }

  nowMs(): number {
    return this.now;
  }

  todayIndex(): number {
    return this.day;
  }

  advance(ms: number): void {
    this.now += ms;
  }

  setNow(ms: number): void {
    this.now = ms;
  }

  setDay(dayIndex: number): void {
    this.day = dayIndex;
  }
}

export interface RecordedEvent {
  type: string;
  payload: unknown;
}

/** 同步事件总线，记录全部 emit 并支持 on/取消订阅。 */
export class FakeEventBus implements IEventBus {
  readonly events: RecordedEvent[] = [];
  private readonly handlers = new Map<string, Set<(payload: unknown) => void>>();

  emit<T>(type: string, payload: T): void {
    this.events.push({ type, payload });
    const handlers = this.handlers.get(type);
    if (!handlers) return;
    for (const handler of [...handlers]) {
      handler(payload as unknown);
    }
  }

  on<T>(type: string, handler: (payload: T) => void): () => void {
    let handlers = this.handlers.get(type);
    if (!handlers) {
      handlers = new Set();
      this.handlers.set(type, handlers);
    }
    const wrapped = handler as (payload: unknown) => void;
    handlers.add(wrapped);
    return () => {
      handlers.delete(wrapped);
    };
  }

  eventsOfType<T = unknown>(type: string): T[] {
    return this.events
      .filter((event) => event.type === type)
      .map((event) => event.payload as T);
  }
}

/**
 * 脚本化随机数：nextInt 按顺序消费 ints（越界则夹取，空则返回 min），
 * next 按顺序消费 floats（空则返回 0）。用于跨语言 Golden 复现。
 */
export class ScriptedRandom implements IRandom {
  readonly seed = 0;
  private readonly ints: number[];
  private readonly floats: number[];

  constructor(ints: readonly number[] = [], floats: readonly number[] = []) {
    this.ints = [...ints];
    this.floats = [...floats];
  }

  next(): number {
    return this.floats.shift() ?? 0;
  }

  nextInt(minInclusive: number, maxInclusive: number): number {
    const next = this.ints.shift();
    if (next === undefined) return minInclusive;
    return Math.min(maxInclusive, Math.max(minInclusive, next));
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new RangeError('ScriptedRandom.pick: items must not be empty');
    }
    const index = this.nextInt(0, items.length - 1);
    const value = items[index];
    if (value === undefined) {
      throw new RangeError('ScriptedRandom.pick: index out of range');
    }
    return value;
  }
}
