/**
 * 语音 Worker 入口：麦克风采集（Worker 内 MediaStreamTrackProcessor）与占位/真实运行时推理
 * 都在 Worker 内完成；主线程只做 UI、权限请求与消息传递。
 */
import { loadRuntime } from './runtime';
import type { MainToWorkerMessage, WorkerToMainMessage } from './protocol';
import { detectWorkerCapabilities, VoiceWorkerCore } from './workerCore';

interface DedicatedWorkerScopeLike {
  postMessage(message: WorkerToMainMessage, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<MainToWorkerMessage>) => void) | null;
  close(): void;
}

const scope = globalThis as unknown as DedicatedWorkerScopeLike;

const core = new VoiceWorkerCore({
  runtimeLoader: (options) => loadRuntime(options),
  post: (message, transfer) => {
    if (transfer && transfer.length > 0) {
      scope.postMessage(message, transfer);
    } else {
      scope.postMessage(message);
    }
  },
  onDispose: () => {
    scope.close();
  },
  capabilities: detectWorkerCapabilities(globalThis),
});

scope.onmessage = (event: MessageEvent<MainToWorkerMessage>) => {
  void core.handleMessage(event.data);
};
