import { describe, expect, it } from 'vitest';
import { isMainToWorkerMessage, isWorkerToMainMessage } from './protocol';

describe('语音 Worker 消息协议类型守卫', () => {
  it('接受已知的主线程 → Worker 消息', () => {
    expect(isMainToWorkerMessage({ type: 'ping' })).toBe(true);
    expect(isMainToWorkerMessage({ type: 'init', preferReal: true })).toBe(true);
    expect(isMainToWorkerMessage({ type: 'capture-stop' })).toBe(true);
    expect(isMainToWorkerMessage({ type: 'dispose' })).toBe(true);
    expect(isMainToWorkerMessage({ type: 'audio-frame', samples: new Float32Array(2), sampleRate: 16000 })).toBe(true);
  });

  it('拒绝未知或畸形消息', () => {
    expect(isMainToWorkerMessage(null)).toBe(false);
    expect(isMainToWorkerMessage('ping')).toBe(false);
    expect(isMainToWorkerMessage({ type: 'nope' })).toBe(false);
    expect(isMainToWorkerMessage({})).toBe(false);
    expect(isMainToWorkerMessage({ type: 42 })).toBe(false);
  });

  it('接受已知的 Worker → 主线程消息并拒绝未知类型', () => {
    expect(isWorkerToMainMessage({ type: 'pong' })).toBe(true);
    expect(isWorkerToMainMessage({ type: 'ready' })).toBe(true);
    expect(isWorkerToMainMessage({ type: 'capture-started', mode: 'worker-track' })).toBe(true);
    expect(isWorkerToMainMessage({ type: 'result' })).toBe(true);
    expect(isWorkerToMainMessage({ type: 'debug-state' })).toBe(true);
    expect(isWorkerToMainMessage({ type: 'error', code: 'NOT_READY', message: 'x' })).toBe(true);
    expect(isWorkerToMainMessage({ type: 'dispose' })).toBe(false);
    expect(isWorkerToMainMessage(undefined)).toBe(false);
  });

  it('两个方向的消息类型集合不重叠（除 debug-state 外）', () => {
    expect(isMainToWorkerMessage({ type: 'debug-state' })).toBe(true);
    expect(isWorkerToMainMessage({ type: 'debug-state' })).toBe(true);
    expect(isMainToWorkerMessage({ type: 'ready' })).toBe(false);
    expect(isWorkerToMainMessage({ type: 'audio-frame' })).toBe(false);
  });
});
