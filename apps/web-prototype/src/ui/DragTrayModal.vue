<script setup lang="ts">
/**
 * DragTrayModal（T14）：实物化硬币拖拽算数操作台。
 * - 硬币面额 / 题面来自 QuestionInstance（由 packages/content 题库 JSON 生成）；
 * - 支持 Pointer Events 拖拽（触控 + 鼠标）与原生按钮点击 / 键盘备选；
 * - 提交走 LearningService.submitAnswer：未命中不出红叉、不扣分：
 *   第 1 次 → glow_target 呼吸光晕并高亮目标硬币；
 *   第 2 次 → dog_fetch_demo 小金毛示范并自动确认正确硬币组合（completeDemo）；
 * - 犹豫 6 秒（默认阈值）自动触发同样的提示；命中 / 示范确认后奖励星星一次，可下一题或关闭。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { IAudioCue } from '@island/core/ports';
import type { HintAction } from '@island/core/types';
import type { DifficultyTier, QuestionInstance } from '@island/core/types';
import { DEFAULT_LEARNING_NODES, DEFAULT_DRAG_TRAY_NODE_ID, createDefaultLearningService } from './learningContent';
import {
  DragTrayController,
  type DragTrayCompletePayload,
  type DragTrayLearning,
  type DragTrayOutcome,
  type DragTrayRewardEvent,
  type DragTraySnapshot,
} from './dragTray';
import type { UiStore } from './uiState';

const props = withDefaults(
  defineProps<{
    open?: boolean;
    question?: QuestionInstance | null;
    learning?: DragTrayLearning | null;
    tier?: DifficultyTier;
    audio?: IAudioCue | null;
    store?: UiStore | null;
    hesitationThresholdMs?: number;
    /** 小金毛示范自动确认延迟（ms）；设为 0 可关闭自动确认（仅手动确认）。 */
    autoConfirmDemoMs?: number;
    /** 内部兜底 LearningService 使用的题库（默认 packages/content 全量节点）。 */
    contentNodes?: typeof DEFAULT_LEARNING_NODES | null;
  }>(),
  {
    open: false,
    question: null,
    learning: null,
    tier: undefined,
    audio: null,
    store: null,
    hesitationThresholdMs: 6000,
    autoConfirmDemoMs: 1600,
    contentNodes: null,
  },
);

const emit = defineEmits<{
  (event: 'update:open', open: boolean): void;
  (event: 'close'): void;
  (event: 'complete', payload: DragTrayCompletePayload): void;
  (event: 'next', question: QuestionInstance): void;
  (event: 'star-awarded', payload: { nodeId: string; stars: number; via: 'hit' | 'demo' }): void;
  (event: 'hint', payload: { nodeId: string; hint: HintAction; trigger: 'miss' | 'hesitation' }): void;
  (event: 'demo-start', payload: { nodeId: string; demoCoins: readonly number[] }): void;
}>();

const fallbackLearning = createDefaultLearningService({
  seed: 20241224,
  nodes: props.contentNodes ?? DEFAULT_LEARNING_NODES,
});
const effectiveLearning = computed<DragTrayLearning>(
  () => props.learning ?? (fallbackLearning as unknown as DragTrayLearning),
);

const fallbackTier = ref<DifficultyTier>('starter_6_7');
const localQuestion = ref<QuestionInstance | null>(null);
const snap = ref<DragTraySnapshot | null>(null);
const completedPayload = ref<DragTrayCompletePayload | null>(null);

let controller: DragTrayController | null = null;
let hesitationTimer: ReturnType<typeof setInterval> | null = null;
let lastTickAt = 0;
let demoTimer: ReturnType<typeof setTimeout> | null = null;
let suppressClickTimer: ReturnType<typeof setTimeout> | null = null;
let listenersBound = false;

const trayRef = ref<HTMLElement | null>(null);
const drag = reactive({
  active: false,
  moved: false,
  denomination: 0,
  pointerId: -1,
  startX: 0,
  startY: 0,
  x: 0,
  y: 0,
  overTray: false,
});
let suppressClick = false;

const coins = computed<readonly number[]>(() => snap.value?.coins ?? []);
const tray = computed(() => snap.value?.tray ?? []);
const isLocked = computed(() => {
  const value = snap.value;
  if (!value) return true;
  return value.phase === 'correct' || value.hintLevel === 'dog_fetch_demo';
});
const paletteLocked = computed(() => isLocked.value || !props.open);
const canSubmit = computed(() => !!snap.value && !isLocked.value && tray.value.length > 0);
const isDemoPending = computed(() => snap.value?.hintLevel === 'dog_fetch_demo' && snap.value?.phase === 'answering');
const isGlowHint = computed(() => snap.value?.hintLevel === 'glow_target' && snap.value?.phase === 'answering');
const isCorrect = computed(() => snap.value?.phase === 'correct');
const showTraySum = computed(() => tray.value.length > 0);

function effectiveTier(): DifficultyTier {
  return props.tier ?? snap.value?.tier ?? props.question?.tier ?? 'starter_6_7';
}

function currentQuestion(): QuestionInstance {
  return (
    localQuestion.value ??
    props.question ??
    effectiveLearning.value.buildNext(DEFAULT_DRAG_TRAY_NODE_ID, effectiveTier())
  );
}

function syncSnapshot(): void {
  snap.value = controller ? controller.snapshot : null;
}

function clearHesitationTimer(): void {
  if (hesitationTimer !== null) {
    clearInterval(hesitationTimer);
    hesitationTimer = null;
  }
}

function clearDemoTimer(): void {
  if (demoTimer !== null) {
    clearTimeout(demoTimer);
    demoTimer = null;
  }
}

function startHesitationTimer(): void {
  clearHesitationTimer();
  if (typeof window === 'undefined' || typeof setInterval !== 'function') return;
  lastTickAt = Date.now();
  hesitationTimer = setInterval(() => {
    if (!controller || !props.open) return;
    const now = Date.now();
    const delta = Math.max(0, now - lastTickAt);
    lastTickAt = now;
    if (delta <= 0) return;
    const before = controller.snapshot;
    const evaluation = controller.tick(delta);
    if (evaluation) {
      emit('hint', {
        nodeId: before.nodeId,
        hint: evaluation.action,
        trigger: evaluation.trigger,
      });
      if (evaluation.action === 'glow_target') safePlay('sfx_gentle_hint', 'sfx');
    }
    syncSnapshot();
  }, 200);
}

function scheduleDemoConfirm(): void {
  clearDemoTimer();
  if (props.autoConfirmDemoMs <= 0) return;
  if (typeof window === 'undefined') return;
  demoTimer = setTimeout(() => {
    demoTimer = null;
    if (!controller || !props.open) return;
    const current = controller.snapshot;
    if (current.phase === 'answering' && current.hintLevel === 'dog_fetch_demo') {
      confirmDemo();
    }
  }, props.autoConfirmDemoMs);
}

function safePlay(cueId: string, channel: 'bgm' | 'sfx' | 'voice', volume?: number): void {
  try {
    props.audio?.play(cueId, volume === undefined ? { channel } : { channel, volume });
  } catch {
    // 音频异常不影响交互
  }
}

function handleReward(event: DragTrayRewardEvent): void {
  if (props.store && event.starsAwarded > 0) {
    props.store.addStars(event.starsAwarded, `dragTray:${event.nodeId}:${event.via}`);
  }
  emit('star-awarded', { nodeId: event.nodeId, stars: event.starsAwarded, via: event.via });
}

function buildController(question: QuestionInstance): void {
  clearHesitationTimer();
  clearDemoTimer();
  completedPayload.value = null;
  controller = new DragTrayController({
    learning: effectiveLearning.value,
    question,
    tier: effectiveTier(),
    onReward: handleReward,
    hesitationThresholdMs: props.hesitationThresholdMs,
  });
  syncSnapshot();
}

function startSession(question?: QuestionInstance | null): void {
  const nextQuestion = question ?? currentQuestion();
  localQuestion.value = nextQuestion;
  buildController(nextQuestion);
  if (!props.open) return;
  safePlay(nextQuestion.promptVoiceKey, 'voice');
  startHesitationTimer();
}

function stopSession(): void {
  clearHesitationTimer();
  clearDemoTimer();
  cancelDrag();
}

function handleCompleted(current: DragTraySnapshot): void {
  clearHesitationTimer();
  clearDemoTimer();
  const outcome: DragTrayOutcome | null = controller?.currentOutcome ?? null;
  const payload: DragTrayCompletePayload = {
    nodeId: current.nodeId,
    via: current.demoUsed ? 'demo' : 'hit',
    starsAwarded: current.starsAwarded,
    reward: outcome?.reward ?? null,
    demoUsed: current.demoUsed,
    selectedValues: outcome?.selectedValues ?? current.tray.map((coin) => coin.denomination),
    promptText: current.promptText,
  };
  completedPayload.value = payload;
  safePlay(current.demoUsed ? 'sfx_puppy_demo' : 'sfx_star', 'sfx');
  emit('complete', payload);
}

// ---------------- 交互 ----------------

function addCoin(denomination: number): void {
  if (!controller || !props.open || isLocked.value) return;
  if (!controller.addCoin(denomination)) return;
  safePlay('sfx_coin_drop', 'sfx', 0.8);
  syncSnapshot();
}

function removeCoin(coinId: string): void {
  if (!controller || isLocked.value) return;
  if (!controller.removeCoin(coinId)) return;
  safePlay('sfx_coin_remove', 'sfx', 0.8);
  syncSnapshot();
}

function clearTray(): void {
  if (!controller || isLocked.value) return;
  if (!controller.clearTray()) return;
  syncSnapshot();
}

function submit(): void {
  if (!controller || !props.open || isLocked.value) return;
  const before = controller.snapshot;
  const result = controller.submit();
  syncSnapshot();
  if (result.judged.correct || controller.snapshot.phase === 'correct') {
    // 通关状态变化由 watch(snap) 统一触发 complete 事件
    return;
  }
  const hint = result.judged.hint;
  if (hint) {
    emit('hint', { nodeId: before.nodeId, hint, trigger: 'miss' });
    safePlay(hint === 'dog_fetch_demo' ? 'sfx_puppy_demo' : 'sfx_gentle_hint', 'sfx');
  }
}

function requestDemo(): void {
  if (!controller || !props.open || isCorrect.value) return;
  const wasDemo = controller.snapshot.hintLevel === 'dog_fetch_demo';
  const next = controller.requestDemo();
  syncSnapshot();
  if (!wasDemo && next.hintLevel === 'dog_fetch_demo') {
    emit('hint', { nodeId: next.nodeId, hint: 'dog_fetch_demo', trigger: 'miss' });
    emit('demo-start', { nodeId: next.nodeId, demoCoins: next.demoCoins ?? [] });
    safePlay('sfx_puppy_demo', 'sfx');
  }
}

function confirmDemo(): void {
  if (!controller || !props.open) return;
  const outcome = controller.confirmDemo();
  if (!outcome) return;
  clearDemoTimer();
  syncSnapshot();
}

function nextQuestion(): void {
  if (!controller) return;
  const next = controller.nextQuestion();
  if (!next) return;
  localQuestion.value = next;
  completedPayload.value = null;
  syncSnapshot();
  startHesitationTimer();
  safePlay(next.promptVoiceKey, 'voice');
  emit('next', next);
}

function close(): void {
  stopSession();
  if (props.open) emit('update:open', false);
  emit('close');
}

function replayPrompt(): void {
  const current = snap.value;
  if (!current) return;
  safePlay(current.promptVoiceKey, 'voice');
}

// ---------------- Pointer Events 拖拽 ----------------

function pointInTray(clientX: number, clientY: number): boolean {
  const element = trayRef.value;
  if (!element) return false;
  const rect = element.getBoundingClientRect();
  return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
}

function bindDragListeners(): void {
  if (listenersBound || typeof window === 'undefined') return;
  listenersBound = true;
  window.addEventListener('pointermove', onDragMove, { passive: false });
  window.addEventListener('pointerup', onDragEnd);
  window.addEventListener('pointercancel', onDragEnd);
}

function unbindDragListeners(): void {
  if (!listenersBound || typeof window === 'undefined') return;
  listenersBound = false;
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', onDragEnd);
  window.removeEventListener('pointercancel', onDragEnd);
}

function onCoinPointerDown(event: PointerEvent, denomination: number): void {
  if (paletteLocked.value) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  drag.active = true;
  drag.moved = false;
  drag.denomination = denomination;
  drag.pointerId = event.pointerId;
  drag.startX = event.clientX;
  drag.startY = event.clientY;
  drag.x = event.clientX;
  drag.y = event.clientY;
  drag.overTray = false;
}

function onDragMove(event: PointerEvent): void {
  if (!drag.active) return;
  if (drag.pointerId !== event.pointerId) return;
  const dx = event.clientX - drag.startX;
  const dy = event.clientY - drag.startY;
  if (!drag.moved && Math.hypot(dx, dy) < 6) return;
  drag.moved = true;
  drag.x = event.clientX;
  drag.y = event.clientY;
  drag.overTray = pointInTray(event.clientX, event.clientY);
  if (event.cancelable) event.preventDefault();
}

function onDragEnd(event: PointerEvent): void {
  if (!drag.active) return;
  if (drag.pointerId !== event.pointerId) return;
  const wasMoved = drag.moved;
  const overTray = drag.overTray || pointInTray(event.clientX, event.clientY);
  const denomination = drag.denomination;
  cancelDrag();
  if (wasMoved) {
    // 拖拽释放：阻止随后触发的 click 重复加币
    suppressClick = true;
    if (suppressClickTimer !== null) clearTimeout(suppressClickTimer);
    suppressClickTimer = setTimeout(() => {
      suppressClick = false;
      suppressClickTimer = null;
    }, 120);
    if (overTray) addCoin(denomination);
  }
}

function cancelDrag(): void {
  drag.active = false;
  drag.moved = false;
  drag.overTray = false;
  drag.pointerId = -1;
}

function onCoinClick(denomination: number): void {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  addCoin(denomination);
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && props.open) {
    event.preventDefault();
    close();
  }
}

// ---------------- 响应式联动 ----------------

watch(
  () => props.open,
  (isOpen, wasOpen) => {
    if (isOpen) {
      bindDragListeners();
      startSession();
    } else if (wasOpen) {
      stopSession();
    }
  },
  { immediate: true },
);

watch(
  () => props.question,
  (question) => {
    if (!question) return;
    if (!props.open) {
      localQuestion.value = question;
      return;
    }
    if (localQuestion.value && question === localQuestion.value) return;
    startSession(question);
  },
);

watch(
  () => props.tier,
  () => {
    if (props.open) startSession();
  },
);

watch(snap, (next, previous) => {
  if (!next || !props.open) return;
  if (next.phase === 'answering' && next.hintLevel === 'dog_fetch_demo' && previous?.hintLevel !== 'dog_fetch_demo') {
    emit('demo-start', { nodeId: next.nodeId, demoCoins: next.demoCoins ?? [] });
    scheduleDemoConfirm();
  }
  if (next.phase !== 'answering' || next.hintLevel !== 'dog_fetch_demo') {
    if (next.phase === 'correct') clearDemoTimer();
  }
  if (next.correct && !previous?.correct) {
    handleCompleted(next);
  }
  if (next.phase === 'correct') clearHesitationTimer();
});

onMounted(() => {
  bindDragListeners();
  if (typeof window !== 'undefined') window.addEventListener('keydown', onKeyDown);
});

onBeforeUnmount(() => {
  stopSession();
  unbindDragListeners();
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeyDown);
  if (suppressClickTimer !== null) {
    clearTimeout(suppressClickTimer);
    suppressClickTimer = null;
  }
});

defineExpose({
  close,
  nextQuestion,
  submit,
  requestDemo,
  confirmDemo,
  replayPrompt,
  addCoin,
  removeCoin,
  clearTray,
  getSnapshot: (): DragTraySnapshot | null => snap.value,
  getCompleted: (): DragTrayCompletePayload | null => completedPayload.value,
});
</script>

<template>
  <div
    v-if="open && snap"
    class="drag-root"
    data-testid="drag-tray-modal"
    :data-phase="snap.phase"
    :data-hint="snap.hintLevel"
    :data-demo="snap.demoUsed ? 'true' : 'false'"
  >
    <div class="drag-backdrop" aria-hidden="true" />
    <section class="drag-dialog" role="dialog" aria-modal="true" aria-label="小集市硬币托盘">
      <header class="drag-head">
        <div class="drag-title-wrap">
          <span class="drag-eyebrow">小集市 · 硬币托盘</span>
          <h2 class="drag-title">把正好的硬币放进托盘</h2>
        </div>
        <button type="button" class="icon-btn" data-testid="drag-tray-close-icon" aria-label="关闭硬币托盘" @click="close">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" />
          </svg>
        </button>
      </header>

      <div class="prompt-row">
        <p class="drag-prompt" data-testid="drag-tray-prompt">{{ snap.promptText }}</p>
        <button type="button" class="voice-btn" data-testid="drag-tray-prompt-voice" aria-label="再听一遍题目" @click="replayPrompt">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 9.5h3.6L12 5.5v13l-4.4-4H4Z" fill="currentColor" />
            <path d="M15.2 8.6c1.8 1.9 1.8 4.9 0 6.8M17.8 6c3.2 3.2 3.2 8.8 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
          再听一遍
        </button>
      </div>

      <!-- 托盘 -->
      <div
        ref="trayRef"
        class="tray"
        :class="{ 'is-over': drag.active && drag.moved && drag.overTray, 'is-glowing': isGlowHint }"
        data-testid="drag-tray"
        role="group"
        aria-label="硬币托盘：拖入或点选硬币，也可点击托盘里的硬币放回"
      >
        <div v-if="tray.length === 0" class="tray-empty">
          <span class="tray-empty-icon" aria-hidden="true">👛</span>
          <span>把硬币拖到这里，或者点一下硬币放进来</span>
        </div>
        <div v-else class="tray-coins">
          <button
            v-for="(coin, index) in tray"
            :key="coin.id"
            type="button"
            class="coin tray-coin"
            :class="[`coin-${coin.denomination}`, { 'is-demo': coin.id.startsWith('demo-') }]"
            :data-testid="`tray-coin-${index}`"
            :data-denomination="coin.denomination"
            :disabled="isLocked"
            :aria-label="`${coin.denomination} 元硬币，点击放回`"
            @click="removeCoin(coin.id)"
          >
            <span class="coin-face">{{ coin.denomination }}</span>
            <span class="coin-unit">元</span>
          </button>
        </div>
        <div v-if="showTraySum" class="tray-sum" data-testid="drag-tray-sum" aria-live="polite">
          托盘里一共 <strong>{{ snap.sum }}</strong> 元
          <span v-if="!isLocked" class="tray-tip">（点硬币可以放回）</span>
        </div>
      </div>

      <!-- 提示条：只给温暖的光晕 / 示范 -->
      <div v-if="isGlowHint" class="hint-banner glow" data-testid="drag-tray-glow-hint" role="status">
        <span class="hint-spark" aria-hidden="true">✨</span>
        <span>别着急～看看会发光的硬币，它们能帮上忙哦。</span>
      </div>

      <!-- 硬币面板 -->
      <div class="coin-palette" role="group" aria-label="硬币面板：点一下或拖进托盘" :class="{ 'is-locked': paletteLocked }">
        <button
          v-for="denomination in coins"
          :key="denomination"
          type="button"
          class="coin palette-coin"
          :class="[
            `coin-${denomination}`,
            {
              'is-glowing': !isLocked && isGlowHint && snap.glowDenominations.includes(denomination),
              'is-dim': isLocked || isDemoPending,
            },
          ]"
          :data-testid="`coin-${denomination}`"
          :data-denomination="denomination"
          :disabled="paletteLocked"
          :aria-label="`${denomination} 元硬币：点击放入托盘，或拖进托盘`"
          @pointerdown="onCoinPointerDown($event, denomination)"
          @click="onCoinClick(denomination)"
        >
          <span class="coin-face">{{ denomination }}</span>
          <span class="coin-unit">元</span>
        </button>
      </div>

      <!-- 兜底按钮区 -->
      <div v-if="!isCorrect" class="action-row">
        <button type="button" class="ghost-btn" data-testid="drag-tray-clear" :disabled="tray.length === 0 || isLocked" @click="clearTray">
          清空托盘
        </button>
        <button
          type="button"
          class="ghost-btn demo-request"
          data-testid="drag-tray-demo"
          :disabled="isLocked"
          @click="requestDemo"
        >
          🐶 请小金毛帮忙
        </button>
        <button
          type="button"
          class="primary-btn"
          data-testid="drag-tray-submit"
          :disabled="!canSubmit"
          @click="submit"
        >
          放好啦，确认！
        </button>
      </div>

      <!-- 小金毛示范 -->
      <div v-if="isDemoPending" class="demo-banner" data-testid="drag-tray-demo-banner" role="status" aria-live="polite">
        <svg class="demo-dog" viewBox="0 0 96 72" aria-hidden="true">
          <ellipse cx="34" cy="36" rx="20" ry="18" fill="#ffe2b8" stroke="#0d0d0d" stroke-width="2.6" />
          <path d="M15 34c-7-5-8-14-3-17 5-2 10 3 12 9M53 34c7-5 8-14 3-17-5-2-10 3-12 9" fill="#f4c88c" stroke="#0d0d0d" stroke-width="2.6" stroke-linejoin="round" />
          <circle cx="27" cy="36" r="2.8" fill="#0d0d0d" />
          <circle cx="41" cy="36" r="2.8" fill="#0d0d0d" />
          <ellipse cx="34" cy="43" rx="3.6" ry="2.8" fill="#0d0d0d" />
          <path d="M34 46v4M29 51c3 2.6 7 2.6 10 0" fill="none" stroke="#0d0d0d" stroke-width="2.4" stroke-linecap="round" />
          <path d="M14 39c-5 3-6 9-2 13 3-5 4-7 5-13Z" fill="#e5484d" />
          <rect x="58" y="40" width="30" height="18" rx="8" fill="#10a37f" stroke="#0d0d0d" stroke-width="2.6" />
          <circle cx="66" cy="47" r="5.5" fill="#ffd65a" stroke="#0d0d0d" stroke-width="2" />
          <circle cx="78" cy="47" r="4.5" fill="#ffd65a" stroke="#0d0d0d" stroke-width="2" />
        </svg>
        <div class="demo-text">
          <p class="demo-title">小金毛叼来硬币啦！</p>
          <p class="demo-desc">它正在把正好的硬币放进托盘……</p>
          <div class="demo-coins" data-testid="drag-tray-demo-coins" aria-label="小金毛示范的硬币组合">
            <span v-for="(coin, index) in snap.demoCoins ?? []" :key="`demo-${index}`" class="demo-coin">
              {{ coin }} 元
            </span>
          </div>
        </div>
        <button type="button" class="primary-btn small" data-testid="drag-tray-demo-confirm" @click="confirmDemo">
          知道啦
        </button>
      </div>

      <!-- 成功 -->
      <div v-if="isCorrect" class="success-panel" data-testid="drag-tray-success" role="status" aria-live="polite">
        <div class="success-stars" aria-hidden="true">
          <span>⭐</span>
          <span class="star-big">⭐</span>
          <span>⭐</span>
        </div>
        <p class="success-title">太棒了，一分不差！</p>
        <p class="success-desc">
          {{ snap.demoUsed ? '小金毛帮你把正好的硬币放进托盘啦，下次你也一定可以！' : '你找到了正好的硬币组合！' }}
        </p>
        <p v-if="snap.starsAwarded > 0" class="success-reward" data-testid="drag-tray-reward">
          获得 <strong>{{ snap.starsAwarded }}</strong> 颗星星
        </p>
        <div class="action-row">
          <button type="button" class="primary-btn" data-testid="drag-tray-next" @click="nextQuestion">再玩一题</button>
          <button type="button" class="ghost-btn" data-testid="drag-tray-close" @click="close">收下星星</button>
        </div>
      </div>
    </section>

    <!-- 拖拽中的硬币幽灵 -->
    <div
      v-if="drag.active && drag.moved"
      class="coin-ghost"
      :class="`coin-${drag.denomination}`"
      data-testid="coin-ghost"
      :style="{ left: `${drag.x}px`, top: `${drag.y}px` }"
      aria-hidden="true"
    >
      <span class="coin-face">{{ drag.denomination }}</span>
      <span class="coin-unit">元</span>
    </div>
  </div>
</template>

<style scoped>
.drag-root {
  position: fixed;
  inset: 0;
  z-index: 70;
  pointer-events: auto;
  display: grid;
  place-items: center;
  padding: 14px;
  font-family: "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  color: #0d0d0d;
}

.drag-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(240, 246, 252, 0.82);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}

.drag-dialog {
  position: relative;
  width: min(520px, 100%);
  max-height: calc(100vh - 28px);
  overflow-y: auto;
  padding: 16px 18px 18px;
  border-radius: 28px;
  background: #ffffff;
  border: 1.5px solid #e9edf4;
  box-shadow: 0 24px 60px rgba(13, 13, 13, 0.18);
  touch-action: manipulation;
}

.drag-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.drag-eyebrow {
  display: inline-block;
  font-size: 12px;
  font-weight: 800;
  color: #10a37f;
  letter-spacing: 0.04em;
}

.drag-title {
  margin: 2px 0 0;
  font-size: 20px;
  font-weight: 800;
  line-height: 1.25;
}

.icon-btn {
  flex: none;
  width: 48px;
  height: 48px;
  border-radius: 50%;
  border: none;
  background: #f2f4f8;
  color: #6e6e80;
  display: grid;
  place-items: center;
  cursor: pointer;
  touch-action: manipulation;
}
.icon-btn svg {
  width: 19px;
  height: 19px;
}
.icon-btn:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 2px;
}

.prompt-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin: 10px 0 12px;
}

.drag-prompt {
  flex: 1;
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.5;
  color: #1f2430;
}

.voice-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 44px;
  padding: 6px 10px;
  border-radius: 14px;
  border: 1.5px solid #d7e6fb;
  background: #f4f9ff;
  color: #1d5fbf;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
  white-space: nowrap;
  touch-action: manipulation;
}
.voice-btn svg {
  width: 18px;
  height: 18px;
}
.voice-btn:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 2px;
}

/* ---------------- 托盘 ---------------- */
.tray {
  position: relative;
  min-height: 118px;
  padding: 12px;
  border-radius: 22px;
  border: 2.5px dashed #b9c6d8;
  background: linear-gradient(180deg, #f8fbff 0%, #eef5fd 100%);
  transition: border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.tray.is-over {
  border-color: #10a37f;
  background: #ecfbf6;
  box-shadow: 0 0 0 5px rgba(16, 163, 127, 0.18);
}

.tray.is-glowing {
  border-color: #ffb020;
  animation: tray-breathe 1.6s ease-in-out infinite;
}

@keyframes tray-breathe {
  0%,
  100% {
    box-shadow: 0 0 0 3px rgba(255, 176, 32, 0.16);
  }
  50% {
    box-shadow: 0 0 0 9px rgba(255, 176, 32, 0.3);
  }
}

.tray-empty {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: #6e6e80;
  text-align: center;
}

.tray-empty-icon {
  font-size: 20px;
}

.tray-coins {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 56px;
}

.tray-sum {
  font-size: 13px;
  font-weight: 700;
  color: #1f2430;
}
.tray-sum strong {
  font-size: 16px;
  color: #0b7a60;
}
.tray-tip {
  font-weight: 500;
  color: #6e6e80;
  font-size: 12px;
}

/* ---------------- 硬币视觉 ---------------- */
.coin {
  position: relative;
  display: inline-flex;
  align-items: baseline;
  justify-content: center;
  gap: 1px;
  width: 64px;
  height: 64px;
  border-radius: 50%;
  border: none;
  padding: 0;
  cursor: pointer;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
  user-select: none;
  -webkit-user-select: none;
  font-family: inherit;
  transition: transform 0.12s ease, box-shadow 0.16s ease, opacity 0.16s ease;
  align-items: center;
  box-shadow:
    0 4px 0 #b9a25a,
    0 8px 16px rgba(13, 13, 13, 0.14),
    inset 0 0 0 4px rgba(255, 255, 255, 0.45);
  background: radial-gradient(circle at 32% 28%, #fff6cf 0%, #ffd65a 55%, #e9b93a 100%);
  color: #6b4a00;
}

.coin:active {
  transform: scale(0.94) translateY(2px);
}

.coin:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 3px;
}

.coin:disabled {
  cursor: default;
}

.coin-1 {
  background: radial-gradient(circle at 32% 28%, #ffffff 0%, #e8edf3 55%, #c3ccd8 100%);
  color: #4a5568;
  box-shadow:
    0 4px 0 #9aa6b5,
    0 8px 16px rgba(13, 13, 13, 0.12),
    inset 0 0 0 4px rgba(255, 255, 255, 0.55);
}
.coin-2 {
  background: radial-gradient(circle at 32% 28%, #fff4cf 0%, #ffd65a 55%, #e9b93a 100%);
  color: #6b4a00;
}
.coin-5 {
  background: radial-gradient(circle at 32% 28%, #fff1dc 0%, #f7b267 55%, #d98a2b 100%);
  color: #5c3200;
  box-shadow:
    0 4px 0 #b06f1f,
    0 8px 16px rgba(13, 13, 13, 0.14),
    inset 0 0 0 4px rgba(255, 255, 255, 0.42);
}
.coin-10 {
  background: radial-gradient(circle at 32% 28%, #fff0e2 0%, #ffc08a 55%, #e08a4a 100%);
  color: #5e2c00;
  box-shadow:
    0 4px 0 #b56832,
    0 8px 16px rgba(13, 13, 13, 0.14),
    inset 0 0 0 4px rgba(255, 255, 255, 0.42);
}

.coin-face {
  font-size: 24px;
  font-weight: 900;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.coin-unit {
  font-size: 11px;
  font-weight: 800;
}

.coin-palette {
  display: flex;
  justify-content: center;
  gap: 16px;
  padding: 14px 8px 10px;
}

.palette-coin {
  width: 76px;
  height: 76px;
}
.palette-coin .coin-face {
  font-size: 28px;
}
.palette-coin.is-glowing {
  animation: coin-glow 1.5s ease-in-out infinite;
  box-shadow:
    0 0 0 4px rgba(255, 176, 32, 0.55),
    0 0 26px rgba(255, 176, 32, 0.7),
    0 4px 0 #b9a25a;
}
.palette-coin.is-dim {
  opacity: 0.45;
}

/* 只做光晕 / 亮度呼吸，不改变元素几何尺寸（避免触控目标漂移与自动化点击不稳定）。 */
@keyframes coin-glow {
  0%,
  100% {
    box-shadow:
      0 0 0 3px rgba(255, 176, 32, 0.45),
      0 0 14px rgba(255, 176, 32, 0.5),
      0 4px 0 #b9a25a;
    filter: brightness(1);
  }
  50% {
    box-shadow:
      0 0 0 7px rgba(255, 176, 32, 0.65),
      0 0 30px rgba(255, 176, 32, 0.85),
      0 4px 0 #b9a25a;
    filter: brightness(1.08);
  }
}

@keyframes coin-breathe {
  0%,
  100% {
    transform: scale(1);
  }
  50% {
    transform: scale(1.08);
  }
}

.coin-ghost {
  position: fixed;
  z-index: 80;
  pointer-events: none;
  transform: translate(-50%, -50%) scale(1.1) rotate(-6deg);
  opacity: 0.95;
  display: inline-flex;
  align-items: center;
  gap: 1px;
  width: 76px;
  height: 76px;
  border-radius: 50%;
  background: radial-gradient(circle at 32% 28%, #fff6cf 0%, #ffd65a 55%, #e9b93a 100%);
  color: #6b4a00;
  box-shadow: 0 10px 24px rgba(13, 13, 13, 0.24);
  justify-content: center;
}
.coin-ghost.coin-1 {
  background: radial-gradient(circle at 32% 28%, #ffffff 0%, #e8edf3 55%, #c3ccd8 100%);
  color: #4a5568;
}
.coin-ghost.coin-5 {
  background: radial-gradient(circle at 32% 28%, #fff1dc 0%, #f7b267 55%, #d98a2b 100%);
  color: #5c3200;
}
.coin-ghost.coin-10 {
  background: radial-gradient(circle at 32% 28%, #fff0e2 0%, #ffc08a 55%, #e08a4a 100%);
  color: #5e2c00;
}

/* ---------------- 提示 / 示范 / 成功 ---------------- */
.hint-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  padding: 9px 12px;
  border-radius: 16px;
  font-size: 13px;
  font-weight: 700;
}
.hint-banner.glow {
  background: #fff8e8;
  border: 1.5px solid #ffe0a8;
  color: #96560a;
}
.hint-spark {
  font-size: 16px;
  animation: coin-breathe 1.5s ease-in-out infinite;
  display: inline-block;
}

.action-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 10px;
}

.primary-btn {
  min-height: 56px;
  padding: 10px 22px;
  border-radius: 18px;
  border: none;
  background: linear-gradient(160deg, #10a37f 0%, #0d8a6b 100%);
  color: #ffffff;
  font-size: 16px;
  font-weight: 800;
  cursor: pointer;
  box-shadow: 0 8px 18px rgba(16, 163, 127, 0.3);
  touch-action: manipulation;
  transition: transform 0.12s ease, opacity 0.12s ease;
}
.primary-btn:active {
  transform: scale(0.97);
}
.primary-btn:disabled {
  opacity: 0.45;
  cursor: default;
  box-shadow: none;
}
.primary-btn:focus-visible {
  outline: 3px solid #1d5fbf;
  outline-offset: 2px;
}
.primary-btn.small {
  min-height: 48px;
  padding: 8px 16px;
  font-size: 14px;
  flex: none;
}

.ghost-btn {
  min-height: 48px;
  padding: 8px 14px;
  border-radius: 16px;
  border: 1.5px solid #e2e6ee;
  background: #ffffff;
  color: #3c3c4a;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
}
.ghost-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.ghost-btn:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 2px;
}
.ghost-btn.demo-request {
  border-color: #ffe0b3;
  background: #fff9ef;
  color: #a65c00;
  margin-right: auto;
}

.demo-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 20px;
  background: #fff9ef;
  border: 1.5px solid #ffe0b3;
}

.demo-dog {
  flex: none;
  width: 74px;
  height: 56px;
}

.demo-text {
  flex: 1;
  min-width: 0;
}

.demo-title {
  margin: 0;
  font-size: 15px;
  font-weight: 800;
  color: #8a4d00;
}

.demo-desc {
  margin: 2px 0 4px;
  font-size: 12px;
  color: #6e6e80;
}

.demo-coins {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.demo-coin {
  font-size: 12px;
  font-weight: 800;
  padding: 2px 8px;
  border-radius: 999px;
  background: #fff0d9;
  color: #8a4d00;
  border: 1px solid #ffd699;
}

.success-panel {
  margin-top: 12px;
  padding: 14px 14px 12px;
  border-radius: 22px;
  background: linear-gradient(180deg, #fffdf5 0%, #f3fbf7 100%);
  border: 1.5px solid #ffe39a;
  text-align: center;
  animation: success-pop 0.3s ease;
}

@keyframes success-pop {
  0% {
    transform: scale(0.94);
    opacity: 0;
  }
  100% {
    transform: scale(1);
    opacity: 1;
  }
}

.success-stars {
  display: flex;
  justify-content: center;
  gap: 8px;
  font-size: 22px;
  line-height: 1;
}
.success-stars .star-big {
  font-size: 32px;
  animation: coin-breathe 1.4s ease-in-out infinite;
}

.success-title {
  margin: 6px 0 2px;
  font-size: 20px;
  font-weight: 900;
}

.success-desc {
  margin: 0;
  font-size: 13px;
  color: #6e6e80;
  line-height: 1.5;
}

.success-reward {
  margin: 6px 0 0;
  font-size: 14px;
  font-weight: 700;
  color: #a65c00;
}
.success-reward strong {
  font-size: 20px;
}

.success-panel .action-row {
  justify-content: center;
  margin-top: 12px;
}

@media (max-width: 420px) {
  .drag-dialog {
    padding: 12px 12px 14px;
    border-radius: 24px;
  }
  .drag-title {
    font-size: 18px;
  }
  .drag-prompt {
    font-size: 15px;
  }
  .coin-palette {
    gap: 10px;
  }
  .palette-coin {
    width: 68px;
    height: 68px;
  }
  .tray-coin {
    width: 56px;
    height: 56px;
  }
  .tray-coin .coin-face {
    font-size: 20px;
  }
  .primary-btn {
    flex: 1;
  }
}
</style>
