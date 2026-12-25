/**
 * 事件总线端口：core 通过类型化事件向 UI / 音频 / 渲染层广播状态，
 * on() 返回取消订阅函数，便于 Vue 组件卸载时释放监听。
 */
export interface IEventBus {
  emit<T>(type: string, payload: T): void;
  on<T>(type: string, handler: (payload: T) => void): () => void;
}
