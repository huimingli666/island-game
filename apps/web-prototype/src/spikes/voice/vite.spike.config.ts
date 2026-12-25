/**
 * 隔离测量用 Vite 配置：只构建 harness.html（动态 import 入口），用于量测语音 Spike
 * 懒加载 chunk 与 Worker chunk 体积。不参与主线构建，也不修改根 vite.config.ts。
 *
 * 用法：
 *   pnpm --filter web-prototype exec vite build --config src/spikes/voice/vite.spike.config.ts
 */
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const appRoot = fileURLToPath(new URL('../../../', import.meta.url));
const harnessHtml = fileURLToPath(new URL('./harness.html', import.meta.url));

export default defineConfig({
  root: appRoot,
  base: './',
  build: {
    target: 'es2022',
    sourcemap: false,
    outDir: '/tmp/island-voice-spike-build',
    emptyOutDir: true,
    rollupOptions: {
      input: harnessHtml,
    },
  },
});
