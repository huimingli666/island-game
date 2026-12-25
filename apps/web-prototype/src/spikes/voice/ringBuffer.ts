/**
 * T15 语音 Spike 的纯逻辑内存环形缓冲。
 *
 * 约束（TDD V1.1 第 7 章 / T15 护栏）：
 * - 固定容量，最多保存 5 秒 16kHz 单声道 Float32 采样（80,000 采样 = 320,000 字节）。
 * - 只存在于内存，不落盘、不上传。
 * - 写满后覆盖最旧采样，始终保持“最新窗口”。
 * - `clear()` 用 0 覆盖整块底层存储，避免残留音频。
 * - 推理前通过 `consumeAll()` 取走窗口副本并立刻清零；调用方用完副本后仍需 `.fill(0)`。
 */

export const DEFAULT_SAMPLE_RATE = 16000;
export const MAX_RING_BUFFER_SECONDS = 5;
export const DEFAULT_FRAME_SIZE = 320; // 20ms @ 16kHz

export interface AudioRingBufferOptions {
  readonly sampleRate?: number;
  /** 秒；超过 5 秒会被钳制为 5 秒。 */
  readonly capacitySeconds?: number;
  /** 每帧采样数；默认 320（16kHz 下 20ms）。 */
  readonly frameSize?: number;
}

export interface RingBufferStats {
  readonly size: number;
  readonly capacitySamples: number;
  readonly capacitySeconds: number;
  readonly totalWritten: number;
  readonly droppedSamples: number;
  readonly full: boolean;
}

export class AudioRingBuffer {
  readonly sampleRate: number;
  readonly capacitySeconds: number;
  readonly capacitySamples: number;
  readonly frameSize: number;

  private readonly storage: Float32Array;
  private writeIndex = 0;
  private length = 0;
  private total = 0;
  private overwritten = 0;

  constructor(options: AudioRingBufferOptions = {}) {
    const sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE;
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
      throw new RangeError('sampleRate 必须是正数');
    }
    const requestedSeconds = options.capacitySeconds ?? MAX_RING_BUFFER_SECONDS;
    if (!Number.isFinite(requestedSeconds) || requestedSeconds <= 0) {
      throw new RangeError('capacitySeconds 必须是正数');
    }
    const frameSize = options.frameSize ?? DEFAULT_FRAME_SIZE;
    if (!Number.isInteger(frameSize) || frameSize <= 0) {
      throw new RangeError('frameSize 必须是正整数');
    }
    this.sampleRate = sampleRate;
    this.capacitySeconds = Math.min(requestedSeconds, MAX_RING_BUFFER_SECONDS);
    this.capacitySamples = Math.max(1, Math.round(sampleRate * this.capacitySeconds));
    this.frameSize = frameSize;
    this.storage = new Float32Array(this.capacitySamples);
  }

  get size(): number {
    return this.length;
  }

  get totalWritten(): number {
    return this.total;
  }

  get droppedSamples(): number {
    return this.overwritten;
  }

  get full(): boolean {
    return this.length >= this.capacitySamples;
  }

  /**
   * 写入任意长度采样；写满后覆盖最旧数据。返回实际写入的采样数。
   */
  write(samples: Float32Array, offset = 0, count = samples.length - offset): number {
    if (!Number.isInteger(offset) || offset < 0 || offset > samples.length) {
      throw new RangeError('offset 超出范围');
    }
    if (!Number.isFinite(count) || count <= 0) {
      return 0;
    }
    const requested = Math.floor(count);
    const available = Math.min(requested, samples.length - offset);
    if (available <= 0) {
      return 0;
    }

    this.total += available;

    if (available >= this.capacitySamples) {
      const skip = available - this.capacitySamples;
      const sourceStart = offset + skip;
      this.storage.set(samples.subarray(sourceStart, sourceStart + this.capacitySamples), 0);
      this.overwritten += this.length + skip;
      this.length = this.capacitySamples;
      this.writeIndex = 0;
      return available;
    }

    const firstChunk = Math.min(available, this.capacitySamples - this.writeIndex);
    this.storage.set(samples.subarray(offset, offset + firstChunk), this.writeIndex);
    const remaining = available - firstChunk;
    if (remaining > 0) {
      this.storage.set(samples.subarray(offset + firstChunk, offset + available), 0);
    }

    const free = this.capacitySamples - this.length;
    if (available > free) {
      this.overwritten += available - free;
    }
    this.length = Math.min(this.capacitySamples, this.length + available);
    this.writeIndex = (this.writeIndex + available) % this.capacitySamples;
    return available;
  }

  /**
   * 按帧写入；帧长度必须严格等于 frameSize，否则拒绝并返回 false。
   */
  writeFrame(frame: Float32Array): boolean {
    if (frame.length !== this.frameSize) {
      return false;
    }
    this.write(frame);
    return true;
  }

  /**
   * 返回按时间顺序排列的最新窗口副本（最多 maxSamples 个采样）。
   * 返回值是副本，不会暴露内部存储；调用方用完应 `.fill(0)`。
   */
  readLatest(maxSamples: number = this.capacitySamples): Float32Array {
    if (!Number.isFinite(maxSamples) || maxSamples <= 0 || this.length === 0) {
      return new Float32Array(0);
    }
    const requested = Math.min(Math.floor(maxSamples), this.length);
    const result = new Float32Array(requested);
    const start = (this.writeIndex - this.length + this.capacitySamples) % this.capacitySamples;
    const skip = this.length - requested;
    const from = (start + skip) % this.capacitySamples;
    const firstChunk = Math.min(requested, this.capacitySamples - from);
    result.set(this.storage.subarray(from, from + firstChunk), 0);
    if (firstChunk < requested) {
      result.set(this.storage.subarray(0, requested - firstChunk), firstChunk);
    }
    return result;
  }

  /**
   * 取出当前全部数据副本并立刻清零底层存储（推理前调用）。
   */
  consumeAll(): Float32Array {
    const windowCopy = this.readLatest();
    this.clear();
    return windowCopy;
  }

  /**
   * 用 0 覆盖整块底层存储并复位索引。
   */
  clear(): void {
    this.storage.fill(0);
    this.writeIndex = 0;
    this.length = 0;
    this.total = 0;
    this.overwritten = 0;
  }

  /** 底层存储是否全为 0（诊断/测试用）。 */
  isZeroed(): boolean {
    for (let i = 0; i < this.storage.length; i += 1) {
      if (this.storage[i] !== 0) {
        return false;
      }
    }
    return true;
  }

  /**
   * 只读诊断视图（测试/调试用）：直接暴露底层存储，勿在业务代码中修改。
   */
  unsafeBackingView(): Float32Array {
    return this.storage;
  }

  stats(): RingBufferStats {
    return {
      size: this.length,
      capacitySamples: this.capacitySamples,
      capacitySeconds: this.capacitySeconds,
      totalWritten: this.total,
      droppedSamples: this.overwritten,
      full: this.full,
    };
  }
}

/** 计算一段采样的均方根能量。 */
export function computeRms(samples: Float32Array, offset = 0, count = samples.length - offset): number {
  if (samples.length === 0 || !Number.isFinite(count) || count <= 0) {
    return 0;
  }
  const start = Math.max(0, Math.floor(offset));
  const end = Math.min(samples.length, start + Math.floor(count));
  if (end <= start) {
    return 0;
  }
  let sum = 0;
  for (let i = start; i < end; i += 1) {
    const value = samples[i] ?? 0;
    sum += value * value;
  }
  return Math.sqrt(sum / (end - start));
}

/**
 * 过零率（过零次数 / 采样点数，0..1）。用于占位模拟特征，不是语音识别特征。
 */
export function computeZeroCrossingRatio(samples: Float32Array): number {
  if (samples.length < 2) {
    return 0;
  }
  let crossings = 0;
  let previous = samples[0] ?? 0;
  for (let i = 1; i < samples.length; i += 1) {
    const current = samples[i] ?? 0;
    if ((previous >= 0 && current < 0) || (previous < 0 && current >= 0)) {
      crossings += 1;
    }
    previous = current;
  }
  return crossings / (samples.length - 1);
}

/**
 * 线性插值重采样。输入输出均为单声道 Float32。
 */
export function resampleLinear(input: Float32Array, inputRate: number, outputRate: number): Float32Array {
  if (!Number.isFinite(inputRate) || inputRate <= 0 || !Number.isFinite(outputRate) || outputRate <= 0) {
    throw new RangeError('采样率必须是正数');
  }
  if (input.length === 0) {
    return new Float32Array(0);
  }
  if (inputRate === outputRate) {
    return input.slice();
  }
  const ratio = inputRate / outputRate;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const output = new Float32Array(outputLength);
  const lastIndex = input.length - 1;
  for (let i = 0; i < outputLength; i += 1) {
    const sourcePosition = i * ratio;
    const index0 = Math.floor(sourcePosition);
    const index1 = Math.min(index0 + 1, lastIndex);
    const fraction = sourcePosition - index0;
    const sample0 = input[Math.min(index0, lastIndex)] ?? 0;
    const sample1 = input[index1] ?? 0;
    output[i] = sample0 + (sample1 - sample0) * fraction;
  }
  return output;
}

/** 重采样到 RingBuffer 使用的 16kHz。 */
export function resampleTo16k(input: Float32Array, inputRate: number): Float32Array {
  return resampleLinear(input, inputRate, DEFAULT_SAMPLE_RATE);
}
