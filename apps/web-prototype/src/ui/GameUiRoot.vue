<script setup lang="ts">
/**
 * GameUiRoot（T13 + T14 组合根）：主控只需挂载这一个组件即可获得全部 UI / 音频 / 护眼能力。
 * 子组件：HudOverlay、TouchControls、ScannerEyeOverlay、HeroMoodHint、DragTrayModal、ParentalGateModal、DiarySummaryModal。
 * 状态归属：UiStore（星星 / 图鉴 / 档位 / 护眼时长 / 静音），可与主控共享，也可由本组件内部创建。
 * 通过 defineExpose 提供 openScanner / openDragTray / openParentalGate / openDiary / startEyeCare / triggerNightNow 等命令。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Camera } from 'three';
import type { IEventBus } from '@island/core/ports';
import type { LearningService } from '@island/core/learning';
import type { LifeStateMachine } from '@island/core/states';
import type { DifficultyTier, LearningNodeV2, QuestionInstance } from '@island/core/types';
import { AudioManager } from '../audio/AudioManager';
import type { InputManager } from '../input/InputManager';
import type { SunsetController } from '../render/SunsetController';
import {
  GAMEPLAY_EVENTS,
  type ItemCollectedEvent,
  type TrafficCrossingRewardEvent,
} from '../gameplay/gameEvents';
import HeroMoodHint from './HeroMoodHint.vue';
import HudOverlay from './HudOverlay.vue';
import ScannerEyeOverlay, { type ScanTargetPosition } from './ScannerEyeOverlay.vue';
import TouchControls, { type TouchMoveVector } from './TouchControls.vue';
import DragTrayModal from './DragTrayModal.vue';
import ParentalGateModal from './ParentalGateModal.vue';
import DiarySummaryModal from './DiarySummaryModal.vue';
import {
  DEFAULT_DRAG_TRAY_NODE_ID,
  createDefaultLearningService,
} from './learningContent';
import { createUiStore, type CodexEntry, type UiStore } from './uiState';
import type { DragTrayCompletePayload } from './dragTray';
import type { ScannerFeedback } from './scannerCatalog';
import { projectWorldToScreen } from './sceneProjection';
import {
  EyeCareSession,
  quickDemoEyeCareSetting,
  type EyeCareSetting,
  type EyeCareSnapshot,
} from './eyeCareSession';
import {
  buildDiaryFromStore,
  normalizeDiarySummary,
  type DiarySummaryData,
} from './diarySummary';
import type { SavePort } from './savePort';

type DiaryProvider = () =>
  | DiarySummaryData
  | Partial<DiarySummaryData>
  | null
  | Promise<DiarySummaryData | Partial<DiarySummaryData> | null>;

const props = withDefaults(
  defineProps<{
    /** 渲染相机：用于 ScannerEye 的世界坐标 → 屏幕投影。 */
    camera?: Camera | null;
    /** 可扫描目标及世界坐标（targetName 与题库 assets.target 对应）。 */
    scanTargets?: readonly ScanTargetPosition[];
    /** 共享 LearningService；缺省使用 packages/content 默认题库内部创建。 */
    learning?: LearningService | null;
    /** 共享 UiStore（星星 / 图鉴 / 档位 / 护眼时长 / 静音）；缺省内部创建。 */
    store?: UiStore | null;
    /** 共享 AudioManager；缺省内部创建（自动首次手势解锁）。 */
    audio?: AudioManager | null;
    /** 玩法事件总线（HeroMoodHint 订阅 life.presentation；可选自动收集玩法星星）。 */
    eventBus?: IEventBus | null;
    /** LifeStateMachine（HeroMoodHint 初值来源）。 */
    life?: LifeStateMachine | null;
    /** InputManager（TouchControls 摇杆 / 跳跃直连）。 */
    inputManager?: InputManager | null;
    /** 加密存档端口（SaveManager 或适配器）；用于恢复码与日记保存。 */
    savePort?: SavePort | null;
    /** 可选：SunsetController，护眼黄昏开始时自动调用 goToNight(duration)。 */
    sunset?: SunsetController | null;
    /** 外部控制的视角状态（v-model:viewMode）；缺省内部维护。 */
    viewMode?: 'third' | 'first';
    /** 总可见开关。 */
    visible?: boolean;
    showHud?: boolean;
    showTouchControls?: boolean;
    showHeroMoodHint?: boolean;
    /** 自动把玩法正向事件（过街奖励 / 采集星星）计入星星（默认 true；避免与主控重复加星时关闭）。 */
    autoCollectGameplayStars?: boolean;
    /** 点击扫描眼按钮时优先扫描的节点（未指定时取屏幕中心最近的可扫描目标）。 */
    dragTrayNodeId?: string;
    /** 可选：扫描标签卡使用的题库节点覆盖。 */
    scannerNodes?: readonly LearningNodeV2[] | Readonly<Record<string, LearningNodeV2>> | null;
    /** 日记数据来源（主控可注入 DiaryService 聚合结果）；缺省回退到 UiStore 的真实会话数据。 */
    diaryProvider?: DiaryProvider | null;
    /** 固定的日记数据（diaryProvider 缺省时使用）。 */
    diaryData?: DiarySummaryData | null;
    /** 生成完整存档 payload（合并其他子系统状态）；缺省只保存 UI 状态与日记。 */
    saveDataProvider?: (() => unknown) | null;
    /** 家长门可注入随机源 / 时钟（测试用）。 */
    parentalGateRandom?: (() => number) | null;
    parentalGateNow?: (() => number) | null;
    /** 家长门锁定时长（默认 30000ms；浏览器验证可调短）。 */
    parentalGateLockMs?: number;
    /** 护眼入夜时是否自动展示日记并触发存档（默认 true）。 */
    autoSaveOnNight?: boolean;
  }>(),
  {
    camera: null,
    scanTargets: () => [],
    learning: null,
    store: null,
    audio: null,
    eventBus: null,
    life: null,
    inputManager: null,
    savePort: null,
    sunset: null,
    viewMode: undefined,
    visible: true,
    showHud: true,
    showTouchControls: true,
    showHeroMoodHint: true,
    autoCollectGameplayStars: true,
    dragTrayNodeId: DEFAULT_DRAG_TRAY_NODE_ID,
    scannerNodes: null,
    diaryProvider: null,
    diaryData: null,
    saveDataProvider: null,
    parentalGateRandom: null,
    parentalGateNow: null,
    parentalGateLockMs: 30_000,
    autoSaveOnNight: true,
  },
);

const emit = defineEmits<{
  (event: 'move', vector: TouchMoveVector): void;
  (event: 'jump'): void;
  (event: 'scan', payload: { targetName: string | null }): void;
  (event: 'capsule'): void;
  (event: 'toggle-view', mode: 'third' | 'first'): void;
  (event: 'star-change', payload: { stars: number; delta: number; reason: string | null }): void;
  (event: 'codex-change', payload: { count: number; entry: CodexEntry }): void;
  (event: 'scanner-discovered', feedback: ScannerFeedback): void;
  (event: 'scanner-close'): void;
  (event: 'speak', payload: { nodeId: string; targetName: string; subject: string; word: string; voiceKey: string }): void;
  (event: 'drag-tray-open', question: QuestionInstance): void;
  (event: 'drag-tray-complete', payload: DragTrayCompletePayload): void;
  (event: 'drag-tray-next', question: QuestionInstance): void;
  (event: 'parental-open'): void;
  (event: 'parental-unlocked'): void;
  (event: 'tier-change', tier: DifficultyTier): void;
  (event: 'eye-care-change', setting: EyeCareSetting): void;
  (event: 'muted-change', muted: boolean): void;
  (event: 'eye-care-update', snapshot: EyeCareSnapshot): void;
  (event: 'sunset-start', payload: { durationMs: number; nightFactor: 1 }): void;
  (event: 'night-start', snapshot: EyeCareSnapshot): void;
  (event: 'diary-open', data: DiarySummaryData): void;
  (event: 'diary-confirm', data: DiarySummaryData): void;
  (event: 'saving', data: DiarySummaryData): void;
  (event: 'saved', payload: { slot: string | null; data: DiarySummaryData }): void;
  (event: 'save-error', payload: { message: string }): void;
  (event: 'recovery-exported', code: string): void;
  (event: 'recovery-imported', data: unknown): void;
  (event: 'quick-demo'): void;
}>();

// ---------------- 基础设施兜底 ----------------
const internalStore = createUiStore();
const internalLearning = createDefaultLearningService({ seed: 20241224 });
const internalAudio = new AudioManager();

const storeImpl = computed<UiStore>(() => props.store ?? internalStore);
const learningImpl = computed<LearningService>(() => props.learning ?? internalLearning);
const audioImpl = computed<AudioManager>(() => props.audio ?? internalAudio);

const stars = computed(() => storeImpl.value.state.stars);
const codexCount = computed(() => storeImpl.value.state.codex.length);
const tier = computed<DifficultyTier>(() => storeImpl.value.state.tier);
const eyeCare = computed<EyeCareSetting>(() => storeImpl.value.state.eyeCare);
const muted = computed(() => storeImpl.value.state.muted);

// ---------------- 局部 UI 状态 ----------------
const localView = ref<'third' | 'first'>('third');
const currentView = computed<'third' | 'first'>(() => props.viewMode ?? localView.value);
const scannerTarget = ref<string | null>(null);
const dragOpen = ref(false);
const dragQuestion = ref<QuestionInstance | null>(null);
const parentalOpen = ref(false);
const diaryOpen = ref(false);
const diaryData = ref<DiarySummaryData | null>(null);
const saving = ref(false);
const saved = ref(false);
const savedSlot = ref<string | null>(null);
const saveError = ref<string | null>(null);
const eyeSnapshot = ref<EyeCareSnapshot | null>(null);
let eyeSession: EyeCareSession | null = null;

const anyModalOpen = computed(() => dragOpen.value || parentalOpen.value || diaryOpen.value);

let unsubscribeStore: (() => void) | null = null;
let unsubscribeGameplay: Array<() => void> = [];
let lastStars = storeImpl.value.state.stars;
let lastCodexCount = storeImpl.value.state.codex.length;
let audioGestureBound = false;

// ---------------- 音频静音同步 ----------------
watch(
  () => muted.value,
  (value) => {
    try {
      audioImpl.value.setMuted(value);
    } catch {
      // 忽略
    }
  },
  { immediate: true },
);

watch(
  () => audioImpl.value,
  (audio) => {
    try {
      audio.setMuted(muted.value);
    } catch {
      // 忽略
    }
  },
);

function onFirstGesture(): void {
  try {
    audioImpl.value.unlock();
  } catch {
    // 忽略
  }
}

// ---------------- 控制事件 ----------------
function handleMove(vector: TouchMoveVector): void {
  emit('move', vector);
}

function handleJump(): void {
  emit('jump');
}

function pickCenterScanTarget(): string | null {
  const targets = props.scanTargets;
  if (targets.length === 0) return null;
  const camera = props.camera;
  if (!camera) return targets[0]?.targetName ?? null;
  const viewport = {
    width: typeof window !== 'undefined' ? window.innerWidth : 1024,
    height: typeof window !== 'undefined' ? window.innerHeight : 768,
  };
  let best: { name: string; score: number } | null = null;
  const centerX = viewport.width / 2;
  const centerY = viewport.height / 2;
  for (const target of targets) {
    let projected;
    try {
      projected = projectWorldToScreen(target.worldPosition, camera, viewport);
    } catch {
      continue;
    }
    if (!projected.inFront) continue;
    const score = Math.hypot(projected.x - centerX, projected.y - centerY);
    if (!best || score < best.score) best = { name: target.targetName, score };
  }
  return best?.name ?? targets[0]?.targetName ?? null;
}

function handleScan(): void {
  if (scannerTarget.value) {
    scannerTarget.value = null;
    emit('scan', { targetName: null });
    return;
  }
  const targetName = pickCenterScanTarget();
  if (targetName) scannerTarget.value = targetName;
  emit('scan', { targetName });
}

function handleCapsule(): void {
  emit('capsule');
}

function toggleView(): void {
  const next: 'third' | 'first' = currentView.value === 'third' ? 'first' : 'third';
  localView.value = next;
  emit('toggle-view', next);
}

function openParentalGate(): void {
  parentalOpen.value = true;
  emit('parental-open');
}

function onTierChange(next: DifficultyTier): void {
  storeImpl.value.setTier(next);
  emit('tier-change', next);
}

function onEyeCareChange(setting: EyeCareSetting): void {
  storeImpl.value.setEyeCare(setting);
  emit('eye-care-change', { ...setting });
  if (eyeSession && eyeSession.isRunning && !eyeSession.isFinished) {
    eyeSession.restart(setting);
  }
}

function onMutedChange(next: boolean): void {
  storeImpl.value.setMuted(next);
  emit('muted-change', next);
}

function onScannerDiscovered(feedback: ScannerFeedback): void {
  emit('scanner-discovered', feedback);
}

// ---------------- 拖拽托盘 ----------------
function openDragTray(nodeId?: string): boolean {
  const targetNode = nodeId ?? props.dragTrayNodeId;
  try {
    const question = learningImpl.value.buildNext(targetNode, storeImpl.value.state.tier);
    dragQuestion.value = question;
    dragOpen.value = true;
    emit('drag-tray-open', question);
    return true;
  } catch {
    return false;
  }
}

function closeDragTray(): void {
  dragOpen.value = false;
}

function onDragComplete(payload: DragTrayCompletePayload): void {
  emit('drag-tray-complete', payload);
}

function onDragNext(question: QuestionInstance): void {
  dragQuestion.value = question;
  emit('drag-tray-next', question);
}

// ---------------- 日记与存档 ----------------
async function resolveDiaryData(override?: DiarySummaryData | null): Promise<DiarySummaryData> {
  if (override) return normalizeDiarySummary(override);
  if (props.diaryProvider) {
    try {
      const provided = await props.diaryProvider();
      if (provided) return normalizeDiarySummary(provided);
    } catch {
      // 退回真实会话数据
    }
  }
  if (props.diaryData) return normalizeDiarySummary(props.diaryData);
  return buildDiaryFromStore(storeImpl.value);
}

function buildSavePayload(data?: DiarySummaryData): unknown {
  if (props.saveDataProvider) {
    try {
      return props.saveDataProvider();
    } catch {
      // 退回默认 payload
    }
  }
  return {
    version: 1,
    ui: storeImpl.value.toSaveData(),
    ...(data ? { diary: data } : {}),
  };
}

async function saveDiary(data: DiarySummaryData): Promise<boolean> {
  if (saving.value) return false;
  const port = props.savePort;
  if (!port || typeof port.save !== 'function') {
    saved.value = false;
    saveError.value = '现在还没有连接加密存档，日记先留在这一页。';
    emit('save-error', { message: 'savePort unavailable' });
    return false;
  }
  saving.value = true;
  saved.value = false;
  saveError.value = null;
  emit('saving', data);
  try {
    const result = await port.save(buildSavePayload(data));
    saved.value = true;
    let slot: string | null = null;
    if (result && typeof result === 'object' && 'slot' in result) {
      slot = String((result as { slot: unknown }).slot);
    }
    savedSlot.value = slot;
    emit('saved', { slot, data });
    return true;
  } catch {
    saveError.value = '日记暂时没有写进小保险箱，稍后再试一次就好。';
    emit('save-error', { message: 'save failed' });
    return false;
  } finally {
    saving.value = false;
  }
}

async function openDiary(data?: DiarySummaryData | null): Promise<DiarySummaryData> {
  const resolved = await resolveDiaryData(data);
  diaryData.value = resolved;
  saving.value = false;
  saved.value = false;
  savedSlot.value = null;
  saveError.value = null;
  diaryOpen.value = true;
  emit('diary-open', resolved);
  return resolved;
}

function closeDiary(): void {
  diaryOpen.value = false;
}

async function handleDiaryConfirm(data: DiarySummaryData): Promise<void> {
  emit('diary-confirm', data);
  if (saved.value) {
    diaryOpen.value = false;
    return;
  }
  await saveDiary(data);
}

async function saveNow(): Promise<boolean> {
  const data = diaryData.value ?? (await resolveDiaryData());
  diaryData.value = data;
  return saveDiary(data);
}

// ---------------- 护眼计时 / 入夜收尾 ----------------
function emitEyeUpdate(snapshot: EyeCareSnapshot): void {
  eyeSnapshot.value = snapshot;
  emit('eye-care-update', snapshot);
}

function disposeEyeSession(): void {
  if (eyeSession) {
    eyeSession.dispose();
    eyeSession = null;
  }
}

function startEyeCare(
  setting?: EyeCareSetting,
  options: { sunsetLeadMs?: number; totalMs?: number } = {},
): EyeCareSnapshot | null {
  disposeEyeSession();
  let chosen: EyeCareSetting = setting ?? storeImpl.value.state.eyeCare;
  if (options.totalMs !== undefined) {
    chosen = {
      kind: 'demo',
      totalMs: Math.max(1, options.totalMs),
      sunsetLeadMs: Math.max(0, options.sunsetLeadMs ?? Math.min(options.totalMs, 12_000)),
    };
  }
  const sunset = props.sunset;
  if (sunset && sunset.nightFactor > 0.01) {
    try {
      sunset.goToDay(0);
    } catch {
      // 忽略
    }
  }
  eyeSession = new EyeCareSession({
    setting: chosen,
    onUpdate: (snapshot) => {
      emitEyeUpdate(snapshot);
    },
    onSunsetStart: (snapshot, schedule) => {
      emit('sunset-start', { durationMs: schedule.sunsetDurationMs, nightFactor: 1 });
      if (sunset) {
        try {
          sunset.goToNight(schedule.sunsetDurationMs);
        } catch {
          // 忽略
        }
      }
      emitEyeUpdate(snapshot);
    },
    onNightStart: (snapshot) => {
      emit('night-start', snapshot);
      emitEyeUpdate(snapshot);
      if (props.autoSaveOnNight) {
        void (async () => {
          const data = await openDiary();
          if (data) await saveDiary(data);
        })();
      }
    },
  });
  eyeSession.start();
  const snapshot = eyeSession.snapshot;
  emitEyeUpdate(snapshot);
  return snapshot;
}

function stopEyeCare(): void {
  if (!eyeSession) return;
  eyeSession.stop();
  emitEyeUpdate(eyeSession.snapshot);
}

function triggerSunsetNow(): void {
  if (!eyeSession) startEyeCare();
  eyeSession?.triggerSunsetNow();
}

function triggerNightNow(): void {
  if (!eyeSession) {
    startEyeCare(quickDemoEyeCareSetting());
  }
  eyeSession?.triggerNightNow();
}

function getEyeCareSnapshot(): EyeCareSnapshot | null {
  return eyeSession ? eyeSession.snapshot : eyeSnapshot.value;
}

function onQuickDemo(): void {
  parentalOpen.value = false;
  emit('quick-demo');
  triggerNightNow();
}

// ---------------- 对外命令 ----------------
function openScanner(targetName: string | null): boolean {
  if (!targetName) return false;
  scannerTarget.value = targetName;
  return true;
}

function closeScanner(): void {
  scannerTarget.value = null;
}

function closeParentalGate(): void {
  parentalOpen.value = false;
}

function unlockAudio(): void {
  try {
    audioImpl.value.unlock();
  } catch {
    // 忽略
  }
}

// ---------------- 生命周期 ----------------
onMounted(() => {
  lastStars = storeImpl.value.state.stars;
  lastCodexCount = storeImpl.value.state.codex.length;
  unsubscribeStore = storeImpl.value.subscribe((state) => {
    const delta = state.stars - lastStars;
    lastStars = state.stars;
    if (delta !== 0) {
      emit('star-change', { stars: state.stars, delta, reason: storeImpl.value.lastStarReason });
    }
    if (state.codex.length !== lastCodexCount) {
      lastCodexCount = state.codex.length;
      const entry = state.codex[state.codex.length - 1];
      if (entry) emit('codex-change', { count: state.codex.length, entry });
    }
  });

  if (props.eventBus && props.autoCollectGameplayStars) {
    unsubscribeGameplay = [
      props.eventBus.on<TrafficCrossingRewardEvent>(GAMEPLAY_EVENTS.trafficCrossingReward, (event) => {
        const reward = Math.max(0, Math.floor(event?.stars ?? 0));
        if (reward > 0) storeImpl.value.addStars(reward, 'gameplay:trafficCrossing');
      }),
      props.eventBus.on<ItemCollectedEvent>(GAMEPLAY_EVENTS.itemCollected, (event) => {
        const reward = Math.max(0, Math.floor(event?.stars ?? 0));
        if (reward > 0) storeImpl.value.addStars(reward, 'gameplay:itemCollected');
      }),
    ];
  }

  if (typeof window !== 'undefined' && !audioGestureBound) {
    audioGestureBound = true;
    window.addEventListener('pointerdown', onFirstGesture, { capture: true, passive: true });
    window.addEventListener('keydown', onFirstGesture, { capture: true });
  }
});

onBeforeUnmount(() => {
  unsubscribeStore?.();
  unsubscribeStore = null;
  for (const unsubscribe of unsubscribeGameplay) unsubscribe();
  unsubscribeGameplay = [];
  disposeEyeSession();
  if (typeof window !== 'undefined' && audioGestureBound) {
    audioGestureBound = false;
    window.removeEventListener('pointerdown', onFirstGesture, { capture: true });
    window.removeEventListener('keydown', onFirstGesture, { capture: true });
  }
});

defineExpose({
  openScanner,
  closeScanner,
  openDragTray,
  closeDragTray,
  openParentalGate,
  closeParentalGate,
  openDiary,
  closeDiary,
  saveNow,
  startEyeCare,
  stopEyeCare,
  triggerSunsetNow,
  triggerNightNow,
  getEyeCareSnapshot,
  toggleView,
  unlockAudio,
  getAudio: () => audioImpl.value,
  getStore: () => storeImpl.value,
  getLearning: () => learningImpl.value,
});
</script>

<template>
  <div
    class="ui-root"
    data-testid="game-ui-root"
    :data-view="currentView"
    :data-modals="anyModalOpen ? 'open' : 'closed'"
    :data-stars="stars"
  >
    <template v-if="visible">
      <HudOverlay
        v-if="showHud"
        :stars="stars"
        :view-mode="currentView"
        @toggle-view="toggleView"
        @open-parental-gate="openParentalGate"
      />

      <HeroMoodHint
        v-if="showHeroMoodHint"
        :life="life"
        :event-bus="eventBus"
        :suppressed="anyModalOpen"
      />

      <ScannerEyeOverlay
        :camera="camera"
        :targets="scanTargets"
        :active-target="scannerTarget"
        :nodes="scannerNodes"
        :learning="learningImpl"
        :store="storeImpl"
        :tier="tier"
        :audio="audioImpl"
        @update:active-target="scannerTarget = $event"
        @discovered="onScannerDiscovered"
        @speak="emit('speak', $event)"
        @close="emit('scanner-close')"
      />

      <TouchControls
        v-if="showTouchControls"
        :disabled="anyModalOpen"
        :input-manager="inputManager"
        @move="handleMove"
        @jump="handleJump"
        @scan="handleScan"
        @capsule="handleCapsule"
      />
    </template>

    <DragTrayModal
      v-model:open="dragOpen"
      :question="dragQuestion"
      :learning="learningImpl"
      :tier="tier"
      :audio="audioImpl"
      :store="storeImpl"
      @complete="onDragComplete"
      @next="onDragNext"
      @close="closeDragTray"
    />

    <ParentalGateModal
      v-model:open="parentalOpen"
      :tier="tier"
      :eye-care="eyeCare"
      :muted="muted"
      :save-port="savePort"
      :recovery-payload="saveDataProvider"
      :random="parentalGateRandom"
      :now-ms="parentalGateNow"
      :lock-duration-ms="parentalGateLockMs"
      @unlocked="emit('parental-unlocked')"
      @update:tier="onTierChange"
      @update:eye-care="onEyeCareChange"
      @update:muted="onMutedChange"
      @quick-demo="onQuickDemo"
      @recovery-exported="emit('recovery-exported', $event)"
      @recovery-imported="emit('recovery-imported', $event)"
    />

    <DiarySummaryModal
      v-model:open="diaryOpen"
      :data="diaryData"
      :saving="saving"
      :saved="saved"
      :saved-slot="savedSlot"
      :save-error="saveError"
      @confirm="handleDiaryConfirm"
      @close="closeDiary"
    />
  </div>
</template>

<style scoped>
.ui-root {
  position: absolute;
  inset: 0;
  z-index: 10;
  pointer-events: none;
  font-family: "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
}
</style>
