/** 音频通道：BGM / 音效 / 预录配音独立音量。 */
export type AudioChannel = 'bgm' | 'sfx' | 'voice';

/** 播放音频 cue 时的可选参数。 */
export interface AudioPlayOptions {
  channel?: AudioChannel;
  /** 0..1，缺省时使用通道音量。 */
  volume?: number;
  loop?: boolean;
}

/**
 * 音频端口：全部使用预录配音 / 提示音（禁止在线 TTS）。
 * 缺少正式音频文件时，实现必须平滑播放占位提示音且不抛错。
 */
export interface IAudioCue {
  play(cueId: string, options?: AudioPlayOptions): void;
  stop(cueId: string): void;
  stopChannel(channel: AudioChannel): void;
  /** 设置通道音量，0..1。 */
  setChannelVolume(channel: AudioChannel, volume: number): void;
}
