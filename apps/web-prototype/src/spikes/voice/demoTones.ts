/**
 * “听示范”占位提示音：仅用 WebAudio 振荡器合成，不是在线 TTS，不写文件、不用网络。
 */
import type { KeywordId } from './keywords';

interface ToneStep {
  readonly frequency: number;
  readonly duration: number;
  readonly delay: number;
  readonly type: OscillatorType;
}

const CUE_PATTERNS: Record<KeywordId, readonly ToneStep[]> = {
  ready: [
    { frequency: 523.25, duration: 0.12, delay: 0, type: 'sine' },
    { frequency: 659.25, duration: 0.16, delay: 0.16, type: 'sine' },
  ],
  go: [{ frequency: 783.99, duration: 0.2, delay: 0, type: 'triangle' }],
  apple: [
    { frequency: 523.25, duration: 0.1, delay: 0, type: 'sine' },
    { frequency: 659.25, duration: 0.1, delay: 0.12, type: 'sine' },
    { frequency: 783.99, duration: 0.18, delay: 0.24, type: 'sine' },
  ],
  takeoff: [
    { frequency: 392, duration: 0.1, delay: 0, type: 'triangle' },
    { frequency: 523.25, duration: 0.1, delay: 0.12, type: 'triangle' },
    { frequency: 783.99, duration: 0.24, delay: 0.24, type: 'triangle' },
  ],
  thanks: [
    { frequency: 783.99, duration: 0.12, delay: 0, type: 'sine' },
    { frequency: 659.25, duration: 0.12, delay: 0.14, type: 'sine' },
    { frequency: 523.25, duration: 0.22, delay: 0.28, type: 'sine' },
  ],
};

type AudioContextCtor = new () => AudioContext;

function resolveAudioContextCtor(): AudioContextCtor | null {
  const scope = globalThis as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

export interface DemoCuePlayer {
  /** 播放占位提示音；WebAudio 不可用时返回 false。 */
  play(keywordId: KeywordId): boolean;
  stop(): void;
  dispose(): void;
}

export function createDemoCuePlayer(): DemoCuePlayer {
  let context: AudioContext | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const stop = (): void => {
    if (closeTimer !== null) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    const current = context;
    context = null;
    if (current) {
      try {
        void current.close().catch(() => undefined);
      } catch {
        // 忽略关闭异常
      }
    }
  };

  return {
    play(keywordId: KeywordId): boolean {
      if (disposed) {
        return false;
      }
      stop();
      const ContextCtor = resolveAudioContextCtor();
      if (!ContextCtor) {
        return false;
      }
      try {
        const ctx = new ContextCtor();
        context = ctx;
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => undefined);
        }
        const base = ctx.currentTime + 0.03;
        let endAt = base;
        for (const step of CUE_PATTERNS[keywordId]) {
          const oscillator = ctx.createOscillator();
          const gain = ctx.createGain();
          const start = base + step.delay;
          const end = start + step.duration;
          oscillator.type = step.type;
          oscillator.frequency.setValueAtTime(step.frequency, start);
          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, end);
          oscillator.connect(gain);
          gain.connect(ctx.destination);
          oscillator.start(start);
          oscillator.stop(end + 0.02);
          endAt = Math.max(endAt, end);
        }
        const delayMs = Math.max(200, (endAt - ctx.currentTime + 0.15) * 1000);
        closeTimer = setTimeout(() => {
          if (context === ctx) {
            stop();
          }
        }, delayMs);
        return true;
      } catch {
        stop();
        return false;
      }
    },
    stop,
    dispose(): void {
      disposed = true;
      stop();
    },
  };
}
