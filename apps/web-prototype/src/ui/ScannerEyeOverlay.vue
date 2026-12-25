<script setup lang="ts">
/**
 * ScannerEyeOverlay（T13）：波比“好奇扫描眼”标签卡。
 * - 将扫描目标（targetName + 世界坐标）用相机投影到屏幕 2D，在物体上方弹出立体的拼音 / 汉字 / 英文标签卡；
 * - 词条、题面、选项全部来自 packages/content 题库 JSON（经 LearningService / ScannerController），组件内不硬编码词条；
 * - 同一目标可并列展示多学科标签（SM_Market_Apple → 汉字 苹果 / 拼音 píng guǒ / 英文 apple）；
 * - 提交方式：朗读、兜底点选、小金毛示范；首次收录图鉴并奖励星星，答错只给 glow_target / dog_fetch_demo 提示（零红叉、不扣分）；
 * - 无目标 / 未知目标 / 无相机时安全降级，不抛错。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import type { Camera } from 'three';
import type { IAudioCue } from '@island/core/ports';
import { matchKeywords } from '@island/core/learning';
import type {
  DifficultyTier,
  HintAction,
  LearningNodeV2,
} from '@island/core/types';
import { DEFAULT_LEARNING_NODES, createDefaultLearningService } from './learningContent';
import {
  SUBJECT_BADGE,
  ScannerController,
  deriveScannerTargets,
  type ScannerCardInfo,
  type ScannerFeedback,
  type ScannerLabel,
  type ScannerLearning,
  type ScannerTarget,
} from './scannerCatalog';
import {
  clampCardPosition,
  projectWorldToScreen,
  type ViewportSize,
  type WorldPositionInput,
} from './sceneProjection';
import { createUiStore, type UiStore } from './uiState';

export interface ScanTargetPosition {
  targetName: string;
  worldPosition: WorldPositionInput;
}

interface LabelFeedback {
  correct: boolean;
  isNew: boolean;
  starsAwarded: number;
  hint: HintAction | null;
  message: string;
}

const props = withDefaults(
  defineProps<{
    /** 用于把世界坐标投影到屏幕的相机（缺失时标签卡居中显示，保证安全可用）。 */
    camera?: Camera | null;
    /** 场景中可扫描目标及其世界坐标（应包含 assets.target 同名目标）。 */
    targets?: readonly ScanTargetPosition[];
    /** 当前扫描的目标名（v-model:activeTarget）；为空时隐藏标签卡。 */
    activeTarget?: string | null;
    /** 题库节点来源；缺省使用 packages/content/nodes/*.json。 */
    nodes?: readonly LearningNodeV2[] | Readonly<Record<string, LearningNodeV2>> | null;
    learning?: ScannerLearning | null;
    store?: UiStore | null;
    tier?: DifficultyTier;
    audio?: IAudioCue | null;
    /** 视口尺寸（缺省读取 window.innerWidth / innerHeight 并响应 resize）。 */
    viewport?: ViewportSize | null;
    /** 首次打开是否自动点读并收录图鉴（默认 true，对应“首次扫描自动点亮图鉴”）。 */
    autoDiscover?: boolean;
    /** 打开时是否自动播放第一条词条的朗读语音。 */
    autoSpeak?: boolean;
  }>(),
  {
    camera: null,
    targets: () => [],
    activeTarget: null,
    nodes: null,
    learning: null,
    store: null,
    tier: 'starter_6_7',
    audio: null,
    viewport: null,
    autoDiscover: true,
    autoSpeak: true,
  },
);

const emit = defineEmits<{
  (event: 'update:activeTarget', targetName: string | null): void;
  (event: 'close'): void;
  (event: 'discovered', feedback: ScannerFeedback): void;
  (event: 'star-awarded', payload: { nodeId: string; stars: number }): void;
  (event: 'hint', payload: { nodeId: string; hint: HintAction }): void;
  (event: 'speak', payload: { nodeId: string; targetName: string; subject: string; word: string; voiceKey: string }): void;
  (event: 'select-label', nodeId: string): void;
}>();

const CARD_HALF_WIDTH = 156;
// 首帧尚未测量真实卡片高度时，按最大安全高度（max-height 上限 520）预留，避免初帧把卡片放到底部后溢出视口。
const CARD_HEIGHT = 520;
const FALLBACK_VIEWPORT: ViewportSize = { width: 1024, height: 768 };

// 独立使用时的安全兜底（主控通常会注入共享 store / learning）
const fallbackStore = createUiStore();
const fallbackLearning = createDefaultLearningService({ seed: 20241224 });
const effectiveStore = computed<UiStore>(() => props.store ?? fallbackStore);
const effectiveLearning = computed<ScannerLearning>(() =>
  (props.learning ?? (fallbackLearning as unknown as ScannerLearning)),
);
const contentNodes = computed(() => props.nodes ?? DEFAULT_LEARNING_NODES);
const scannerTargets = computed<ScannerTarget[]>(() => deriveScannerTargets(contentNodes.value));

let controller: ScannerController | null = null;
let rafId: number | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let loopActive = false;
let lastSyncedTarget: string | null = null;
const localTarget = ref<string | null>(null);

const card = ref<ScannerCardInfo | null>(null);
const cardEl = ref<HTMLElement | null>(null);
const cardVisible = ref(false);
const activeLabelId = ref<string | null>(null);
const activeChoices = ref<string[]>([]);
const feedback = reactive<Record<string, LabelFeedback>>({});
const toast = ref<{ text: string; tone: 'new' | 'info' } | null>(null);
const screen = reactive<{ x: number; y: number; placement: 'above' | 'below' }>({
  x: 0,
  y: 0,
  placement: 'above',
});
const currentViewport = ref<ViewportSize>({ ...FALLBACK_VIEWPORT });

const activeLabel = computed<ScannerLabel | null>(() => {
  const currentCard = card.value;
  if (!currentCard) return null;
  const found = currentCard.labels.find((label) => label.nodeId === activeLabelId.value);
  return found ?? currentCard.labels[0] ?? null;
});

const activeFeedback = computed<LabelFeedback | null>(() => {
  const label = activeLabel.value;
  if (!label) return null;
  return feedback[label.nodeId] ?? null;
});

const activePrompt = computed(() => {
  const currentCard = card.value;
  const label = activeLabel.value;
  if (!currentCard || !label) return '';
  return currentCard.prompts[label.nodeId] ?? '';
});

const activeGlowWord = computed(() => {
  if (activeFeedback.value?.hint !== 'glow_target') return null;
  return activeLabel.value?.word ?? null;
});

function resolveViewport(): ViewportSize {
  if (props.viewport) {
    return { width: Math.max(1, props.viewport.width), height: Math.max(1, props.viewport.height) };
  }
  if (typeof window !== 'undefined') {
    return { width: Math.max(1, window.innerWidth), height: Math.max(1, window.innerHeight) };
  }
  return { ...FALLBACK_VIEWPORT };
}

function findTargetPosition(targetName: string): ScanTargetPosition | undefined {
  return props.targets.find((target) => target.targetName === targetName);
}

function updateProjection(): void {
  const currentCard = card.value;
  if (!currentCard) {
    cardVisible.value = false;
    return;
  }
  const viewport = resolveViewport();
  currentViewport.value = viewport;
  const target = findTargetPosition(currentCard.targetName);
  let pointX = viewport.width / 2;
  let pointY = viewport.height * 0.56;

  if (target && props.camera) {
    let projected;
    try {
      projected = projectWorldToScreen(target.worldPosition as WorldPositionInput, props.camera, viewport);
    } catch {
      projected = null;
    }
    if (projected) {
      if (!projected.inFront) {
        // 目标在相机身后：不把标签卡贴在屏幕上误导孩子。
        cardVisible.value = false;
        return;
      }
      pointX = projected.x;
      pointY = projected.y;
    }
  }

  // 用真实渲染尺寸做钳制：标签数量 / 提示 / 选项变化时卡片高度会变，避免卡片被顶出屏幕。
  const measuredWidth = cardEl.value?.offsetWidth && cardEl.value.offsetWidth > 0 ? cardEl.value.offsetWidth : CARD_HALF_WIDTH * 2;
  const measuredHeight = cardEl.value?.offsetHeight && cardEl.value.offsetHeight > 0 ? cardEl.value.offsetHeight : CARD_HEIGHT;
  const placement = clampCardPosition(
    { x: pointX, y: pointY, ndcX: 0, ndcY: 0, ndcZ: 0, inFront: true, onScreen: true },
    viewport,
    {
      halfWidth: measuredWidth / 2,
      cardHeight: measuredHeight,
      offsetY: 20,
      padding: 10,
    },
  );
  screen.x = placement.x;
  screen.y = placement.y;
  screen.placement = placement.placement;
  cardVisible.value = true;
}

function clearFeedback(): void {
  for (const key of Object.keys(feedback)) delete feedback[key];
}

function clearToast(): void {
  if (toastTimer !== null) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  toast.value = null;
}

function showToast(text: string, tone: 'new' | 'info' = 'new'): void {
  clearToast();
  toast.value = { text, tone };
  if (typeof window !== 'undefined' && typeof setTimeout === 'function') {
    toastTimer = setTimeout(() => {
      toastTimer = null;
      toast.value = null;
    }, 2600);
  }
}

function refreshActiveChoices(): void {
  const currentCard = card.value;
  const labelId = activeLabelId.value;
  if (!controller || !currentCard || !labelId) {
    activeChoices.value = [];
    return;
  }
  try {
    const question = controller.getQuestion(labelId);
    activeChoices.value = [...question.choices];
  } catch {
    activeChoices.value = [];
  }
}

function applyFeedback(result: ScannerFeedback): void {
  feedback[result.nodeId] = {
    correct: result.correct,
    isNew: result.isNew,
    starsAwarded: result.starsAwarded,
    hint: result.hint,
    message: result.correct
      ? result.isNew
        ? result.usedDemo
          ? `小金毛示范啦！新收录 +${result.starsAwarded} 颗星`
          : `新收录！+${result.starsAwarded} 颗星`
        : result.usedDemo
          ? '小金毛示范啦，这个词已经收录进图鉴了'
          : '已经收录进图鉴啦'
      : result.hint === 'dog_fetch_demo'
        ? '小金毛跑来叼来正确答案啦，看看它的示范吧！'
        : '再听一听，看看会发光的选项哦～',
  };
  if (result.isNew) {
    emit('discovered', result);
    emit('star-awarded', { nodeId: result.nodeId, stars: result.starsAwarded });
  }
  if (!result.correct && result.hint) {
    emit('hint', { nodeId: result.nodeId, hint: result.hint });
  }
}

function playVoice(label: ScannerLabel): void {
  const voiceKey = label.promptVoiceByTier[props.tier] ?? '';
  if (voiceKey) {
    try {
      props.audio?.play(voiceKey, { channel: 'voice' });
    } catch {
      // 音频缺失 / 未解锁时静默忽略
    }
  }
  emit('speak', {
    nodeId: label.nodeId,
    targetName: label.targetName,
    subject: label.subject,
    word: label.word,
    voiceKey,
  });
}

function selectLabel(nodeId: string): void {
  if (!card.value?.labels.some((label) => label.nodeId === nodeId)) return;
  activeLabelId.value = nodeId;
  refreshActiveChoices();
  emit('select-label', nodeId);
}

/** 朗读按钮：提交正确的词条（首次收录并奖励星星），同时播放预录配音（缺失时占位提示音）。 */
function speakLabel(nodeId: string): void {
  const label = card.value?.labels.find((item) => item.nodeId === nodeId);
  if (!label || !controller) return;
  selectLabel(nodeId);
  const result = controller.read(nodeId);
  if (result) applyFeedback(result);
  playVoice(label);
}

/** 兜底点选：答对收录发星，答错只给发光提示（零红叉、不扣分）。 */
function chooseOption(nodeId: string, choiceIndex: number): void {
  if (!controller) return;
  selectLabel(nodeId);
  const result = controller.choose(nodeId, choiceIndex);
  if (!result) return;
  applyFeedback(result);
  if (result.correct) {
    try {
      props.audio?.play('sfx_star', { channel: 'sfx' });
    } catch {
      // 忽略
    }
    const label = card.value?.labels.find((item) => item.nodeId === nodeId);
    if (label) playVoice(label);
  } else {
    try {
      props.audio?.play('sfx_gentle_hint', { channel: 'sfx' });
    } catch {
      // 忽略
    }
  }
}

/** 小金毛示范：调用 completeDemo，收录图鉴并奖励星星。 */
function demoLabel(nodeId: string): void {
  if (!controller) return;
  selectLabel(nodeId);
  const result = controller.demo(nodeId);
  if (!result) return;
  applyFeedback(result);
  try {
    props.audio?.play('sfx_puppy_demo', { channel: 'sfx' });
  } catch {
    // 忽略
  }
}

function optionIsGlowing(choice: string): boolean {
  const label = activeLabel.value;
  if (!label || !activeGlowWord.value) return false;
  return matchKeywords(choice, label.acceptKeywords, label.fuzzyThreshold).matched;
}

function close(): void {
  controller?.close();
  localTarget.value = null;
  lastSyncedTarget = null;
  card.value = null;
  cardVisible.value = false;
  clearFeedback();
  clearToast();
  activeLabelId.value = null;
  activeChoices.value = [];
  if (props.activeTarget !== null) emit('update:activeTarget', null);
  emit('close');
}

function syncActive(override?: string | null): void {
  if (!controller) {
    card.value = null;
    return;
  }
  const targetName =
    override !== undefined ? override : (props.activeTarget ?? localTarget.value);
  if (targetName !== null && targetName === lastSyncedTarget && card.value) {
    updateProjection();
    return;
  }
  lastSyncedTarget = targetName;
  if (!targetName) {
    controller.close();
    card.value = null;
    cardVisible.value = false;
    clearFeedback();
    clearToast();
    activeLabelId.value = null;
    activeChoices.value = [];
    return;
  }
  const opened = controller.open(targetName);
  if (!opened) {
    // 未知目标：安全空态
    card.value = null;
    cardVisible.value = false;
    return;
  }
  clearFeedback();
  clearToast();
  card.value = opened;
  activeLabelId.value = opened.labels[0]?.nodeId ?? null;

  if (props.autoDiscover) {
    const results = controller.discoverActive();
    let newCount = 0;
    let stars = 0;
    for (const result of results) {
      applyFeedback(result);
      if (result.isNew) {
        newCount += 1;
        stars += result.starsAwarded;
      }
    }
    for (const label of opened.labels) {
      if (feedback[label.nodeId]) continue;
      feedback[label.nodeId] = {
        correct: true,
        isNew: false,
        starsAwarded: 0,
        hint: null,
        message: '已经收录进图鉴啦',
      };
    }
    if (newCount > 0) {
      showToast(`新收录 ${newCount} 个词条 · +${stars} 颗星`, 'new');
    }
  }

  refreshActiveChoices();
  updateProjection();
  const primary = opened.labels[0];
  if (primary && props.autoSpeak) playVoice(primary);
}

function rebuildController(): void {
  controller = new ScannerController({
    targets: scannerTargets.value,
    learning: effectiveLearning.value,
    store: effectiveStore.value,
    tier: props.tier,
    nowMs: () => Date.now(),
  });
  lastSyncedTarget = null;
  if (props.activeTarget ?? localTarget.value) syncActive();
  else {
    card.value = null;
    cardVisible.value = false;
  }
}

function handleResize(): void {
  updateProjection();
}

function startLoop(): void {
  if (loopActive) return;
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
  loopActive = true;
  const step = (): void => {
    if (!loopActive) return;
    if (card.value) updateProjection();
    rafId = window.requestAnimationFrame(step);
  };
  rafId = window.requestAnimationFrame(step);
}

function stopLoop(): void {
  loopActive = false;
  if (rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
    window.cancelAnimationFrame(rafId);
  }
  rafId = null;
}

watch(
  [scannerTargets, effectiveLearning, effectiveStore, () => props.tier],
  () => {
    rebuildController();
  },
  { immediate: true },
);

watch(
  () => props.activeTarget,
  () => {
    syncActive();
  },
);

watch(activeLabelId, () => {
  refreshActiveChoices();
});

watch(
  () => props.viewport,
  () => {
    updateProjection();
  },
  { deep: true },
);

onMounted(() => {
  currentViewport.value = resolveViewport();
  if (props.activeTarget) updateProjection();
  startLoop();
  if (typeof window !== 'undefined') window.addEventListener('resize', handleResize);
});

onBeforeUnmount(() => {
  loopActive = false;
  stopLoop();
  clearToast();
  if (typeof window !== 'undefined') window.removeEventListener('resize', handleResize);
  controller?.close();
});

defineExpose({
  /** 打开指定目标（未知目标安全返回 false）。 */
  open(targetName: string): boolean {
    if (!controller) rebuildController();
    if (!controller) return false;
    const opened = controller.open(targetName);
    if (!opened) {
      card.value = null;
      cardVisible.value = false;
      return false;
    }
    localTarget.value = targetName;
    lastSyncedTarget = null;
    if (props.activeTarget !== targetName) emit('update:activeTarget', targetName);
    syncActive(targetName);
    return true;
  },
  close,
  refresh: updateProjection,
  getCard: (): ScannerCardInfo | null => (controller ? controller.getCard() : null),
  getActiveTarget: (): ScannerTarget | null => (controller ? controller.getActiveTarget() : null),
});
</script>

<template>
  <div
    class="scanner-layer"
    data-testid="scanner-overlay"
    :data-active-target="card ? card.targetName : ''"
    :data-visible="cardVisible && card ? 'true' : 'false'"
  >
    <section
        v-if="card && cardVisible"
        ref="cardEl"
        class="scanner-card"
        :class="[`placement-${screen.placement}`]"
        :style="{ left: `${Math.round(screen.x)}px`, top: `${Math.round(screen.y)}px` }"
        data-testid="scanner-card"
        :data-target="card.targetName"
        role="dialog"
        aria-label="扫描眼标签卡"
      >
        <header class="scanner-head">
          <span class="scanner-eyebrow">
            <svg viewBox="0 0 24 24" class="eyebrow-icon" aria-hidden="true">
              <path d="M2.5 12c2.5-4 5.6-6 9.5-6s7 2 9.5 6c-2.5 4-5.6 6-9.5 6s-7-2-9.5-6Z" fill="none" stroke="currentColor" stroke-width="2" />
              <circle cx="12" cy="12" r="3" fill="currentColor" />
            </svg>
            好奇扫描眼
          </span>
          <span v-if="toast" class="scanner-toast" data-testid="scanner-toast" role="status">{{ toast.text }}</span>
          <button type="button" class="scanner-close" data-testid="scanner-close" aria-label="关闭扫描标签卡" @click="close">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" />
            </svg>
          </button>
        </header>

        <div class="scanner-labels" role="list">
          <div
            v-for="label in card.labels"
            :key="label.nodeId"
            class="scanner-label"
            :class="[`subject-${label.subject}`, { 'is-active': label.nodeId === activeLabel?.nodeId }]"
            role="listitem"
            :data-testid="`scanner-label-${label.nodeId}`"
            :data-subject="label.subject"
            :data-new="feedback[label.nodeId]?.isNew ? 'true' : 'false'"
          >
            <button
              type="button"
              class="label-main"
              :aria-label="`${SUBJECT_BADGE[label.subject]}：${label.word}，点击查看`"
              @click="selectLabel(label.nodeId)"
            >
              <span class="subject-badge">{{ SUBJECT_BADGE[label.subject] }}</span>
              <span class="label-word">{{ label.word }}</span>
            </button>
            <span v-if="feedback[label.nodeId]?.isNew" class="new-chip" :data-testid="`scanner-new-${label.nodeId}`">
              +{{ feedback[label.nodeId]?.starsAwarded }} ⭐
            </span>
            <span v-else-if="feedback[label.nodeId]?.correct" class="done-chip">已收录</span>
            <button
              type="button"
              class="speak-btn"
              :data-testid="`scanner-speak-${label.nodeId}`"
              :aria-label="`朗读 ${label.word}`"
              @click="speakLabel(label.nodeId)"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 9.5h3.6L12 5.5v13l-4.4-4H4Z" fill="currentColor" />
                <path d="M15.2 8.6c1.8 1.9 1.8 4.9 0 6.8M17.8 6c3.2 3.2 3.2 8.8 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
              </svg>
              <span>朗读</span>
            </button>
          </div>
        </div>

        <p v-if="activePrompt" class="scanner-prompt" data-testid="scanner-prompt">{{ activePrompt }}</p>

        <div v-if="activeLabel" class="scanner-choices" role="group" aria-label="听示范点选跟读">
          <button
            v-for="(choice, index) in activeChoices"
            :key="`${activeLabel.nodeId}-${index}`"
            type="button"
            class="choice-btn"
            :class="{ 'is-glowing': optionIsGlowing(choice) }"
            :data-testid="`scanner-choice-${activeLabel.nodeId}-${index}`"
            @click="chooseOption(activeLabel.nodeId, index)"
          >
            {{ choice }}
          </button>
        </div>

        <p
          v-if="activeFeedback"
          class="scanner-feedback"
          :class="{ 'is-hint': activeFeedback.correct === false }"
          data-testid="scanner-hint"
          :data-hint="activeFeedback.hint ?? ''"
          aria-live="polite"
        >
          {{ activeFeedback.message }}
        </p>

        <footer v-if="activeLabel" class="scanner-foot">
          <button
            type="button"
            class="demo-btn"
            :class="{ 'is-urgent': activeFeedback?.hint === 'dog_fetch_demo' }"
            :data-testid="`scanner-demo-${activeLabel.nodeId}`"
            @click="demoLabel(activeLabel.nodeId)"
          >
            <span class="demo-icon" aria-hidden="true">🐶</span>
            请小金毛示范
          </button>
        </footer>
    </section>
  </div>
</template>

<style scoped>
.scanner-layer {
  position: absolute;
  inset: 0;
  z-index: 26;
  pointer-events: none;
  font-family: "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  color: #0d0d0d;
}

.scanner-card {
  position: absolute;
  width: min(312px, calc(100vw - 20px));
  max-height: min(72vh, 560px);
  overflow-y: auto;
  padding: 10px 12px 12px;
  border-radius: 24px;
  background: linear-gradient(165deg, #ffffff 0%, #f7fbff 100%);
  border: 1.5px solid #e4eefb;
  box-shadow:
    0 18px 44px rgba(13, 13, 13, 0.18),
    0 2px 0 rgba(255, 255, 255, 0.9) inset;
  pointer-events: auto;
  transform-origin: bottom center;
  touch-action: manipulation;
}

.scanner-card.placement-above {
  transform: translate(-50%, -100%);
}
.scanner-card.placement-below {
  transform: translate(-50%, 0);
  transform-origin: top center;
}

.scanner-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.scanner-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 800;
  color: #10a37f;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.eyebrow-icon {
  width: 16px;
  height: 16px;
}

.scanner-toast {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  font-weight: 800;
  color: #a65c00;
  background: #fff4dd;
  border-radius: 999px;
  padding: 3px 8px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: center;
}

.scanner-close {
  margin-left: auto;
  flex: none;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  border: none;
  background: #f1f3f7;
  color: #6e6e80;
  display: grid;
  place-items: center;
  cursor: pointer;
  touch-action: manipulation;
}
.scanner-close svg {
  width: 18px;
  height: 18px;
}
.scanner-close:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 2px;
}

.scanner-labels {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scanner-label {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 6px 6px 10px;
  border-radius: 16px;
  border: 1.5px solid #ececf1;
  background: #ffffff;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
}

.scanner-label.is-active {
  border-color: #10a37f;
  box-shadow: 0 4px 14px rgba(16, 163, 127, 0.14);
}

.scanner-label.subject-hanzi.is-active {
  border-color: #e39b2d;
  box-shadow: 0 4px 14px rgba(227, 155, 45, 0.16);
}
.scanner-label.subject-pinyin.is-active {
  border-color: #10a37f;
}
.scanner-label.subject-english.is-active {
  border-color: #2f6fe0;
  box-shadow: 0 4px 14px rgba(47, 111, 224, 0.14);
}

.label-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 48px;
  padding: 2px 4px;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
  color: inherit;
  touch-action: manipulation;
}
.label-main:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 2px;
  border-radius: 10px;
}

.subject-badge {
  flex: none;
  font-size: 10px;
  font-weight: 800;
  padding: 2px 6px;
  border-radius: 6px;
  background: #f2f2f5;
  color: #6e6e80;
  letter-spacing: 0.02em;
}
.subject-hanzi .subject-badge {
  background: #fff0d9;
  color: #a65c00;
}
.subject-pinyin .subject-badge {
  background: #dff7ef;
  color: #0b7a60;
}
.subject-english .subject-badge {
  background: #e3eeff;
  color: #1d5fbf;
}

.label-word {
  min-width: 0;
  font-weight: 800;
  line-height: 1.2;
  overflow-wrap: anywhere;
}
.subject-hanzi .label-word {
  font-size: 30px;
  letter-spacing: 0.04em;
}
.subject-pinyin .label-word {
  font-size: 21px;
  color: #0b7a60;
}
.subject-english .label-word {
  font-size: 24px;
  color: #1d5fbf;
  letter-spacing: 0.01em;
}

.new-chip,
.done-chip {
  flex: none;
  font-size: 11px;
  font-weight: 800;
  padding: 3px 7px;
  border-radius: 999px;
  white-space: nowrap;
}
.new-chip {
  background: #fff4dd;
  color: #a65c00;
}
.done-chip {
  background: #e6f7f1;
  color: #0b7a60;
}

.speak-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 56px;
  min-height: 48px;
  padding: 4px 8px;
  border-radius: 14px;
  border: 1.5px solid #d7e6fb;
  background: #f4f9ff;
  color: #1d5fbf;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
  touch-action: manipulation;
}
.speak-btn svg {
  width: 18px;
  height: 18px;
}
.speak-btn:active {
  transform: scale(0.95);
}
.speak-btn:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 2px;
}

.scanner-prompt {
  margin: 8px 2px 6px;
  font-size: 13px;
  line-height: 1.5;
  color: #3c3c4a;
  font-weight: 600;
}

.scanner-choices {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}

.choice-btn {
  flex: 1 1 40%;
  min-height: 48px;
  padding: 8px 10px;
  border-radius: 14px;
  border: 1.5px solid #e2e6ee;
  background: #ffffff;
  color: #0d0d0d;
  font-size: 15px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
  transition: transform 0.12s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}
.choice-btn:active {
  transform: scale(0.96);
}
.choice-btn:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 2px;
}
.choice-btn.is-glowing {
  border-color: #ffb020;
  background: #fff9e8;
  box-shadow: 0 0 0 4px rgba(255, 176, 32, 0.2);
  animation: glow-breathe 1.6s ease-in-out infinite;
}

@keyframes glow-breathe {
  0%,
  100% {
    box-shadow: 0 0 0 3px rgba(255, 176, 32, 0.18);
  }
  50% {
    box-shadow: 0 0 0 8px rgba(255, 176, 32, 0.32);
  }
}

.scanner-feedback {
  margin: 2px 2px 6px;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.45;
  color: #0b7a60;
}
.scanner-feedback.is-hint {
  color: #a65c00;
}

.scanner-foot {
  display: flex;
  justify-content: flex-end;
}

.demo-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 1.5px solid #ffe0b3;
  background: #fff9ef;
  color: #a65c00;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
  touch-action: manipulation;
}
.demo-btn.is-urgent {
  border-color: #ffb020;
  background: #fff2d6;
  animation: glow-breathe 1.6s ease-in-out infinite;
}
.demo-btn:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 2px;
}
.demo-icon {
  font-size: 15px;
}

.scanner-card {
  animation: scanner-card-in 0.2s ease both;
}
@keyframes scanner-card-in {
  0% {
    opacity: 0;
  }
  100% {
    opacity: 1;
  }
}

@media (max-width: 380px) {
  .scanner-card {
    width: calc(100vw - 14px);
    padding: 8px 9px 10px;
  }
  .subject-hanzi .label-word {
    font-size: 26px;
  }
  .subject-english .label-word {
    font-size: 21px;
  }
}
</style>
