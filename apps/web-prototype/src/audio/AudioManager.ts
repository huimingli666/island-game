/**
 * AudioManager（T13）：实现 @island/core/ports 的 IAudioCue。
 *
 * 职责：
 * - 封装 Howler.js（Howl / Howler），BGM / SFX / 配音独立通道音量；
 * - 首次用户手势 unlock() 后才真正开始播放（浏览器自动播放策略），并自动挂载一次性手势监听；
 * - 缺少正式预录音频文件时，使用柔和的 WebAudio 合成占位提示音，不抛错、不落盘、不联网；
 * - 在 Node / 无 AudioContext 的测试环境中安全构造与调用（全部 no-op，不抛错）。
 *
 * 禁止：在线 TTS、外部音频请求、把音频数据写入存储。
 */

import { Howl, Howler } from 'howler';
import type { AudioChannel, AudioPlayOptions, IAudioCue } from '@island/core/ports';

export const AUDIO_CHANNELS: readonly AudioChannel[] = ['bgm', 'sfx', 'voice'];

export interface AudioCueSource {
  /** 一个或多个音频 URL / data URI；正式音频到位后通过 registerCue 注入。 */
  src: string[];
  channel?: AudioChannel;
  loop?: boolean;
  /** 单条 cue 的基准增益 0..1（默认 1）。 */
  volume?: number;
}

export type AudioSourceMap = Readonly<Record<string, AudioCueSource | string | readonly string[]>>;

/** Howl 的最小结构接口：便于测试注入假实现。 */
export interface HowlLike {
  play(): number;
  stop(id?: number): void;
  volume(volume?: number, id?: number): number;
  unload(): void;
}

export interface PlaceholderParams {
  channel: AudioChannel;
  /** 已乘上主音量 / 通道音量 / 单条增益后的有效音量 0..1。 */
  volume: number;
}

/** 占位提示音合成器：返回 void，任何异常都必须被吞掉（不打断游戏）。 */
export type PlaceholderSynth = (cueId: string, params: PlaceholderParams) => void;

export interface AudioManagerOptions {
  channelVolumes?: Partial<Record<AudioChannel, number>>;
  masterVolume?: number;
  muted?: boolean;
  sources?: AudioSourceMap;
  /** 注入 Howl 工厂（测试用）；传 null 表示禁用正式音频。 */
  howlFactory?: ((cueId: string, source: AudioCueSource) => HowlLike) | null;
  /** 注入占位音合成器；传 null 表示禁用占位音。默认使用 WebAudio 合成。 */
  placeholderSynth?: PlaceholderSynth | null;
  /** 未解锁前是否延后播放（默认 true；浏览器要求首次手势解锁）。 */
  requireUnlock?: boolean;
  /** 是否自动挂载首次手势解锁监听（默认 true，仅浏览器环境生效）。 */
  autoUnlock?: boolean;
  /** 自定义解锁手势监听的 EventTarget（默认 window）。 */
  unlockTarget?: EventTarget | null;
}

const DEFAULT_CHANNEL_VOLUMES: Record<AudioChannel, number> = {
  bgm: 0.55,
  sfx: 0.8,
  voice: 0.95,
};
const DEFAULT_MASTER_VOLUME = 1;
const PENTATONIC_HZ: readonly number[] = [523.25, 587.33, 659.25, 783.99, 880.0]; // C5 D5 E5 G5 A5

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** 依据 cueId 前缀推断通道：bgm_* → bgm；vo_* / voice_* → voice；其余 sfx。 */
export function inferAudioChannel(cueId: string): AudioChannel {
  const normalized = cueId.trim().toLowerCase();
  if (normalized.startsWith('bgm')) return 'bgm';
  if (normalized.startsWith('vo_') || normalized.startsWith('voice')) return 'voice';
  return 'sfx';
}

function normalizeSource(cueId: string, input: AudioCueSource | string | readonly string[]): AudioCueSource {
  if (typeof input === 'string') {
    return { src: [input], channel: inferAudioChannel(cueId) };
  }
  if (Array.isArray(input)) {
    return { src: [...(input as readonly string[])], channel: inferAudioChannel(cueId) };
  }
  const source = input as AudioCueSource;
  return {
    src: [...source.src],
    channel: source.channel ?? inferAudioChannel(cueId),
    ...(source.loop !== undefined ? { loop: source.loop } : {}),
    ...(source.volume !== undefined ? { volume: clamp01(source.volume) } : {}),
  };
}

/** 根据 cueId 稳定映射到五声音阶中的一个音高（同一 cue 永远同一个音，便于孩子建立听觉联想）。 */
export function placeholderToneHz(cueId: string, channel: AudioChannel = inferAudioChannel(cueId)): number {
  let hash = 2166136261;
  for (let index = 0; index < cueId.length; index += 1) {
    hash ^= cueId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const slot = (hash >>> 0) % PENTATONIC_HZ.length;
  const base = PENTATONIC_HZ[slot] ?? PENTATONIC_HZ[0]!;
  if (channel === 'bgm') return base / 2;
  if (channel === 'voice') return base;
  return base * 1.0;
}

// ---------------- 最小 WebAudio 结构接口（便于无 DOM 测试与安全降级） ----------------

export interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): void;
  linearRampToValueAtTime(value: number, endTime: number): void;
  exponentialRampToValueAtTime(value: number, endTime: number): void;
}

export interface AudioScheduledSourceLike {
  connect(destination: unknown): void;
  start(when?: number): void;
  stop(when?: number): void;
  onended: (() => void) | null;
}

export interface OscillatorLike extends AudioScheduledSourceLike {
  type: OscillatorType;
  frequency: AudioParamLike;
}

export interface GainLike {
  gain: AudioParamLike;
  connect(destination: unknown): void;
}

export interface AudioContextLike {
  readonly currentTime: number;
  readonly destination: unknown;
  readonly state?: string;
  resume?(): Promise<void> | void;
  close?(): Promise<void> | void;
  createOscillator(): OscillatorLike;
  createGain(): GainLike;
}

/** 创建 WebAudio 占位合成器；无 AudioContext（Node / 旧浏览器）时退化为 no-op。 */
export function createWebAudioPlaceholderSynth(
  createContext: () => AudioContextLike | null = defaultCreateAudioContext,
): PlaceholderSynth {
  let context: AudioContextLike | null = null;
  let contextFailed = false;

  const ensureContext = (): AudioContextLike | null => {
    if (context) return context;
    if (contextFailed) return null;
    try {
      context = createContext();
    } catch {
      context = null;
    }
    if (!context) contextFailed = true;
    return context;
  };

  return (cueId, params) => {
    try {
      if (params.volume <= 0) return;
      const ctx = ensureContext();
      if (!ctx) return;
      const now = typeof ctx.currentTime === 'number' ? ctx.currentTime : 0;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        void Promise.resolve(ctx.resume()).catch(() => undefined);
      }
      const baseHz = placeholderToneHz(cueId, params.channel);
      const peak = clamp01(params.volume) * (params.channel === 'bgm' ? 0.07 : 0.16);
      const notes = params.channel === 'voice' ? [baseHz, baseHz * 1.5] : [baseHz];

      notes.forEach((hz, noteIndex) => {
        const startAt = now + noteIndex * 0.14;
        const duration = params.channel === 'bgm' ? 0.9 : params.channel === 'voice' ? 0.3 : 0.24;
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = params.channel === 'bgm' ? 'triangle' : 'sine';
        oscillator.frequency.setValueAtTime(hz, startAt);
        gain.gain.setValueAtTime(0.0001, startAt);
        gain.gain.linearRampToValueAtTime(peak, startAt + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
        oscillator.connect(gain);
        gain.connect(ctx.destination);
        oscillator.onended = null;
        oscillator.start(startAt);
        oscillator.stop(startAt + duration + 0.03);
      });
    } catch {
      // 占位音永远不能打断游戏。
    }
  };
}

function defaultCreateAudioContext(): AudioContextLike | null {
  if (typeof window === 'undefined') return null;
  const holder = window as typeof window & {
    AudioContext?: new () => AudioContextLike;
    webkitAudioContext?: new () => AudioContextLike;
  };
  const Ctor = holder.AudioContext ?? holder.webkitAudioContext;
  if (typeof Ctor !== 'function') return null;
  const ctx = new Ctor();
  return ctx as unknown as AudioContextLike;
}

interface ActiveHowl {
  cueId: string;
  channel: AudioChannel;
  source: AudioCueSource;
  howl: HowlLike;
  volume: number;
  optionVolume: number;
  loop: boolean;
}

interface PendingPlay {
  cueId: string;
  options: AudioPlayOptions | undefined;
}

/**
 * AudioManager：IAudioCue 的 Howler 实现。
 * 用法：
 *   const audio = new AudioManager();          // 浏览器中自动等待首次手势解锁
 *   audio.unlock();                            // 在任意用户手势里也可手动调用（幂等）
 *   audio.play('vo_zh_market_apple_s', { channel: 'voice' });
 *   audio.setChannelVolume('bgm', 0.4);
 */
export class AudioManager implements IAudioCue {
  private readonly channelVolumes: Record<AudioChannel, number> = { ...DEFAULT_CHANNEL_VOLUMES };
  private masterVolume: number;
  private mutedFlag: boolean;
  private readonly requireUnlock: boolean;
  private readonly howlFactory: ((cueId: string, source: AudioCueSource) => HowlLike) | null;
  private readonly placeholderSynth: PlaceholderSynth | null;
  private readonly sources = new Map<string, AudioCueSource>();
  private readonly howls = new Map<string, ActiveHowl>();
  private readonly unlockTarget: EventTarget | null;
  private readonly autoUnlock: boolean;
  private unlockedFlag = false;
  private disposed = false;
  private pending: PendingPlay | null = null;
  /** 便于调试 / 测试观察的计数器。 */
  private placeholderPlays = 0;
  private howlPlays = 0;

  constructor(options: AudioManagerOptions = {}) {
    this.masterVolume = clamp01(options.masterVolume ?? DEFAULT_MASTER_VOLUME);
    this.mutedFlag = options.muted ?? false;
    const volumes = options.channelVolumes ?? {};
    for (const channel of AUDIO_CHANNELS) {
      const value = volumes[channel];
      this.channelVolumes[channel] = value === undefined ? DEFAULT_CHANNEL_VOLUMES[channel] : clamp01(value);
    }
    this.requireUnlock = options.requireUnlock ?? true;
    this.autoUnlock = options.autoUnlock ?? true;
    this.howlFactory =
      options.howlFactory !== undefined ? options.howlFactory : defaultHowlFactory;
    this.placeholderSynth =
      options.placeholderSynth !== undefined
        ? options.placeholderSynth
        : createWebAudioPlaceholderSynth();
    if (options.sources) this.registerSources(options.sources);

    if (options.unlockTarget !== undefined) {
      this.unlockTarget = options.unlockTarget;
    } else {
      this.unlockTarget = typeof window !== 'undefined' ? window : null;
    }
    if (this.autoUnlock && this.unlockTarget) {
      this.attachUnlockListeners();
    }
  }

  // ---------------- IAudioCue ----------------

  /** 播放 cue。未解锁时只在浏览器内挂起最后一次请求，解锁后补播；静音时直接忽略。 */
  play(cueId: string, options?: AudioPlayOptions): void {
    if (this.disposed) return;
    if (typeof cueId !== 'string' || cueId.length === 0) return;
    if (this.mutedFlag) return;
    if (this.requireUnlock && !this.unlockedFlag) {
      this.pending = { cueId, options: options ? { ...options } : undefined };
      return;
    }
    this.playNow(cueId, options);
  }

  stop(cueId: string): void {
    if (this.pending?.cueId === cueId) this.pending = null;
    const active = this.howls.get(cueId);
    if (!active) return;
    try {
      active.howl.stop();
    } catch {
      // 忽略 Howler 内部异常
    }
  }

  stopChannel(channel: AudioChannel): void {
    if (this.pending) {
      const pendingChannel = this.pending.options?.channel ?? this.resolveChannel(this.pending.cueId).channel;
      if (pendingChannel === channel) this.pending = null;
    }
    for (const active of this.howls.values()) {
      if (active.channel !== channel) continue;
      try {
        active.howl.stop();
      } catch {
        // 忽略 Howler 内部异常
      }
    }
  }

  /** 设置通道音量 0..1；正在播放的 BGM / SFX / 配音实时跟随。 */
  setChannelVolume(channel: AudioChannel, volume: number): void {
    if (!AUDIO_CHANNELS.includes(channel)) return;
    const next = clamp01(volume);
    this.channelVolumes[channel] = next;
    for (const active of this.howls.values()) {
      if (active.channel !== channel) continue;
      active.volume = this.effectiveVolume(channel, active.source.volume ?? 1, active.optionVolume);
      try {
        active.howl.volume(active.volume);
      } catch {
        // 忽略
      }
    }
  }

  // ---------------- 扩展 API ----------------

  get isUnlocked(): boolean {
    return this.unlockedFlag;
  }

  get muted(): boolean {
    return this.mutedFlag;
  }

  get master(): number {
    return this.masterVolume;
  }

  getPlaceholderCount(): number {
    return this.placeholderPlays;
  }

  getHowlCount(): number {
    return this.howlPlays;
  }

  getChannelVolume(channel: AudioChannel): number {
    return this.channelVolumes[channel];
  }

  setMuted(muted: boolean): void {
    this.mutedFlag = Boolean(muted);
  }

  toggleMute(): boolean {
    this.mutedFlag = !this.mutedFlag;
    return this.mutedFlag;
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = clamp01(volume);
    for (const active of this.howls.values()) {
      active.volume = this.effectiveVolume(
        active.channel,
        active.source.volume ?? 1,
        active.optionVolume,
      );
      try {
        active.howl.volume(active.volume);
      } catch {
        // 忽略
      }
    }
  }

  /** 注册正式音频源（正式配音 / 音效到位后调用；不改变已有调用方）。 */
  registerCue(cueId: string, source: AudioCueSource | string | readonly string[]): void {
    if (!cueId) return;
    this.sources.set(cueId, normalizeSource(cueId, source));
  }

  registerSources(sources: AudioSourceMap): void {
    for (const [cueId, source] of Object.entries(sources)) {
      this.registerCue(cueId, source);
    }
  }

  hasCue(cueId: string): boolean {
    return this.sources.has(cueId);
  }

  /**
   * 首次用户手势解锁音频上下文（幂等）。同时恢复 Howler 的 AudioContext 并补播挂起的 cue。
   */
  unlock(): void {
    if (this.disposed) return;
    if (this.unlockedFlag) return;
    this.unlockedFlag = true;
    this.detachUnlockListeners();
    try {
      const ctx = (Howler as unknown as { ctx?: AudioContextLike }).ctx;
      if (ctx && typeof ctx.resume === 'function' && ctx.state === 'suspended') {
        void Promise.resolve(ctx.resume()).catch(() => undefined);
      }
    } catch {
      // 忽略 Howler 上下文恢复异常
    }
    const pending = this.pending;
    this.pending = null;
    if (pending && !this.mutedFlag) {
      this.playNow(pending.cueId, pending.options);
    }
  }

  /** 停止所有通道并卸载全部 Howl（用于销毁 / 重新开始一局）。 */
  stopAll(): void {
    this.pending = null;
    for (const active of this.howls.values()) {
      try {
        active.howl.stop();
      } catch {
        // 忽略
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.stopAll();
    this.detachUnlockListeners();
    for (const active of this.howls.values()) {
      try {
        active.howl.unload();
      } catch {
        // 忽略
      }
    }
    this.howls.clear();
    this.sources.clear();
    this.pending = null;
    this.disposed = true;
  }

  // ---------------- 内部实现 ----------------

  private resolveChannel(cueId: string): { channel: AudioChannel; source: AudioCueSource | undefined } {
    const source = this.sources.get(cueId);
    return { channel: source?.channel ?? inferAudioChannel(cueId), source };
  }

  private effectiveVolume(channel: AudioChannel, cueGain: number, optionVolume: number): number {
    return clamp01(this.masterVolume * this.channelVolumes[channel] * cueGain * optionVolume);
  }

  private playNow(cueId: string, options: AudioPlayOptions | undefined): void {
    const { channel: resolvedChannel, source } = this.resolveChannel(cueId);
    const channel = options?.channel ?? resolvedChannel;
    const optionVolume = options?.volume === undefined ? 1 : clamp01(options.volume);
    const cueGain = source?.volume ?? 1;
    const volume = this.effectiveVolume(channel, cueGain, optionVolume);
    if (volume <= 0) return;

    const loop = options?.loop ?? source?.loop ?? channel === 'bgm';

    if (source && this.howlFactory) {
      try {
        let active = this.howls.get(cueId);
        if (active && active.loop !== loop) {
          try {
            active.howl.stop();
            active.howl.unload();
          } catch {
            // 忽略
          }
          this.howls.delete(cueId);
          active = undefined;
        }
        if (!active) {
          const howl = this.howlFactory(cueId, { ...source, channel, loop });
          active = { cueId, channel, source, howl, volume, optionVolume, loop };
          this.howls.set(cueId, active);
        } else {
          active.channel = channel;
          active.source = { ...source, channel, loop };
          active.volume = volume;
          active.optionVolume = optionVolume;
        }
        active.howl.volume(volume);
        active.howl.play();
        this.howlPlays += 1;
        return;
      } catch {
        // Howler 播放失败（如无 AudioContext）时降级到占位提示音，不抛错。
      }
    }

    if (this.placeholderSynth) {
      try {
        this.placeholderSynth(cueId, { channel, volume });
        this.placeholderPlays += 1;
      } catch {
        // 占位音失败时静默忽略
      }
    }
  }

  private readonly handleFirstGesture = (): void => {
    this.unlock();
  };

  private attachUnlockListeners(): void {
    const target = this.unlockTarget;
    if (!target) return;
    for (const eventName of ['pointerdown', 'touchstart', 'keydown', 'mousedown'] as const) {
      target.addEventListener(eventName, this.handleFirstGesture, { once: true, passive: true });
    }
  }

  private detachUnlockListeners(): void {
    const target = this.unlockTarget;
    if (!target) return;
    for (const eventName of ['pointerdown', 'touchstart', 'keydown', 'mousedown'] as const) {
      target.removeEventListener(eventName, this.handleFirstGesture);
    }
  }
}

/** 默认 Howl 工厂：整条 cue 只创建一个 Howl（循环 BGM 复用同一实例）。 */
function defaultHowlFactory(cueId: string, source: AudioCueSource): HowlLike {
  const howl = new Howl({
    src: source.src,
    loop: source.loop ?? source.channel === 'bgm',
    volume: clamp01(source.volume ?? 1),
    html5: false,
    preload: true,
    onloaderror: () => undefined,
    onplayerror: () => undefined,
  });
  return {
    play: () => howl.play(),
    stop: (id?: number) => {
      if (id === undefined) howl.stop();
      else howl.stop(id);
    },
    volume: (volume?: number, id?: number) => {
      if (volume === undefined) return howl.volume() as unknown as number;
      if (id === undefined) return howl.volume(volume) as unknown as number;
      return howl.volume(volume, id) as unknown as number;
    },
    unload: () => {
      try {
        howl.unload();
      } catch {
        // 忽略
      }
    },
  };
}

/** 便捷工厂：创建带默认浏览器占位音与自动解锁的 AudioManager。 */
export function createAudioManager(options: AudioManagerOptions = {}): AudioManager {
  return new AudioManager(options);
}

export { Howler };
