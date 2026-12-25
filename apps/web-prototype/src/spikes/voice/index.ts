/**
 * T15 语音 Spike 懒加载入口。
 *
 * 主控接入示例（App.vue 中由主控完成，本模块不修改 App）：
 *   const mod = await import('./spikes/voice');
 *   const handle = mod.mountVoiceSpike(container);
 *   // 路由离开时：handle.dispose()
 */
export { mountVoiceSpike } from './mountVoiceSpike';
export type { VoiceSpikeHandle } from './mountVoiceSpike';
export type { VoiceKeyword, KeywordId } from './keywords';
export { VOICE_KEYWORDS } from './keywords';
export { MOCK_DISCLAIMER_TEXT } from './state';
export type { RuntimeResult, RuntimeStatus } from './runtime';
