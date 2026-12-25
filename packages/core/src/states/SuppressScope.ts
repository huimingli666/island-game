/**
 * 引用计数型静默作用域：滑草、过山车、微交互期间进入，
 * 期间生活提醒与随机奇遇被静默；支持同一来源重复进入与不同来源嵌套。
 */
export type SuppressSource = string;
export type SuppressListener = (active: boolean) => void;

export class SuppressScope {
  private readonly counts = new Map<string, number>();
  private readonly listeners = new Set<SuppressListener>();
  private total = 0;

  /** 当前是否有任意静默作用域处于激活状态。 */
  isActive(): boolean {
    return this.total > 0;
  }

  /** 当前激活的作用域引用计数总数。 */
  get count(): number {
    return this.total;
  }

  /** 某个来源的引用计数。 */
  countOf(source: SuppressSource = 'default'): number {
    return this.counts.get(source) ?? 0;
  }

  /** 进入作用域（同一来源可重复进入，计数累加）。仅在 false→true 时通知监听者。 */
  enter(source: SuppressSource = 'default'): void {
    this.counts.set(source, this.countOf(source) + 1);
    this.total += 1;
    if (this.total === 1) {
      this.notify(true);
    }
  }

  /** 退出作用域；对未进入的来源调用为空操作，保证计数不会为负。 */
  exit(source: SuppressSource = 'default'): void {
    const current = this.countOf(source);
    if (current <= 0) return;
    if (current === 1) {
      this.counts.delete(source);
    } else {
      this.counts.set(source, current - 1);
    }
    this.total -= 1;
    if (this.total === 0) {
      this.notify(false);
    }
  }

  /** 订阅激活状态变化，返回取消订阅函数。 */
  onChange(listener: SuppressListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 强制清空所有层级；若此前处于激活状态则通知 false。 */
  reset(): void {
    if (this.total === 0) return;
    this.counts.clear();
    this.total = 0;
    this.notify(false);
  }

  private notify(active: boolean): void {
    for (const listener of [...this.listeners]) {
      listener(active);
    }
  }
}
