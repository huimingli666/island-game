import { describe, expect, it, vi } from 'vitest';
import { VOICE_KEYWORDS } from './keywords';
import { loadRuntime, MockKeywordRuntime, type RuntimeResult, type RuntimeStatus, type VoiceRuntime } from './runtime';
import type { MainToWorkerMessage, WorkerToMainMessage } from './protocol';
import { VoiceWorkerCore, detectWorkerCapabilities, type VoiceWorkerCoreOptions } from './workerCore';

function makeSine(length: number, sampleRate: number, frequency: number, amplitude = 0.25): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    out[i] = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * amplitude;
  }
  return out;
}

function createCore(overrides: VoiceWorkerCoreOptions = {}): { core: VoiceWorkerCore; messages: WorkerToMainMessage[] } {
  const messages: WorkerToMainMessage[] = [];
  const core = new VoiceWorkerCore({
    post: (message) => {
      messages.push(message);
    },
    ...overrides,
  });
  return { core, messages };
}

function messageTypes(messages: readonly WorkerToMainMessage[]): string[] {
  return messages.map((message) => message.type);
}

function findLast<T extends WorkerToMainMessage['type']>(
  messages: readonly WorkerToMainMessage[],
  type: T,
): Extract<WorkerToMainMessage, { type: T }> | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message && message.type === type) {
      return message as Extract<WorkerToMainMessage, { type: T }>;
    }
  }
  return undefined;
}

async function waitFor(predicate: () => boolean, attempts = 100): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('等待条件超时');
}

async function initMock(core: VoiceWorkerCore): Promise<void> {
  await core.handleMessage({ type: 'init', preferReal: false });
}

const MOCK_READY: RuntimeStatus = {
  kind: 'mock-ready',
  source: 'mock',
  message: '占位模拟检测（非真实 sherpa-onnx 识别）',
  realModelLoaded: false,
};

const REAL_READY: RuntimeStatus = {
  kind: 'sherpa-ready',
  source: 'sherpa-onnx',
  message: '真实 sherpa-onnx 运行时已就绪',
  realModelLoaded: true,
};

describe('Worker 内核初始化与能力握手', () => {
  it('ping 返回 Worker 能力', async () => {
    const { core, messages } = createCore({ capabilities: { worker: true, trackProcessor: true } });
    await core.handleMessage({ type: 'ping' });
    const pong = findLast(messages, 'pong');
    expect(pong?.capabilities).toEqual({ worker: true, trackProcessor: true });
  });

  it('init 加载占位模拟运行时并返回 ready 状态、关键词表与 RingBuffer 容量', async () => {
    const { core, messages } = createCore({ capabilities: { worker: true, trackProcessor: false } });
    await core.handleMessage({ type: 'init', preferReal: true });
    expect(messageTypes(messages)).toContain('ready');
    const ready = findLast(messages, 'ready');
    expect(ready?.runtimeStatus.kind).toBe('mock-ready');
    expect(ready?.runtimeStatus.realModelLoaded).toBe(false);
    expect(ready?.runtimeStatus.message).toContain('占位模拟');
    expect(ready?.keywords.map((keyword) => keyword.id)).toEqual(VOICE_KEYWORDS.map((keyword) => keyword.id));
    expect(ready?.bufferCapacitySamples).toBe(80000);
    expect(ready?.bufferCapacitySeconds).toBe(5);
    expect(ready?.capabilities).toEqual({ worker: true, trackProcessor: false });
    // 重复 init 幂等，只重发 ready，不重复加载运行时
    const countBefore = messages.filter((message) => message.type === 'ready').length;
    await core.handleMessage({ type: 'init', preferReal: true });
    expect(messages.filter((message) => message.type === 'ready').length).toBe(countBefore + 1);
  });

  it('初始化失败时发出 INIT_FAILED 与 unavailable 状态，采集返回 NOT_READY', async () => {
    const { core, messages } = createCore({
      runtimeLoader: async () => {
        throw new Error('wasm load exploded');
      },
    });
    await core.handleMessage({ type: 'init', preferReal: true });
    expect(messageTypes(messages)).not.toContain('ready');
    const error = findLast(messages, 'error');
    expect(error?.code).toBe('INIT_FAILED');
    expect(error?.message).toContain('wasm load exploded');
    const status = findLast(messages, 'runtime-status');
    expect(status?.runtimeStatus.kind).toBe('unavailable');

    await core.handleMessage({ type: 'capture-start', mode: 'main-bridge' });
    const captureError = findLast(messages, 'error');
    expect(captureError?.code).toBe('NOT_READY');
  });

  it('拒绝未知消息类型', async () => {
    const { core, messages } = createCore();
    await core.handleMessage({ type: 'bogus' } as unknown as MainToWorkerMessage);
    const error = findLast(messages, 'error');
    expect(error?.code).toBe('INVALID_MESSAGE');
  });

  it('detectWorkerCapabilities 在无 Worker API 的环境返回 false', () => {
    expect(detectWorkerCapabilities({ postMessage: () => undefined })).toEqual({ worker: true, trackProcessor: false });
    expect(
      detectWorkerCapabilities({
        postMessage: () => undefined,
        MediaStreamTrackProcessor: function FakeProcessor() {},
        AudioData: function FakeAudioData() {},
      }),
    ).toEqual({ worker: true, trackProcessor: true });
    expect(detectWorkerCapabilities({})).toEqual({ worker: false, trackProcessor: false });
  });
});

describe('主线程桥接采集、推理后清零与 5 秒上限', () => {
  it('48kHz 帧重采样至 16kHz，每 1 秒推理一次；推理前取走窗口并清零，推理后缓冲区全零', async () => {
    const { core, messages } = createCore({ runtimeLoader: (options) => loadRuntime({ ...options, preferReal: false }) });
    await initMock(core);
    await core.handleMessage({ type: 'capture-start', mode: 'main-bridge' });
    expect(findLast(messages, 'capture-started')?.mode).toBe('main-bridge');

    const chunk = makeSine(4800, 48000, 440, 0.25);
    for (let i = 0; i < 10; i += 1) {
      await core.handleMessage({ type: 'audio-frame', samples: chunk.slice(), sampleRate: 48000 });
    }

    const resultMessage = findLast(messages, 'result');
    expect(resultMessage).toBeDefined();
    const payload = resultMessage?.payload;
    expect(payload?.result.source).toBe('mock');
    expect(payload?.result.isMock).toBe(true);
    expect(payload?.result.hit).not.toBeNull();
    expect(payload?.result.note).toContain('占位模拟');
    expect(payload?.result.note).toContain('不是真实语音识别结果');
    expect(payload?.clearedAfterInference).toBe(true);
    expect(payload?.bufferSizeAfter).toBe(0);
    expect(payload?.capacitySamples).toBe(80000);
    expect(payload?.energyRms).toBeGreaterThan(0.015);
    expect(payload?.detectionCount).toBe(1);

    expect(core.ringBuffer.size).toBe(0);
    expect(core.ringBuffer.isZeroed()).toBe(true);
    await core.handleMessage({ type: 'debug-state' });
    const debug = findLast(messages, 'debug-state');
    expect(debug?.state.bufferSize).toBe(0);
    expect(debug?.state.allZero).toBe(true);
    expect(debug?.state.captureActive).toBe(true);
    expect(debug?.state.captureMode).toBe('main-bridge');
    expect(debug?.state.runtimeSource).toBe('mock');
  });

  it('静音窗口不触发结果消息，但推理后缓冲仍被清零', async () => {
    const { core, messages } = createCore();
    await initMock(core);
    await core.handleMessage({ type: 'capture-start', mode: 'main-bridge' });
    for (let i = 0; i < 10; i += 1) {
      await core.handleMessage({ type: 'audio-frame', samples: new Float32Array(1600), sampleRate: 16000 });
    }
    expect(messages.some((message) => message.type === 'result')).toBe(false);
    expect(core.ringBuffer.size).toBe(0);
    expect(core.ringBuffer.isZeroed()).toBe(true);
  });

  it('未开始采集时忽略 audio-frame', async () => {
    const { core, messages } = createCore();
    await initMock(core);
    await core.handleMessage({ type: 'audio-frame', samples: makeSine(16000, 16000, 440), sampleRate: 16000 });
    expect(messages.some((message) => message.type === 'result')).toBe(false);
    expect(core.ringBuffer.size).toBe(0);
  });

  it('RingBuffer 上限 80,000 采样（5 秒），超长音频只保留最新窗口；clear 消息清零', async () => {
    const { core, messages } = createCore({ detectIntervalSeconds: 600 });
    await initMock(core);
    await core.handleMessage({ type: 'capture-start', mode: 'main-bridge' });
    for (let second = 0; second < 6; second += 1) {
      const chunk = new Float32Array(16000);
      chunk.fill(second + 1);
      await core.handleMessage({ type: 'audio-frame', samples: chunk, sampleRate: 16000 });
    }
    const lastChunk = new Float32Array(16000);
    lastChunk.fill(7);
    await core.handleMessage({ type: 'audio-frame', samples: lastChunk, sampleRate: 16000 });

    expect(core.ringBuffer.size).toBe(80000);
    expect(core.ringBuffer.full).toBe(true);
    expect(core.ringBuffer.droppedSamples).toBe(32000);
    expect(Array.from(core.ringBuffer.readLatest(2))).toEqual([7, 7]);
    await core.handleMessage({ type: 'debug-state' });
    const debug = findLast(messages, 'debug-state');
    expect(debug?.state.bufferSize).toBe(80000);
    expect(debug?.state.capacitySamples).toBe(80000);
    expect(debug?.state.allZero).toBe(false);
    expect(messages.some((message) => message.type === 'result')).toBe(false);

    await core.handleMessage({ type: 'clear' });
    const cleared = findLast(messages, 'buffer-cleared');
    expect(cleared?.clearedSamples).toBe(80000);
    expect(cleared?.allZero).toBe(true);
    expect(core.ringBuffer.size).toBe(0);
    expect(core.ringBuffer.isZeroed()).toBe(true);
  });

  it('关闭采集停止音轨、清空缓冲并忽略后续音频帧', async () => {
    const { core, messages } = createCore();
    await initMock(core);
    await core.handleMessage({ type: 'capture-start', mode: 'main-bridge' });
    await core.handleMessage({ type: 'audio-frame', samples: makeSine(8000, 16000, 440), sampleRate: 16000 });
    expect(core.ringBuffer.size).toBe(8000);

    await core.handleMessage({ type: 'capture-stop' });
    const stopped = findLast(messages, 'capture-stopped');
    expect(stopped?.mode).toBe('main-bridge');
    expect(stopped?.clearedSamples).toBe(8000);
    expect(stopped?.allZero).toBe(true);
    expect(stopped?.trackStopped).toBe(false);
    expect(core.isCaptureActive).toBe(false);
    expect(core.ringBuffer.size).toBe(0);
    expect(core.ringBuffer.isZeroed()).toBe(true);

    const resultCountBefore = messages.filter((message) => message.type === 'result').length;
    for (let i = 0; i < 10; i += 1) {
      await core.handleMessage({ type: 'audio-frame', samples: makeSine(1600, 16000, 440), sampleRate: 16000 });
    }
    expect(messages.filter((message) => message.type === 'result').length).toBe(resultCountBefore);
    expect(core.ringBuffer.size).toBe(0);
  });

  it('未开始采集时收到 capture-stop 不会发出 capture-stopped（避免覆盖降级状态）', async () => {
    const { core, messages } = createCore();
    await initMock(core);
    await core.handleMessage({ type: 'capture-stop' });
    expect(messages.some((message) => message.type === 'capture-stopped')).toBe(false);
    expect(core.isCaptureActive).toBe(false);
    expect(core.ringBuffer.isZeroed()).toBe(true);
  });

  it('worklet-port 模式：帧端口直连 Worker，帧经端口写入 RingBuffer/推理，停止时关闭端口并清零', async () => {
    const { core, messages } = createCore({ capabilities: { worker: true, trackProcessor: false } });
    await initMock(core);
    let portOnMessage: ((event: MessageEvent) => void) | null = null;
    const start = vi.fn();
    const close = vi.fn();
    const fakePort = {
      get onmessage() {
        return portOnMessage;
      },
      set onmessage(handler: ((event: MessageEvent) => void) | null) {
        portOnMessage = handler;
      },
      start,
      close,
    };
    await core.handleMessage({
      type: 'capture-start',
      mode: 'worklet-port',
      framePort: fakePort as unknown as MessagePort,
    });
    expect(findLast(messages, 'capture-started')?.mode).toBe('worklet-port');
    expect(start).toHaveBeenCalledTimes(1);
    expect(typeof portOnMessage).toBe('function');

    const dispatchFrame = (event: MessageEvent): void => {
      portOnMessage?.(event);
    };
    const chunk = makeSine(1600, 16000, 440, 0.25);
    for (let i = 0; i < 10; i += 1) {
      dispatchFrame({ data: { type: 'audio-frame', samples: chunk.slice(), sampleRate: 16000 } } as MessageEvent);
    }
    await waitFor(() => messages.some((message) => message.type === 'result'));
    const payload = findLast(messages, 'result')?.payload;
    expect(payload?.result.source).toBe('mock');
    expect(payload?.result.isMock).toBe(true);
    expect(payload?.clearedAfterInference).toBe(true);
    expect(payload?.bufferSizeAfter).toBe(0);
    expect(core.ringBuffer.isZeroed()).toBe(true);

    await core.handleMessage({ type: 'capture-stop' });
    const stopped = findLast(messages, 'capture-stopped');
    expect(stopped?.mode).toBe('worklet-port');
    expect(stopped?.allZero).toBe(true);
    expect(portOnMessage).toBeNull();
    expect(close).toHaveBeenCalledTimes(1);
    expect(core.isCaptureActive).toBe(false);
    expect(core.ringBuffer.isZeroed()).toBe(true);
  });
});

describe('Worker 内直接采集（MediaStreamTrackProcessor）', () => {
  it('Worker 不支持 trackProcessor 时返回 TRACK_PROCESSOR_UNAVAILABLE 并停止音轨', async () => {
    const stop = vi.fn();
    const { core, messages } = createCore({ trackProcessorCtor: null, capabilities: { worker: true, trackProcessor: false } });
    await initMock(core);
    await core.handleMessage({ type: 'capture-start', mode: 'worker-track', track: { stop } });
    const error = findLast(messages, 'error');
    expect(error?.code).toBe('TRACK_PROCESSOR_UNAVAILABLE');
    expect(stop).toHaveBeenCalledTimes(1);
    expect(core.isCaptureActive).toBe(false);
  });

  it('模拟 AudioData 帧在 Worker 内重采样、推理，并在流结束时自动停止采集', async () => {
    const frames: Array<{
      numberOfFrames: number;
      numberOfChannels: number;
      sampleRate: number;
      copyTo: (dest: Float32Array, options: { planeIndex: number; format?: string }) => void;
      close: ReturnType<typeof vi.fn>;
    }> = [];
    for (let i = 0; i < 10; i += 1) {
      const source = makeSine(4800, 48000, 440, 0.25);
      frames.push({
        numberOfFrames: 4800,
        numberOfChannels: 1,
        sampleRate: 48000,
        copyTo: (dest, options) => {
          expect(options.planeIndex).toBe(0);
          dest.set(source);
        },
        close: vi.fn(),
      });
    }
    let frameIndex = 0;
    const reader = {
      read: vi.fn(async () => {
        const value = frames[frameIndex];
        frameIndex += 1;
        if (!value) {
          return { done: true as const };
        }
        return { done: false as const, value };
      }),
      cancel: vi.fn(async () => undefined),
    };
    class FakeTrackProcessor {
      readonly readable: { getReader: () => typeof reader };
      constructor(_init: { track: unknown }) {
        this.readable = { getReader: () => reader };
      }
    }
    const stopTrack = vi.fn();
    const { core, messages } = createCore({
      trackProcessorCtor: FakeTrackProcessor as unknown as NonNullable<VoiceWorkerCoreOptions['trackProcessorCtor']>,
      capabilities: { worker: true, trackProcessor: true },
    });
    await initMock(core);
    await core.handleMessage({ type: 'capture-start', mode: 'worker-track', track: { stop: stopTrack } });
    expect(findLast(messages, 'capture-started')?.mode).toBe('worker-track');

    await waitFor(
      () =>
        messages.some((message) => message.type === 'result') &&
        messages.some((message) => message.type === 'capture-stopped'),
    );

    const resultMessage = findLast(messages, 'result');
    expect(resultMessage?.payload.result.source).toBe('mock');
    expect(resultMessage?.payload.result.hit).not.toBeNull();
    expect(resultMessage?.payload.clearedAfterInference).toBe(true);
    expect(resultMessage?.payload.bufferSizeAfter).toBe(0);
    for (const frame of frames) {
      expect(frame.close).toHaveBeenCalledTimes(1);
    }
    expect(stopTrack).toHaveBeenCalled();
    for (let i = 0; i < frames.length; i += 1) {
      expect(reader.read).toHaveBeenCalled();
    }
    expect(core.isCaptureActive).toBe(false);
    expect(core.ringBuffer.isZeroed()).toBe(true);
    const stopped = findLast(messages, 'capture-stopped');
    expect(stopped?.mode).toBe('worker-track');
    expect(stopped?.allZero).toBe(true);
    expect(stopped?.trackStopped).toBe(true);
  });
});

describe('占位模拟命中、真实运行时透传与销毁', () => {
  it('simulate 返回指定关键词的占位模拟结果，不增加推理计数', async () => {
    const { core, messages } = createCore();
    await initMock(core);
    await core.handleMessage({ type: 'simulate', keywordId: 'apple' });
    const payload = findLast(messages, 'result')?.payload;
    expect(payload?.result.source).toBe('mock');
    expect(payload?.result.isMock).toBe(true);
    expect(payload?.result.hit?.keywordId).toBe('apple');
    expect(payload?.result.hit?.keyword).toBe('apple');
    expect(payload?.result.note).toContain('不是真实语音识别结果');
    expect(payload?.detectionCount).toBe(0);
    expect(payload?.clearedAfterInference).toBe(true);

    await core.handleMessage({ type: 'simulate', keywordId: 'nope' as unknown as 'ready' });
    expect(findLast(messages, 'error')?.code).toBe('INVALID_MESSAGE');
  });

  it('真实运行时结果原样透传（source=sherpa-onnx, isMock=false），且不支持占位模拟', async () => {
    const dispose = vi.fn();
    const realRuntime: VoiceRuntime = {
      source: 'sherpa-onnx',
      isMock: false,
      keywords: VOICE_KEYWORDS,
      async detect(): Promise<RuntimeResult> {
        return {
          source: 'sherpa-onnx',
          isMock: false,
          hit: { keywordId: 'ready', keyword: 'ready', confidence: 0.9 },
          top: { keywordId: 'ready', keyword: 'ready', confidence: 0.9 },
          allScores: [{ keywordId: 'ready', keyword: 'ready', confidence: 0.9 }],
          latencyMs: 5,
          note: '真实模型结果',
        };
      },
      dispose,
    };
    const { core, messages } = createCore({
      runtimeLoader: async () => ({ status: REAL_READY, runtime: realRuntime }),
      detectIntervalSeconds: 0.1,
    });
    await core.handleMessage({ type: 'init', preferReal: true });
    expect(findLast(messages, 'ready')?.runtimeStatus.kind).toBe('sherpa-ready');
    await core.handleMessage({ type: 'capture-start', mode: 'main-bridge' });
    const chunk = makeSine(1600, 16000, 440, 0.25);
    for (let i = 0; i < 2; i += 1) {
      await core.handleMessage({ type: 'audio-frame', samples: chunk, sampleRate: 16000 });
    }
    const payload = findLast(messages, 'result')?.payload;
    expect(payload?.result.source).toBe('sherpa-onnx');
    expect(payload?.result.isMock).toBe(false);
    expect(payload?.result.hit?.keywordId).toBe('ready');
    expect(payload?.result.source).not.toBe('mock');

    await core.handleMessage({ type: 'simulate', keywordId: 'ready' });
    expect(findLast(messages, 'error')?.code).toBe('SIMULATE_UNSUPPORTED');
    await core.handleMessage({ type: 'dispose' });
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('dispose 停止采集、清零缓冲、释放运行时、发送 disposed 并忽略后续消息', async () => {
    const disposedSpy = vi.fn();
    const onDispose = vi.fn();
    const runtimeDispose = vi.fn();
    class SpyRuntime extends MockKeywordRuntime {
      override dispose(): void {
        runtimeDispose();
        super.dispose();
      }
    }
    const { core, messages } = createCore({
      runtimeLoader: async () => ({ status: MOCK_READY, runtime: new SpyRuntime() }),
      onDispose,
    });
    await core.handleMessage({ type: 'init', preferReal: true });
    await core.handleMessage({ type: 'capture-start', mode: 'main-bridge' });
    await core.handleMessage({ type: 'audio-frame', samples: makeSine(1000, 16000, 440), sampleRate: 16000 });
    expect(core.ringBuffer.size).toBe(1000);

    await core.handleMessage({ type: 'dispose' });
    const types = messageTypes(messages);
    expect(types).toContain('capture-stopped');
    expect(types).toContain('disposed');
    expect(types.indexOf('disposed')).toBeGreaterThan(types.indexOf('capture-stopped'));
    expect(core.isDisposed).toBe(true);
    expect(core.ringBuffer.size).toBe(0);
    expect(core.ringBuffer.isZeroed()).toBe(true);
    expect(runtimeDispose).toHaveBeenCalledTimes(1);
    expect(onDispose).toHaveBeenCalledTimes(1);

    const messageCount = messages.length;
    await core.handleMessage({ type: 'debug-state' });
    await core.handleMessage({ type: 'audio-frame', samples: makeSine(16000, 16000, 440), sampleRate: 16000 });
    await core.handleMessage({ type: 'dispose' });
    expect(messages.length).toBe(messageCount);
    expect(onDispose).toHaveBeenCalledTimes(1);
    expect(disposedSpy).not.toHaveBeenCalled();
  });
});
