/**
 * T17 · 60 秒自动漫游冒烟（真实构建产物 preview，非 mock）。
 *
 * 设计口径：
 * - 游戏逻辑全部真实运行：真实 pnpm build 产物 + vite preview；真实 DOM 点击（扫描眼 / 万能胶囊 / 硬币 / 提交 / 关闭 /
 *   扫描眼启动滑草与登车）、真实键盘 KeyW 过斑马线；`window.__islandDebug` 仅用于传送到起点、设置朝向、以
 *   `advance()` 在 headless 低帧率下确定性推进模拟时间（每步 1/60s，内部仍跑真实 tick / 物理 / 状态机）与读取状态。
 * - 不直接写 stars / codex / diary / state 来伪造通过；所有奖励均由真实玩法事件产生。
 * - 全程监听 console.error / pageerror / requestfailed / HTTP>=400 并断言为 0（不做吞错过滤）。
 * - 单条主流程内断言墙钟 ≤ 60s（含存档写入 + 刷新恢复验证）。头尾两次构建/导航不计入，只计“从 goto 到刷新后恢复”。
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  ARTIFACTS_DIR,
  REPO_ROOT,
  capture,
  collectProblems,
  debugCall,
  ensureArtifactsDir,
  expectNoProblems,
  getState,
  readBrowserMemory,
  waitForReady,
  waitForState,
  writeArtifact,
  type IslandState,
} from './helpers';

const CONTENT_DIR = path.join(REPO_ROOT, 'packages/content/nodes');

interface LearningNodeContent {
  nodeId: string;
  subject: string;
  uiComponent: string;
  assets: { target?: string; voice: string };
  acceptKeywords: string[];
  tier: Record<'starter_6_7' | 'advanced_8_10', { promptText: string; choices?: string[] }>;
  reward: { star: number; diaryTag: string };
}

function readContentNode(nodeId: string): LearningNodeContent {
  const file = path.join(CONTENT_DIR, `${nodeId}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf8')) as LearningNodeContent;
}

function expectBoxInsideViewport(
  box: { x: number; y: number; width: number; height: number } | null,
  label: string,
): void {
  expect(box, `${label} 应有可见包围盒`).not.toBeNull();
  const b = box!;
  expect(b.x, `${label} 左边不应溢出视口`).toBeGreaterThanOrEqual(-1);
  expect(b.y, `${label} 顶部不应溢出视口`).toBeGreaterThanOrEqual(-1);
  expect(b.x + b.width, `${label} 右边不应溢出视口`).toBeLessThanOrEqual(1280 + 1);
  expect(b.y + b.height, `${label} 底部不应溢出视口`).toBeLessThanOrEqual(720 + 1);
}

/**
 * 真实 pointer 拖拽：把一枚硬币从面额面板拖进托盘（Pointer Events）。
 * 直接一步移动到托盘中心：headless SwiftShader 下每个 pointermove 都会触发一帧重渲染（约 1-2s），
 * 多步插值会让一次拖拽耗时十余秒；一步拖拽仍是完整 pointerdown → pointermove(>6px) → pointerup。
 */
async function dragCoinIntoTray(page: Page, denomination: number): Promise<void> {
  const coin = page.locator(`[data-testid="coin-${denomination}"]`);
  const tray = page.locator('[data-testid="drag-tray"]');
  const coinBox = await coin.boundingBox();
  const trayBox = await tray.boundingBox();
  expect(coinBox, `coin-${denomination} 应可见`).not.toBeNull();
  expect(trayBox, 'drag-tray 应可见').not.toBeNull();
  const sx = coinBox!.x + coinBox!.width / 2;
  const sy = coinBox!.y + coinBox!.height / 2;
  const tx = trayBox!.x + trayBox!.width / 2;
  const ty = trayBox!.y + trayBox!.height / 2;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  await page.mouse.move(tx, ty);
  await page.mouse.up();
}

/**
 * “真实点击”按钮：先断言按钮可见，再用 force: true 发送真实鼠标事件到按钮中心。
 * 仅跳过 Playwright 在 2fps SwiftShader 下等待“两帧稳定”的 1-2s 空等；事件仍由浏览器真实派发，
 * 仍会经过 Vue 事件处理 / Pointer Events / 输入管理器，不直接调用任何游戏函数。
 */
async function clickButton(page: Page, selector: string): Promise<void> {
  const locator = page.locator(selector);
  await expect(locator, `${selector} 应可见`).toBeVisible();
  await locator.click({ force: true });
}

/** 用 starter 档面额 [5,2,1] 贪心凑出目标金额（返回按顺序使用的硬币面额）。 */
function decomposeCoins(answer: number, coins: readonly number[]): number[] {
  const sorted = [...coins].sort((a, b) => b - a);
  const result: number[] = [];
  let remain = answer;
  for (const coin of sorted) {
    while (remain >= coin) {
      result.push(coin);
      remain -= coin;
    }
  }
  expect(remain, `面额 ${coins.join('/')} 应能凑出 ${answer}`).toBe(0);
  return result;
}

async function openDragTrayFromMarket(page: Page): Promise<{ promptText: string; price: number; qty: number; answer: number }> {
  await debugCall(page, 'teleport', -13.2, 8.2, 0.25);
  await debugCall(page, 'setFacing', 0);
  await debugCall(page, 'advance', 0.1);
  // 真实 UI：点击右下角“万能胶囊”按钮（苹果摊 ≤3.2m 时打开硬币托盘）
  await clickButton(page, '[data-testid="touch-capsule"]');
  await expect(page.locator('[data-testid="drag-tray-modal"]')).toBeVisible();
  const promptText = (await page.locator('[data-testid="drag-tray-prompt"]').innerText()).trim();
  const match = promptText.match(/苹果\s*(\d+)\s*元一个，买\s*(\d+)\s*个，把正好的硬币拖进托盘吧。/);
  expect(match, `DragTray 题面应来自 starter 内容模板：${promptText}`).not.toBeNull();
  const price = Number(match![1]);
  const qty = Number(match![2]);
  return { promptText, price, qty, answer: price * qty };
}

test.describe('T17 · 60 秒自动漫游冒烟（真实构建产物 preview）', () => {
  test('主流程：过红绿灯 → 扫描苹果 → DragTray → 滑草 → 过山车 → 存档刷新恢复', async ({ browser }) => {
    test.setTimeout(120_000);
    ensureArtifactsDir();
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    const problems = collectProblems(page);

    const flowStart = Date.now();
    const marks: Array<{ step: string; atMs: number }> = [];
    const mark = (step: string): void => {
      marks.push({ step, atMs: Date.now() - flowStart });
    };
    const screenshots: Record<string, { file: string; bytes: number }> = {};
    const shot = async (name: string): Promise<void> => {
      const bytes = await capture(page, name);
      screenshots[name] = { file: path.join(ARTIFACTS_DIR, name), bytes };
    };
    const renderSnapshots: Record<string, IslandState['render']> = {};

    // ---------- 0. 全新 context 启动（IndexedDB 为空） ----------
    await page.goto('/?e2e=1', { waitUntil: 'domcontentloaded' });
    await waitForReady(page);
    await expect(page.locator('[data-testid="game-ui-root"]')).toBeVisible();
    await expect(page.locator('[data-testid="touch-scan"]')).toBeVisible();

    const opening = await getState(page);
    expect(opening.ready).toBe(true);
    expect(opening.stars, '全新 context 初始星星应为 0').toBe(0);
    expect(opening.codexCount, '全新 context 初始图鉴应为 0').toBe(0);
    expect(opening.learnedNodeIds).toEqual([]);
    expect(opening.diaryTags).toEqual([]);
    expect(opening.saves.error).toBeNull();
    expect(opening.mode).toBe('onFoot');
    const canvasBox = await page.locator('[data-testid="game-canvas"]').boundingBox();
    expect(canvasBox?.width).toBe(1280);
    expect(canvasBox?.height).toBe(720);
    renderSnapshots.opening = opening.render;
    await shot('smoke-01-opening.png');
    mark('opening');

    // ---------- 1. 过红绿灯：真实键盘 KeyW 跨斑马线并领奖 ----------
  await debugCall(page, 'teleport', 8.5, 4.8, 0.25);
    await debugCall(page, 'setFacing', Math.PI);
    let state = await getState(page);
    expect(state.traffic.color, '初始应为红灯').toBe('red');
    expect(state.player.z).toBeCloseTo(4.8, 1);
    expect(state.traffic.rewardCount).toBe(0);
    const starsBeforeTraffic = state.stars;

    // 用 advance 等待真实红绿灯周期切到绿灯（不使用 setTrafficColor 跳过周期）
    for (let step = 0; step < 40 && state.traffic.color !== 'green'; step += 1) {
      await debugCall(page, 'advance', 0.25);
      state = await getState(page);
    }
    expect(state.traffic.color, '真实周期应切到绿灯').toBe('green');
    expect(state.traffic.remainingSec).toBeGreaterThan(0);
    expect(state.player.z).toBeCloseTo(4.8, 1);

    // 真实键盘按住 W 过街：advance 读取 InputManager 当前按键状态
    await page.keyboard.down('KeyW');
    await debugCall(page, 'advance', 2.6);
    await page.keyboard.up('KeyW');
    state = await waitForState(page, (s) => s.traffic.rewardCount >= 1, '过街奖励');
    expect(state.player.z, '玩家应已走到南侧（z < -2.7）').toBeLessThan(-2.7);
    expect(state.traffic.rewardCount).toBe(1);
    expect(state.diaryTags).toContain('安全过绿灯');
    expect(state.stars).toBe(starsBeforeTraffic + 1);
    mark('traffic-crossed');

    // ---------- 2. 扫描苹果：真实点击扫描眼按钮，断言卡片/图鉴/内容/星星 ----------
    await debugCall(page, 'teleport', -13.2, 9.0, 0.25);
    await debugCall(page, 'setFacing', 0);
    await debugCall(page, 'advance', 0.1);
    const beforeScan = await getState(page);
    const starsBeforeScan = beforeScan.stars;
    expect(beforeScan.codexCount).toBe(0);

    await clickButton(page, '[data-testid="touch-scan"]');
    await expect(page.locator('[data-testid="scanner-card"]')).toBeVisible();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="scanner-overlay"]')?.getAttribute('data-visible') === 'true',
      undefined,
      { polling: 100 },
    );
    await expect(page.locator('[data-testid="scanner-overlay"]')).toHaveAttribute('data-active-target', 'SM_Market_Apple');

    const hanziNode = readContentNode('market_apple_hanzi_01');
    const pinyinNode = readContentNode('market_apple_pinyin_01');
    const englishNode = readContentNode('market_apple_english_01');
    const labelNodes = [hanziNode, pinyinNode, englishNode];
    const expectedWords = labelNodes.map((node) => {
      const choices = node.tier.starter_6_7.choices ?? [];
      const word = choices.find((choice) => node.acceptKeywords.includes(choice)) ?? node.acceptKeywords[0] ?? '';
      expect(word, `${node.nodeId} 的派生词条应来自内容 choices`).not.toBe('');
      return word;
    });
    for (const node of labelNodes) {
      await expect(page.locator(`[data-testid="scanner-label-${node.nodeId}"]`)).toBeVisible();
      await expect(page.locator(`[data-testid="scanner-new-${node.nodeId}"]`)).toBeVisible();
    }
    const cardText = await page.locator('[data-testid="scanner-card"]').innerText();
    expect(cardText).toContain('好奇扫描眼');
    expect(cardText).toContain('新收录 3 个词条');
    for (const word of expectedWords) expect(cardText, `扫描卡应展示内容词条 ${word}`).toContain(word);
    expect(cardText, '汉字题面应来自 content promptText').toContain(hanziNode.tier.starter_6_7.promptText);
    // 卡片收录反馈（+星 / 新收录）会让高度增长，组件通过 ResizeObserver 重新钳制位置；
    // headless SwiftShader 帧率低（约 2fps），等布局稳定后再断言不溢出视口。
    let cardBox = await page.locator('[data-testid="scanner-card"]').boundingBox();
    for (let wait = 0; wait < 15; wait += 1) {
      if (cardBox && cardBox.y >= 0 && cardBox.y + cardBox.height <= 721 && cardBox.x >= 0 && cardBox.x + cardBox.width <= 1281) break;
      await page.waitForTimeout(80);
      cardBox = await page.locator('[data-testid="scanner-card"]').boundingBox();
    }
    expectBoxInsideViewport(cardBox, '扫描标签卡');

    state = await getState(page);
    expect(state.codexCount).toBe(3);
    expect([...state.learnedNodeIds].sort()).toEqual(
      ['market_apple_english_01', 'market_apple_hanzi_01', 'market_apple_pinyin_01'],
    );
    expect(state.stars).toBe(starsBeforeScan + 3);
    renderSnapshots.scan = state.render;
    await shot('smoke-03-scan.png');
    mark('scan');

    await clickButton(page, '[data-testid="scanner-close"]');
    await expect(page.locator('[data-testid="scanner-card"]')).toHaveCount(0);

    // ---------- 3. DragTray：真实拖拽/点击硬币 + 提交成功 ----------
    const dragNode = readContentNode('market_buy_apple_01');
    const beforeDrag = await getState(page);
    const starsBeforeDrag = beforeDrag.stars;
    const { promptText, price, qty, answer } = await openDragTrayFromMarket(page);
    expect(promptText).toBe(
      dragNode.tier.starter_6_7.promptText.replace('{price}', String(price)).replace('{qty}', String(qty)),
    );
    const allowedCoins = [1, 2, 5];
    for (const denomination of allowedCoins) {
      await expect(page.locator(`[data-testid="coin-${denomination}"]`)).toBeVisible();
    }
    const plan = decomposeCoins(answer, allowedCoins);

    // 真实点击面额按钮逐枚放入托盘（组件明确支持的触控/键盘兜底；真实 pointer 拖拽由负向用例覆盖）
    for (const denomination of plan) {
      await clickButton(page, `[data-testid="coin-${denomination}"]`);
    }
    await expect(page.locator('[data-testid="tray-coin-0"]')).toBeVisible();
    const trayDenominations = await page
      .locator('[data-testid^="tray-coin-"]')
      .evaluateAll((elements) => elements.map((element) => Number(element.getAttribute('data-denomination'))));
    expect([...trayDenominations].sort((a, b) => a - b)).toEqual([...plan].sort((a, b) => a - b));
    await expect(page.locator('[data-testid="drag-tray-sum"]')).toContainText(`一共 ${answer} 元`);
    const trayCoinCount = await page.locator('[data-testid^="tray-coin-"]').count();
    expect(trayCoinCount).toBe(plan.length);

    await clickButton(page, '[data-testid="drag-tray-submit"]');
    await expect(page.locator('[data-testid="drag-tray-success"]')).toBeVisible();
    const rewardText = await page.locator('[data-testid="drag-tray-reward"]').innerText();
    const rewardMatch = rewardText.match(/(\d+)\s*颗星星/);
    expect(rewardMatch, `奖励文案应包含星星数：${rewardText}`).not.toBeNull();
    expect(Number(rewardMatch![1]), '奖励应等于 content reward.star').toBe(dragNode.reward.star);
    expectBoxInsideViewport(await page.locator('[data-testid="drag-tray-success"]').boundingBox(), 'DragTray 成功面板');

    state = await getState(page);
    expect(state.stars).toBe(starsBeforeDrag + dragNode.reward.star);
    expect(state.diaryTags).toContain(dragNode.reward.diaryTag);
    renderSnapshots.dragTray = state.render;
    await shot('smoke-04-drag-tray.png');
    mark('drag-tray');
    await clickButton(page, '[data-testid="drag-tray-close"]');
    await expect(page.locator('[data-testid="drag-tray-modal"]')).toHaveCount(0);

    // ---------- 4. 山坡滑草 1 趟：真实 UI 启动，FPV 进入/结束 ----------
    await debugCall(page, 'teleport', 18.6, -17.3, 9.4);
    await debugCall(page, 'setFacing', 0);
    await debugCall(page, 'advance', 0.15);
    state = await getState(page);
    expect(state.player.y, '应站在山坡滑草起点').toBeGreaterThan(8.5);
    expect(state.mode).toBe('onFoot');
    const starsBeforeSlide = state.stars;
    await clickButton(page, '[data-testid="touch-scan"]');
    await debugCall(page, 'advance', 0.1);
    state = await getState(page);
    expect(state.mode, '点击扫描眼后应进入滑草模式').toBe('slide');
    expect(state.slide.sliding).toBe(true);
    expect(state.view.mode, '滑草应进入防晕 FPV 第一视角').toBe('first');

    await debugCall(page, 'advance', 2.0);
    state = await getState(page);
    expect(state.mode).toBe('slide');
    expect(state.slide.progressM).toBeGreaterThan(2);
    expect(state.slide.speed).toBeGreaterThan(0);
    renderSnapshots.slideFpv = state.render;
    await shot('smoke-05-slide-fpv.png');

    await debugCall(page, 'advance', 9);
    state = await getState(page);
    expect(state.mode, '滑草结束应回到步行模式').toBe('onFoot');
    expect(state.slide.sliding).toBe(false);
    expect(state.player.x, '应滑到山脚终点附近').toBeGreaterThan(25);
    expect(state.player.z).toBeLessThan(-5.5);
    expect(state.player.y, '应已下到山脚高度').toBeLessThan(2);
    expect(state.diaryTags).toContain('完成山坡滑草');
    expect(state.view.mode, '滑草结束应恢复第三人称').toBe('third');
    expect(state.stars, '滑草不额外发星').toBe(starsBeforeSlide);
    mark('slide');

    // ---------- 5. 过山车 1 圈：真实 UI 登车，断言到站/lap/星星 ----------
    await debugCall(page, 'advance', 0.5);
    const beforeRail = await getState(page);
    const starsBeforeRail = beforeRail.stars;
    await clickButton(page, '[data-testid="touch-scan"]');
    await debugCall(page, 'advance', 0.2);
    state = await getState(page);
    expect(state.mode, '在站台点击扫描眼应登车').toBe('rail');
    expect(state.rail.riding).toBe(true);
    expect(state.rail.lapCount).toBe(0);
    expect(state.view.mode, '过山车应进入防晕 FPV 第一视角').toBe('first');

    await debugCall(page, 'advance', 10);
    state = await getState(page);
    expect(state.mode).toBe('rail');
    expect(state.rail.distanceM).toBeGreaterThan(20);
    renderSnapshots.coaster = state.render;
    await shot('smoke-06-coaster.png');

    await debugCall(page, 'advance', 45);
    state = await getState(page);
    expect(state.mode, '过山车到站应回到步行模式').toBe('onFoot');
    expect(state.rail.riding).toBe(false);
    expect(state.rail.lapCount).toBe(1);
    expect(state.rail.stationIndex).toBe(0);
    expect(state.diaryTags).toContain('完成过山车一圈');
    expect(state.stars, '到站欢呼 +1 星').toBe(starsBeforeRail + 1);
    expect(state.view.mode, '到站后恢复第三人称').toBe('third');
    mark('coaster');

    // ---------- 6. 存档写入 + 刷新恢复 ----------
    const flushed = await debugCall<boolean>(page, 'flushSave');
    expect(flushed).toBe(true);
    state = await getState(page);
    expect(state.saves.lastSavedAt).not.toBeNull();
    expect(state.saves.error).toBeNull();
    expect(state.saves.pending).toBe(false);
    const savedPayload = await debugCall<Record<string, unknown> | null>(page, 'getSaveData');
    expect(savedPayload).not.toBeNull();
    expect(savedPayload?.version).toBe(1);

    const beforeReload = {
      stars: state.stars,
      codexCount: state.codexCount,
      learned: [...state.learnedNodeIds].sort(),
      tags: [...state.diaryTags].sort(),
      outfit: state.outfit,
      tier: state.tier,
      x: state.player.x,
      z: state.player.z,
    };
    renderSnapshots.saved = state.render;
    await shot('smoke-07-saved.png');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForReady(page);
    state = await getState(page);
    expect(state.stars, '刷新后星星应恢复').toBe(beforeReload.stars);
    expect(state.codexCount, '刷新后图鉴数量应恢复').toBe(beforeReload.codexCount);
    expect([...state.learnedNodeIds].sort(), '刷新后图鉴条目应恢复').toEqual(beforeReload.learned);
    expect([...state.diaryTags].sort(), '刷新后日记标签应恢复').toEqual(beforeReload.tags);
    expect(state.outfit, '刷新后装扮应恢复').toBe(beforeReload.outfit);
    expect(state.tier, '刷新后档位应恢复').toBe(beforeReload.tier);
    expect(Math.abs(state.player.x - beforeReload.x), '刷新后玩家 x 应恢复到存档点附近').toBeLessThan(0.6);
    expect(Math.abs(state.player.z - beforeReload.z), '刷新后玩家 z 应恢复到存档点附近').toBeLessThan(0.6);
    await expect(page.locator('[data-testid="game-ui-root"]')).toHaveAttribute('data-stars', String(state.stars));
    await expect(page.locator('[data-testid="hud-star-value"]')).toHaveText(String(state.stars));
    expect(state.ready).toBe(true);
    mark('saved-reloaded');

    // ---------- 7. 全程零报错 + 60s 墙钟断言 + 产物落盘 ----------
    const elapsedMs = Date.now() - flowStart;
    const memory = await readBrowserMemory(page);
    writeArtifact('smoke-metrics.json', {
      measuredAt: new Date().toISOString(),
      environment: {
        browser: 'system Google Chrome (channel: chrome), headless, SwiftShader ANGLE',
        viewport: '1280x720',
        note: 'headless 软件渲染约 2fps；模拟时间由 advance() 以固定 1/60s 确定性推进',
      },
      elapsedMs,
      wallClockBudgetMs: 60_000,
      marks,
      finalStars: state.stars,
      finalCodexCount: state.codexCount,
      finalDiaryTags: state.diaryTags,
      saves: state.saves,
      renderSnapshots,
      browserMemory: memory,
      screenshots,
      problems,
    });

    expectNoProblems(problems);
    expect(
      elapsedMs,
      `60s 自动漫游墙钟超时：实测 ${elapsedMs}ms（阶段：${marks.map((m) => `${m.step}@${m.atMs}`).join(', ')}）`,
    ).toBeLessThan(60_000);
    await context.close();
  });

  test('负向路径：DragTray 故意答错 1 次→光晕提示、2 次→小金毛示范通关，零红叉零扣星', async ({ browser }) => {
    test.setTimeout(90_000);
    ensureArtifactsDir();
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    const problems = collectProblems(page);

    await page.goto('/?e2e=1', { waitUntil: 'domcontentloaded' });
    await waitForReady(page);
    const dragNode = readContentNode('market_buy_apple_01');

    const { promptText, answer } = await openDragTrayFromMarket(page);
    expect(promptText).toContain('正好的硬币');
    const before = await getState(page);
    expect(answer).toBeGreaterThanOrEqual(2);

    // 故意放 1 元硬币（starter 题答案 ≥ 2，必错）。用真实 pointer 拖拽放入，覆盖拖拽交互；
    // 等待 1 次错误提示，不应出现红叉/扣星。
    await dragCoinIntoTray(page, 1);
    await expect(page.locator('[data-testid="drag-tray-sum"]')).toContainText('一共 1 元');
    await clickButton(page, '[data-testid="drag-tray-submit"]');
    await expect(page.locator('[data-testid="drag-tray-glow-hint"]')).toBeVisible();
    await expect(page.locator('[data-testid="drag-tray-modal"]')).toHaveAttribute('data-hint', 'glow_target');
    await expect(page.locator('[data-testid="drag-tray-glow-hint"]')).toContainText('别着急');
    expect(await page.locator('[data-testid="drag-tray-modal"] .palette-coin.is-glowing').count(), '应有呼吸发光的硬币提示').toBeGreaterThan(0);
    await expect(page.locator('[data-testid="drag-tray-success"]')).toHaveCount(0);
    let state = await getState(page);
    expect(state.stars, '答错不扣星').toBe(before.stars);

    const modalHtmlAfterFirstMiss = await page.locator('[data-testid="drag-tray-modal"]').innerHTML();
    expect(modalHtmlAfterFirstMiss, '第 1 次未命中面板不应含红叉/错误图标').not.toMatch(/❌|✕|✖|✗/);
    expect(
      await page.locator('[data-testid="drag-tray-modal"] [class*="wrong"], [data-testid="drag-tray-modal"] [class*="error"]').count(),
      '第 1 次未命中不应出现错误样式',
    ).toBe(0);
    await capture(page, 'smoke-08-drag-tray-glow-hint.png');

    // 再次提交同一错误组合 → 第 2 次未命中进入小金毛示范（1.6s 后自动确认，或点“知道啦”）
    await clickButton(page, '[data-testid="drag-tray-submit"]');
    await expect(page.locator('[data-testid="drag-tray-demo-banner"]')).toBeVisible();
    await expect(page.locator('[data-testid="drag-tray-modal"]')).toHaveAttribute('data-hint', 'dog_fetch_demo');
    await expect(page.locator('[data-testid="drag-tray-demo-banner"]')).toContainText('小金毛叼来硬币啦');
    await expect(page.locator('[data-testid="drag-tray-success"]')).toBeVisible({ timeout: 8_000 });
    await expect(page.locator('[data-testid="drag-tray-modal"]')).toHaveAttribute('data-demo', 'true');
    await expect(page.locator('[data-testid="drag-tray-success"]')).toContainText('小金毛帮你把正好的硬币放进托盘啦');
    const rewardText = await page.locator('[data-testid="drag-tray-reward"]').innerText();
    expect(rewardText).toContain(String(dragNode.reward.star));

    state = await getState(page);
    expect(state.stars, '示范通关仍按题目奖励发星，不扣星').toBe(before.stars + dragNode.reward.star);
    expect(state.diaryTags, '示范通关也应记录题目 diaryTag（主控已修复 codex→diaryTags 同步）').toContain(dragNode.reward.diaryTag);
    const modalHtmlAfterSuccess = await page.locator('[data-testid="drag-tray-modal"]').innerHTML();
    expect(modalHtmlAfterSuccess, '全程不应出现红叉/错误图标').not.toMatch(/❌|✕|✖|✗/);
    expect(
      await page.locator('[data-testid="drag-tray-modal"] [class*="wrong"], [data-testid="drag-tray-modal"] [class*="error"]').count(),
    ).toBe(0);
    await capture(page, 'smoke-09-drag-tray-demo-success.png');
    await clickButton(page, '[data-testid="drag-tray-close"]');
    await expect(page.locator('[data-testid="drag-tray-modal"]')).toHaveCount(0);

    expectNoProblems(problems);
    await context.close();
  });
});
