/**
 * 可插拔语音运行时适配器。
 *
 * 真实 sherpa-onnx WASM 运行时与中英文模型需要人工接入：
 * - 本仓库未安装 sherpa-onnx 相关 npm 包，也没有本地模型文件；
 * - 本模块不访问任何外部 CDN，也不在运行时 fetch 模型；
 * - 缺省与失败路径一律回退到 MockKeywordRuntime，并明确标记 source: 'mock' / isMock: true，
 *   UI 与结果区绝不允许把占位模拟伪装成真实 sherpa-onnx 识别。
 *
 * 人工接入方式：
 * 1. 将 sherpa-onnx WASM 运行时与精简中/英 KWS 模型放至本目录可控的本地静态位置；
 * 2. 实现 VoiceRuntime（source: 'sherpa-onnx', isMock: false），在 detect() 中只消费传入的
 *    16kHz 单声道窗口，不保留音频引用；
 * 3. 通过 `globalThis.__SHERPA_ONNX_SPIKE__` 注入 SherpaRuntimeProvider，或在 loadRuntime
 *    中接入本地加载器。届时 status.kind 会变为 'sherpa-ready'，UI 会自动切换来源标注。
 */
import { VOICE_KEYWORDS, type KeywordId, type VoiceKeyword } from './keywords';
import { computeRms, computeZeroCrossingRatio } from './ringBuffer';

export type RuntimeSource = 'sherpa-onnx' | 'mock';
export type RuntimeStatusKind = 'not-loaded' | 'mock-ready' | 'sherpa-ready' | 'unavailable';

export interface RuntimeStatus {
  readonly kind: RuntimeStatusKind;
  readonly source: RuntimeSource | null;
  readonly message: string;
  readonly realModelLoaded: boolean;
}

export interface KeywordScore {
  readonly keywordId: KeywordId;
  readonly keyword: string;
  readonly confidence: number;
}

export interface RuntimeResult {
  readonly source: RuntimeSource;
  readonly isMock: boolean;
  readonly hit: KeywordScore | null;
  readonly top: KeywordScore | null;
  readonly allScores: readonly KeywordScore[];
  readonly latencyMs: number;
  readonly note: string;
}

export interface VoiceRuntime {
  readonly source: RuntimeSource;
  readonly isMock: boolean;
  readonly keywords: readonly VoiceKeyword[];
  detect(window: Float32Array, sampleRate: number): Promise<RuntimeResult>;
  simulate?(keywordId?: KeywordId): RuntimeResult;
  dispose(): void;
}

export interface SherpaRuntimeCreateOptions {
  readonly modelBaseUrl?: string;
  readonly keywords: readonly VoiceKeyword[];
}

export interface SherpaRuntimeProvider {
  createRuntime(options: SherpaRuntimeCreateOptions): Promise<VoiceRuntime>;
}

export interface RuntimeLoadOptions {
  readonly preferReal?: boolean;
  readonly modelBaseUrl?: string;
  readonly provider?: SherpaRuntimeProvider;
}

export interface RuntimeLoadResult {
  readonly status: RuntimeStatus;
  readonly runtime: VoiceRuntime | null;
}

declare global {
  // eslint-disable-next-line no-var
  var __SHERPA_ONNX_SPIKE__: SherpaRuntimeProvider | undefined;
}

const REALTIME_NOTE = '占位模拟评分：仅依据能量/过零率的演示，不是真实语音识别结果';
const SPEECH_RMS_THRESHOLD = 0.015;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 占位模拟运行时：不包含任何模型，只根据能量与过零率做确定性演示评分。
 * 结果始终标记 source: 'mock' / isMock: true。
 */
export class MockKeywordRuntime implements VoiceRuntime {
  readonly source: RuntimeSource = 'mock';
  readonly isMock = true;
  readonly keywords: readonly VoiceKeyword[];
  private disposed = false;

  constructor(keywords: readonly VoiceKeyword[] = VOICE_KEYWORDS) {
    this.keywords = keywords;
  }

  async detect(window: Float32Array, _sampleRate: number): Promise<RuntimeResult> {
    if (this.disposed) {
      throw new Error('占位模拟运行时已释放');
    }
    const startedAt = nowMs();
    const rms = computeRms(window);
    const zcr = computeZeroCrossingRatio(window);
    const silenceNote = '能量不足：占位模拟未触发关键词评分（不是真实语音识别结果）';

    if (window.length === 0 || rms < SPEECH_RMS_THRESHOLD) {
      return {
        source: this.source,
        isMock: true,
        hit: null,
        top: null,
        allScores: [],
        latencyMs: round2(nowMs() - startedAt),
        note: silenceNote,
      };
    }

    const energy = Math.min(1, rms / 0.25);
    const seed = (energy * 7.31 + zcr * 53.7 + (window.length % 97) * 0.013) % 1;
    const allScores = this.keywords
      .map((keyword, index) => {
        const raw = Math.abs(Math.sin((seed + index * 0.61803398875) * Math.PI * 2));
        return {
          keywordId: keyword.id,
          keyword: keyword.label,
          confidence: round2(0.2 + raw * 0.35),
        };
      })
      .sort((left, right) => right.confidence - left.confidence);

    const top = allScores[0] ?? null;
    return {
      source: this.source,
      isMock: true,
      hit: top,
      top,
      allScores,
      latencyMs: round2(nowMs() - startedAt),
      note: REALTIME_NOTE,
    };
  }

  simulate(keywordId?: KeywordId): RuntimeResult {
    if (this.disposed) {
      throw new Error('占位模拟运行时已释放');
    }
    const keyword = this.keywords.find((item) => item.id === keywordId) ?? this.keywords[0];
    if (!keyword) {
      throw new Error('关键词表为空');
    }
    const score: KeywordScore = {
      keywordId: keyword.id,
      keyword: keyword.label,
      confidence: 0.42,
    };
    return {
      source: this.source,
      isMock: true,
      hit: score,
      top: score,
      allScores: [score],
      latencyMs: 0,
      note: '占位模拟命中：由“模拟一次命中”按钮触发，不是真实语音识别结果',
    };
  }

  dispose(): void {
    this.disposed = true;
  }
}

/** 结果来源的展示文案：只有真实运行时才允许显示“真实模型”。 */
export function runtimeDisplayLabel(source: RuntimeSource, isMock: boolean): string {
  if (source === 'sherpa-onnx' && !isMock) {
    return '真实模型 sherpa-onnx';
  }
  return '占位模拟（非真实 sherpa-onnx 识别）';
}

export function isRealRuntimeResult(result: Pick<RuntimeResult, 'source' | 'isMock'>): boolean {
  return result.source === 'sherpa-onnx' && !result.isMock;
}

function readGlobalProvider(): SherpaRuntimeProvider | undefined {
  const candidate = (globalThis as { __SHERPA_ONNX_SPIKE__?: unknown }).__SHERPA_ONNX_SPIKE__;
  if (typeof candidate === 'object' && candidate !== null && typeof (candidate as SherpaRuntimeProvider).createRuntime === 'function') {
    return candidate as SherpaRuntimeProvider;
  }
  return undefined;
}

function mockStatus(message: string, source: RuntimeSource | null = 'mock'): RuntimeStatus {
  return {
    kind: 'mock-ready',
    source,
    message,
    realModelLoaded: false,
  };
}

/**
 * 加载语音运行时：优先尝试人工注入的真实 sherpa-onnx 适配器；缺失或失败时回退占位模拟。
 * 本函数不会发起任何网络请求。
 */
export async function loadRuntime(options: RuntimeLoadOptions = {}): Promise<RuntimeLoadResult> {
  const preferReal = options.preferReal ?? true;
  const provider = options.provider ?? readGlobalProvider();

  if (!preferReal) {
    return {
      status: mockStatus('当前为占位模拟检测（非真实 sherpa-onnx 识别）'),
      runtime: new MockKeywordRuntime(),
    };
  }

  if (!provider) {
    return {
      status: mockStatus(
        '未找到本地 sherpa-onnx 运行时与模型（需人工接入）；已回退为占位模拟检测（非真实 sherpa-onnx 识别结果）',
      ),
      runtime: new MockKeywordRuntime(),
    };
  }

  try {
    const runtime = await provider.createRuntime({
      modelBaseUrl: options.modelBaseUrl,
      keywords: VOICE_KEYWORDS,
    });
    if (runtime.source !== 'sherpa-onnx' || runtime.isMock) {
      throw new Error('适配器未返回真实的 sherpa-onnx 运行时');
    }
    return {
      status: {
        kind: 'sherpa-ready',
        source: 'sherpa-onnx',
        message: '真实 sherpa-onnx 运行时已就绪',
        realModelLoaded: true,
      },
      runtime,
    };
  } catch (error) {
    return {
      status: mockStatus(
        `真实 sherpa-onnx 加载失败（${describeError(error)}）；已回退为占位模拟检测（非真实 sherpa-onnx 识别结果）`,
      ),
      runtime: new MockKeywordRuntime(),
    };
  }
}

export function createMockRuntime(keywords: readonly VoiceKeyword[] = VOICE_KEYWORDS): VoiceRuntime {
  return new MockKeywordRuntime(keywords);
}
