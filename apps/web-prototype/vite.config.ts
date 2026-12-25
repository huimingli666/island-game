import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  // 绝对 base 让 /spike/voice、/spike/vehicle 这类直达路由能正确解析 /assets/*。
  base: '/',
  plugins: [vue()],
  build: {
    target: 'es2022',
    sourcemap: false,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  preview: {
    port: 4173,
    strictPort: true,
  },
});
