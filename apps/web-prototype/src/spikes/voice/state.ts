/**
 * T15 语音 Spike 的纯状态机（不依赖 DOM / Worker，可在 Node 中单测）。
 *
 * 关键护栏：
 * - `fallbackActive` 在销毁前始终为 true：无论模型缺失、Worker 不可用、麦克风被拒绝或不支持，
 *   “听示范点选”兜底都必须完整可用。
 * - 占位模拟结果只能显示为“占位模拟（非真实 sherpa-onnx 识别）”，绝不冒充真实模型。
 */
import { getKeyword, type KeywordId, type VoiceKeyword } from './keywords';
import type { CaptureMode } from './protocol';
import { DEFAULT_SAMPLE_RATE, MAX_RING_BUFFER_SECONDS } from './ringBuffer';
import { runtimeDisplayLabel, type RuntimeResult, type RuntimeSource, type RuntimeStatus } from './runtime';

export type MicState = 'idle' | 'requesting' | 'active' | 'stopped' | 'denied' | 'unsupported' | 'no-device' | 'error';
export type ModelDisplayState = 'not-loaded' | 'mock' | 'real' | 'unavailable';
export type ResultSourceKind = RuntimeSource | 'point-select';

export const MOCK_DISCLAIMER_TEXT = '当前为占位/模拟检测，非真实 sherpa-onnx 识别结果，待人工接入模型实测';

export interface DisplayResult {
  readonly kind: 'hit' | 'miss' | 'pick';
  readonly keyword: string | null;
  readonly keywordId: KeywordId | null;
  readonly confidence: number | null;
  readonly confidenceNote: string;
  readonly source: ResultSourceKind;
  readonly sourceLabel: string;
  readonly note: string;
}

export interface VoiceSpikeState {
  readonly mic: MicState;
  readonly micMessage: string;
  readonly model: ModelDisplayState;
  readonly modelMessage: string;
  readonly runtimeStatus: RuntimeStatus | null;
  readonly workerReady: boolean;
  readonly workerAvailable: boolean;
  readonly captureMode: CaptureMode | null;
  readonly fallbackActive: boolean;
  readonly lastResult: DisplayResult | null;
  readonly feedback: string;
  readonly bufferSize: number;
  readonly bufferCapacitySamples: number;
  readonly bufferAllZero: boolean;
  readonly disposed: boolean;
}

export type VoiceSpikeEvent =
  | { readonly type: 'WORKER_READY'; readonly runtimeStatus: RuntimeStatus; readonly bufferCapacitySamples: number }
  | { readonly type: 'WORKER_UNAVAILABLE'; readonly message: string }
  | { readonly type: 'WORKER_ERROR'; readonly message: string }
  | { readonly type: 'MIC_REQUEST' }
  | { readonly type: 'MIC_ACTIVE'; readonly captureMode: CaptureMode }
  | { readonly type: 'MIC_DENIED' }
  | { readonly type: 'MIC_UNSUPPORTED' }
  | { readonly type: 'MIC_NO_DEVICE' }
  | { readonly type: 'MIC_ERROR'; readonly detail?: string }
  | { readonly type: 'MIC_STOPPED'; readonly allZero?: boolean }
  | { readonly type: 'DETECTION_RESULT'; readonly result: RuntimeResult }
  | { readonly type: 'PICK_KEYWORD'; readonly keywordId: KeywordId }
  | { readonly type: 'BUFFER_STATE'; readonly bufferSize: number; readonly bufferCapacitySamples: number; readonly allZero: boolean }
  | { readonly type: 'FEEDBACK'; readonly message: string }
  | { readonly type: 'DISPOSE' };

export function createInitialVoiceSpikeState(): VoiceSpikeState {
  return {
    mic: 'idle',
    micMessage: '麦克风未开启',
    model: 'not-loaded',
    modelMessage: '真实模型未加载（等待语音内核就绪）',
    runtimeStatus: null,
    workerReady: false,
    workerAvailable: true,
    captureMode: null,
    fallbackActive: true,
    lastResult: null,
    feedback: '可以点击「开始麦克风」，也可以直接使用下方的「听示范点选」。',
    bufferSize: 0,
    bufferCapacitySamples: MAX_RING_BUFFER_SECONDS * DEFAULT_SAMPLE_RATE,
    bufferAllZero: true,
    disposed: false,
  };
}

/** “听示范点选”兜底是否可用；销毁前恒为 true。 */
export function isFallbackActive(state: VoiceSpikeState): boolean {
  return !state.disposed && state.fallbackActive;
}

export function micButtonLabel(state: VoiceSpikeState): string {
  if (state.mic === 'requesting') {
    return '正在请求麦克风…';
  }
  if (state.mic === 'active') {
    return '停止麦克风';
  }
  return '开始麦克风';
}

export function isMicToggleDisabled(state: VoiceSpikeState): boolean {
  if (state.disposed || state.mic === 'requesting') {
    return true;
  }
  return !state.workerAvailable || (!state.workerReady && state.model !== 'mock' && state.model !== 'real');
}

export function modelStateFromRuntimeStatus(status: RuntimeStatus): { model: ModelDisplayState; message: string } {
  switch (status.kind) {
    case 'sherpa-ready':
      return { model: 'real', message: status.message || '真实 sherpa-onnx 模型已就绪' };
    case 'mock-ready':
      return { model: 'mock', message: status.message || '模型未加载 · 当前为占位模拟检测（非真实 sherpa-onnx 识别）' };
    case 'unavailable':
      return { model: 'unavailable', message: status.message || '真实模型不可用 · 仅可用听示范点选兜底' };
    case 'not-loaded':
    default:
      return { model: 'not-loaded', message: status.message || '真实模型未加载' };
  }
}

export function describeRuntimeResult(result: RuntimeResult): DisplayResult {
  const sourceLabel = runtimeDisplayLabel(result.source, result.isMock);
  const real = result.source === 'sherpa-onnx' && !result.isMock;
  if (result.hit) {
    return {
      kind: 'hit',
      keyword: result.hit.keyword,
      keywordId: result.hit.keywordId,
      confidence: result.hit.confidence,
      confidenceNote: real ? '模型置信度' : '占位置信度（非真实模型置信度）',
      source: result.source,
      sourceLabel,
      note: result.note,
    };
  }
  return {
    kind: 'miss',
    keyword: null,
    keywordId: null,
    confidence: null,
    confidenceNote: '—',
    source: result.source,
    sourceLabel,
    note: result.note,
  };
}

export function describePick(keyword: VoiceKeyword): DisplayResult {
  return {
    kind: 'pick',
    keyword: keyword.label,
    keywordId: keyword.id,
    confidence: null,
    confidenceNote: '—（人工点选，无语音置信度）',
    source: 'point-select',
    sourceLabel: '听示范点选兜底（人工选择，非语音识别）',
    note: '通过「听示范点选」兜底选择了关键词；不涉及模型推理，也不代表语音识别命中。',
  };
}

function describeResultFeedback(result: RuntimeResult): string {
  const real = result.source === 'sherpa-onnx' && !result.isMock;
  const sourceText = real ? '真实模型' : '占位模拟';
  if (result.hit) {
    const confidenceLabel = real ? '置信度' : '占位置信度';
    return `${sourceText}命中：${result.hit.keyword}（${confidenceLabel} ${result.hit.confidence.toFixed(2)}）`;
  }
  return `${sourceText}未命中关键词，可以再试一次或使用「听示范点选」兜底。`;
}

function stoppedState(
  state: VoiceSpikeState,
  event: Extract<VoiceSpikeEvent, { type: 'MIC_DENIED' | 'MIC_UNSUPPORTED' | 'MIC_NO_DEVICE' | 'MIC_ERROR' }>,
): VoiceSpikeState {
  const base = {
    ...state,
    captureMode: null,
    fallbackActive: true,
  };
  switch (event.type) {
    case 'MIC_DENIED':
      return {
        ...base,
        mic: 'denied',
        micMessage: '麦克风权限被拒绝（已启用点选兜底）',
        feedback: '没有拿到麦克风权限，已切换到「听示范点选」兜底，你仍然可以完成完整演示。',
      };
    case 'MIC_UNSUPPORTED':
      return {
        ...base,
        mic: 'unsupported',
        micMessage: '当前浏览器不支持麦克风采集（已启用点选兜底）',
        feedback: '当前浏览器不支持麦克风采集，已启用「听示范点选」兜底，你仍然可以完成完整演示。',
      };
    case 'MIC_NO_DEVICE':
      return {
        ...base,
        mic: 'no-device',
        micMessage: '没有检测到可用的麦克风（已启用点选兜底）',
        feedback: '没有检测到可用的麦克风，已启用「听示范点选」兜底，你仍然可以完成完整演示。',
      };
    case 'MIC_ERROR':
    default:
      return {
        ...base,
        mic: 'error',
        micMessage: `麦克风采集异常${event.detail ? `：${event.detail}` : ''}（已启用点选兜底）`,
        feedback: '麦克风暂时不可用，已启用「听示范点选」兜底，你仍然可以完成完整演示。',
      };
  }
}

export function reduceVoiceSpikeState(state: VoiceSpikeState, event: VoiceSpikeEvent): VoiceSpikeState {
  if (state.disposed && event.type !== 'DISPOSE') {
    return state;
  }
  switch (event.type) {
    case 'WORKER_READY': {
      const mapped = modelStateFromRuntimeStatus(event.runtimeStatus);
      return {
        ...state,
        model: mapped.model,
        modelMessage: mapped.message,
        runtimeStatus: event.runtimeStatus,
        workerReady: true,
        workerAvailable: true,
        bufferCapacitySamples: event.bufferCapacitySamples,
      };
    }
    case 'WORKER_UNAVAILABLE': {
      return {
        ...state,
        model: 'unavailable',
        modelMessage: event.message,
        runtimeStatus: null,
        workerReady: false,
        workerAvailable: false,
        captureMode: null,
        mic: state.mic === 'requesting' || state.mic === 'active' ? 'idle' : state.mic,
        fallbackActive: true,
        feedback: '语音内核不可用，已保留「听示范点选」兜底，你仍然可以完成完整演示。',
      };
    }
    case 'WORKER_ERROR': {
      return {
        ...state,
        fallbackActive: true,
        feedback: `语音内核提示：${event.message}（已保留「听示范点选」兜底）`,
      };
    }
    case 'MIC_REQUEST': {
      return {
        ...state,
        mic: 'requesting',
        micMessage: '正在请求麦克风权限…',
        captureMode: null,
        fallbackActive: true,
        feedback: '请在浏览器弹窗中允许使用麦克风（仅采集，音频不上传、不落盘）。',
      };
    }
    case 'MIC_ACTIVE': {
      return {
        ...state,
        mic: 'active',
        micMessage:
          event.captureMode === 'worker-track'
            ? '采集中（Worker 内直接采集与推理）'
            : event.captureMode === 'worklet-port'
              ? '采集中（音频线程采集，端口直连 Worker 推理）'
              : '采集中（音频线程采集，帧经消息转发至 Worker 推理）',
        captureMode: event.captureMode,
        fallbackActive: true,
        feedback: '麦克风已开启，正在监听关键词；关闭麦克风会立即停止音轨并清零缓冲。',
      };
    }
    case 'MIC_DENIED':
    case 'MIC_UNSUPPORTED':
    case 'MIC_NO_DEVICE':
    case 'MIC_ERROR': {
      return stoppedState(state, event);
    }
    case 'MIC_STOPPED': {
      return {
        ...state,
        mic: 'stopped',
        micMessage: '已停止（音轨已关闭，缓冲已清零）',
        captureMode: null,
        fallbackActive: true,
        bufferSize: 0,
        bufferAllZero: event.allZero ?? true,
        feedback: '麦克风已关闭，音轨已停止，RingBuffer 已清零并释放。',
      };
    }
    case 'DETECTION_RESULT': {
      return {
        ...state,
        lastResult: describeRuntimeResult(event.result),
        fallbackActive: true,
        feedback: describeResultFeedback(event.result),
      };
    }
    case 'PICK_KEYWORD': {
      const keyword = getKeyword(event.keywordId);
      return {
        ...state,
        lastResult: describePick(keyword),
        fallbackActive: true,
        feedback: `已通过「听示范点选」选择：${keyword.label}（${keyword.zh}）`,
      };
    }
    case 'BUFFER_STATE': {
      return {
        ...state,
        bufferSize: event.bufferSize,
        bufferCapacitySamples: event.bufferCapacitySamples,
        bufferAllZero: event.allZero,
      };
    }
    case 'FEEDBACK': {
      return {
        ...state,
        feedback: event.message,
      };
    }
    case 'DISPOSE': {
      return {
        ...state,
        disposed: true,
        mic: state.mic === 'active' || state.mic === 'requesting' || state.mic === 'idle' ? 'stopped' : state.mic,
        micMessage: '已销毁（音轨已停止，缓冲已清零）',
        captureMode: null,
        fallbackActive: false,
        bufferSize: 0,
        bufferAllZero: true,
        feedback: '语音 Spike 已销毁并完成清理。',
      };
    }
    default:
      return state;
  }
}
