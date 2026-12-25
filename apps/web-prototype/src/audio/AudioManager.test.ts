import { describe, expect, it, vi } from 'vitest';
import {
  AUDIO_CHANNELS,
  AudioManager,
  createWebAudioPlaceholderSynth,
  inferAudioChannel,
  placeholderToneHz,
  type AudioContextLike,
  type HowlLike,
  type PlaceholderParams,
} from './AudioManager';

interface FakeHowl extends HowlLike {
  calls: { play: number; stop: number; volume: number[]; unload: number };
}

function createFakeHowl(): FakeHowl {
  const calls = { play: 0, stop: 0, volume: [] as number[], unload: 0 };
  let currentVolume = 0;
  return {
    calls,
    play: () => {
      calls.play += 1;
      return calls.play;
    },
    stop: () => {
      calls.stop += 1;
    },
    volume: (volume?: number) => {
      if (volume !== undefined) {
        currentVolume = volume;
        calls.volume.push(volume);
      }
      return currentVolume;
    },
    unload: () => {
      calls.unload += 1;
    },
  };
}

function createPlaceholderSpy() {
  const calls: Array<{ cueId: string; params: PlaceholderParams }> = [];
  const synth = (cueId: string, params: PlaceholderParams) => {
    calls.push({ cueId, params });
  };
  return { calls, synth };
}

describe('AudioManager', () => {
  it('unlocks idempotently and flushes the last pending cue after the first gesture', () => {
    const { calls, synth } = createPlaceholderSpy();
    const manager = new AudioManager({
      autoUnlock: false,
      requireUnlock: true,
      placeholderSynth: synth,
    });
    expect(manager.isUnlocked).toBe(false);

    manager.play('vo_zh_market_apple_s', { channel: 'voice' });
    manager.play('sfx_star');
    expect(calls).toHaveLength(0);
    expect(manager.getPlaceholderCount()).toBe(0);

    manager.unlock();
    manager.unlock();
    expect(manager.isUnlocked).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.cueId).toBe('sfx_star');
    expect(calls[0]?.params.channel).toBe('sfx');

    manager.play('sfx_star');
    expect(calls).toHaveLength(2);
  });

  it('routes cues by explicit option, registered source, then cue prefix inference', () => {
    const { calls, synth } = createPlaceholderSpy();
    const manager = new AudioManager({ autoUnlock: false, placeholderSynth: synth });
    manager.unlock();

    manager.play('vo_en_market_apple_s');
    manager.play('bgm_island_day');
    manager.play('whatever', { channel: 'voice' });
    manager.play('custom_cue', { channel: 'bgm' });

    expect(calls.map((call) => call.params.channel)).toEqual(['voice', 'bgm', 'voice', 'bgm']);
    expect(inferAudioChannel('vo_m_market_buy_apple')).toBe('voice');
    expect(inferAudioChannel('bgm_sunset')).toBe('bgm');
    expect(inferAudioChannel('sfx_coin_drop')).toBe('sfx');
  });

  it('applies master, channel and per-cue volume to placeholder and channel volume changes', () => {
    const { calls, synth } = createPlaceholderSpy();
    const manager = new AudioManager({
      autoUnlock: false,
      placeholderSynth: synth,
      masterVolume: 0.5,
      channelVolumes: { sfx: 0.8, voice: 0.5, bgm: 0.25 },
    });
    manager.unlock();

    manager.play('sfx_coin_drop');
    expect(calls[0]?.params.volume).toBeCloseTo(0.5 * 0.8, 6);

    manager.play('vo_zh_market_apple_s', { volume: 0.5 });
    expect(calls[1]?.params.volume).toBeCloseTo(0.5 * 0.5 * 0.5, 6);

    manager.setChannelVolume('sfx', 0.2);
    manager.play('sfx_coin_drop');
    expect(calls[2]?.params.volume).toBeCloseTo(0.5 * 0.2, 6);

    // 非法音量被钳制在 0..1
    manager.setChannelVolume('sfx', 99);
    expect(manager.getChannelVolume('sfx')).toBe(1);
    manager.setChannelVolume('sfx', -3);
    expect(manager.getChannelVolume('sfx')).toBe(0);
    manager.play('sfx_coin_drop');
    expect(calls).toHaveLength(3);
    expect(AUDIO_CHANNELS).toEqual(['bgm', 'sfx', 'voice']);
  });

  it('mutes all playback without losing channel settings, then resumes', () => {
    const { calls, synth } = createPlaceholderSpy();
    const manager = new AudioManager({ autoUnlock: false, placeholderSynth: synth, channelVolumes: { voice: 0.6 } });
    manager.unlock();
    manager.setMuted(true);
    expect(manager.muted).toBe(true);
    manager.play('vo_en_market_apple_s');
    expect(calls).toHaveLength(0);
    expect(manager.toggleMute()).toBe(false);
    manager.play('vo_en_market_apple_s');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.params.volume).toBeCloseTo(0.6, 6);
  });

  it('uses Howler sources when registered, updates live volume, and stops by cue / channel', () => {
    const { calls: placeholderCalls, synth } = createPlaceholderSpy();
    const howls = new Map<string, FakeHowl>();
    const factory = vi.fn((cueId: string) => {
      const howl = createFakeHowl();
      howls.set(cueId, howl);
      return howl;
    });
    const manager = new AudioManager({
      autoUnlock: false,
      placeholderSynth: synth,
      howlFactory: factory,
      channelVolumes: { bgm: 0.5, sfx: 0.8, voice: 0.9 },
      sources: {
        bgm_day: { src: ['/assets/audio/bgm_day.ogg'], channel: 'bgm', loop: true },
        sfx_star: ['/assets/audio/star.ogg'],
      },
    });
    manager.unlock();

    manager.play('bgm_day');
    manager.play('sfx_star', { volume: 0.5 });
    manager.play('vo_missing');
    expect(manager.getHowlCount()).toBe(2);
    expect(placeholderCalls).toHaveLength(1);
    expect(placeholderCalls[0]?.cueId).toBe('vo_missing');

    const bgm = howls.get('bgm_day');
    const sfx = howls.get('sfx_star');
    expect(bgm?.calls.play).toBe(1);
    expect(bgm?.calls.volume.at(-1)).toBeCloseTo(0.5, 6);
    expect(sfx?.calls.volume.at(-1)).toBeCloseTo(0.8 * 0.5, 6);
    expect(factory).toHaveBeenCalledTimes(2);

    manager.setChannelVolume('bgm', 0.2);
    expect(bgm?.calls.volume.at(-1)).toBeCloseTo(0.2, 6);
    manager.setChannelVolume('sfx', 0.4);
    expect(sfx?.calls.volume.at(-1)).toBeCloseTo(0.2, 6);

    // 同一 cue 再次播放复用同一 Howl 实例
    manager.play('sfx_star', { volume: 0.5 });
    expect(factory).toHaveBeenCalledTimes(2);
    expect(sfx?.calls.play).toBe(2);

    manager.stopChannel('voice');
    expect(placeholderCalls).toHaveLength(1);
    manager.stop('bgm_day');
    expect(bgm?.calls.stop).toBe(1);
    manager.stopChannel('sfx');
    expect(sfx?.calls.stop).toBe(1);

    manager.dispose();
    expect(bgm?.calls.unload).toBe(1);
    manager.play('sfx_star');
    expect(sfx?.calls.play).toBe(2);
  });

  it('falls back to placeholder when the Howl factory throws', () => {
    const { calls, synth } = createPlaceholderSpy();
    const manager = new AudioManager({
      autoUnlock: false,
      placeholderSynth: synth,
      howlFactory: () => {
        throw new Error('no audio context');
      },
      sources: { vo_en_home_puppy_s: '/assets/audio/puppy.ogg' },
    });
    manager.unlock();
    expect(() => manager.play('vo_en_home_puppy_s')).not.toThrow();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.params.channel).toBe('voice');
  });

  it('is safe in Node without window / AudioContext and does not throw', () => {
    expect(typeof window).toBe('undefined');
    const manager = new AudioManager();
    expect(() => {
      manager.unlock();
      manager.play('vo_zh_market_apple_s');
      manager.play('bgm_island_day');
      manager.play('sfx_coin_drop');
      manager.setChannelVolume('voice', 0.4);
      manager.stop('sfx_coin_drop');
      manager.stopChannel('voice');
      manager.stopAll();
      manager.dispose();
      manager.play('sfx_after_dispose');
    }).not.toThrow();
    // 占位音符稳定且落在五声音阶内
    const hz = placeholderToneHz('sfx_coin_drop', 'sfx');
    expect(hz).toBeGreaterThan(400);
    expect(hz).toBeLessThan(1200);
    expect(placeholderToneHz('bgm_day', 'bgm')).toBeCloseTo(placeholderToneHz('bgm_day', 'bgm'), 6);
  });

  it('synthesizes a soft two-note chime through an injected WebAudio context', () => {
    const starts: number[] = [];
    const stops: number[] = [];
    const frequencies: number[] = [];
    const gains: number[] = [];
    const fakeContext: AudioContextLike = {
      currentTime: 1,
      destination: {},
      state: 'running',
      resume: vi.fn(),
      createOscillator: () => ({
        type: 'sine',
        frequency: {
          value: 0,
          setValueAtTime: (value: number) => {
            frequencies.push(value);
          },
          linearRampToValueAtTime: () => undefined,
          exponentialRampToValueAtTime: () => undefined,
        },
        connect: () => undefined,
        start: (when?: number) => {
          starts.push(when ?? 0);
        },
        stop: (when?: number) => {
          stops.push(when ?? 0);
        },
        onended: null,
      }),
      createGain: () => ({
        gain: {
          value: 0,
          setValueAtTime: () => undefined,
          linearRampToValueAtTime: (value: number) => {
            gains.push(value);
          },
          exponentialRampToValueAtTime: () => undefined,
        },
        connect: () => undefined,
      }),
    };
    const synth = createWebAudioPlaceholderSynth(() => fakeContext);
    synth('vo_zh_market_apple_s', { channel: 'voice', volume: 0.6 });

    expect(starts).toHaveLength(2);
    expect(stops).toHaveLength(2);
    expect(frequencies[1]).toBeCloseTo(frequencies[0]! * 1.5, 5);
    expect(gains.every((gain) => gain > 0 && gain < 0.2)).toBe(true);
    expect(starts[1]).toBeGreaterThan(starts[0]!);

    // 没有 AudioContext 时安全 no-op
    const noopSynth = createWebAudioPlaceholderSynth(() => null);
    expect(() => noopSynth('sfx_star', { channel: 'sfx', volume: 1 })).not.toThrow();
  });

  it('does not trigger the placeholder when volume resolves to zero', () => {
    const { calls, synth } = createPlaceholderSpy();
    const manager = new AudioManager({
      autoUnlock: false,
      placeholderSynth: synth,
      channelVolumes: { sfx: 0 },
    });
    manager.unlock();
    manager.play('sfx_coin_drop');
    expect(calls).toHaveLength(0);
    manager.play('sfx_coin_drop', { volume: 0 });
    expect(calls).toHaveLength(0);
  });
});
