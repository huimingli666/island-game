/**
 * T15 语音 Spike 独立挂载入口（供 /spike/voice 懒加载路由使用）。
 *
 * 主线程职责：DOM 渲染、权限请求、消息转发与生命周期管理。
 * 音频采集（首选在 Worker 内）与推理都在 Worker 内完成；音频仅存于 Worker 内存
 * ≤5 秒 RingBuffer，推理后清零；零落盘、零上传。
 */
import './voiceSpike.css';
import { getKeyword, isKeywordId, VOICE_KEYWORDS, type KeywordId } from './keywords';
import {
  MOCK_DISCLAIMER_TEXT,
  createInitialVoiceSpikeState,
  isFallbackActive,
  isMicToggleDisabled,
  micButtonLabel,
  reduceVoiceSpikeState,
  type DisplayResult,
  type VoiceSpikeEvent,
  type VoiceSpikeState,
} from './state';
import { MAX_RING_BUFFER_SECONDS } from './ringBuffer';
import type { CaptureMode, CaptureTrackLike, WorkerCapabilities, WorkerToMainMessage, WorkerErrorCode } from './protocol';
import {
  MicrophoneError,
  requestMicrophone,
  startAudioBridgeCapture,
  stopMediaStream,
  type AcquiredMicrophone,
  type AudioBridgeCapture,
} from './microphone';
import { createDemoCuePlayer } from './demoTones';
import { createModuleWorkerPort, type VoiceWorkerPort } from './workerClient';

export interface VoiceSpikeHandle {
  dispose(): void;
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function requireElement<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector(selector);
  if (!element) {
    throw new Error(`缺少语音 Spike 视图节点：${selector}`);
  }
  return element as T;
}

function createSpikeSkeleton(): HTMLElement {
  const section = document.createElement('section');
  section.className = 'voice-spike';
  section.setAttribute('data-voice-spike', '');
  section.setAttribute('aria-label', 'T15 语音 Spike');
  section.innerHTML = `
    <header class="voice-spike__header">
      <p class="voice-spike__eyebrow">Phase A · T15 独立 Spike · 隔离路由 /spike/voice</p>
      <h1 class="voice-spike__title">T15 语音 Spike</h1>
      <p class="voice-spike__subtitle">sherpa-onnx WASM 端侧语音关键词识别摸底（当前为架构与兜底验证版本）</p>
    </header>

    <div class="voice-spike__banner voice-spike__banner--mock" role="alert" data-testid="banner">
      <strong class="voice-spike__banner-title" data-testid="banner-title"></strong>
      <span class="voice-spike__banner-detail" data-testid="banner-detail"></span>
    </div>

    <section class="voice-spike__status" aria-label="运行状态">
      <div class="voice-spike__status-item">
        <span class="voice-spike__status-label">模型状态</span>
        <span class="voice-spike__status-value" data-testid="model-status"></span>
      </div>
      <div class="voice-spike__status-item">
        <span class="voice-spike__status-label">麦克风状态</span>
        <span class="voice-spike__status-value" data-testid="mic-status"></span>
      </div>
      <div class="voice-spike__status-item">
        <span class="voice-spike__status-label">采集方式</span>
        <span class="voice-spike__status-value" data-testid="capture-mode"></span>
      </div>
      <div class="voice-spike__status-item">
        <span class="voice-spike__status-label">内存缓冲</span>
        <span class="voice-spike__status-value" data-testid="buffer-status"></span>
      </div>
    </section>

    <section class="voice-spike__controls" aria-label="麦克风与模拟控制">
      <button type="button" class="voice-spike__button voice-spike__button--primary" data-action="toggle-mic" data-testid="toggle-mic">开始麦克风</button>
      <span class="voice-spike__mock-controls">
        <label class="voice-spike__select-label" for="voice-spike-mock-keyword">占位模拟关键词</label>
        <select id="voice-spike-mock-keyword" class="voice-spike__select" data-testid="mock-keyword"></select>
        <button type="button" class="voice-spike__button" data-action="simulate-mock" data-testid="simulate-mock">模拟一次命中（占位模拟）</button>
      </span>
      <button type="button" class="voice-spike__button" data-action="clear-buffer" data-testid="clear-buffer">清空内存缓冲</button>
    </section>
    <p class="voice-spike__hint">“模拟一次命中”只用于验证界面与协议链路，结果始终标注为占位模拟，绝不冒充真实模型。</p>

    <p class="voice-spike__feedback" role="status" aria-live="polite" data-testid="feedback"></p>

    <section class="voice-spike__card voice-spike__results" aria-label="识别结果" aria-live="polite">
      <h2 class="voice-spike__card-title">识别结果</h2>
      <dl class="voice-spike__result-grid">
        <div class="voice-spike__result-row">
          <dt>命中</dt>
          <dd data-testid="result-hit">—</dd>
        </div>
        <div class="voice-spike__result-row">
          <dt>置信度</dt>
          <dd data-testid="result-confidence">—</dd>
        </div>
        <div class="voice-spike__result-row">
          <dt>来源</dt>
          <dd class="voice-spike__result-source" data-testid="result-source">尚无结果</dd>
        </div>
        <div class="voice-spike__result-row">
          <dt>说明</dt>
          <dd data-testid="result-note">开启麦克风或点击「模拟一次命中（占位模拟）」查看结果；也可以直接点选关键词。</dd>
        </div>
      </dl>
    </section>

    <section class="voice-spike__card voice-spike__fallback" aria-label="听示范点选兜底">
      <div class="voice-spike__card-head">
        <h2 class="voice-spike__card-title">听示范点选（始终可用的兜底）</h2>
        <span class="voice-spike__badge">兜底常开</span>
      </div>
      <p class="voice-spike__card-desc">点击「听示范」播放 WebAudio 合成的占位提示音（非在线 TTS、不落盘、不联网）；也可以直接点选关键词。麦克风被拒绝、不支持或模型缺失时，仍可在这里完成完整演示。</p>
      <ul class="voice-spike__keyword-list" data-ref="keyword-list"></ul>
    </section>

    <footer class="voice-spike__footer">
      <p>隐私说明：音频只在 Worker 内存的 ≤5 秒 RingBuffer（16kHz 单声道，最多 80,000 采样）中短暂停留，推理后立即用 0 覆盖并释放；不写入 localStorage / IndexedDB，不上传任何服务器，不包含在线 STT/TTS。</p>
    </footer>
  `;
  return section;
}

function populateKeywordList(root: HTMLElement): void {
  const list = requireElement<HTMLUListElement>(root, '[data-ref="keyword-list"]');
  for (const keyword of VOICE_KEYWORDS) {
    const item = document.createElement('li');
    item.className = 'voice-spike__keyword';
    item.dataset.keyword = keyword.id;

    const info = document.createElement('div');
    info.className = 'voice-spike__keyword-info';
    const name = document.createElement('strong');
    name.className = 'voice-spike__keyword-name';
    name.textContent = keyword.label;
    const zh = document.createElement('span');
    zh.className = 'voice-spike__keyword-zh';
    zh.textContent = keyword.zh;
    const meta = document.createElement('small');
    meta.className = 'voice-spike__keyword-meta';
    meta.textContent = `别名：${keyword.aliases.join(' / ')} · 内容节点：${keyword.contentNodes.join('、')}`;
    info.append(name, zh, meta);

    const actions = document.createElement('div');
    actions.className = 'voice-spike__keyword-actions';
    const cue = document.createElement('button');
    cue.type = 'button';
    cue.className = 'voice-spike__button voice-spike__button--ghost';
    cue.dataset.action = 'demo-cue';
    cue.dataset.keyword = keyword.id;
    cue.dataset.testid = `cue-${keyword.id}`;
    cue.textContent = '▶ 听示范';
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'voice-spike__button';
    pick.dataset.action = 'pick-keyword';
    pick.dataset.keyword = keyword.id;
    pick.dataset.testid = `pick-${keyword.id}`;
    pick.textContent = `点选 ${keyword.label}`;
    actions.append(cue, pick);

    item.append(info, actions);
    list.append(item);
  }
  const select = requireElement<HTMLSelectElement>(root, '[data-testid="mock-keyword"]');
  for (const keyword of VOICE_KEYWORDS) {
    const option = document.createElement('option');
    option.value = keyword.id;
    option.textContent = `${keyword.label}（${keyword.zh}）`;
    select.append(option);
  }
  select.value = 'ready';
}

function captureModeLabel(mode: CaptureMode | null): string {
  if (mode === 'worker-track') {
    return 'Worker 内直接采集（MediaStreamTrackProcessor）';
  }
  if (mode === 'worklet-port') {
    return '音频线程采集直连 Worker（AudioWorklet → MessagePort）';
  }
  if (mode === 'main-bridge') {
    return '音频线程采集，经主线程消息转发（ScriptProcessor 回退）';
  }
  return '—';
}

interface SpikeRefs {
  readonly banner: HTMLElement;
  readonly bannerTitle: HTMLElement;
  readonly bannerDetail: HTMLElement;
  readonly modelStatus: HTMLElement;
  readonly micStatus: HTMLElement;
  readonly captureMode: HTMLElement;
  readonly bufferStatus: HTMLElement;
  readonly toggleMic: HTMLButtonElement;
  readonly simulateMock: HTMLButtonElement;
  readonly clearBuffer: HTMLButtonElement;
  readonly mockKeywordSelect: HTMLSelectElement;
  readonly feedback: HTMLElement;
  readonly resultHit: HTMLElement;
  readonly resultConfidence: HTMLElement;
  readonly resultSource: HTMLElement;
  readonly resultNote: HTMLElement;
}

function collectRefs(root: HTMLElement): SpikeRefs {
  return {
    banner: requireElement<HTMLElement>(root, '[data-testid="banner"]'),
    bannerTitle: requireElement<HTMLElement>(root, '[data-testid="banner-title"]'),
    bannerDetail: requireElement<HTMLElement>(root, '[data-testid="banner-detail"]'),
    modelStatus: requireElement<HTMLElement>(root, '[data-testid="model-status"]'),
    micStatus: requireElement<HTMLElement>(root, '[data-testid="mic-status"]'),
    captureMode: requireElement<HTMLElement>(root, '[data-testid="capture-mode"]'),
    bufferStatus: requireElement<HTMLElement>(root, '[data-testid="buffer-status"]'),
    toggleMic: requireElement<HTMLButtonElement>(root, '[data-testid="toggle-mic"]'),
    simulateMock: requireElement<HTMLButtonElement>(root, '[data-testid="simulate-mock"]'),
    clearBuffer: requireElement<HTMLButtonElement>(root, '[data-testid="clear-buffer"]'),
    mockKeywordSelect: requireElement<HTMLSelectElement>(root, '[data-testid="mock-keyword"]'),
    feedback: requireElement<HTMLElement>(root, '[data-testid="feedback"]'),
    resultHit: requireElement<HTMLElement>(root, '[data-testid="result-hit"]'),
    resultConfidence: requireElement<HTMLElement>(root, '[data-testid="result-confidence"]'),
    resultSource: requireElement<HTMLElement>(root, '[data-testid="result-source"]'),
    resultNote: requireElement<HTMLElement>(root, '[data-testid="result-note"]'),
  };
}

export function mountVoiceSpike(container: HTMLElement, options: { readonly preferReal?: boolean } = {}): VoiceSpikeHandle {
  const root = createSpikeSkeleton();
  populateKeywordList(root);
  container.append(root);
  const refs = collectRefs(root);
  const cuePlayer = createDemoCuePlayer();

  let state: VoiceSpikeState = createInitialVoiceSpikeState();
  let disposed = false;
  let worker: VoiceWorkerPort | null = null;
  let workerReady = false;
  let capabilities: WorkerCapabilities = { worker: false, trackProcessor: false };

  let activeStream: MediaStream | null = null;
  let bridge: AudioBridgeCapture | null = null;
  let starting = false;
  let stopping = false;
  let fallbackInProgress = false;
  let terminateTimer: ReturnType<typeof setTimeout> | null = null;

  const renderResult = (result: DisplayResult | null): void => {
    if (!result) {
      refs.resultHit.textContent = '—';
      refs.resultConfidence.textContent = '—';
      refs.resultSource.textContent = '尚无结果';
      refs.resultNote.textContent = '开启麦克风或点击「模拟一次命中（占位模拟）」查看结果；也可以直接点选关键词。';
      return;
    }
    if (result.kind === 'pick') {
      refs.resultHit.textContent = result.keyword !== null ? `${result.keyword}（点选兜底）` : '点选兜底';
    } else if (result.kind === 'hit') {
      refs.resultHit.textContent = result.keyword ?? '未命中';
    } else {
      refs.resultHit.textContent = '未命中';
    }
    refs.resultConfidence.textContent =
      result.confidence === null ? result.confidenceNote : `${result.confidence.toFixed(2)}（${result.confidenceNote}）`;
    refs.resultSource.textContent = result.sourceLabel;
    refs.resultNote.textContent = result.note;
  };

  const render = (): void => {
    const fallbackActive = isFallbackActive(state);
    root.dataset.micState = state.mic;
    root.dataset.modelState = state.model;
    root.dataset.captureMode = state.captureMode ?? 'none';
    root.dataset.fallbackActive = String(fallbackActive);
    root.dataset.resultSource = state.lastResult?.source ?? 'none';
    root.dataset.bufferAllZero = String(state.bufferAllZero);
    root.dataset.disposed = String(disposed || state.disposed);

    const real = state.model === 'real';
    refs.banner.className = real ? 'voice-spike__banner voice-spike__banner--real' : 'voice-spike__banner voice-spike__banner--mock';
    refs.bannerTitle.textContent = real ? '当前已接入真实 sherpa-onnx 模型（仍需人工真机复核）' : MOCK_DISCLAIMER_TEXT;
    refs.bannerDetail.textContent = real
      ? '音频仍仅在 Worker 内存 ≤5 秒 RingBuffer 中处理，推理后立即清零；不落盘、不上传。'
      : '当前仅验证隔离架构、RingBuffer 生命周期与「听示范点选」兜底；不加载任何在线模型或 CDN，不上传也不落盘任何音频。待人工接入本地 sherpa-onnx WASM 运行时与中英文模型后实测。';

    refs.modelStatus.textContent = state.modelMessage;
    refs.micStatus.textContent = state.micMessage;
    refs.captureMode.textContent = captureModeLabel(state.captureMode);
    refs.bufferStatus.textContent = `${state.bufferSize} / ${state.bufferCapacitySamples} 采样（≤${MAX_RING_BUFFER_SECONDS} 秒） · ${state.bufferAllZero ? '已清零' : '有数据'}`;

    refs.toggleMic.textContent = micButtonLabel(state);
    refs.toggleMic.disabled = isMicToggleDisabled(state);
    refs.toggleMic.setAttribute('aria-pressed', state.mic === 'active' ? 'true' : 'false');
    refs.simulateMock.disabled = disposed || !workerReady || state.model === 'real';
    refs.clearBuffer.disabled = disposed || !workerReady;

    refs.feedback.textContent = state.feedback;
    renderResult(state.lastResult);
  };

  const update = (event: VoiceSpikeEvent): void => {
    if (disposed && event.type !== 'DISPOSE') {
      return;
    }
    const next = reduceVoiceSpikeState(state, event);
    if (next === state) {
      return;
    }
    state = next;
    render();
  };

  const cleanupAudio = (): void => {
    if (bridge) {
      try {
        bridge.stop();
      } catch {
        // 忽略桥接采集释放异常
      }
      bridge = null;
    }
    if (activeStream) {
      stopMediaStream(activeStream);
      activeStream = null;
    }
  };

  const applyMicFailure = (error: unknown): void => {
    cleanupAudio();
    if (worker && workerReady) {
      try {
        worker.postMessage({ type: 'capture-stop' });
      } catch {
        // 忽略
      }
    }
    if (error instanceof MicrophoneError) {
      switch (error.kind) {
        case 'denied':
          update({ type: 'MIC_DENIED' });
          return;
        case 'unsupported':
          update({ type: 'MIC_UNSUPPORTED' });
          return;
        case 'no-device':
          update({ type: 'MIC_NO_DEVICE' });
          return;
        case 'error':
        default:
          update({ type: 'MIC_ERROR', detail: error.message });
          return;
      }
    }
    update({ type: 'MIC_ERROR', detail: describeError(error) });
  };

  const startBridgeCapture = async (stream: MediaStream): Promise<boolean> => {
    if (!worker || !workerReady) {
      stopMediaStream(stream);
      return false;
    }
    try {
      let bridgePrepared = false;
      const prepareBridgeCapture = (): void => {
        if (!worker || !workerReady || disposed || bridgePrepared) {
          return;
        }
        try {
          worker.postMessage({ type: 'capture-start', mode: 'main-bridge' });
          bridgePrepared = true;
        } catch {
          // 忽略：后续错误会通过 onError/异常路径提示
        }
      };
      const capture = await startAudioBridgeCapture(stream, {
        onFrame: (samples, sampleRate) => {
          if (disposed || !worker) {
            samples.fill(0);
            return;
          }
          try {
            worker.postMessage({ type: 'audio-frame', samples, sampleRate }, [samples.buffer]);
          } catch {
            samples.fill(0);
          }
        },
        onError: (message) => {
          if (!disposed) {
            update({ type: 'FEEDBACK', message: `音频采集提示：${message}（已保留「听示范点选」兜底）` });
          }
        },
        deliverFramePort: (port) => {
          if (!worker || !workerReady || disposed) {
            return false;
          }
          try {
            // 把 AudioWorklet 的帧端口直接 transfer 给 Worker：音频帧从音频线程直达 Worker，
            // 主线程只负责建立节点与传递端口，不经手任何音频采样。
            worker.postMessage({ type: 'capture-start', mode: 'worklet-port', framePort: port }, [port]);
            bridgePrepared = true;
            return true;
          } catch {
            return false;
          }
        },
        prepareBridgeCapture,
      });
      if (disposed || !worker) {
        capture.stop();
        return false;
      }
      bridge = capture;
      return true;
    } catch (error) {
      if (worker && workerReady) {
        try {
          worker.postMessage({ type: 'capture-stop' });
        } catch {
          // 忽略
        }
      }
      applyMicFailure(new MicrophoneError('error', describeError(error)));
      return false;
    }
  };

  const switchToBridgeFallback = async (reason: string): Promise<void> => {
    if (fallbackInProgress || disposed || !worker || !workerReady) {
      return;
    }
    fallbackInProgress = true;
    try {
      cleanupAudio();
      try {
        worker.postMessage({ type: 'capture-stop' });
      } catch {
        // 忽略
      }
      update({ type: 'FEEDBACK', message: `Worker 直接采集不可用（${reason}），正在回退到音频线程采集…` });
      let acquired: AcquiredMicrophone;
      try {
        acquired = await requestMicrophone();
      } catch (error) {
        applyMicFailure(error);
        return;
      }
      if (disposed || !worker || !workerReady) {
        stopMediaStream(acquired.stream);
        return;
      }
      activeStream = acquired.stream;
      const started = await startBridgeCapture(acquired.stream);
      if (started && !disposed) {
        update({ type: 'FEEDBACK', message: '已回退到音频线程采集，音频帧转发至 Worker 推理；音频仍不落盘、不上传。' });
      }
    } finally {
      fallbackInProgress = false;
    }
  };

  const handleWorkerError = (code: WorkerErrorCode, message: string): void => {
    if (disposed) {
      return;
    }
    if (
      (code === 'TRACK_PROCESSOR_UNAVAILABLE' || code === 'TRACK_CAPTURE_FAILED') &&
      state.mic === 'active' &&
      state.captureMode === 'worker-track'
    ) {
      void switchToBridgeFallback(message);
      return;
    }
    update({ type: 'FEEDBACK', message: `语音内核提示：${message}（已保留「听示范点选」兜底）` });
  };

  const handleWorkerMessage = (message: WorkerToMainMessage): void => {
    if (disposed) {
      return;
    }
    switch (message.type) {
      case 'pong': {
        capabilities = message.capabilities;
        return;
      }
      case 'ready': {
        capabilities = message.capabilities;
        workerReady = true;
        update({
          type: 'WORKER_READY',
          runtimeStatus: message.runtimeStatus,
          bufferCapacitySamples: message.bufferCapacitySamples,
        });
        update({
          type: 'BUFFER_STATE',
          bufferSize: 0,
          bufferCapacitySamples: message.bufferCapacitySamples,
          allZero: true,
        });
        return;
      }
      case 'runtime-status': {
        if (message.runtimeStatus.kind === 'unavailable') {
          workerReady = false;
          update({ type: 'WORKER_UNAVAILABLE', message: message.runtimeStatus.message });
        } else if (!workerReady) {
          workerReady = true;
          update({
            type: 'WORKER_READY',
            runtimeStatus: message.runtimeStatus,
            bufferCapacitySamples: state.bufferCapacitySamples,
          });
        }
        return;
      }
      case 'capture-started': {
        update({ type: 'MIC_ACTIVE', captureMode: message.mode });
        return;
      }
      case 'capture-stopped': {
        // 仅在确实处于采集/已停止状态时把界面切到“已停止”；权限失败等降级状态不被迟到的
        // capture-stopped 消息覆盖（否则会把 denied/unsupported 改写成 stopped）。
        if (state.mic === 'active' || state.mic === 'stopped') {
          update({ type: 'MIC_STOPPED', allZero: message.allZero });
        }
        update({
          type: 'BUFFER_STATE',
          bufferSize: 0,
          bufferCapacitySamples: state.bufferCapacitySamples,
          allZero: message.allZero,
        });
        return;
      }
      case 'result': {
        update({ type: 'DETECTION_RESULT', result: message.payload.result });
        update({
          type: 'BUFFER_STATE',
          bufferSize: message.payload.bufferSizeAfter,
          bufferCapacitySamples: message.payload.capacitySamples,
          allZero: message.payload.clearedAfterInference && message.payload.bufferSizeAfter === 0,
        });
        return;
      }
      case 'buffer-cleared': {
        update({
          type: 'BUFFER_STATE',
          bufferSize: 0,
          bufferCapacitySamples: state.bufferCapacitySamples,
          allZero: message.allZero,
        });
        update({ type: 'FEEDBACK', message: '已发送清理指令，RingBuffer 已清零。' });
        return;
      }
      case 'debug-state': {
        update({
          type: 'BUFFER_STATE',
          bufferSize: message.state.bufferSize,
          bufferCapacitySamples: message.state.capacitySamples,
          allZero: message.state.allZero,
        });
        return;
      }
      case 'error': {
        handleWorkerError(message.code, message.message);
        return;
      }
      case 'disposed': {
        return;
      }
      default:
        return;
    }
  };

  const handleWorkerCrash = (message: string): void => {
    if (disposed) {
      return;
    }
    cleanupAudio();
    const crashedWorker = worker;
    worker = null;
    workerReady = false;
    if (crashedWorker) {
      try {
        crashedWorker.terminate();
      } catch {
        // 忽略
      }
    }
    update({ type: 'WORKER_UNAVAILABLE', message: `语音 Worker 运行异常：${message}` });
  };

  const startMicrophone = async (): Promise<void> => {
    if (disposed || starting || stopping || state.mic === 'active' || state.mic === 'requesting') {
      return;
    }
    if (!worker || !workerReady) {
      update({ type: 'FEEDBACK', message: '语音内核尚未就绪，请稍候重试或直接使用「听示范点选」兜底。' });
      return;
    }
    starting = true;
    update({ type: 'MIC_REQUEST' });
    let acquired: AcquiredMicrophone;
    try {
      acquired = await requestMicrophone();
    } catch (error) {
      starting = false;
      if (!disposed) {
        applyMicFailure(error);
      }
      return;
    }
    if (disposed || !worker || !workerReady) {
      stopMediaStream(acquired.stream);
      starting = false;
      return;
    }
    activeStream = acquired.stream;
    const track = acquired.tracks[0];
    if (!track) {
      starting = false;
      applyMicFailure(new MicrophoneError('no-device', '没有可用的音频轨道'));
      return;
    }

    let mode: CaptureMode = 'main-bridge';
    if (capabilities.trackProcessor) {
      try {
        // 把音轨 transfer 给 Worker，由 Worker 内的 MediaStreamTrackProcessor 读取音频。
        worker.postMessage(
          { type: 'capture-start', mode: 'worker-track', track: track as unknown as CaptureTrackLike },
          [track as unknown as Transferable],
        );
        mode = 'worker-track';
      } catch {
        mode = 'main-bridge';
      }
    }

    if (mode === 'main-bridge') {
      starting = false;
      await startBridgeCapture(acquired.stream);
      return;
    }
    starting = false;
  };

  const stopMicrophone = async (): Promise<void> => {
    if (disposed || stopping) {
      return;
    }
    stopping = true;
    try {
      cleanupAudio();
      if (worker && workerReady) {
        try {
          worker.postMessage({ type: 'capture-stop' });
          worker.postMessage({ type: 'debug-state' });
        } catch {
          // 忽略
        }
      }
      update({ type: 'MIC_STOPPED', allZero: true });
    } finally {
      stopping = false;
    }
  };

  const handleClick = (event: MouseEvent): void => {
    if (disposed) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const button = target.closest<HTMLButtonElement>('button[data-action]');
    if (!button || !root.contains(button) || button.disabled) {
      return;
    }
    const action = button.dataset.action;
    switch (action) {
      case 'toggle-mic': {
        if (state.mic === 'active') {
          void stopMicrophone();
        } else {
          void startMicrophone();
        }
        break;
      }
      case 'simulate-mock': {
        if (!worker || !workerReady) {
          update({ type: 'FEEDBACK', message: '语音内核尚未就绪，请稍候。' });
          break;
        }
        const selected = refs.mockKeywordSelect.value;
        const keywordId: KeywordId | undefined = isKeywordId(selected) ? selected : undefined;
        worker.postMessage({ type: 'simulate', keywordId });
        break;
      }
      case 'clear-buffer': {
        if (!worker || !workerReady) {
          update({ type: 'FEEDBACK', message: '语音内核尚未就绪，请稍候。' });
          break;
        }
        worker.postMessage({ type: 'clear' });
        worker.postMessage({ type: 'debug-state' });
        break;
      }
      case 'demo-cue': {
        const keywordId = button.dataset.keyword;
        if (!isKeywordId(keywordId)) {
          break;
        }
        const keyword = getKeyword(keywordId);
        const played = cuePlayer.play(keywordId);
        if (played) {
          update({
            type: 'FEEDBACK',
            message: `正在播放「${keyword.label}」的占位提示音（WebAudio 合成，非在线 TTS、不落盘）`,
          });
        } else {
          update({ type: 'FEEDBACK', message: '当前浏览器无法播放合成提示音，仍可直接点选关键词。' });
        }
        break;
      }
      case 'pick-keyword': {
        const keywordId = button.dataset.keyword;
        if (!isKeywordId(keywordId)) {
          break;
        }
        update({ type: 'PICK_KEYWORD', keywordId });
        break;
      }
      default:
        break;
    }
  };

  root.addEventListener('click', handleClick);
  render();

  try {
    worker = createModuleWorkerPort();
    worker.onMessage(handleWorkerMessage);
    worker.onError(handleWorkerCrash);
    worker.postMessage({ type: 'ping' });
    worker.postMessage({ type: 'init', preferReal: options.preferReal ?? true });
  } catch (error) {
    worker = null;
    workerReady = false;
    update({ type: 'WORKER_UNAVAILABLE', message: `语音 Worker 初始化失败：${describeError(error)}` });
  }

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    cleanupAudio();
    cuePlayer.dispose();
    const currentWorker = worker;
    worker = null;
    workerReady = false;
    if (currentWorker) {
      try {
        currentWorker.postMessage({ type: 'capture-stop' });
      } catch {
        // 忽略
      }
      try {
        currentWorker.postMessage({ type: 'dispose' });
      } catch {
        // 忽略
      }
      terminateTimer = setTimeout(() => {
        if (terminateTimer !== null) {
          clearTimeout(terminateTimer);
          terminateTimer = null;
        }
        try {
          currentWorker.terminate();
        } catch {
          // 忽略
        }
      }, 150);
    }
    state = reduceVoiceSpikeState(state, { type: 'DISPOSE' });
    render();
    root.removeEventListener('click', handleClick);
    root.remove();
  };

  return { dispose };
}
