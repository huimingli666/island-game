/**
 * T16 独立验证页入口（仅被 dev.html 引用；不进入主线 index.html 产物）。
 * 主控在 App.vue 中接入时请直接 import { mountVehicleSpike } from './spikes/vehicle' 并懒加载。
 */
import { mountVehicleSpike } from './mountVehicleSpike';

const container = document.getElementById('spike-root');
if (container) {
  const handle = mountVehicleSpike(container);
  handle.ready.then((ok) => {
    if (!ok) {
      // eslint-disable-next-line no-console
      console.error('[vehicle-spike] dev harness: 初始化失败');
    }
  });
  window.addEventListener('beforeunload', () => handle.dispose());
} else {
  // eslint-disable-next-line no-console
  console.error('[vehicle-spike] dev harness: 缺少 #spike-root');
}
