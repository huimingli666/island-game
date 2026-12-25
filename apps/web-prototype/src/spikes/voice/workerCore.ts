/**
 * 语音 Worker 的纯逻辑内核：RingBuffer + 可插拔运行时 + 采集生命周期。
 * 不直接依赖 DedicatedWorkerGlobalScope，可在 Vitest/Node 中注入 post 回调测试。
 */
import { AudioRingBuffer, computeRms, resampleLinear, DEFAULT_SAMPLE_RATE } from './ringBuffer';
import { VOICE_KEYWORDS, isKeywordId, type KeywordId, type VoiceKeyword } from './keywords';
import {
  loadRuntime,
  type RuntimeLoadOptions,
  type RuntimeResult,
  type RuntimeStatus,
  type VoiceRuntime,
} from './runtime';
import type {
  BufferDebugState,
  CaptureMode,
  CaptureTrackLike,
  MainToWorkerMessage,
  WorkerCapabilities,
  WorkerErrorCode,
  WorkerToMainMessage,
} from './protocol';

const DEFAULT_DETECT_INTERVAL_SECONDS = 1;
const DEFAULT_MIN_SPEECH_RMS = 0.015;

interface AudioDataLike {
  readonly numberOfFrames: number;
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  copyTo(destination: Float32Array, options: { planeIndex: number; format?: string }): void;
  close(): void;
}

interface TrackReaderLike {
  read(): Promise<{ done: boolean; value?: AudioDataLike }>;
  cancel(): Promise<void>;
}

interface TrackProcessorLike {
  readonly readable: { getReader(): TrackReaderLike };
}

type TrackProcessorCtor = new (init: { track: unknown }) => TrackProcessorLike;

export type RuntimeLoader = (options: RuntimeLoadOptions) => Promise<{ status: RuntimeStatus; runtime: VoiceRuntime | null }>;

export interface VoiceWorkerCoreOptions {
  readonly runtimeLoader?: RuntimeLoader;
  readonly post?: (message: WorkerToMainMessage, transfer?: Transferable[]) => void;
  readonly onDispose?: () => void;
  readonly capabilities?: Partial<WorkerCapabilities>;
  readonly sampleRate?: number;
  readonly capacitySeconds?: number;
  readonly frameSize?: number;
  readonly detectIntervalSeconds?: number;
  readonly minSpeechRms?: number;
  readonly now?: () => number;
  readonly trackProcessorCtor?: TrackProcessorCtor | null;
}

function defaultNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function readTrackProcessorCtor(override?: TrackProcessorCtor | null): TrackProcessorCtor | null {
  if (override !== undefined) {
    return override;
  }
  const scope = globalThis as { MediaStreamTrackProcessor?: unknown; AudioData?: unknown };
  if (typeof scope.MediaStreamTrackProcessor === 'function' && typeof scope.AudioData === 'function') {
    return scope.MediaStreamTrackProcessor as TrackProcessorCtor;
  }
  return null;
}

export function detectWorkerCapabilities(scope: unknown = globalThis): WorkerCapabilities {
  const candidate = scope as {
    postMessage?: unknown;
    MediaStreamTrackProcessor?: unknown;
    AudioData?: unknown;
  };
  return {
    worker: typeof candidate.postMessage === 'function',
    trackProcessor:
      typeof candidate.MediaStreamTrackProcessor === 'function' && typeof candidate.AudioData === 'function',
  };
}

function closeAudioData(data: AudioDataLike | undefined): void {
  if (!data || typeof data.close !== 'function') {
    return;
  }
  try {
    data.close();
  } catch {
    // 已经关闭的 AudioData 再次 close 可能抛错，忽略即可。
  }
}

export class VoiceWorkerCore {
  private readonly buffer: AudioRingBuffer;
  private readonly runtimeLoader: RuntimeLoader;
  private readonly postFn: ((message: WorkerToMainMessage, transfer?: Transferable[]) => void) | null;
  private readonly onDispose: (() => void) | null;
  private readonly capabilities: WorkerCapabilities;
  private readonly detectIntervalSamples: number;
  private readonly minSpeechRms: number;
  private readonly now: () => number;
  private readonly trackProcessorOverride: TrackProcessorCtor | null | undefined;

  private runtime: VoiceRuntime | null = null;
  private runtimeStatus: RuntimeStatus = {
    kind: 'not-loaded',
    source: null,
    message: '真实模型未加载',
    realModelLoaded: false,
  };
  private initialized = false;
  private ready = false;
  private disposed = false;
  private captureActive = false;
  private captureMode: CaptureMode | null = null;
  private currentTrack: CaptureTrackLike | null = null;
  private currentReader: TrackReaderLike | null = null;
  private currentFramePort: MessagePort | null = null;
  private audioChain: Promise<void> = Promise.resolve();
  private trackLoopToken = 0;
  private samplesSinceDetect = 0;
  private detectionCount = 0;

  constructor(options: VoiceWorkerCoreOptions = {}) {
    this.buffer = new AudioRingBuffer({
      sampleRate: options.sampleRate,
      capacitySeconds: options.capacitySeconds,
      frameSize: options.frameSize,
    });
    this.runtimeLoader = options.runtimeLoader ?? ((loadOptions) => loadRuntime(loadOptions));
    this.postFn = options.post ?? null;
    this.onDispose = options.onDispose ?? null;
    this.capabilities = {
      worker: options.capabilities?.worker ?? true,
      trackProcessor: options.capabilities?.trackProcessor ?? false,
    };
    const intervalSeconds = options.detectIntervalSeconds ?? DEFAULT_DETECT_INTERVAL_SECONDS;
    this.detectIntervalSamples = Math.max(1, Math.round(this.buffer.sampleRate * intervalSeconds));
    this.minSpeechRms = options.minSpeechRms ?? DEFAULT_MIN_SPEECH_RMS;
    this.now = options.now ?? defaultNow;
    this.trackProcessorOverride = options.trackProcessorCtor;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  get isCaptureActive(): boolean {
    return this.captureActive;
  }

  get ringBuffer(): AudioRingBuffer {
    return this.buffer;
  }

  private emit(message: WorkerToMainMessage, transfer?: Transferable[]): void {
    this.postFn?.(message, transfer);
  }

  private emitError(code: WorkerErrorCode, message: string): void {
    this.emit({ type: 'error', code, message });
  }

  private keywords(): readonly VoiceKeyword[] {
    return this.runtime?.keywords ?? VOICE_KEYWORDS;
  }

  getDebugState(): BufferDebugState {
    return {
      bufferSize: this.buffer.size,
      capacitySamples: this.buffer.capacitySamples,
      capacitySeconds: this.buffer.capacitySeconds,
      allZero: this.buffer.isZeroed(),
      totalWritten: this.buffer.totalWritten,
      captureActive: this.captureActive,
      captureMode: this.captureMode,
      runtimeSource: this.runtime?.source ?? this.runtimeStatus.source,
      disposed: this.disposed,
    };
  }

  async handleMessage(message: MainToWorkerMessage): Promise<void> {
    if (this.disposed) {
      return;
    }
    try {
      switch (message.type) {
        case 'ping': {
          this.emit({ type: 'pong', capabilities: this.capabilities });
          return;
        }
        case 'init': {
          await this.initialize(message.preferReal, message.modelBaseUrl);
          return;
        }
        case 'capture-start': {
          await this.startCapture(message);
          return;
        }
        case 'audio-frame': {
          await this.handleAudioFrame(message.samples, message.sampleRate);
          return;
        }
        case 'simulate': {
          this.simulate(message.keywordId);
          return;
        }
        case 'capture-stop': {
          await this.stopCapture();
          return;
        }
        case 'clear': {
          const hadSamples = this.buffer.size;
          this.samplesSinceDetect = 0;
          this.buffer.clear();
          this.emit({ type: 'buffer-cleared', clearedSamples: hadSamples, allZero: this.buffer.isZeroed() });
          return;
        }
        case 'debug-state': {
          this.emit({ type: 'debug-state', state: this.getDebugState() });
          return;
        }
        case 'dispose': {
          await this.dispose();
          return;
        }
        default: {
          this.emitError('INVALID_MESSAGE', '收到未知的语音内核消息');
        }
      }
    } catch (error) {
      this.emitError('CAPTURE_FAILED', `语音内核处理消息失败：${describeError(error)}`);
    }
  }

  private async initialize(preferReal?: boolean, modelBaseUrl?: string): Promise<void> {
    if (this.initialized) {
      if (this.ready) {
        this.emitReady();
      }
      return;
    }
    this.initialized = true;
    try {
      const loaded = await this.runtimeLoader({
        preferReal: preferReal ?? true,
        modelBaseUrl,
      });
      this.runtime = loaded.runtime;
      this.runtimeStatus = loaded.status;
      this.ready = this.runtime !== null;
      this.emitReady();
      this.emit({ type: 'runtime-status', runtimeStatus: this.runtimeStatus });
    } catch (error) {
      this.ready = false;
      this.runtime = null;
      this.runtimeStatus = {
        kind: 'unavailable',
        source: null,
        realModelLoaded: false,
        message: `语音内核初始化失败：${describeError(error)}`,
      };
      this.emitError('INIT_FAILED', this.runtimeStatus.message);
      this.emit({ type: 'runtime-status', runtimeStatus: this.runtimeStatus });
    }
  }

  private emitReady(): void {
    this.emit({
      type: 'ready',
      runtimeStatus: this.runtimeStatus,
      keywords: this.keywords(),
      capabilities: this.capabilities,
      bufferCapacitySamples: this.buffer.capacitySamples,
      bufferCapacitySeconds: this.buffer.capacitySeconds,
    });
  }

  private async startCapture(message: Extract<MainToWorkerMessage, { type: 'capture-start' }>): Promise<void> {
    if (!this.ready || !this.runtime) {
      this.emitError('NOT_READY', '语音内核尚未就绪');
      return;
    }
    if (this.captureActive) {
      await this.stopCapture();
    }
    this.buffer.clear();
    this.samplesSinceDetect = 0;

    if (message.mode === 'worklet-port') {
      const port = message.framePort;
      if (!port || typeof port !== 'object') {
        this.emitError('CAPTURE_FAILED', '缺少 AudioWorklet 帧端口');
        return;
      }
      this.captureMode = 'worklet-port';
      this.captureActive = true;
      this.currentTrack = null;
      this.currentReader = null;
      this.currentFramePort = port;
      port.onmessage = (event: MessageEvent<{ type?: string; samples?: unknown; sampleRate?: unknown }>) => {
        if (!this.captureActive || this.disposed) {
          return;
        }
        const data = event.data;
        if (
          data &&
          data.type === 'audio-frame' &&
          data.samples instanceof Float32Array &&
          data.samples.length > 0
        ) {
          const rate = typeof data.sampleRate === 'number' && data.sampleRate > 0 ? data.sampleRate : DEFAULT_SAMPLE_RATE;
          this.enqueueAudioFrame(data.samples, rate);
        }
      };
      if (typeof port.start === 'function') {
        port.start();
      }
      this.emit({ type: 'capture-started', mode: 'worklet-port' });
      return;
    }

    if (message.mode === 'main-bridge') {
      this.captureMode = 'main-bridge';
      this.captureActive = true;
      this.currentTrack = null;
      this.currentReader = null;
      this.currentFramePort = null;
      this.emit({ type: 'capture-started', mode: 'main-bridge' });
      return;
    }

    const track = message.track;
    if (!track || typeof track.stop !== 'function') {
      this.emitError('CAPTURE_FAILED', '缺少可用的音轨');
      return;
    }
    const ProcessorCtor = readTrackProcessorCtor(this.trackProcessorOverride);
    if (!ProcessorCtor) {
      try {
        track.stop();
      } catch {
        // 忽略停止失败
      }
      this.emitError('TRACK_PROCESSOR_UNAVAILABLE', '当前 Worker 环境不支持 MediaStreamTrackProcessor，请回退到音频线程采集');
      return;
    }

    let reader: TrackReaderLike;
    try {
      const processor = new ProcessorCtor({ track });
      reader = processor.readable.getReader();
    } catch (error) {
      try {
        track.stop();
      } catch {
        // 忽略停止失败
      }
      this.emitError('TRACK_PROCESSOR_UNAVAILABLE', `Worker 音轨处理器初始化失败：${describeError(error)}`);
      return;
    }

    this.trackLoopToken += 1;
    const token = this.trackLoopToken;
    this.captureMode = 'worker-track';
    this.captureActive = true;
    this.currentTrack = track;
    this.currentReader = reader;
    this.emit({ type: 'capture-started', mode: 'worker-track' });
    void this.pumpTrackReader(reader, token);
  }

  private enqueueAudioFrame(samples: Float32Array, sampleRate: number): void {
    this.audioChain = this.audioChain
      .then(async () => {
        try {
          await this.handleAudioFrame(samples, sampleRate);
        } catch (error) {
          this.emitError('DETECTION_FAILED', `音频帧处理失败：${describeError(error)}`);
        }
      })
      .catch(() => undefined);
  }

  private async pumpTrackReader(reader: TrackReaderLike, token: number): Promise<void> {
    try {
      while (this.captureActive && token === this.trackLoopToken && !this.disposed) {
        const result = await reader.read();
        if (result.done) {
          if (token === this.trackLoopToken && this.captureActive && !this.disposed) {
            await this.stopCapture();
          }
          break;
        }
        const audioData = result.value;
        if (!audioData) {
          continue;
        }
        if (token !== this.trackLoopToken || !this.captureActive || this.disposed) {
          closeAudioData(audioData);
          break;
        }
        try {
          const frameCount = audioData.numberOfFrames;
          if (Number.isFinite(frameCount) && frameCount > 0 && audioData.numberOfChannels >= 1) {
            const pcm = new Float32Array(frameCount);
            try {
              audioData.copyTo(pcm, { planeIndex: 0, format: 'f32-planar' });
            } catch {
              audioData.copyTo(pcm, { planeIndex: 0 });
            }
            try {
              await this.ingestPcm(pcm, audioData.sampleRate);
            } finally {
              pcm.fill(0);
            }
          }
        } finally {
          closeAudioData(audioData);
        }
      }
    } catch (error) {
      if (token === this.trackLoopToken && this.captureActive && !this.disposed) {
        this.captureActive = false;
        this.captureMode = null;
        this.currentReader = null;
        this.currentTrack = null;
        this.emitError('TRACK_CAPTURE_FAILED', `Worker 音轨读取中断：${describeError(error)}`);
      }
    }
  }

  private async handleAudioFrame(samples: Float32Array, sampleRate: number): Promise<void> {
    if (!this.ready || !this.runtime) {
      return;
    }
    if (!this.captureActive || this.disposed) {
      return;
    }
    if (!(samples instanceof Float32Array) || samples.length === 0) {
      return;
    }
    await this.ingestPcm(samples, sampleRate);
  }

  private async ingestPcm(input: Float32Array, inputSampleRate: number): Promise<void> {
    if (!this.captureActive || this.disposed) {
      return;
    }
    const safeRate = Number.isFinite(inputSampleRate) && inputSampleRate > 0 ? inputSampleRate : DEFAULT_SAMPLE_RATE;
    const resampled = resampleLinear(input, safeRate, this.buffer.sampleRate);
    try {
      this.buffer.write(resampled);
      this.samplesSinceDetect += resampled.length;
      if (this.samplesSinceDetect >= this.detectIntervalSamples) {
        this.samplesSinceDetect %= this.detectIntervalSamples;
        await this.runDetection();
      }
    } finally {
      resampled.fill(0);
    }
  }

  private async runDetection(): Promise<void> {
    const runtime = this.runtime;
    if (!runtime || this.disposed) {
      return;
    }
    // 先取走窗口副本并立刻清零 RingBuffer，再执行推理；推理结束后清零副本。
    const windowCopy = this.buffer.consumeAll();
    const clearedAfterInference = this.buffer.isZeroed() && this.buffer.size === 0;
    const energyRms = computeRms(windowCopy);
    let result: RuntimeResult | null = null;
    try {
      result = await runtime.detect(windowCopy, this.buffer.sampleRate);
    } catch (error) {
      this.emitError('DETECTION_FAILED', `推理失败：${describeError(error)}`);
      return;
    } finally {
      windowCopy.fill(0);
    }
    if (!result) {
      return;
    }
    this.detectionCount += 1;
    const shouldEmit = result.hit !== null || energyRms >= this.minSpeechRms;
    if (!shouldEmit || this.disposed) {
      return;
    }
    this.emit({
      type: 'result',
      payload: {
        result,
        bufferSizeAfter: this.buffer.size,
        capacitySamples: this.buffer.capacitySamples,
        clearedAfterInference,
        energyRms,
        detectionCount: this.detectionCount,
      },
    });
  }

  private simulate(keywordId?: KeywordId): void {
    if (!this.ready || !this.runtime) {
      this.emitError('NOT_READY', '语音内核尚未就绪');
      return;
    }
    if (keywordId !== undefined && !isKeywordId(keywordId)) {
      this.emitError('INVALID_MESSAGE', '未知的关键词');
      return;
    }
    const runtime = this.runtime;
    if (typeof runtime.simulate !== 'function') {
      this.emitError('SIMULATE_UNSUPPORTED', '当前运行时为真实模型，不支持占位模拟命中');
      return;
    }
    let result: RuntimeResult;
    try {
      result = runtime.simulate(keywordId);
    } catch (error) {
      this.emitError('DETECTION_FAILED', `模拟命中失败：${describeError(error)}`);
      return;
    }
    this.emit({
      type: 'result',
      payload: {
        result,
        bufferSizeAfter: this.buffer.size,
        capacitySamples: this.buffer.capacitySamples,
        clearedAfterInference: this.buffer.isZeroed(),
        energyRms: 0,
        detectionCount: this.detectionCount,
      },
    });
  }

  private async stopCapture(): Promise<void> {
    const mode = this.captureMode;
    const track = this.currentTrack;
    const reader = this.currentReader;
    const framePort = this.currentFramePort;
    const hadCapture = this.captureActive || mode !== null || track !== null || reader !== null || framePort !== null;
    this.trackLoopToken += 1;
    this.captureActive = false;
    this.captureMode = null;
    this.currentTrack = null;
    this.currentReader = null;
    this.currentFramePort = null;
    this.samplesSinceDetect = 0;

    if (framePort) {
      try {
        framePort.onmessage = null;
        if (typeof framePort.close === 'function') {
          framePort.close();
        }
      } catch {
        // 忽略端口关闭异常
      }
    }
    let trackStopped = false;
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // reader 可能已被取消
      }
    }
    if (track) {
      try {
        track.stop();
        trackStopped = true;
      } catch {
        trackStopped = false;
      }
    }
    const clearedSamples = this.buffer.size;
    this.buffer.clear();
    if (hadCapture) {
      this.emit({
        type: 'capture-stopped',
        mode,
        clearedSamples,
        allZero: this.buffer.isZeroed(),
        trackStopped,
      });
    }
  }

  private async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    await this.stopCapture();
    this.disposed = true;
    this.captureActive = false;
    this.ready = false;
    const runtime = this.runtime;
    this.runtime = null;
    if (runtime) {
      try {
        runtime.dispose();
      } catch {
        // 释放失败不阻塞清理
      }
    }
    this.buffer.clear();
    this.emit({ type: 'disposed' });
    this.onDispose?.();
  }
}
