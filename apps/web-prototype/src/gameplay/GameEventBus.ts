import type { IEventBus } from '@island/core/ports';

/** 轻量类型化事件总线（实现 core 的 IEventBus 端口），供玩法系统 → UI/音频/渲染订阅。 */
export class GameEventBus implements IEventBus {
  private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();

  emit<T>(type: string, payload: T): void {
    const handlers = this.listeners.get(type);
    if (!handlers || handlers.size === 0) return;
    for (const handler of [...handlers]) {
      handler(payload);
    }
  }

  on<T>(type: string, handler: (payload: T) => void): () => void {
    let handlers = this.listeners.get(type);
    if (!handlers) {
      handlers = new Set();
      this.listeners.set(type, handlers);
    }
    const wrapped = handler as (payload: unknown) => void;
    handlers.add(wrapped);
    return () => {
      handlers?.delete(wrapped);
      if (handlers && handlers.size === 0) {
        this.listeners.delete(type);
      }
    };
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  clear(): void {
    this.listeners.clear();
  }
}
