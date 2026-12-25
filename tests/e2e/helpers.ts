/**
 * T17 E2E 公共辅助（tests/e2e，轨 Q 独占目录）。
 * 仅封装：读取 window.__islandDebug 状态/调用确定性模拟推进、错误采集、截图落盘。
 * 不修改游戏状态来伪造通过：所有奖励/图鉴/日记/存档断言都由真实 UI 输入或真实玩法事件产生。
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';

// 根 package.json 为 CJS，Playwright 以 CJS 方式加载测试文件，故使用 __dirname。
export const E2E_DIR = __dirname;
export const REPO_ROOT = path.resolve(E2E_DIR, '../..');
export const ARTIFACTS_DIR = path.join(E2E_DIR, 'artifacts');
export const DIST_DIR = path.join(REPO_ROOT, 'apps/web-prototype/dist');
export const PREVIEW_ORIGIN = 'http://127.0.0.1:4173';

/** 标准 Slow 4G 限速口径（明确写入 perf_report / gate-metrics）：1.6 Mbps 下行、750 Kbps 上行、150ms RTT。 */
export const SLOW_4G_PROFILE = {
  name: 'Slow 4G',
  latencyMs: 150,
  downloadMbps: 1.6,
  uploadKbps: 750,
  downloadBytesPerSec: 200_000, // 1.6 Mbps = 1.6e6 / 8 B/s
  uploadBytesPerSec: 93_750, // 750 Kbps = 750e3 / 8 B/s
} as const;

export interface IslandState {
  ready: boolean;
  mode: 'onFoot' | 'slide' | 'rail';
  player: { x: number; y: number; z: number; facing: number; grounded: boolean };
  stars: number;
  learnedNodeIds: string[];
  codexCount: number;
  diaryTags: string[];
  outfit: string;
  tier: string;
  eyeCareMinutes: string;
  eyeCare: Record<string, unknown>;
  ui: Record<string, unknown>;
  view: { mode: 'third' | 'first'; onFootFpv: boolean };
  night: { factor: number; phase: string };
  traffic: { color: string; remainingSec: number; rewardCount: number; guideCount: number; onCrossing: boolean };
  slide: { sliding: boolean; phase: string; progressM: number; lengthM: number; speed: number };
  rail: { riding: boolean; phase: string; speed: number; distanceM: number; lapCount: number; stationIndex: number };
  gathers: Array<{ nodeId: string; state: string; collectedCount: number }>;
  saves: { count: number; lastSavedAt: number | null; error: string | null; pending: boolean; persistent: boolean };
  render: { calls: number; triangles: number; geometries: number; textures: number };
}

export function ensureArtifactsDir(): void {
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
}

export function writeArtifact(name: string, data: unknown): string {
  ensureArtifactsDir();
  const file = path.join(ARTIFACTS_DIR, name);
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return file;
}

/** 调用 window.__islandDebug 上的方法（仅测试钩子，不直接写任何游戏状态）。 */
export async function debugCall<T = unknown>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return (await page.evaluate(
    ([name, callArgs]) => {
      const api = (window as unknown as {
        __islandDebug?: Record<string, (...innerArgs: unknown[]) => unknown>;
      }).__islandDebug;
      if (!api || typeof api[name] !== 'function') {
        throw new Error(`window.__islandDebug.${name} 不可用（确认 URL 带 ?e2e=1）`);
      }
      return api[name](...(callArgs as unknown[])) as unknown;
    },
    [method, args] as const,
  )) as T;
}

export async function getState(page: Page): Promise<IslandState> {
  const state = await debugCall<IslandState | null>(page, 'getState');
  if (!state) throw new Error('getState() 返回 null（游戏尚未启动或已释放）');
  return state;
}

export async function waitForReady(page: Page, timeout = 60_000): Promise<void> {
  await page.waitForFunction(
    () => {
      const api = (window as unknown as {
        __islandDebug?: { getState?: () => { ready?: boolean } | null };
      }).__islandDebug;
      return api?.getState?.()?.ready === true;
    },
    undefined,
    { timeout, polling: 100 },
  );
}

/** 轮询 getState() 直到满足条件（用于真实事件在模拟推进后落地）。 */
export async function waitForState(
  page: Page,
  predicate: (state: IslandState) => boolean,
  label: string,
  timeout = 8_000,
): Promise<IslandState> {
  const startedAt = Date.now();
  let last: IslandState | null = null;
  while (Date.now() - startedAt < timeout) {
    last = await getState(page);
    if (predicate(last)) return last;
    await page.waitForTimeout(50);
  }
  throw new Error(`waitForState 超时（${label}）；最后状态：${JSON.stringify(last).slice(0, 600)}`);
}

export interface RuntimeProblems {
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
  httpErrors: string[];
}

/** 同时监听 console.error / pageerror / requestfailed / HTTP >= 400。不做任何吞错过滤。 */
export function collectProblems(page: Page): RuntimeProblems {
  const problems: RuntimeProblems = {
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    httpErrors: [],
  };
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.consoleErrors.push(msg.text());
  });
  page.on('pageerror', (error) => {
    problems.pageErrors.push(error.stack ?? String(error));
  });
  page.on('requestfailed', (request) => {
    problems.failedRequests.push(
      `${request.method()} ${request.url()} :: ${request.failure()?.errorText ?? 'unknown'}`,
    );
  });
  page.on('response', (response) => {
    if (response.status() >= 400) {
      problems.httpErrors.push(
        `${response.status()} ${response.request().method()} ${response.url()}`,
      );
    }
  });
  return problems;
}

export function expectNoProblems(problems: RuntimeProblems): void {
  expect(problems.consoleErrors, `console.error 应全部为 0：\n${problems.consoleErrors.join('\n')}`).toEqual([]);
  expect(problems.pageErrors, `pageerror 应全部为 0：\n${problems.pageErrors.join('\n')}`).toEqual([]);
  expect(problems.failedRequests, `失败请求应为 0：\n${problems.failedRequests.join('\n')}`).toEqual([]);
  expect(problems.httpErrors, `HTTP >= 400 响应应为 0：\n${problems.httpErrors.join('\n')}`).toEqual([]);
}

/**
 * 截图并做“非空白”最低校验（PNG 体积阈值），返回字节数。
 * animations: 'disabled' 让 CSS 动画（如成功面板的 pop 动画）在截图时落到终态，避免截到 opacity 0 的中间帧；
 * 不改变任何游戏状态/逻辑。
 */
export async function capture(page: Page, name: string): Promise<number> {
  ensureArtifactsDir();
  const file = path.join(ARTIFACTS_DIR, name);
  const buffer = await page.screenshot({ path: file, animations: 'disabled' });
  expect(buffer.length, `截图 ${name} 体积过小（${buffer.length}B），疑似空白渲染`).toBeGreaterThan(20_000);
  return buffer.length;
}

/** 读取 Chromium performance.memory（若可用）与 DOM 尺寸等辅助指标；不可用返回 null。 */
export async function readBrowserMemory(page: Page): Promise<Record<string, number> | null> {
  return page.evaluate(() => {
    const perf = performance as Performance & {
      memory?: { usedJSHeapSize?: number; totalJSHeapSize?: number; jsHeapSizeLimit?: number };
    };
    if (!perf.memory || typeof perf.memory.usedJSHeapSize !== 'number') {
      const legacy = (performance as unknown as {
        webkitMemory?: { usedJSHeapSize?: number; totalJSHeapSize?: number; jsHeapSizeLimit?: number };
      }).webkitMemory;
      if (!legacy || typeof legacy.usedJSHeapSize !== 'number') return null;
      return {
        usedJSHeapMB: Number((legacy.usedJSHeapSize / (1024 * 1024)).toFixed(2)),
        totalJSHeapMB: Number(((legacy.totalJSHeapSize ?? 0) / (1024 * 1024)).toFixed(2)),
        jsHeapLimitMB: Number(((legacy.jsHeapSizeLimit ?? 0) / (1024 * 1024)).toFixed(2)),
      };
    }
    return {
      usedJSHeapMB: Number((perf.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2)),
      totalJSHeapMB: Number(((perf.memory.totalJSHeapSize ?? 0) / (1024 * 1024)).toFixed(2)),
      jsHeapLimitMB: Number(((perf.memory.jsHeapSizeLimit ?? 0) / (1024 * 1024)).toFixed(2)),
    };
  });
}
