import { describe, expect, it } from 'vitest';
import {
  AudioRingBuffer,
  computeRms,
  computeZeroCrossingRatio,
  DEFAULT_FRAME_SIZE,
  DEFAULT_SAMPLE_RATE,
  MAX_RING_BUFFER_SECONDS,
  resampleLinear,
  resampleTo16k,
} from './ringBuffer';

function ramp(start: number, length: number): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    out[i] = start + i;
  }
  return out;
}

function fillSine(length: number, frequency: number, sampleRate: number, amplitude = 0.2): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    out[i] = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * amplitude;
  }
  return out;
}

describe('AudioRingBuffer 容量与配置', () => {
  it('默认 16kHz / 5 秒 / 80,000 采样 / 320,000 字节，初始全零', () => {
    const buffer = new AudioRingBuffer();
    expect(buffer.sampleRate).toBe(DEFAULT_SAMPLE_RATE);
    expect(buffer.capacitySeconds).toBe(MAX_RING_BUFFER_SECONDS);
    expect(buffer.capacitySamples).toBe(80000);
    expect(buffer.unsafeBackingView().byteLength).toBe(320000);
    expect(buffer.frameSize).toBe(DEFAULT_FRAME_SIZE);
    expect(buffer.size).toBe(0);
    expect(buffer.full).toBe(false);
    expect(buffer.isZeroed()).toBe(true);
    expect(buffer.readLatest().length).toBe(0);
  });

  it('超过 5 秒的容量会被钳制为 5 秒', () => {
    const buffer = new AudioRingBuffer({ sampleRate: 16000, capacitySeconds: 12 });
    expect(buffer.capacitySeconds).toBe(5);
    expect(buffer.capacitySamples).toBe(80000);
  });

  it('拒绝非法参数', () => {
    expect(() => new AudioRingBuffer({ sampleRate: 0 })).toThrow(RangeError);
    expect(() => new AudioRingBuffer({ capacitySeconds: -1 })).toThrow(RangeError);
    expect(() => new AudioRingBuffer({ frameSize: 0 })).toThrow(RangeError);
    expect(() => new AudioRingBuffer({ frameSize: 1.5 })).toThrow(RangeError);
  });
});

describe('AudioRingBuffer 写入、覆盖与最新窗口', () => {
  it('writeFrame 严格校验帧长度', () => {
    const buffer = new AudioRingBuffer({ frameSize: 4 });
    expect(buffer.writeFrame(new Float32Array(3))).toBe(false);
    expect(buffer.size).toBe(0);
    expect(buffer.writeFrame(new Float32Array([1, 2, 3, 4]))).toBe(true);
    expect(buffer.writeFrame(new Float32Array([5, 6, 7, 8]))).toBe(true);
    expect(Array.from(buffer.readLatest())).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('readLatest 返回按时间顺序的最新窗口副本', () => {
    const buffer = new AudioRingBuffer({ sampleRate: 100, capacitySeconds: 1, frameSize: 10 });
    buffer.write(ramp(0, 60));
    expect(buffer.size).toBe(60);
    expect(Array.from(buffer.readLatest(5))).toEqual([55, 56, 57, 58, 59]);
    expect(buffer.readLatest(500).length).toBe(60);
    const snapshot = buffer.readLatest(10);
    snapshot[0] = 999;
    expect(buffer.readLatest(10)[0]).toBe(50);
  });

  it('写满后覆盖最旧采样，始终保持最新窗口', () => {
    const buffer = new AudioRingBuffer({ sampleRate: 100, capacitySeconds: 0.5, frameSize: 10 });
    expect(buffer.capacitySamples).toBe(50);
    buffer.write(ramp(0, 60));
    expect(buffer.size).toBe(50);
    expect(buffer.full).toBe(true);
    expect(buffer.droppedSamples).toBe(10);
    expect(buffer.totalWritten).toBe(60);
    const latest = buffer.readLatest();
    expect(latest.length).toBe(50);
    expect(latest[0]).toBe(10);
    expect(latest[49]).toBe(59);
    expect(Array.from(buffer.readLatest(3))).toEqual([57, 58, 59]);

    buffer.write(ramp(60, 5));
    expect(buffer.size).toBe(50);
    expect(buffer.droppedSamples).toBe(15);
    const after = buffer.readLatest(4);
    expect(Array.from(after)).toEqual([61, 62, 63, 64]);
  });

  it('单次写入超过容量时只保留最后 capacity 个采样', () => {
    const buffer = new AudioRingBuffer({ sampleRate: 100, capacitySeconds: 0.5 });
    buffer.write(ramp(0, 120));
    expect(buffer.size).toBe(50);
    expect(buffer.droppedSamples).toBe(70);
    const latest = buffer.readLatest();
    expect(latest[0]).toBe(70);
    expect(latest[49]).toBe(119);
  });

  it('跨环形边界写入后 readLatest 仍按正确时间顺序拼接', () => {
    const buffer = new AudioRingBuffer({ sampleRate: 10, capacitySeconds: 1 });
    buffer.write(ramp(0, 7));
    buffer.write(ramp(7, 6));
    expect(Array.from(buffer.readLatest())).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('consumeAll 返回窗口副本并立即清零底层存储', () => {
    const buffer = new AudioRingBuffer({ sampleRate: 100, capacitySeconds: 0.5 });
    buffer.write(ramp(1, 40));
    const consumed = buffer.consumeAll();
    expect(consumed.length).toBe(40);
    expect(consumed[0]).toBe(1);
    expect(consumed[39]).toBe(40);
    expect(buffer.size).toBe(0);
    expect(buffer.isZeroed()).toBe(true);
    expect(buffer.readLatest().length).toBe(0);
    consumed.fill(0);
    expect(consumed.every((sample) => sample === 0)).toBe(true);
  });
});

describe('AudioRingBuffer clear 清零', () => {
  it('clear 用 0 覆盖整块底层存储并复位统计', () => {
    const buffer = new AudioRingBuffer({ sampleRate: 100, capacitySeconds: 0.5 });
    buffer.write(ramp(1, 100));
    expect(buffer.isZeroed()).toBe(false);
    buffer.clear();
    expect(buffer.isZeroed()).toBe(true);
    expect(buffer.size).toBe(0);
    expect(buffer.totalWritten).toBe(0);
    expect(buffer.droppedSamples).toBe(0);
    expect(buffer.full).toBe(false);
    const backing = buffer.unsafeBackingView();
    for (let i = 0; i < backing.length; i += 1) {
      expect(backing[i]).toBe(0);
    }
    expect(Array.from(buffer.readLatest())).toEqual([]);
    buffer.write(new Float32Array([5, 6]));
    expect(Array.from(buffer.readLatest())).toEqual([5, 6]);
  });
});

describe('重采样与特征函数', () => {
  it('resampleLinear 48kHz → 16kHz 输出长度约为 1/3 并保留正弦形态', () => {
    const input = fillSine(4800, 440, 48000, 0.5);
    const output = resampleLinear(input, 48000, 16000);
    expect(output.length).toBe(1600);
    const rms = computeRms(output);
    expect(rms).toBeGreaterThan(0.3);
    expect(rms).toBeLessThan(0.4);
    expect(computeZeroCrossingRatio(output)).toBeGreaterThan(0.03);
    expect(computeZeroCrossingRatio(output)).toBeLessThan(0.08);
  });

  it('resampleTo16k 在同采样率时返回副本，空输入返回空数组', () => {
    const input = new Float32Array([1, 2, 3]);
    const output = resampleTo16k(input, 16000);
    expect(Array.from(output)).toEqual([1, 2, 3]);
    expect(output).not.toBe(input);
    expect(resampleLinear(new Float32Array(0), 48000, 16000).length).toBe(0);
    expect(resampleLinear(input, 16000, 16000).length).toBe(3);
  });

  it('rejects 非法采样率', () => {
    expect(() => resampleLinear(new Float32Array(3), 0, 16000)).toThrow(RangeError);
    expect(() => resampleLinear(new Float32Array(3), 16000, -1)).toThrow(RangeError);
  });

  it('computeRms 与 computeZeroCrossingRatio 基本性质', () => {
    expect(computeRms(new Float32Array(0))).toBe(0);
    expect(computeRms(new Float32Array([0.5, 0.5, 0.5, 0.5]))).toBeCloseTo(0.5, 5);
    expect(computeRms(new Float32Array([0, 0]))).toBe(0);
    expect(computeZeroCrossingRatio(new Float32Array([1, -1, 1, -1]))).toBe(1);
    expect(computeZeroCrossingRatio(new Float32Array([1, 1, 1, 1]))).toBe(0);
    expect(computeZeroCrossingRatio(new Float32Array([0]))).toBe(0);
  });
});
