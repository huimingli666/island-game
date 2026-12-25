import { describe, expect, it, vi } from 'vitest';
import { VOICE_KEYWORDS } from './keywords';
import {
  createMockRuntime,
  isRealRuntimeResult,
  loadRuntime,
  MockKeywordRuntime,
  runtimeDisplayLabel,
  type RuntimeResult,
  type SherpaRuntimeProvider,
  type VoiceRuntime,
} from './runtime';

function sine(length: number, amplitude = 0.2): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    out[i] = Math.sin((2 * Math.PI * 660 * i) / 16000) * amplitude;
  }
  return out;
}

function makeFakeRealRuntime(overrides: Partial<VoiceRuntime> = {}): VoiceRuntime {
  const keywords = VOICE_KEYWORDS;
  return {
    source: 'sherpa-onnx',
    isMock: false,
    keywords,
    async detect(): Promise<RuntimeResult> {
      return {
        source: 'sherpa-onnx',
        isMock: false,
        hit: { keywordId: 'ready', keyword: 'ready', confidence: 0.91 },
        top: { keywordId: 'ready', keyword: 'ready', confidence: 0.91 },
        allScores: [{ keywordId: 'ready', keyword: 'ready', confidence: 0.91 }],
        latencyMs: 1,
        note: 'fake real runtime',
      };
    },
    dispose: vi.fn(),
    ...overrides,
  };
}

describe('loadRuntime 可插拔适配器', () => {
  it('无本地 sherpa-onnx 运行时/模型时回退占位模拟并给出明确状态', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('loadRuntime 不应发起网络请求');
    });
    try {
      const result = await loadRuntime({ preferReal: true });
      expect(result.status.kind).toBe('mock-ready');
      expect(result.status.source).toBe('mock');
      expect(result.status.realModelLoaded).toBe(false);
      expect(result.status.message).toContain('未找到本地 sherpa-onnx');
      expect(result.status.message).toContain('占位模拟');
      expect(result.runtime?.isMock).toBe(true);
      expect(result.runtime?.source).toBe('mock');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('preferReal=false 时直接使用占位模拟', async () => {
    const result = await loadRuntime({ preferReal: false });
    expect(result.status.kind).toBe('mock-ready');
    expect(result.runtime?.isMock).toBe(true);
    expect(result.status.message).toContain('占位模拟');
  });

  it('注入真实适配器成功后状态为 sherpa-ready', async () => {
    const runtime = makeFakeRealRuntime();
    const provider: SherpaRuntimeProvider = {
      createRuntime: vi.fn(async () => runtime),
    };
    const result = await loadRuntime({ preferReal: true, modelBaseUrl: '/models/kws', provider });
    expect(result.status.kind).toBe('sherpa-ready');
    expect(result.status.source).toBe('sherpa-onnx');
    expect(result.status.realModelLoaded).toBe(true);
    expect(result.runtime).toBe(runtime);
    expect(provider.createRuntime).toHaveBeenCalledWith({ modelBaseUrl: '/models/kws', keywords: VOICE_KEYWORDS });
  });

  it('适配器加载失败时回退占位模拟并保留失败原因', async () => {
    const provider: SherpaRuntimeProvider = {
      createRuntime: vi.fn(async () => {
        throw new Error('model file missing');
      }),
    };
    const result = await loadRuntime({ preferReal: true, provider });
    expect(result.status.kind).toBe('mock-ready');
    expect(result.status.message).toContain('model file missing');
    expect(result.status.message).toContain('占位模拟');
    expect(result.runtime?.isMock).toBe(true);
  });

  it('适配器冒充真实运行时（仍返回 mock）会被拒绝并回退', async () => {
    const provider: SherpaRuntimeProvider = {
      createRuntime: async () => new MockKeywordRuntime(),
    };
    const result = await loadRuntime({ preferReal: true, provider });
    expect(result.status.kind).toBe('mock-ready');
    expect(result.status.message).toContain('适配器未返回真实的 sherpa-onnx 运行时');
    expect(result.runtime?.isMock).toBe(true);
  });
});

describe('MockKeywordRuntime 占位模拟评分', () => {
  it('静音窗口不触发命中，并明确标注占位模拟', async () => {
    const runtime = createMockRuntime();
    const result = await runtime.detect(new Float32Array(16000), 16000);
    expect(result.source).toBe('mock');
    expect(result.isMock).toBe(true);
    expect(result.hit).toBeNull();
    expect(result.top).toBeNull();
    expect(result.allScores).toEqual([]);
    expect(result.note).toContain('不是真实语音识别结果');
  });

  it('有能量窗口给出确定性占位评分，置信度范围 0.20–0.55', async () => {
    const runtime = new MockKeywordRuntime();
    const window = sine(16000);
    const first = await runtime.detect(window, 16000);
    const second = await runtime.detect(window, 16000);
    expect(first.hit).not.toBeNull();
    expect(first.hit?.keywordId).toBe(second.hit?.keywordId);
    expect(first.hit?.confidence).toBe(second.hit?.confidence);
    expect(first.hit?.confidence).toBeGreaterThanOrEqual(0.2);
    expect(first.hit?.confidence).toBeLessThanOrEqual(0.55);
    expect(first.allScores.length).toBe(VOICE_KEYWORDS.length);
    expect(first.source).toBe('mock');
    expect(first.isMock).toBe(true);
    expect(first.note).toContain('占位模拟');
    expect(first.note).toContain('不是真实语音识别结果');
    expect(isRealRuntimeResult(first)).toBe(false);
  });

  it('不同特征输入产生不同占位评分', async () => {
    const runtime = new MockKeywordRuntime();
    const low = await runtime.detect(sine(16000, 0.05), 16000);
    const high = await runtime.detect(sine(16000, 0.5), 16000);
    expect(low.hit).not.toBeNull();
    expect(high.hit).not.toBeNull();
    expect(low.allScores.map((s) => s.confidence)).not.toEqual(high.allScores.map((s) => s.confidence));
  });

  it('simulate 返回指定关键词且始终标记为占位模拟', () => {
    const runtime = new MockKeywordRuntime();
    const result = runtime.simulate('apple');
    expect(result.hit?.keywordId).toBe('apple');
    expect(result.hit?.keyword).toBe('apple');
    expect(result.source).toBe('mock');
    expect(result.isMock).toBe(true);
    expect(result.note).toContain('不是真实语音识别结果');
    expect(runtime.simulate().hit?.keywordId).toBe('ready');
  });

  it('dispose 后拒绝继续推理', async () => {
    const runtime = new MockKeywordRuntime();
    runtime.dispose();
    await expect(runtime.detect(sine(1000), 16000)).rejects.toThrow('已释放');
    expect(() => runtime.simulate('ready')).toThrow('已释放');
  });
});

describe('来源标签绝不能把模拟冒充真实模型', () => {
  it('只有 source=sherpa-onnx 且 isMock=false 才显示真实模型', () => {
    expect(runtimeDisplayLabel('sherpa-onnx', false)).toBe('真实模型 sherpa-onnx');
    expect(runtimeDisplayLabel('mock', true)).toBe('占位模拟（非真实 sherpa-onnx 识别）');
    expect(runtimeDisplayLabel('sherpa-onnx', true)).toBe('占位模拟（非真实 sherpa-onnx 识别）');
    expect(runtimeDisplayLabel('mock', false)).toBe('占位模拟（非真实 sherpa-onnx 识别）');
    expect(isRealRuntimeResult({ source: 'sherpa-onnx', isMock: false })).toBe(true);
    expect(isRealRuntimeResult({ source: 'sherpa-onnx', isMock: true })).toBe(false);
    expect(isRealRuntimeResult({ source: 'mock', isMock: false })).toBe(false);
  });
});
