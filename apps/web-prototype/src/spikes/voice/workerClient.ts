/**
 * 浏览器端 Worker 端口封装。`new Worker(new URL('./voice.worker.ts', import.meta.url), ...)`
 * 会让 Vite 在构建时生成独立 Worker chunk，不进入主线首包。
 */
import type { MainToWorkerMessage, WorkerToMainMessage } from './protocol';

export interface VoiceWorkerPort {
  postMessage(message: MainToWorkerMessage, transfer?: Transferable[]): void;
  onMessage(handler: (message: WorkerToMainMessage) => void): void;
  onError(handler: (message: string) => void): void;
  terminate(): void;
}

export function createModuleWorkerPort(): VoiceWorkerPort {
  if (typeof Worker === 'undefined') {
    throw new Error('当前环境不支持 Web Worker');
  }
  const worker = new Worker(new URL('./voice.worker.ts', import.meta.url), {
    type: 'module',
    name: 'voice-spike-worker',
  });
  let messageHandler: ((message: WorkerToMainMessage) => void) | null = null;
  let errorHandler: ((message: string) => void) | null = null;

  worker.onmessage = (event: MessageEvent<WorkerToMainMessage>) => {
    messageHandler?.(event.data);
  };
  worker.onerror = (event: ErrorEvent) => {
    if (typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    errorHandler?.(event.message || '语音 Worker 运行异常');
  };
  worker.onmessageerror = () => {
    errorHandler?.('语音 Worker 消息解析失败');
  };

  return {
    postMessage(message, transfer) {
      if (transfer && transfer.length > 0) {
        worker.postMessage(message, transfer);
      } else {
        worker.postMessage(message);
      }
    },
    onMessage(handler) {
      messageHandler = handler;
    },
    onError(handler) {
      errorHandler = handler;
    },
    terminate() {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    },
  };
}
