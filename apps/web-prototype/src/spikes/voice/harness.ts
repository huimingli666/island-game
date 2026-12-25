/**
 * 仅用于独立验证的页面脚本（不进入主线构建入口）。
 * 通过动态 import 模拟主控 App.vue 对 /spike/voice 的懒加载接入方式。
 */
import type { VoiceSpikeHandle } from './index';

interface VoiceSpikeHarnessWindow extends Window {
  __voiceSpikeHandle?: VoiceSpikeHandle;
}

const root = document.getElementById('voice-spike-root');

if (root) {
  void import('./index')
    .then(({ mountVoiceSpike }) => {
      if (!root.isConnected) {
        return;
      }
      const handle = mountVoiceSpike(root);
      (window as VoiceSpikeHarnessWindow).__voiceSpikeHandle = handle;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      root.textContent = `T15 语音 Spike 加载失败：${message}`;
    });
}
