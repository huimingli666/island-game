import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// 根 package.json 为 CJS（无 "type": "module"），Playwright 以 CJS 方式加载本配置，故使用 __dirname。
const currentDir = __dirname;
const repoRoot = path.resolve(currentDir, '../..');
const previewUrl = 'http://127.0.0.1:4173';

/**
 * T17 E2E 配置（轨 Q）：
 * - webServer 一条命令先构建真实生产产物（vite build）再 preview（vite preview 默认对文本资源做 gzip）；
 * - 本机 Playwright 未缓存 Chromium，使用系统 Chrome（channel: 'chrome'）headless；
 * - 使用真实 headless SwiftShader（软件 WebGL）保证 3D 场景可渲染；约 2fps，因此游戏内时间推进由
 *   `window.__islandDebug.advance()` 确定性驱动（仅测试钩子，不修改游戏逻辑/状态）；
 * - 单 worker 串行执行，避免多个 WebGL 上下文相互抢占资源影响 4G 计时。
 */
export const CHROME_SWIFTSHADER_ARGS = [
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
];

export default defineConfig({
  testDir: currentDir,
  testMatch: /.*\.spec\.ts/,
  outputDir: path.join(currentDir, 'artifacts', 'test-results'),
  timeout: 120_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: previewUrl,
    trace: 'retain-on-failure',
    headless: true,
  },
  webServer: {
    // 先构建再 preview：确保测试的永远是当前源码构建产物，而不是过期的 dist。
    command:
      'pnpm --filter web-prototype build && pnpm --filter web-prototype preview --host 127.0.0.1 --port 4173',
    cwd: repoRoot,
    url: previewUrl,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
  projects: [
    {
      name: 'chrome-swiftshader',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
        headless: true,
        viewport: { width: 1280, height: 720 },
        deviceScaleFactor: 1,
        launchOptions: {
          args: CHROME_SWIFTSHADER_ARGS,
        },
      },
    },
  ],
});
