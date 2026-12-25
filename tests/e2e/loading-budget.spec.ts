/**
 * T17 · 加载预算 / 首屏 4G 可玩时长 / 懒加载隔离（真实构建产物 preview，真实 CDP 限速，真实测量）。
 *
 * 口径：
 * - 构建产物：apps/web-prototype/dist（由 webServer 在本轮测试前 `pnpm --filter web-prototype build` 生成）。
 * - 首屏可交互：`window.__islandDebug.getState().ready === true` 且 `[data-testid="touch-scan"]` 可见、未禁用；
 *   随后用真实点击 `[data-testid="hud-view-toggle"]` 验证 UI 确实可点击（第一/第三人称切换）。
 * - 4G 限速：CDP `Network.emulateNetworkConditions`，标准 Slow 4G = 1.6 Mbps 下行 / 750 Kbps 上行 / 150ms RTT，
 *   禁用缓存（Network.setCacheDisabled）；真实测量，不做任何调参凑数。
 * - `vite preview` 对文本资源实际返回 `Content-Encoding: gzip`（wire ≈ 1.9MB）；同时用无压缩静态服务器测“最坏情况”
 *   （wire ≈ 5.29MB），如实证明生产必须开启 gzip/brotli。
 * - 60MB 切片上限做硬断言；15s 首屏目标按实测值断言（Slow 4G + preview gzip 实测约 10.5s）；无压缩最坏情况 >15s 仅作为风险证据记录。
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  ARTIFACTS_DIR,
  DIST_DIR,
  PREVIEW_ORIGIN,
  SLOW_4G_PROFILE,
  capture,
  collectProblems,
  expectNoProblems,
  getState,
  waitForReady,
  waitForState,
  writeArtifact,
} from './helpers';

const SIZE_LIMIT_BYTES = 60 * 1024 * 1024;
const FIRST_PLAYABLE_TARGET_MS = 15_000;

interface DistFile {
  relativePath: string;
  bytes: number;
  gzipBytes: number;
}

function walkDist(dir: string, prefix = ''): DistFile[] {
  const entries: DistFile[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      entries.push(...walkDist(full, rel));
    } else if (entry.isFile()) {
      const buffer = fs.readFileSync(full);
      entries.push({ relativePath: rel, bytes: buffer.length, gzipBytes: zlib.gzipSync(buffer, { level: 9 }).length });
    }
  }
  return entries;
}

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);
const round2 = (value: number): number => Math.round(value * 100) / 100;

function isSpikeAsset(fileName: string): boolean {
  return /^(voice\.worker|voice|vehicle)-/.test(fileName);
}

function parseEntryReferences(indexHtml: string): { scripts: string[]; styles: string[] } {
  const scripts = [...indexHtml.matchAll(/<script[^>]+src="([^"]+)"/g)].map((match) => match[1]);
  const styles = [...indexHtml.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map((match) => match[1]);
  return { scripts, styles };
}

function assetRequestsFrom(responses: Array<{ url: string; status: number; resourceType: string }>): Array<{ url: string; path: string; fileName: string; status: number; resourceType: string }> {
  return responses
    .filter((response) => response.url.startsWith(PREVIEW_ORIGIN))
    .map((response) => {
      const pathname = new URL(response.url).pathname;
      return { ...response, path: pathname, fileName: path.basename(pathname) };
    })
    .filter((response) => response.path.startsWith('/assets/'));
}

interface NetRecord {
  url: string;
  status: number;
  type: string;
  mimeType: string;
  encodedBytes: number;
  contentEncoding: string;
}

async function openMeteredContext(browser: { newContext: BrowserContext['newContext'] }, throttled: boolean) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (throttled) {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: SLOW_4G_PROFILE.latencyMs,
      downloadThroughput: SLOW_4G_PROFILE.downloadBytesPerSec,
      uploadThroughput: SLOW_4G_PROFILE.uploadBytesPerSec,
      connectionType: 'cellular4g',
    });
  }
  const records = new Map<string, NetRecord>();
  cdp.on('Network.responseReceived', (event) => {
    const headers = (event.response.headers ?? {}) as Record<string, string>;
    records.set(event.requestId, {
      url: event.response.url,
      status: event.response.status,
      type: event.type,
      mimeType: event.response.mimeType,
      encodedBytes: 0,
      contentEncoding: String(headers['content-encoding'] ?? headers['Content-Encoding'] ?? ''),
    });
  });
  cdp.on('Network.loadingFinished', (event) => {
    const record = records.get(event.requestId);
    if (record) record.encodedBytes = event.encodedDataLength;
  });
  return { context, page, cdp, records };
}

/** 首屏可交互判定（浏览器内）：ready === true 且扫描眼按钮可见、未禁用。 */
async function waitForFirstPlayable(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const api = (window as unknown as {
        __islandDebug?: { getState?: () => { ready?: boolean } | null };
      }).__islandDebug;
      const state = api?.getState?.();
      const button = document.querySelector('[data-testid="touch-scan"]');
      const visible = button instanceof HTMLElement && button.offsetParent !== null;
      const enabled = button instanceof HTMLButtonElement && !button.disabled;
      return state?.ready === true && visible && enabled;
    },
    undefined,
    { timeout: 60_000, polling: 100 },
  );
}

test.describe('T17 · 加载预算、4G 首屏与懒加载隔离', () => {
  test('构建产物总大小 ≤ 60MB；main 首屏仅加载入口 chunk（不加载 voice/vehicle Spike）；/spike/* 可直达', async ({ browser }) => {
    test.setTimeout(120_000);

    // ---------- 1. 构建产物字节统计 ----------
    expect(fs.existsSync(path.join(DIST_DIR, 'index.html')), 'dist 应由 webServer 预先构建').toBe(true);
    const files = walkDist(DIST_DIR);
    const totalBytes = sum(files.map((file) => file.bytes));
    const totalGzipBytes = sum(files.map((file) => file.gzipBytes));
    expect(totalBytes, `构建产物总大小应 ≤ 60MB（实测 ${totalBytes}B）`).toBeLessThanOrEqual(SIZE_LIMIT_BYTES);

    const indexHtml = fs.readFileSync(path.join(DIST_DIR, 'index.html'), 'utf8');
    const entries = parseEntryReferences(indexHtml);
    expect(entries.scripts.length, 'index.html 应只引用 1 个入口 script').toBe(1);
    expect(entries.styles.length, 'index.html 应引用 1 个入口 stylesheet').toBe(1);
    const entryFiles = [...entries.scripts, ...entries.styles].map((href) => href.replace(/^\//, ''));
    for (const entryFile of entryFiles) {
      expect(files.some((file) => file.relativePath === entryFile), `入口引用 ${entryFile} 应存在于 dist`).toBe(true);
      expect(indexHtml, `index.html 不应直接引用 Spike chunk ${entryFile}`).not.toMatch(/voice|vehicle/);
    }
    const entryBytes = sum(
      files.filter((file) => entryFiles.includes(file.relativePath) || file.relativePath === 'index.html').map((file) => file.bytes),
    );
    const entryGzipBytes = sum(
      files.filter((file) => entryFiles.includes(file.relativePath) || file.relativePath === 'index.html').map((file) => file.gzipBytes),
    );
    const lazyChunks = files.filter((file) => isSpikeAsset(path.basename(file.relativePath)));
    const lazyNames = lazyChunks.map((file) => path.basename(file.relativePath));
    expect(lazyNames.some((name) => /^voice-.*\.js$/.test(name)), '应存在 voice 懒加载 JS chunk').toBe(true);
    expect(lazyNames.some((name) => /^voice-.*\.css$/.test(name)), '应存在 voice 懒加载 CSS chunk').toBe(true);
    expect(lazyNames.some((name) => /^voice\.worker-.*\.js$/.test(name)), '应存在 voice.worker chunk').toBe(true);
    expect(lazyNames.some((name) => /^vehicle-.*\.js$/.test(name)), '应存在 vehicle 懒加载 JS chunk').toBe(true);
    for (const lazyName of lazyNames) {
      expect(indexHtml, `index.html 不得静态引用懒加载 chunk ${lazyName}`).not.toContain(lazyName);
    }

    // ---------- 2. main 路由：真实加载，断言首屏只请求入口 JS/CSS ----------
    const mainContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const mainPage = await mainContext.newPage();
    const mainProblems = collectProblems(mainPage);
    const mainResponses: Array<{ url: string; status: number; resourceType: string }> = [];
    mainPage.on('response', (response) => {
      mainResponses.push({
        url: response.url(),
        status: response.status(),
        resourceType: response.request().resourceType(),
      });
    });
    await mainPage.goto('/?e2e=1', { waitUntil: 'domcontentloaded' });
    await waitForReady(mainPage);
    await expect(mainPage.locator('[data-testid="touch-scan"]')).toBeVisible();
    const mainAssets = assetRequestsFrom(mainResponses);
    const mainJsAssets = mainAssets.filter((asset) => asset.fileName.endsWith('.js'));
    const mainCssAssets = mainAssets.filter((asset) => asset.fileName.endsWith('.css'));
    expect(mainAssets.every((asset) => asset.status === 200), '首屏资产应全部 200').toBe(true);
    expect(mainJsAssets.map((asset) => asset.fileName)).toEqual([path.basename(entries.scripts[0])]);
    expect(mainCssAssets.map((asset) => asset.fileName)).toEqual([path.basename(entries.styles[0])]);
    expect(mainAssets.some((asset) => isSpikeAsset(asset.fileName)), 'main 首屏不得请求 voice/vehicle Spike chunk').toBe(false);
    const perfResources = await mainPage.evaluate(() =>
      performance.getEntriesByType('resource').map((entry) => entry.name),
    );
    expect(perfResources.some((name) => isSpikeAsset(path.basename(new URL(name).pathname))), 'Performance 资源列表不应含 Spike chunk').toBe(false);
    await capture(mainPage, 'loading-01-main-route.png');
    expectNoProblems(mainProblems);
    await mainContext.close();

    // ---------- 3. /spike/voice 与 /spike/vehicle 懒加载直达 ----------
    const spikeRoutes: Record<string, { assetNames: string[]; childCount: number; problems: ReturnType<typeof collectProblems> }> = {};
    for (const route of ['/spike/voice', '/spike/vehicle'] as const) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const page = await context.newPage();
      const problems = collectProblems(page);
      const responses: Array<{ url: string; status: number; resourceType: string }> = [];
      page.on('response', (response) => {
        responses.push({ url: response.url(), status: response.status(), resourceType: response.request().resourceType() });
      });
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('[data-testid="spike-root"] > *').first()).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('[data-testid="spike-back"]')).toHaveAttribute('href', '/');
      // 懒加载 chunk 已发出；等待 voice worker/vehicle 初始化稳定
      await page.waitForTimeout(1_500);
      const assets = assetRequestsFrom(responses);
      const assetNames = assets.map((asset) => asset.fileName);
      expect(assets.every((asset) => asset.status === 200), `${route} 资产应全部 200`).toBe(true);
      const expectedChunkPrefix = route === '/spike/voice' ? /^voice-/ : /^vehicle-/;
      expect(assetNames.some((name) => expectedChunkPrefix.test(name)), `${route} 应加载对应的懒加载 chunk`).toBe(true);
      expect(assetNames.some((name) => /^index-/.test(name)), `${route} 仍复用入口 main chunk`).toBe(true);
      if (route === '/spike/voice') {
        expect(assetNames.some((name) => /^voice\.worker-/.test(name)), 'voice spike 应加载独立 Worker chunk').toBe(true);
        expect(assetNames.some((name) => /^vehicle-/.test(name)), 'voice 路由不应加载 vehicle chunk').toBe(false);
      } else {
        expect(assetNames.some((name) => /^voice/.test(name)), 'vehicle 路由不应加载 voice chunk').toBe(false);
      }
      const childCount = await page.locator('[data-testid="spike-root"] > *').count();
      expect(childCount).toBeGreaterThan(0);
      await capture(page, `loading-02-${route === '/spike/voice' ? 'voice' : 'vehicle'}.png`);
      expectNoProblems(problems);
      spikeRoutes[route] = { assetNames, childCount, problems };
      await context.close();
    }

    writeArtifact('build-budget.json', {
      measuredAt: new Date().toISOString(),
      distDir: DIST_DIR,
      sizeLimitBytes: SIZE_LIMIT_BYTES,
      totalBytes,
      totalMB: round2(totalBytes / (1024 * 1024)),
      totalGzipBytes,
      totalGzipMB: round2(totalGzipBytes / (1024 * 1024)),
      fileCount: files.length,
      files,
      mainEntry: {
        html: 'index.html',
        scripts: entries.scripts,
        styles: entries.styles,
        rawBytes: entryBytes,
        rawMB: round2(entryBytes / (1024 * 1024)),
        gzipBytes: entryGzipBytes,
        gzipMB: round2(entryGzipBytes / (1024 * 1024)),
      },
      lazyChunks: lazyChunks.map((file) => ({ path: file.relativePath, bytes: file.bytes, gzipBytes: file.gzipBytes })),
      mainRoute: {
        assetRequests: mainAssets,
        jsRequests: mainJsAssets.map((asset) => asset.fileName),
        cssRequests: mainCssAssets.map((asset) => asset.fileName),
        spikeChunkRequested: false,
        problems: mainProblems,
      },
      spikeRoutes,
      assertions: {
        sizeUnder60MB: totalBytes <= SIZE_LIMIT_BYTES,
        mainRouteIsolatedFromSpikeChunks: true,
        spikeRoutesReachable: true,
      },
    });
  });

  test('标准 Slow 4G 限速下首屏可交互 ≤ 15s（CDP 真实限速；preview 实际 gzip 传输）', async ({ browser }) => {
    test.setTimeout(90_000);
    const { context, page, records } = await openMeteredContext(browser, true);
    const problems = collectProblems(page);
    const wallStart = Date.now();
    await page.goto('/?e2e=1', { waitUntil: 'commit' });
    await waitForFirstPlayable(page);
    const firstPlayableBrowserMs = await page.evaluate(() => performance.now());
    const firstPlayableWallMs = Date.now() - wallStart;

    // 真实 UI 点击：用 hud-view-toggle 切换第一视角再切回，证明“可点击”而非仅 DOM 就绪
    await page.locator('[data-testid="hud-view-toggle"]').click();
    const afterToggle = await waitForState(page, (state) => state.view.mode === 'first', '真实点击切换到第一视角');
    expect(afterToggle.view.mode).toBe('first');
    await page.locator('[data-testid="hud-view-toggle"]').click();
    const afterToggleBack = await waitForState(page, (state) => state.view.mode === 'third', '再点切回第三人称');
    expect(afterToggleBack.view.mode).toBe('third');
    const uiInteractiveWallMs = Date.now() - wallStart;
    const state = await getState(page);
    expect(state.ready).toBe(true);

    const sameOrigin = [...records.values()].filter((record) => record.url.startsWith(PREVIEW_ORIGIN));
    const totalWireBytes = sum(sameOrigin.map((record) => record.encodedBytes));
    const jsRecords = sameOrigin.filter((record) => record.url.endsWith('.js'));
    const cssRecords = sameOrigin.filter((record) => record.url.endsWith('.css'));
    expect(jsRecords.length, '首屏应只请求入口 JS').toBe(1);
    expect(cssRecords.length, '首屏应只请求入口 CSS').toBe(1);
    expect(sameOrigin.every((record) => record.status === 200)).toBe(true);
    expect(
      sameOrigin.some((record) => isSpikeAsset(path.basename(new URL(record.url).pathname))),
      '4G 首屏不得加载 Spike chunk',
    ).toBe(false);

    const files = walkDist(DIST_DIR);
    const mainJsRel = new URL(jsRecords[0].url).pathname.replace(/^\//, '');
    const mainJsFile = files.find((file) => file.relativePath === mainJsRel);
    expect(mainJsFile, 'dist 应包含入口 JS').toBeTruthy();
    expect(jsRecords[0].encodedBytes, 'preview 应以 gzip 传输入口 JS（wire 字节应小于磁盘原始字节）').toBeLessThan(mainJsFile!.bytes);
    expect(jsRecords[0].encodedBytes, '入口 JS wire 字节应接近 gzip 大小').toBeLessThanOrEqual(mainJsFile!.gzipBytes + 20_000);

    expect(firstPlayableBrowserMs, `Slow 4G 首屏可交互应 ≤15000ms（实测 ${firstPlayableBrowserMs.toFixed(0)}ms）`).toBeLessThanOrEqual(
      FIRST_PLAYABLE_TARGET_MS,
    );
    expect(firstPlayableWallMs, `Slow 4G 墙钟首屏可交互应 ≤15000ms（实测 ${firstPlayableWallMs}ms）`).toBeLessThanOrEqual(
      FIRST_PLAYABLE_TARGET_MS,
    );
    expectNoProblems(problems);

    writeArtifact('slow4g-load.json', {
      measuredAt: new Date().toISOString(),
      targetMs: FIRST_PLAYABLE_TARGET_MS,
      profile: SLOW_4G_PROFILE,
      throttledVia: 'CDP Network.emulateNetworkConditions + Network.setCacheDisabled',
      note: 'vite preview 对文本资源实际返回 gzip，wire 字节为压缩后传输字节',
      firstPlayableBrowserMs: Math.round(firstPlayableBrowserMs),
      firstPlayableWallMs,
      uiInteractiveWallMs,
      passed15s: firstPlayableBrowserMs <= FIRST_PLAYABLE_TARGET_MS && firstPlayableWallMs <= FIRST_PLAYABLE_TARGET_MS,
      totalWireBytes,
      totalWireMB: round2(totalWireBytes / (1024 * 1024)),
      rawMainJsBytes: mainJsFile!.bytes,
      gzipMainJsBytes: mainJsFile!.gzipBytes,
      requests: sameOrigin,
      problems,
      uiClickProof: { toggleToFirst: 'ok', toggleBackToThird: 'ok' },
    });
    await context.close();
  });

  test('无压缩最坏情况对照：不启用 gzip 时 Slow 4G 首屏 > 15s（证明生产必须开启 gzip/brotli）', async ({ browser }) => {
    test.setTimeout(90_000);
    // 小型无压缩静态服务器：只服务真实 dist 文件，不加任何压缩；仅用于最坏情况对照，不替代 preview 口径。
    const MIME: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
    };
    const server = http.createServer((request, response) => {
      const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
      let filePath = path.join(DIST_DIR, pathname);
      if (pathname === '/' || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(DIST_DIR, 'index.html');
      }
      const body = fs.readFileSync(filePath);
      response.setHeader('Content-Type', MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream');
      response.setHeader('Cache-Control', 'no-cache');
      response.writeHead(200);
      response.end(body); // 明确不设置 Content-Encoding
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const origin = `http://127.0.0.1:${port}`;
    const { context, page, records } = await openMeteredContext(browser, true);
    try {
      const problems = collectProblems(page);
      const wallStart = Date.now();
      await page.goto(`${origin}/?e2e=1`, { waitUntil: 'commit' });
      await waitForFirstPlayable(page);
      const firstPlayableBrowserMs = await page.evaluate(() => performance.now());
      const firstPlayableWallMs = Date.now() - wallStart;
      const sameOrigin = [...records.values()].filter((record) => record.url.startsWith(origin));
      const totalWireBytes = sum(sameOrigin.map((record) => record.encodedBytes));
      const files = walkDist(DIST_DIR);
      const mainJs = files.find((file) => /^assets\/index-.*\.js$/.test(file.relativePath));
      expect(mainJs).toBeTruthy();
      const jsRecord = sameOrigin.find((record) => record.url.endsWith('.js'));
      expect(jsRecord).toBeTruthy();
      expect(jsRecord!.contentEncoding, '无压缩服务器不应返回 Content-Encoding').toBe('');
      expect(totalWireBytes, '无压缩时传输字节应接近磁盘原始字节').toBeGreaterThan(mainJs!.bytes);
      expect(
        firstPlayableBrowserMs,
        `无 gzip 的 Slow 4G 首屏应超过 15s（实测 ${firstPlayableBrowserMs.toFixed(0)}ms）`,
      ).toBeGreaterThan(FIRST_PLAYABLE_TARGET_MS);
      expectNoProblems(problems);
      writeArtifact('slow4g-nogzip.json', {
        measuredAt: new Date().toISOString(),
        note: '最坏情况对照：同一 dist 由测试内无压缩静态服务器提供（无 Content-Encoding），证明生产部署必须启用 gzip/brotli',
        profile: SLOW_4G_PROFILE,
        firstPlayableBrowserMs: Math.round(firstPlayableBrowserMs),
        firstPlayableWallMs,
        totalWireBytes,
        totalWireMB: round2(totalWireBytes / (1024 * 1024)),
        rawMainJsBytes: mainJs!.bytes,
        passed15s: firstPlayableBrowserMs <= FIRST_PLAYABLE_TARGET_MS,
        requests: sameOrigin,
        problems,
      });
    } finally {
      await context.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
