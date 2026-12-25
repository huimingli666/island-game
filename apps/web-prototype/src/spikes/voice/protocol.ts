/**
 * 主线程 ↔ 语音 Worker 的消息协议（纯类型 + 类型守卫，不依赖真实 Worker）。
 */
import type { KeywordId, VoiceKeyword } from './keywords';
import type { RuntimeResult, RuntimeSource, RuntimeStatus } from './runtime';

/**
 * 采集方式：
 * - worker-track：Worker 内 MediaStreamTrackProcessor 直接读取转交的音轨；
 * - worklet-port：AudioWorklet（音频线程）采集，MessagePort 直接转交给 Worker，主线程不经手音频；
 * - main-bridge：AudioWorklet/ScriptProcessor 采集后经主线程消息转发到 Worker（兼容回退）。
 */
export type CaptureMode = 'worker-track' | 'worklet-port' | 'main-bridge';

export interface WorkerCapabilities {
  readonly trackProcessor: boolean;
  readonly worker: boolean;
}

/**
 * Worker 侧可用的音轨最小接口（MediaStreamTrack 满足该结构）。
 */
export interface CaptureTrackLike {
  stop(): void;
  getSettings?(): { sampleRate?: number; channelCount?: number };
}

export type MainToWorkerMessage =
  | { readonly type: 'ping' }
  | { readonly type: 'init'; readonly preferReal?: boolean; readonly modelBaseUrl?: string }
  | { readonly type: 'capture-start'; readonly mode: 'worker-track'; readonly track: CaptureTrackLike }
  | { readonly type: 'capture-start'; readonly mode: 'worklet-port'; readonly framePort: MessagePort }
  | { readonly type: 'capture-start'; readonly mode: 'main-bridge' }
  | { readonly type: 'audio-frame'; readonly samples: Float32Array; readonly sampleRate: number }
  | { readonly type: 'simulate'; readonly keywordId?: KeywordId }
  | { readonly type: 'capture-stop' }
  | { readonly type: 'clear' }
  | { readonly type: 'debug-state' }
  | { readonly type: 'dispose' };

export type WorkerErrorCode =
  | 'INVALID_MESSAGE'
  | 'INIT_FAILED'
  | 'NOT_READY'
  | 'CAPTURE_FAILED'
  | 'TRACK_PROCESSOR_UNAVAILABLE'
  | 'TRACK_CAPTURE_FAILED'
  | 'DETECTION_FAILED'
  | 'SIMULATE_UNSUPPORTED';

export interface BufferDebugState {
  readonly bufferSize: number;
  readonly capacitySamples: number;
  readonly capacitySeconds: number;
  readonly allZero: boolean;
  readonly totalWritten: number;
  readonly captureActive: boolean;
  readonly captureMode: CaptureMode | null;
  readonly runtimeSource: RuntimeSource | null;
  readonly disposed: boolean;
}

export interface WorkerResultEnvelope {
  readonly result: RuntimeResult;
  readonly bufferSizeAfter: number;
  readonly capacitySamples: number;
  readonly clearedAfterInference: boolean;
  readonly energyRms: number;
  readonly detectionCount: number;
}

export type WorkerToMainMessage =
  | { readonly type: 'pong'; readonly capabilities: WorkerCapabilities }
  | {
      readonly type: 'ready';
      readonly runtimeStatus: RuntimeStatus;
      readonly keywords: readonly VoiceKeyword[];
      readonly capabilities: WorkerCapabilities;
      readonly bufferCapacitySamples: number;
      readonly bufferCapacitySeconds: number;
    }
  | { readonly type: 'runtime-status'; readonly runtimeStatus: RuntimeStatus }
  | { readonly type: 'capture-started'; readonly mode: CaptureMode }
  | {
      readonly type: 'capture-stopped';
      readonly mode: CaptureMode | null;
      readonly clearedSamples: number;
      readonly allZero: boolean;
      readonly trackStopped: boolean;
    }
  | { readonly type: 'result'; readonly payload: WorkerResultEnvelope }
  | { readonly type: 'buffer-cleared'; readonly clearedSamples: number; readonly allZero: boolean }
  | { readonly type: 'debug-state'; readonly state: BufferDebugState }
  | { readonly type: 'error'; readonly code: WorkerErrorCode; readonly message: string }
  | { readonly type: 'disposed' };

const MAIN_TO_WORKER_TYPES: ReadonlySet<string> = new Set([
  'ping',
  'init',
  'capture-start',
  'audio-frame',
  'simulate',
  'capture-stop',
  'clear',
  'debug-state',
  'dispose',
]);

const WORKER_TO_MAIN_TYPES: ReadonlySet<string> = new Set([
  'pong',
  'ready',
  'runtime-status',
  'capture-started',
  'capture-stopped',
  'result',
  'buffer-cleared',
  'debug-state',
  'error',
  'disposed',
]);

function readType(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const type = (value as { type?: unknown }).type;
  return typeof type === 'string' ? type : null;
}

export function isMainToWorkerMessage(value: unknown): value is MainToWorkerMessage {
  const type = readType(value);
  return type !== null && MAIN_TO_WORKER_TYPES.has(type);
}

export function isWorkerToMainMessage(value: unknown): value is WorkerToMainMessage {
  const type = readType(value);
  return type !== null && WORKER_TO_MAIN_TYPES.has(type);
}
