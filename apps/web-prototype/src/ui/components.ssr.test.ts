/**
 * Vue 组件 SSR 冒烟测试（不依赖 @vue/test-utils / jsdom）：
 * 用 vue/server-renderer 渲染全部 UI 组件，确认模板可编译、data-testid 完整、
 * 词条来自题库 JSON、且 HUD 不包含任何饥饿 / 体力数值条。
 * 浏览器端的真实交互（Pointer 拖拽、投影定位、入夜过渡）由 Playwright 实机验证覆盖。
 */
import { describe, expect, it } from 'vitest';
import { createSSRApp, type Component } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { LearningService, SeededRandom } from '@island/core/learning';
import type { IClock } from '@island/core/ports';
import type { QuestionInstance } from '@island/core/types';
import { DEFAULT_LEARNING_NODES } from './learningContent';
import { createUiStore } from './uiState';
import { createDemoDiarySummary, createEmptyDiarySummary, normalizeDiarySummary } from './diarySummary';
import HudOverlay from './HudOverlay.vue';
import TouchControls from './TouchControls.vue';
import HeroMoodHint from './HeroMoodHint.vue';
import ScannerEyeOverlay from './ScannerEyeOverlay.vue';
import DragTrayModal from './DragTrayModal.vue';
import ParentalGateModal from './ParentalGateModal.vue';
import DiarySummaryModal from './DiarySummaryModal.vue';
import GameUiRoot from './GameUiRoot.vue';

async function render(component: Component, props: Record<string, unknown> = {}): Promise<string> {
  const app = createSSRApp(component, props);
  app.config.warnHandler = () => undefined;
  return renderToString(app);
}

const fakeClock: IClock = { nowMs: () => 1_700_000_000_000, todayIndex: () => 20_000 };

function createLearning(): LearningService {
  return new LearningService({
    nodes: DEFAULT_LEARNING_NODES,
    random: new SeededRandom(7),
    clock: fakeClock,
  });
}

describe('HudOverlay (SSR)', () => {
  it('shows only stars, view toggle and parent lock — no hunger / energy bars', async () => {
    const html = await render(HudOverlay, { stars: 5, viewMode: 'third' });
    expect(html).toContain('data-testid="hud-overlay"');
    expect(html).toContain('data-testid="hud-star-count"');
    expect(html).toMatch(/data-testid="hud-star-value"[^>]*>5</);
    expect(html).toContain('data-testid="hud-view-toggle"');
    expect(html).toContain('data-testid="hud-parent-lock"');
    expect(html).toContain('第三人称');
    expect(html).not.toMatch(/饥饿|饱食|体力|精力|progress|进度条/);
    expect(html).not.toContain('role="progressbar"');

    const firstPerson = await render(HudOverlay, { stars: -3, viewMode: 'first' });
    expect(firstPerson).toMatch(/data-testid="hud-star-value"[^>]*>0</);
    expect(firstPerson).toContain('第一人称');

    const noLock = await render(HudOverlay, { stars: 1, showParentLock: false });
    expect(noLock).not.toContain('data-testid="hud-parent-lock"');
  });
});

describe('HeroMoodHint (SSR)', () => {
  it('renders anthropomorphic hints from life.presentation without numeric bars', async () => {
    const yawn = await render(HeroMoodHint, {
      presentation: { mood: 'low_energy', directive: 'yawn', suppressed: false },
    });
    expect(yawn).toContain('data-testid="hero-mood-hint"');
    expect(yawn).toContain('data-directive="yawn"');
    expect(yawn).toContain('波比打了个大哈欠');
    expect(yawn).not.toMatch(/\d+\s*%|progressbar|进度条/);

    const bowl = await render(HeroMoodHint, {
      presentation: { mood: 'low_satiety', directive: 'dog_brings_bowl', suppressed: false },
    });
    expect(bowl).toContain('data-directive="dog_brings_bowl"');
    expect(bowl).toContain('小金毛叼着饭碗来啦');

    const orange = await render(HeroMoodHint, {
      presentation: { mood: 'low_both', directive: 'chest_light_orange', suppressed: false },
    });
    expect(orange).toContain('data-directive="chest_light_orange"');
    expect(orange).toContain('橙色');

    const halo = await render(HeroMoodHint, {
      presentation: { mood: 'replenished', directive: 'full_halo', suppressed: false },
    });
    expect(halo).toContain('data-directive="full_halo"');
    expect(halo).toContain('满满的活力');

    const none = await render(HeroMoodHint, {
      presentation: { mood: 'content', directive: 'none', suppressed: false },
    });
    expect(none).not.toContain('data-testid="hero-mood-hint"');

    const suppressed = await render(HeroMoodHint, {
      presentation: { mood: 'low_energy', directive: 'yawn', suppressed: false },
      suppressed: true,
    });
    expect(suppressed).not.toContain('data-testid="hero-mood-hint"');
  });
});

describe('TouchControls (SSR)', () => {
  it('renders a floating joystick and at most 3 action buttons with stable test ids', async () => {
    const html = await render(TouchControls);
    expect(html).toContain('data-testid="touch-controls"');
    expect(html).toContain('data-testid="touch-joystick-zone"');
    expect(html).toContain('data-testid="touch-scan"');
    expect(html).toContain('data-testid="touch-jump"');
    expect(html).toContain('data-testid="touch-capsule"');
    const actionButtons = html.match(/class="action-btn/g) ?? [];
    expect(actionButtons.length).toBeLessThanOrEqual(3);
    expect(actionButtons.length).toBe(3);
    expect(html).toContain('扫描眼');
    expect(html).toContain('跳跃');
    expect(html).toContain('万能胶囊');

    const fewer = await render(TouchControls, { showCapsule: false, showScan: false });
    expect(fewer).not.toContain('data-testid="touch-scan"');
    expect(fewer).not.toContain('data-testid="touch-capsule"');
    expect(fewer).toContain('data-testid="touch-jump"');
  });
});

describe('ScannerEyeOverlay (SSR)', () => {
  it('renders a combined hanzi / pinyin / english card from content JSON and discovers the codex', async () => {
    const store = createUiStore();
    const learning = createLearning();
    const html = await render(ScannerEyeOverlay, {
      activeTarget: 'SM_Market_Apple',
      targets: [{ targetName: 'SM_Market_Apple', worldPosition: [1, 2, 3] }],
      learning,
      store,
      tier: 'starter_6_7',
    });
    expect(html).toContain('data-testid="scanner-overlay"');
    expect(html).toContain('data-testid="scanner-card"');
    expect(html).toContain('data-testid="scanner-label-market_apple_hanzi_01"');
    expect(html).toContain('data-testid="scanner-label-market_apple_pinyin_01"');
    expect(html).toContain('data-testid="scanner-label-market_apple_english_01"');
    expect(html).toContain('苹果');
    expect(html).toContain('píng guǒ');
    expect(html).toContain('apple');
    expect(html).toContain('data-testid="scanner-speak-market_apple_english_01"');
    expect(html).toContain('data-testid="scanner-prompt"');
    expect(html).toContain('data-testid="scanner-choice-market_apple_hanzi_01-0"');
    expect(html).toContain('data-testid="scanner-demo-market_apple_hanzi_01"');
    expect(html).toContain('听一听它叫什么');
    expect(html).toContain('data-testid="scanner-close"');
    expect(html).toContain('data-testid="scanner-toast"');
    // 首次扫描自动点亮图鉴并奖励星星（每个节点 1 颗）
    expect(store.state.stars).toBe(3);
    expect(store.state.codex.map((entry) => entry.word).sort()).toEqual(['apple', 'píng guǒ', '苹果'].sort());
  });

  it('renders the puppy scanner target and stays safe with unknown or empty targets', async () => {
    const store = createUiStore();
    const puppyHtml = await render(ScannerEyeOverlay, {
      activeTarget: 'SK_GoldenPuppy',
      targets: [{ targetName: 'SK_GoldenPuppy', worldPosition: { x: 0, y: 1, z: 2 } }],
      learning: createLearning(),
      store,
    });
    expect(puppyHtml).toContain('data-testid="scanner-label-home_puppy_english_01"');
    expect(puppyHtml).toContain('puppy');
    expect(store.state.stars).toBe(1);

    const unknown = await render(ScannerEyeOverlay, {
      activeTarget: 'SM_Unknown',
      learning: createLearning(),
      store: createUiStore(),
    });
    expect(unknown).toContain('data-testid="scanner-overlay"');
    expect(unknown).not.toContain('data-testid="scanner-card"');

    const empty = await render(ScannerEyeOverlay, { activeTarget: null });
    expect(empty).not.toContain('data-testid="scanner-card"');
  });
});

describe('DragTrayModal (SSR)', () => {
  function question(): QuestionInstance {
    const learning = createLearning();
    const base = learning.buildNext('market_buy_apple_01', 'starter_6_7');
    return { ...base, params: { ...base.params, answer: 6, coins: [1, 2, 5] } };
  }

  it('renders real-denomination coins, tray, submit, hint and demo controls from QuestionInstance', async () => {
    const html = await render(DragTrayModal, {
      open: true,
      question: question(),
      learning: createLearning(),
      store: createUiStore(),
      tier: 'starter_6_7',
    });
    expect(html).toContain('data-testid="drag-tray-modal"');
    expect(html).toContain('data-testid="drag-tray-prompt"');
    expect(html).toContain('data-testid="coin-1"');
    expect(html).toContain('data-testid="coin-2"');
    expect(html).toContain('data-testid="coin-5"');
    expect(html).toContain('data-testid="drag-tray"');
    expect(html).toContain('data-testid="drag-tray-submit"');
    expect(html).toContain('data-testid="drag-tray-clear"');
    expect(html).toContain('data-testid="drag-tray-demo"');
    expect(html).toContain('data-testid="drag-tray-close-icon"');
    expect(html).toContain('苹果');
    expect(html).not.toContain('iPhone');
    expect(html).not.toMatch(/红叉|答错了|扣分/);
    expect(html).toContain('data-phase="answering"');
    expect(html).toContain('data-hint="none"');
  });

  it('renders nothing when closed', async () => {
    const html = await render(DragTrayModal, {
      open: false,
      question: question(),
      learning: createLearning(),
    });
    expect(html).not.toContain('data-testid="drag-tray-modal"');
  });
});

describe('ParentalGateModal (SSR)', () => {
  it('renders a deterministic two-digit arithmetic challenge and lock countdown placeholder', async () => {
    let randomIndex = 0;
    const values = [0.2, 0.4, 0.1];
    const html = await render(ParentalGateModal, {
      open: true,
      random: () => values[randomIndex++ % values.length] ?? 0,
      nowMs: () => 1_000,
    });
    expect(html).toContain('data-testid="parental-gate-modal"');
    expect(html).toContain('data-testid="parental-challenge"');
    expect(html).toContain('26 + 42 = ?');
    expect(html).toContain('data-testid="parental-answer"');
    expect(html).toContain('data-testid="parental-submit"');
    expect(html).toContain('data-testid="parental-attempts"');
    expect(html).toContain('还有 3 次机会');
    expect(html).toContain('data-testid="parental-close"');
    expect(html).not.toContain('data-testid="parental-settings"');
  });

  it('renders nothing when closed', async () => {
    const html = await render(ParentalGateModal, { open: false });
    expect(html).not.toContain('data-testid="parental-gate-modal"');
  });
});

describe('DiarySummaryModal (SSR)', () => {
  it('marks demo data explicitly and shows section test ids', async () => {
    const html = await render(DiarySummaryModal, { open: true, data: createDemoDiarySummary() });
    expect(html).toContain('data-testid="diary-summary-modal"');
    expect(html).toContain('data-testid="diary-demo-badge"');
    expect(html).toContain('演示数据');
    expect(html).toContain('data-testid="diary-new-words-count"');
    expect(html).toContain('data-testid="diary-stars-count"');
    expect(html).toContain('data-testid="diary-safety-habits"');
    expect(html).toContain('data-testid="diary-habit-traffic"');
    expect(html).toContain('data-testid="diary-confirm"');
    expect(html).toContain('data-demo="true"');
  });

  it('renders an honest empty state without fabricated numbers', async () => {
    const html = await render(DiarySummaryModal, { open: true, data: createEmptyDiarySummary('12 月 24 日') });
    expect(html).toContain('data-testid="diary-empty"');
    expect(html).toContain('今天还没有探险记录');
    expect(html).not.toContain('data-testid="diary-new-words"');
    expect(html).not.toContain('data-testid="diary-stars"');
    expect(html).not.toContain('data-testid="diary-demo-badge"');
    expect(html).toContain('data-source="empty"');
    expect(html).toContain('12 月 24 日');
  });

  it('renders session data, saving / saved / error states', async () => {
    const data = normalizeDiarySummary({
      newWords: [{ word: 'apple', subject: 'english', nodeId: 'market_apple_english_01' }],
      starsEarned: 4,
      safetyHabits: [{ id: 'traffic', label: '过马路先看红绿灯', done: true }],
    });
    const html = await render(DiarySummaryModal, { open: true, data, saved: true, savedSlot: 'B' });
    expect(html).toContain('data-testid="diary-saved"');
    expect(html).toContain('存档槽 B');
    expect(html).not.toContain('data-testid="diary-demo-badge"');
    expect(html).toContain('apple');
    expect(html).toContain('过马路先看红绿灯');

    const saving = await render(DiarySummaryModal, { open: true, data, saving: true });
    expect(saving).toContain('data-testid="diary-saving"');

    const error = await render(DiarySummaryModal, { open: true, data, saveError: '日记暂时没有写进小保险箱，稍后再试一次就好。' });
    expect(error).toContain('data-testid="diary-save-error"');

    const closed = await render(DiarySummaryModal, { open: false, data });
    expect(closed).not.toContain('data-testid="diary-summary-modal"');
  });
});

describe('GameUiRoot (SSR composition root)', () => {
  it('mounts HUD, touch controls and scanner overlay from a single component', async () => {
    const store = createUiStore();
    const learning = createLearning();
    const html = await render(GameUiRoot, {
      store,
      learning,
      scanTargets: [{ targetName: 'SM_Market_Apple', worldPosition: [1, 2, 3] }],
    });
    expect(html).toContain('data-testid="game-ui-root"');
    expect(html).toContain('data-testid="hud-overlay"');
    expect(html).toContain('data-testid="touch-controls"');
    expect(html).toContain('data-testid="scanner-overlay"');
    expect(html).not.toContain('data-testid="scanner-card"');
    expect(html).not.toContain('data-testid="drag-tray-modal"');
    expect(html).not.toContain('data-testid="parental-gate-modal"');
    expect(html).not.toContain('data-testid="diary-summary-modal"');
    expect(html).not.toMatch(/饥饿|饱食|体力|精力/);
  });

  it('can hide HUD / touch controls and renders optional scanner + life hints', async () => {
    const store = createUiStore({ stars: 2 });
    const html = await render(GameUiRoot, {
      store,
      learning: createLearning(),
      showHud: false,
      showTouchControls: false,
      activeTarget: undefined,
      scanTargets: [],
    });
    expect(html).toContain('data-testid="game-ui-root"');
    expect(html).not.toContain('data-testid="hud-overlay"');
    expect(html).not.toContain('data-testid="touch-controls"');
  });
});
