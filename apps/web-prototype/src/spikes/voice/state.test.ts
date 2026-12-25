import { describe, expect, it } from 'vitest';
import { VOICE_KEYWORDS } from './keywords';
import {
  MOCK_DISCLAIMER_TEXT,
  createInitialVoiceSpikeState,
  describePick,
  describeRuntimeResult,
  isFallbackActive,
  isMicToggleDisabled,
  micButtonLabel,
  modelStateFromRuntimeStatus,
  reduceVoiceSpikeState,
  type VoiceSpikeEvent,
  type VoiceSpikeState,
} from './state';
import type { RuntimeResult, RuntimeStatus } from './runtime';

const MOCK_STATUS: RuntimeStatus = {
  kind: 'mock-ready',
  source: 'mock',
  message: '未找到本地 sherpa-onnx 运行时与模型（需人工接入）；已回退为占位模拟检测（非真实 sherpa-onnx 识别结果）',
  realModelLoaded: false,
};

const REAL_STATUS: RuntimeStatus = {
  kind: 'sherpa-ready',
  source: 'sherpa-onnx',
  message: '真实 sherpa-onnx 运行时已就绪',
  realModelLoaded: true,
};

const UNAVAILABLE_STATUS: RuntimeStatus = {
  kind: 'unavailable',
  source: null,
  message: '真实模型不可用',
  realModelLoaded: false,
};

function mockResult(hit: boolean): RuntimeResult {
  return hit
    ? {
        source: 'mock',
        isMock: true,
        hit: { keywordId: 'apple', keyword: 'apple', confidence: 0.42 },
        top: { keywordId: 'apple', keyword: 'apple', confidence: 0.42 },
        allScores: [{ keywordId: 'apple', keyword: 'apple', confidence: 0.42 }],
        latencyMs: 0.1,
        note: '占位模拟评分：仅依据能量/过零率的演示，不是真实语音识别结果',
      }
    : {
        source: 'mock',
        isMock: true,
        hit: null,
        top: null,
        allScores: [],
        latencyMs: 0.1,
        note: '能量不足：占位模拟未触发关键词评分（不是真实语音识别结果）',
      };
}

function realResult(): RuntimeResult {
  return {
    source: 'sherpa-onnx',
    isMock: false,
    hit: { keywordId: 'ready', keyword: 'ready', confidence: 0.88 },
    top: { keywordId: 'ready', keyword: 'ready', confidence: 0.88 },
    allScores: [{ keywordId: 'ready', keyword: 'ready', confidence: 0.88 }],
    latencyMs: 12,
    note: '真实模型结果',
  };
}

function apply(state: VoiceSpikeState, ...events: VoiceSpikeEvent[]): VoiceSpikeState {
  return events.reduce((current, event) => reduceVoiceSpikeState(current, event), state);
}

describe('初始状态与兜底常开', () => {
  it('初始状态：模型未加载、麦克风未开启、兜底可用', () => {
    const state = createInitialVoiceSpikeState();
    expect(state.model).toBe('not-loaded');
    expect(state.modelMessage).toContain('未加载');
    expect(state.mic).toBe('idle');
    expect(state.workerReady).toBe(false);
    expect(state.fallbackActive).toBe(true);
    expect(isFallbackActive(state)).toBe(true);
    expect(state.bufferCapacitySamples).toBe(80000);
    expect(state.bufferAllZero).toBe(true);
    expect(state.lastResult).toBeNull();
    expect(MOCK_DISCLAIMER_TEXT).toContain('当前为占位/模拟检测，非真实 sherpa-onnx 识别结果，待人工接入模型实测');
  });

  it('初始时麦克风按钮禁用，Worker 就绪后启用', () => {
    const initial = createInitialVoiceSpikeState();
    expect(isMicToggleDisabled(initial)).toBe(true);
    expect(micButtonLabel(initial)).toBe('开始麦克风');
    const ready = apply(initial, { type: 'WORKER_READY', runtimeStatus: MOCK_STATUS, bufferCapacitySamples: 80000 });
    expect(isMicToggleDisabled(ready)).toBe(false);
    expect(ready.model).toBe('mock');
    expect(ready.modelMessage).toContain('占位模拟');
  });
});

describe('模型状态映射', () => {
  it('不同运行时状态映射到明确展示状态', () => {
    expect(modelStateFromRuntimeStatus(MOCK_STATUS).model).toBe('mock');
    expect(modelStateFromRuntimeStatus(MOCK_STATUS).message).toContain('占位模拟');
    expect(modelStateFromRuntimeStatus(REAL_STATUS).model).toBe('real');
    expect(modelStateFromRuntimeStatus(REAL_STATUS).message).toContain('真实');
    expect(modelStateFromRuntimeStatus(UNAVAILABLE_STATUS).model).toBe('unavailable');
    expect(modelStateFromRuntimeStatus({ kind: 'not-loaded', source: null, message: '', realModelLoaded: false }).model).toBe(
      'not-loaded',
    );
  });
});

describe('麦克风状态机与降级兜底', () => {
  const ready = apply(createInitialVoiceSpikeState(), {
    type: 'WORKER_READY',
    runtimeStatus: MOCK_STATUS,
    bufferCapacitySamples: 80000,
  });

  it('请求中禁用按钮，开启后显示采集方式与停止按钮', () => {
    const requesting = apply(ready, { type: 'MIC_REQUEST' });
    expect(requesting.mic).toBe('requesting');
    expect(requesting.fallbackActive).toBe(true);
    expect(isMicToggleDisabled(requesting)).toBe(true);
    expect(micButtonLabel(requesting)).toBe('正在请求麦克风…');

    const active = apply(requesting, { type: 'MIC_ACTIVE', captureMode: 'worker-track' });
    expect(active.mic).toBe('active');
    expect(active.captureMode).toBe('worker-track');
    expect(active.micMessage).toContain('Worker');
    expect(micButtonLabel(active)).toBe('停止麦克风');
    expect(isMicToggleDisabled(active)).toBe(false);
    expect(isFallbackActive(active)).toBe(true);

    const bridgeActive = apply(requesting, { type: 'MIC_ACTIVE', captureMode: 'main-bridge' });
    expect(bridgeActive.captureMode).toBe('main-bridge');
    expect(bridgeActive.micMessage).toContain('音频线程');

    const workletPortActive = apply(requesting, { type: 'MIC_ACTIVE', captureMode: 'worklet-port' });
    expect(workletPortActive.captureMode).toBe('worklet-port');
    expect(workletPortActive.micMessage).toContain('端口直连 Worker');
  });

  it('权限被拒绝时温和提示并保留「听示范点选」兜底', () => {
    const denied = apply(ready, { type: 'MIC_REQUEST' }, { type: 'MIC_DENIED' });
    expect(denied.mic).toBe('denied');
    expect(denied.micMessage).toContain('点选兜底');
    expect(denied.feedback).toContain('听示范点选');
    expect(denied.captureMode).toBeNull();
    expect(denied.fallbackActive).toBe(true);
    expect(isFallbackActive(denied)).toBe(true);
    expect(isMicToggleDisabled(denied)).toBe(false);

    const picked = apply(denied, { type: 'PICK_KEYWORD', keywordId: 'apple' });
    expect(picked.lastResult?.kind).toBe('pick');
    expect(picked.lastResult?.keyword).toBe('apple');
    expect(picked.lastResult?.source).toBe('point-select');
    expect(picked.lastResult?.sourceLabel).toContain('点选兜底');
    expect(picked.feedback).toContain('apple');
    expect(isFallbackActive(picked)).toBe(true);
  });

  it('浏览器不支持、无设备、采集异常均降级到点选兜底', () => {
    const unsupported = apply(ready, { type: 'MIC_REQUEST' }, { type: 'MIC_UNSUPPORTED' });
    expect(unsupported.mic).toBe('unsupported');
    expect(unsupported.feedback).toContain('听示范点选');
    expect(isFallbackActive(unsupported)).toBe(true);
    expect(apply(unsupported, { type: 'PICK_KEYWORD', keywordId: 'go' }).lastResult?.keyword).toBe('go');

    const noDevice = apply(ready, { type: 'MIC_REQUEST' }, { type: 'MIC_NO_DEVICE' });
    expect(noDevice.mic).toBe('no-device');
    expect(noDevice.feedback).toContain('听示范点选');
    expect(isFallbackActive(noDevice)).toBe(true);

    const errored = apply(ready, { type: 'MIC_REQUEST' }, { type: 'MIC_ERROR', detail: '设备被占用' });
    expect(errored.mic).toBe('error');
    expect(errored.micMessage).toContain('设备被占用');
    expect(errored.feedback).toContain('听示范点选');
    expect(isFallbackActive(errored)).toBe(true);
  });

  it('Worker 不可用或模型不可用时仍保留点选兜底', () => {
    const unavailable = apply(createInitialVoiceSpikeState(), {
      type: 'WORKER_UNAVAILABLE',
      message: '语音 Worker 初始化失败：不支持 module worker',
    });
    expect(unavailable.model).toBe('unavailable');
    expect(unavailable.workerAvailable).toBe(false);
    expect(unavailable.workerReady).toBe(false);
    expect(isMicToggleDisabled(unavailable)).toBe(true);
    expect(isFallbackActive(unavailable)).toBe(true);
    expect(unavailable.feedback).toContain('听示范点选');

    const picked = apply(unavailable, { type: 'PICK_KEYWORD', keywordId: 'thanks' });
    expect(picked.lastResult?.keyword).toBe('thanks');
    expect(picked.lastResult?.source).toBe('point-select');
    expect(isFallbackActive(picked)).toBe(true);

    const runtimeUnavailable = apply(unavailable, {
      type: 'WORKER_READY',
      runtimeStatus: UNAVAILABLE_STATUS,
      bufferCapacitySamples: 80000,
    });
    expect(runtimeUnavailable.model).toBe('unavailable');
    expect(isFallbackActive(runtimeUnavailable)).toBe(true);
  });

  it('停止麦克风后状态复位、缓冲归零，兜底仍可用', () => {
    const active = apply(
      ready,
      { type: 'MIC_REQUEST' },
      { type: 'MIC_ACTIVE', captureMode: 'worker-track' },
      { type: 'BUFFER_STATE', bufferSize: 16000, bufferCapacitySamples: 80000, allZero: false },
    );
    expect(active.bufferSize).toBe(16000);
    expect(active.bufferAllZero).toBe(false);
    const stopped = apply(active, { type: 'MIC_STOPPED', allZero: true });
    expect(stopped.mic).toBe('stopped');
    expect(stopped.captureMode).toBeNull();
    expect(stopped.bufferSize).toBe(0);
    expect(stopped.bufferAllZero).toBe(true);
    expect(stopped.feedback).toContain('清零');
    expect(isFallbackActive(stopped)).toBe(true);
    expect(micButtonLabel(stopped)).toBe('开始麦克风');

    const picked = apply(stopped, { type: 'PICK_KEYWORD', keywordId: 'ready' });
    expect(picked.lastResult?.keyword).toBe('ready');
  });
});

describe('结果来源标注（绝不让模拟冒充真实模型）', () => {
  const ready = apply(createInitialVoiceSpikeState(), {
    type: 'WORKER_READY',
    runtimeStatus: MOCK_STATUS,
    bufferCapacitySamples: 80000,
  });

  it('占位模拟命中：标注占位模拟与占位置信度', () => {
    const state = apply(ready, { type: 'DETECTION_RESULT', result: mockResult(true) });
    expect(state.lastResult?.kind).toBe('hit');
    expect(state.lastResult?.keyword).toBe('apple');
    expect(state.lastResult?.confidence).toBe(0.42);
    expect(state.lastResult?.confidenceNote).toContain('非真实模型置信度');
    expect(state.lastResult?.source).toBe('mock');
    expect(state.lastResult?.sourceLabel).toContain('占位模拟');
    expect(state.lastResult?.sourceLabel).not.toContain('真实模型');
    expect(state.feedback).toContain('占位模拟');
    expect(state.feedback).not.toContain('真实模型');
    expect(state.fallbackActive).toBe(true);
  });

  it('占位模拟未命中：命中为空、置信度为空、来源仍为占位模拟', () => {
    const state = apply(ready, { type: 'DETECTION_RESULT', result: mockResult(false) });
    expect(state.lastResult?.kind).toBe('miss');
    expect(state.lastResult?.keyword).toBeNull();
    expect(state.lastResult?.confidence).toBeNull();
    expect(state.lastResult?.source).toBe('mock');
    expect(state.lastResult?.sourceLabel).toContain('占位模拟');
    expect(state.feedback).toContain('占位模拟未命中');
  });

  it('仅真实运行时结果才标注“真实模型 sherpa-onnx”', () => {
    const state = apply(ready, { type: 'DETECTION_RESULT', result: realResult() });
    expect(state.lastResult?.kind).toBe('hit');
    expect(state.lastResult?.source).toBe('sherpa-onnx');
    expect(state.lastResult?.sourceLabel).toBe('真实模型 sherpa-onnx');
    expect(state.lastResult?.confidenceNote).toBe('模型置信度');
    expect(state.feedback).toContain('真实模型命中');
  });

  it('点选兜底结果与语音识别结果明确区分', () => {
    const keyword = VOICE_KEYWORDS.find((item) => item.id === 'apple');
    expect(keyword).toBeDefined();
    const display = describePick(keyword ?? VOICE_KEYWORDS[0]!);
    expect(display.kind).toBe('pick');
    expect(display.source).toBe('point-select');
    expect(display.confidence).toBeNull();
    expect(display.sourceLabel).toContain('点选兜底');
    expect(display.sourceLabel).toContain('非语音识别');
    expect(display.note).toContain('不涉及模型推理');

    const state = apply(ready, { type: 'PICK_KEYWORD', keywordId: 'takeoff' });
    expect(state.lastResult?.source).toBe('point-select');
    expect(state.lastResult?.keyword).toBe('takeoff');
    expect(state.lastResult?.confidence).toBeNull();
    expect(state.feedback).toContain('takeoff');
  });

  it('describeRuntimeResult 不把 mock 结果改写为真实来源', () => {
    const display = describeRuntimeResult(mockResult(true));
    expect(display.source).toBe('mock');
    expect(display.sourceLabel).not.toContain('真实模型 sherpa');
    expect(display.confidenceNote).toContain('非真实');
  });
});

describe('内存缓冲状态与销毁', () => {
  it('BUFFER_STATE 与 FEEDBACK 事件更新状态', () => {
    const state = apply(
      createInitialVoiceSpikeState(),
      { type: 'BUFFER_STATE', bufferSize: 320, bufferCapacitySamples: 80000, allZero: false },
      { type: 'FEEDBACK', message: '自定义反馈' },
    );
    expect(state.bufferSize).toBe(320);
    expect(state.bufferAllZero).toBe(false);
    expect(state.feedback).toBe('自定义反馈');
  });

  it('DISPOSE 后状态标记销毁，兜底关闭，后续事件被忽略', () => {
    const ready = apply(createInitialVoiceSpikeState(), {
      type: 'WORKER_READY',
      runtimeStatus: MOCK_STATUS,
      bufferCapacitySamples: 80000,
    });
    const disposed = apply(ready, { type: 'DISPOSE' });
    expect(disposed.disposed).toBe(true);
    expect(disposed.fallbackActive).toBe(false);
    expect(isFallbackActive(disposed)).toBe(false);
    expect(disposed.bufferSize).toBe(0);
    expect(disposed.bufferAllZero).toBe(true);
    expect(disposed.micMessage).toContain('已销毁');

    const after = apply(disposed, { type: 'PICK_KEYWORD', keywordId: 'apple' }, { type: 'MIC_ACTIVE', captureMode: 'main-bridge' });
    expect(after.lastResult).toBeNull();
    expect(after.mic).toBe(disposed.mic);
    expect(after.disposed).toBe(true);
  });
});
