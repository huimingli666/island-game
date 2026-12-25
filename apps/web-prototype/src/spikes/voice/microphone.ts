/**
 * 麦克风权限请求与音频采集桥接。
 *
 * 采集路径（按优先级）：
 * 1. Worker 内直接采集（首选）：主线程把 getUserMedia 得到的音轨 transfer 给 Worker，
 *    Worker 用 MediaStreamTrackProcessor 读取 AudioData 并写入 RingBuffer / 推理；
 *    主线程只负责权限请求与消息传递。
 * 2. 回退采集（Worker 不支持 MediaStreamTrackProcessor 时）：主线程建立 AudioWorklet
 *    （优先）或 ScriptProcessorNode（兼容回退），音频处理运行在音频线程，帧通过消息转发给
 *    Worker；主线程不解析或保存音频内容。
 *
 * 所有路径都不落盘、不上传。
 */

export type MicFailureKind = 'denied' | 'unsupported' | 'no-device' | 'error';

export class MicrophoneError extends Error {
  readonly kind: MicFailureKind;

  constructor(kind: MicFailureKind, message: string) {
    super(message);
    this.name = 'MicrophoneError';
    this.kind = kind;
  }
}

export interface AcquiredMicrophone {
  readonly stream: MediaStream;
  readonly tracks: readonly MediaStreamTrack[];
}

function errorName(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const name = (error as { name?: unknown }).name;
    return typeof name === 'string' ? name : '';
  }
  return '';
}

/**
 * 仅在用户点击后调用；负责请求麦克风权限并返回音频流。
 */
export async function requestMicrophone(): Promise<AcquiredMicrophone> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    throw new MicrophoneError('unsupported', '当前浏览器不支持麦克风采集（navigator.mediaDevices.getUserMedia 不可用）');
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
  } catch (error) {
    const name = errorName(error);
    if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
      throw new MicrophoneError('denied', '用户或系统拒绝了麦克风权限');
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
      throw new MicrophoneError('no-device', '没有找到可用的麦克风设备');
    }
    if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
      throw new MicrophoneError('error', '麦克风暂时不可用或正被其他程序占用');
    }
    throw new MicrophoneError('error', `麦克风开启失败（${name || '未知错误'}）`);
  }
  const tracks = stream.getAudioTracks();
  if (tracks.length === 0) {
    stopMediaStream(stream);
    throw new MicrophoneError('no-device', '没有可用的音频轨道');
  }
  return { stream, tracks };
}

/** 立即停止音频流中的所有轨道。 */
export function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) {
    return;
  }
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // 已停止或被转移的音轨再次 stop 可能抛错，忽略。
    }
  }
}

export interface BridgeCaptureCallbacks {
  readonly onFrame: (samples: Float32Array, sampleRate: number) => void;
  readonly onError: (message: string) => void;
  /**
   * 尝试把 AudioWorklet 的帧端口直接交给 Worker；返回 true 表示端口已 transfer，
   * 主线程此后不再经手任何音频帧。
   */
  readonly deliverFramePort?: (port: MessagePort) => boolean;
  /**
   * 未走端口直连时（ScriptProcessor 回退或端口 transfer 失败），在音频开始流动前调用，
   * 用于通知 Worker 进入 main-bridge 采集模式。
   */
  readonly prepareBridgeCapture?: () => void;
}

export interface AudioBridgeCapture {
  readonly mode: 'bridge';
  readonly sampleRate: number;
  readonly capturePath: 'audio-worklet-port' | 'audio-worklet' | 'script-processor';
  stop(): void;
}

const CAPTURE_WORKLET_SOURCE = `
class VoiceSpikeCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._chunkSize = 2048;
    this._chunk = new Float32Array(this._chunkSize);
    this._offset = 0;
  }
  process(inputs) {
    const input = inputs[0];
    const channel = input && input[0];
    if (channel && channel.length > 0) {
      for (let i = 0; i < channel.length; i += 1) {
        this._chunk[this._offset] = channel[i];
        this._offset += 1;
        if (this._offset >= this._chunkSize) {
          const completed = this._chunk;
          this.port.postMessage({ type: 'audio-frame', samples: completed, sampleRate: sampleRate }, [completed.buffer]);
          this._chunk = new Float32Array(this._chunkSize);
          this._offset = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('voice-spike-capture', VoiceSpikeCaptureProcessor);
`;

type AudioContextCtor = new (contextOptions?: AudioContextOptions) => AudioContext;

function resolveAudioContextCtor(): AudioContextCtor | null {
  const scope = globalThis as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

function createScriptProcessorNode(
  context: AudioContext,
  callbacks: BridgeCaptureCallbacks,
  isStopped: () => boolean,
): ScriptProcessorNode {
  const node = context.createScriptProcessor(2048, 1, 1);
  node.onaudioprocess = (event: AudioProcessingEvent) => {
    if (isStopped()) {
      return;
    }
    const input = event.inputBuffer.getChannelData(0);
    if (input && input.length > 0) {
      // 复制一份再交给 Worker，避免复用缓冲区被后续音频覆盖。
      callbacks.onFrame(new Float32Array(input), context.sampleRate);
    }
  };
  return node;
}

/**
 * 回退路径：在主线程之外（AudioWorklet 音频线程）采集，主线程仅转发帧到 Worker。
 * 节点在整个采集期间保持连接，但输出经过 0 增益节点，不会造成回声。
 */
export async function startAudioBridgeCapture(
  stream: MediaStream,
  callbacks: BridgeCaptureCallbacks,
): Promise<AudioBridgeCapture> {
  const ContextCtor = resolveAudioContextCtor();
  if (!ContextCtor) {
    throw new Error('当前浏览器不支持 WebAudio AudioContext');
  }
  const context = new ContextCtor();
  let stopped = false;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let processorNode: AudioWorkletNode | ScriptProcessorNode | null = null;
  let silentGain: GainNode | null = null;
  let workletUrl: string | null = null;

  const cleanup = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    if (processorNode && 'port' in processorNode) {
      try {
        processorNode.port.onmessage = null;
        processorNode.port.close();
      } catch {
        // 端口已 transfer 给 Worker 时主线程侧不再持有可用端口，忽略。
      }
    } else if (processorNode) {
      processorNode.onaudioprocess = null;
    }
    try {
      sourceNode?.disconnect();
    } catch {
      // 忽略断开失败
    }
    try {
      processorNode?.disconnect();
    } catch {
      // 忽略断开失败
    }
    try {
      silentGain?.disconnect();
    } catch {
      // 忽略断开失败
    }
    if (workletUrl) {
      URL.revokeObjectURL(workletUrl);
      workletUrl = null;
    }
    try {
      await context.close();
    } catch {
      // 已关闭的 AudioContext 再次 close 可能抛错，忽略。
    }
  };

  const attachScriptProcessor = (): void => {
    callbacks.prepareBridgeCapture?.();
    const node = createScriptProcessorNode(context, callbacks, () => stopped);
    if (!sourceNode || !silentGain) {
      throw new Error('音频采集节点初始化失败');
    }
    sourceNode.connect(node);
    node.connect(silentGain);
    silentGain.connect(context.destination);
    processorNode = node;
  };

  try {
    if (context.state === 'suspended') {
      try {
        await context.resume();
      } catch {
        // 某些无头环境无法 resume，但节点仍可能工作，继续尝试。
      }
    }
    sourceNode = context.createMediaStreamSource(stream);
    silentGain = context.createGain();
    silentGain.gain.value = 0;

    let workletStarted = false;
    let capturePath: AudioBridgeCapture['capturePath'] = 'script-processor';
    if (typeof AudioWorkletNode !== 'undefined' && context.audioWorklet && typeof context.audioWorklet.addModule === 'function') {
      try {
        const blob = new Blob([CAPTURE_WORKLET_SOURCE], { type: 'application/javascript' });
        workletUrl = URL.createObjectURL(blob);
        await context.audioWorklet.addModule(workletUrl);
        const node = new AudioWorkletNode(context, 'voice-spike-capture', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
          channelCountMode: 'explicit',
        });
        let portDelivered = false;
        if (callbacks.deliverFramePort) {
          try {
            portDelivered = callbacks.deliverFramePort(node.port);
          } catch {
            portDelivered = false;
          }
        }
        if (!portDelivered) {
          callbacks.prepareBridgeCapture?.();
          node.port.onmessage = (event: MessageEvent<{ type?: string; samples?: Float32Array; sampleRate?: number }>) => {
            if (stopped) {
              return;
            }
            const data = event.data;
            if (data && data.type === 'audio-frame' && data.samples instanceof Float32Array) {
              const rate = typeof data.sampleRate === 'number' && data.sampleRate > 0 ? data.sampleRate : context.sampleRate;
              callbacks.onFrame(data.samples, rate);
            }
          };
        }
        node.onprocessorerror = () => {
          if (!stopped) {
            callbacks.onError('音频采集节点异常');
          }
        };
        sourceNode.connect(node);
        node.connect(silentGain);
        silentGain.connect(context.destination);
        processorNode = node;
        workletStarted = true;
        capturePath = portDelivered ? 'audio-worklet-port' : 'audio-worklet';
      } catch {
        workletStarted = false;
        if (workletUrl) {
          URL.revokeObjectURL(workletUrl);
          workletUrl = null;
        }
        try {
          sourceNode.disconnect();
        } catch {
          // 忽略
        }
      }
    }

    if (!workletStarted) {
      attachScriptProcessor();
    }

    const sampleRate = context.sampleRate;
    return {
      mode: 'bridge',
      sampleRate,
      capturePath,
      stop() {
        void cleanup();
      },
    };
  } catch (error) {
    await cleanup();
    throw error instanceof Error ? error : new Error('音频采集初始化失败');
  }
}
