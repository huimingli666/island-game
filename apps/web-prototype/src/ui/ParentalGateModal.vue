<script setup lang="ts">
/**
 * ParentalGateModal（T14）：隐藏家长中心。
 * - 随机两位数算术锁：答错 3 次锁定 30 秒（倒计时），答对解锁；
 * - 解锁后可切换 启蒙档（6–7 岁）/ 进阶档（8–10 岁）、设置护眼时长 20 / 30 分钟与“快速演示”，
 *   并可立即演示入夜收尾；
 * - 恢复码导出 / 导入：只通过注入的 SavePort（SaveManager 或回调）完成，不写明文 localStorage；
 * - 错误提示全部温柔措辞，不出现吓人的报错或红叉动画。
 */
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import type { DifficultyTier } from '@island/core/types';
import {
  DEFAULT_GATE_LOCK_MS,
  DEFAULT_GATE_MAX_ATTEMPTS,
  ParentalGate,
  type ParentalGateChallenge,
  type ParentalGateStatus,
} from './parentalGate';
import {
  EYE_CARE_MINUTE_OPTIONS,
  defaultEyeCareSetting,
  describeEyeCareSetting,
  eyeCareSettingEquals,
  quickDemoEyeCareSetting,
  type EyeCareSetting,
} from './eyeCareSession';
import { DIFFICULTY_TIER_OPTIONS } from './uiState';
import type { SavePort } from './savePort';

const props = withDefaults(
  defineProps<{
    open?: boolean;
    tier?: DifficultyTier;
    eyeCare?: EyeCareSetting;
    muted?: boolean;
    /** 真实 SaveManager（或结构兼容的适配器）；为空时恢复码功能给出温和提示。 */
    savePort?: SavePort | null;
    /** 导出恢复码时提供存档数据；缺省不带参数（SaveManager 使用其最新数据）。 */
    recoveryPayload?: (() => unknown) | null;
    /** 可注入随机源（测试确定性）；默认 Math.random。 */
    random?: (() => number) | null;
    /** 可注入时钟（测试锁定倒计时）；默认 Date.now。 */
    nowMs?: (() => number) | null;
    maxAttempts?: number;
    lockDurationMs?: number;
  }>(),
  {
    open: false,
    tier: 'starter_6_7',
    eyeCare: () => defaultEyeCareSetting(20),
    muted: false,
    savePort: null,
    recoveryPayload: null,
    random: null,
    nowMs: null,
    maxAttempts: DEFAULT_GATE_MAX_ATTEMPTS,
    lockDurationMs: DEFAULT_GATE_LOCK_MS,
  },
);

const emit = defineEmits<{
  (event: 'update:open', open: boolean): void;
  (event: 'close'): void;
  (event: 'unlocked'): void;
  (event: 'update:tier', tier: DifficultyTier): void;
  (event: 'update:eyeCare', setting: EyeCareSetting): void;
  (event: 'update:muted', muted: boolean): void;
  (event: 'settings-changed', payload: { tier: DifficultyTier; eyeCare: EyeCareSetting; muted: boolean }): void;
  (event: 'quick-demo'): void;
  (event: 'recovery-exported', code: string): void;
  (event: 'recovery-imported', data: unknown): void;
  (event: 'recovery-error', payload: { action: 'export' | 'import'; message: string }): void;
}>();

const gateMessage = ref('');
const gateTone = ref<'info' | 'ok' | 'warn'>('info');
const unlocked = ref(false);
const challenge = ref<ParentalGateChallenge | null>(null);
const attemptsLeft = ref(props.maxAttempts);
const lockedRemainingMs = ref(0);
const answerText = ref('');
const answerInput = ref<HTMLInputElement | null>(null);

const localTier = ref<DifficultyTier>(props.tier);
const localEyeCare = ref<EyeCareSetting>(props.eyeCare);
const localMuted = ref(props.muted);

const exportBusy = ref(false);
const importBusy = ref(false);
const exportedCode = ref('');
const importText = ref('');
const recoveryMessage = ref('');
const recoveryTone = ref<'ok' | 'warn' | 'info'>('info');

const gateStatus = ref<ParentalGateStatus>('idle');
let gate: ParentalGate | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;

const clock = (): number => (props.nowMs ? props.nowMs() : Date.now());

const isLocked = computed(() => gateStatus.value === 'locked' && lockedRemainingMs.value > 0);
const lockSeconds = computed(() => Math.max(0, Math.ceil(lockedRemainingMs.value / 1000)));
const currentStep = computed<'verify' | 'settings'>(() => (unlocked.value ? 'settings' : 'verify'));
const eyeCareSummary = computed(() => describeEyeCareSetting(localEyeCare.value));

function createGate(): void {
  gate = new ParentalGate({
    ...(props.random ? { random: props.random } : {}),
    nowMs: clock,
    maxAttempts: props.maxAttempts,
    lockDurationMs: props.lockDurationMs,
  });
  answerText.value = '';
  unlocked.value = false;
  gateMessage.value = '请家长算一算下面的题目，答对就可以进入家长中心。';
  gateTone.value = 'info';
  refreshGateState();
}

function refreshGateState(): void {
  if (!gate) return;
  const now = clock();
  if (gate.isLocked(now)) {
    gateStatus.value = 'locked';
    lockedRemainingMs.value = gate.remainingLockMs(now);
  } else {
    gateStatus.value = gate.isUnlocked() ? 'unlocked' : 'idle';
    lockedRemainingMs.value = 0;
  }
  challenge.value = gate.challenge;
  attemptsLeft.value = gate.attemptsLeft();
}

function startTicker(): void {
  stopTicker();
  if (typeof window === 'undefined' || typeof setInterval !== 'function') return;
  ticker = setInterval(() => {
    if (!gate || !props.open) return;
    const waslocked = gateStatus.value === 'locked';
    const wasLockedNow = gate.isLocked(clock());
    refreshGateState();
    if (waslocked && !wasLockedNow && !unlocked.value) {
      gateMessage.value = '锁定时间到啦，可以重新答题了。';
      gateTone.value = 'info';
      answerText.value = '';
    }
  }, 250);
}

function stopTicker(): void {
  if (ticker !== null) {
    clearInterval(ticker);
    ticker = null;
  }
}

function digitsOnly(value: string): string {
  return value.replace(/[^0-9]/g, '').slice(0, 4);
}

function onAnswerInput(event: Event): void {
  const target = event.target as HTMLInputElement | null;
  const cleaned = digitsOnly(target?.value ?? '');
  answerText.value = cleaned;
  if (target && target.value !== cleaned) target.value = cleaned;
}

function submitAnswer(): void {
  if (!gate || !props.open) return;
  if (gate.isLocked(clock())) {
    refreshGateState();
    return;
  }
  if (gate.isUnlocked()) return;
  const trimmed = answerText.value.trim();
  if (trimmed === '' || !/^\d+$/.test(trimmed)) {
    gateMessage.value = '请先填上你算出的数字哦。';
    gateTone.value = 'info';
    answerInput.value?.focus();
    return;
  }
  const result = gate.submit(Number(trimmed), clock());
  refreshGateState();
  if (result.correct) {
    unlocked.value = true;
    gateStatus.value = 'unlocked';
    gateMessage.value = '答对啦，欢迎来到家长中心。';
    gateTone.value = 'ok';
    answerText.value = '';
    emit('unlocked');
  } else if (result.status === 'locked') {
    gateStatus.value = 'locked';
    lockedRemainingMs.value = result.lockRemainingMs;
    gateMessage.value = `连续答错 ${props.maxAttempts} 次啦，请 ${Math.round(props.lockDurationMs / 1000)} 秒后再试。`;
    gateTone.value = 'warn';
    answerText.value = '';
  } else {
    gateMessage.value = `不对哦，还有 ${result.attemptsLeft} 次机会，再算一算。`;
    gateTone.value = 'warn';
    answerText.value = '';
    answerInput.value?.focus();
  }
}

function onAnswerKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter') {
    event.preventDefault();
    submitAnswer();
  }
}

// ---------------- 设置 ----------------

function notifySettings(): void {
  emit('settings-changed', {
    tier: localTier.value,
    eyeCare: { ...localEyeCare.value },
    muted: localMuted.value,
  });
}

function chooseTier(tier: DifficultyTier): void {
  if (localTier.value === tier) return;
  localTier.value = tier;
  emit('update:tier', tier);
  notifySettings();
}

function chooseEyeCare(setting: EyeCareSetting): void {
  if (eyeCareSettingEquals(localEyeCare.value, setting)) return;
  localEyeCare.value = setting;
  emit('update:eyeCare', { ...setting });
  notifySettings();
}

function toggleMute(): void {
  localMuted.value = !localMuted.value;
  emit('update:muted', localMuted.value);
  notifySettings();
}

function triggerQuickDemo(): void {
  emit('quick-demo');
}

// ---------------- 恢复码 ----------------

function setRecoveryMessage(message: string, tone: 'ok' | 'warn' | 'info'): void {
  recoveryMessage.value = message;
  recoveryTone.value = tone;
}

async function exportRecovery(): Promise<void> {
  if (exportBusy.value) return;
  if (!props.savePort) {
    setRecoveryMessage('现在还没有连接存档服务，恢复码暂时不能导出。', 'warn');
    emit('recovery-error', { action: 'export', message: 'savePort unavailable' });
    return;
  }
  exportBusy.value = true;
  setRecoveryMessage('正在把探险装进恢复码……', 'info');
  try {
    let code: string;
    if (props.recoveryPayload) {
      code = await props.savePort.exportRecoveryCode(props.recoveryPayload());
    } else {
      code = await props.savePort.exportRecoveryCode();
    }
    if (typeof code !== 'string' || code.length === 0) throw new Error('empty code');
    exportedCode.value = code;
    setRecoveryMessage('恢复码生成好啦，请家长抄写或截图保存。', 'ok');
    emit('recovery-exported', code);
  } catch {
    setRecoveryMessage('恢复码暂时没有生成出来，请稍后再试一次。', 'warn');
    emit('recovery-error', { action: 'export', message: 'export failed' });
  } finally {
    exportBusy.value = false;
  }
}

async function copyRecoveryCode(): Promise<void> {
  if (!exportedCode.value) return;
  try {
    await navigator.clipboard?.writeText(exportedCode.value);
    setRecoveryMessage('恢复码已经复制好啦。', 'ok');
  } catch {
    setRecoveryMessage('复制没有成功，请家长手动选中文字抄写。', 'info');
  }
}

async function importRecovery(): Promise<void> {
  if (importBusy.value) return;
  const code = importText.value.trim();
  if (!code) {
    setRecoveryMessage('请先把恢复码粘贴到上面的输入框里。', 'info');
    return;
  }
  if (!props.savePort) {
    setRecoveryMessage('现在还没有连接存档服务，恢复码暂时不能导入。', 'warn');
    emit('recovery-error', { action: 'import', message: 'savePort unavailable' });
    return;
  }
  importBusy.value = true;
  setRecoveryMessage('正在用恢复码找回存档……', 'info');
  try {
    const data = await props.savePort.importRecoveryCode(code);
    setRecoveryMessage('存档已经恢复到这台设备啦，星星和探险日记都回来了！', 'ok');
    importText.value = '';
    emit('recovery-imported', data);
  } catch {
    setRecoveryMessage('恢复码好像不完整或已失效，请检查后再试一次。', 'warn');
    emit('recovery-error', { action: 'import', message: 'import failed' });
  } finally {
    importBusy.value = false;
  }
}

// ---------------- 生命周期 ----------------

function close(): void {
  stopTicker();
  if (props.open) emit('update:open', false);
  emit('close');
}

watch(
  () => props.open,
  (isOpen, wasOpen) => {
    if (isOpen) {
      createGate();
      exportedCode.value = '';
      importText.value = '';
      recoveryMessage.value = '';
      startTicker();
      localTier.value = props.tier;
      localEyeCare.value = props.eyeCare;
      localMuted.value = props.muted;
    } else if (wasOpen) {
      stopTicker();
    }
  },
  { immediate: true },
);

watch(
  () => props.tier,
  (tier) => {
    localTier.value = tier;
  },
);
watch(
  () => props.eyeCare,
  (setting) => {
    localEyeCare.value = setting;
  },
  { deep: true },
);
watch(
  () => props.muted,
  (muted) => {
    localMuted.value = muted;
  },
);

onBeforeUnmount(() => stopTicker());

defineExpose({
  close,
  submitAnswer,
  refreshGateState,
  getGate: () => gate,
  getGateStatus: (): ParentalGateStatus => gateStatus.value,
  isUnlocked: (): boolean => unlocked.value,
  getChallenge: (): ParentalGateChallenge | null => (challenge.value ? { ...challenge.value } : null),
  exportRecovery,
  importRecovery,
});
</script>

<template>
  <div
    v-if="open"
    class="gate-root"
    data-testid="parental-gate-modal"
    :data-step="currentStep"
    :data-status="gateStatus"
    role="dialog"
    aria-modal="true"
    aria-label="家长门"
  >
    <div class="gate-backdrop" aria-hidden="true" />
    <section class="gate-dialog">
      <header class="gate-head">
        <div>
          <span class="gate-eyebrow">家长中心</span>
          <h2 class="gate-title">{{ currentStep === 'verify' ? '请家长解开算术小锁' : '家长设置' }}</h2>
        </div>
        <button type="button" class="icon-btn" data-testid="parental-close" aria-label="关闭家长门" @click="close">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" />
          </svg>
        </button>
      </header>

      <!-- 第一步：算术锁 -->
      <div v-if="currentStep === 'verify'" class="verify-panel">
        <p class="gate-intro" data-testid="parental-message" :data-tone="gateTone" aria-live="polite">
          {{ gateMessage }}
        </p>

        <div v-if="challenge" class="challenge-card" data-testid="parental-challenge" :data-locked="isLocked ? 'true' : 'false'">
          <span class="challenge-label">两位数小算术</span>
          <span class="challenge-expression" data-testid="parental-challenge-expression">{{ challenge.prompt }}</span>
          <div class="answer-row">
            <input
              ref="answerInput"
              class="answer-input"
              data-testid="parental-answer"
              type="text"
              inputmode="numeric"
              autocomplete="off"
              maxlength="4"
              placeholder="答案"
              :value="answerText"
              :disabled="isLocked || unlocked"
              :aria-label="`请输入 ${challenge.prompt} 的答案`"
              @input="onAnswerInput"
              @keydown="onAnswerKeydown"
            />
            <button
              type="button"
              class="primary-btn"
              data-testid="parental-submit"
              :disabled="isLocked || unlocked"
              @click="submitAnswer"
            >
              解锁
            </button>
          </div>
          <div class="challenge-meta">
            <span v-if="isLocked" class="lock-countdown" data-testid="parental-lock-countdown" role="timer" aria-live="polite">
              🕒 请稍等 {{ lockSeconds }} 秒再试（共锁定 {{ Math.round(lockDurationMs / 1000) }} 秒）
            </span>
            <span v-else-if="!unlocked" class="attempts-left" data-testid="parental-attempts">
              还有 {{ attemptsLeft }} 次机会
            </span>
          </div>
        </div>

        <p class="gate-tip">小提示：这道题只给大人看，答错 3 次会安静地等 30 秒再继续。</p>
      </div>

      <!-- 第二步：家长设置 -->
      <div v-else class="settings-panel" data-testid="parental-settings">
        <p class="gate-intro" data-testid="parental-message" data-tone="ok" aria-live="polite">{{ gateMessage }}</p>

        <section class="setting-block">
          <h3 class="setting-title">学习档位</h3>
          <div class="option-row" role="group" aria-label="学习档位">
            <button
              v-for="option in DIFFICULTY_TIER_OPTIONS"
              :key="option.value"
              type="button"
              class="option-btn"
              :class="{ 'is-selected': localTier === option.value }"
              :data-testid="`tier-${option.value === 'starter_6_7' ? 'starter' : 'advanced'}`"
              :aria-pressed="localTier === option.value"
              @click="chooseTier(option.value)"
            >
              <span class="option-label">{{ option.label }}</span>
              <span class="option-hint">{{ option.hint }}</span>
            </button>
          </div>
        </section>

        <section class="setting-block">
          <h3 class="setting-title">护眼时长</h3>
          <div class="option-row three" role="group" aria-label="护眼时长">
            <button
              v-for="minutes in EYE_CARE_MINUTE_OPTIONS"
              :key="minutes"
              type="button"
              class="option-btn"
              :class="{ 'is-selected': localEyeCare.kind === 'minutes' && localEyeCare.minutes === minutes }"
              :data-testid="`eye-care-${minutes}`"
              :aria-pressed="localEyeCare.kind === 'minutes' && localEyeCare.minutes === minutes"
              @click="chooseEyeCare(defaultEyeCareSetting(minutes))"
            >
              <span class="option-label">{{ minutes }} 分钟</span>
              <span class="option-hint">到点自然入夜</span>
            </button>
            <button
              type="button"
              class="option-btn"
              :class="{ 'is-selected': localEyeCare.kind === 'demo' }"
              data-testid="eye-care-demo"
              :aria-pressed="localEyeCare.kind === 'demo'"
              @click="chooseEyeCare(quickDemoEyeCareSetting())"
            >
              <span class="option-label">快速演示</span>
              <span class="option-hint">约 30 秒入夜</span>
            </button>
          </div>
          <p class="setting-note">
            当前：{{ eyeCareSummary }}。到点前 3 分钟（演示为提前 12 秒）海岛进入金色黄昏，到点自然入夜并生成《今日海岛探险日记》，不会黑屏或退出。
          </p>
          <button type="button" class="ghost-btn wide" data-testid="eye-care-now" @click="triggerQuickDemo">
            🌙 立即演示入夜收尾
          </button>
        </section>

        <section class="setting-block compact">
          <h3 class="setting-title">声音</h3>
          <button
            type="button"
            class="ghost-btn wide"
            data-testid="parental-mute"
            :aria-pressed="localMuted"
            @click="toggleMute"
          >
            {{ localMuted ? '🔇 当前：静音（点击恢复声音）' : '🔊 当前：有声音（点击静音）' }}
          </button>
        </section>

        <section class="setting-block">
          <h3 class="setting-title">存档恢复码</h3>
          <p class="setting-note">恢复码用于在设备清理浏览器存储后找回星星与日记，请只在家长设备上保存，不要发给别人。</p>
          <div class="recovery-row">
            <button type="button" class="ghost-btn" data-testid="recovery-export" :disabled="exportBusy" @click="exportRecovery">
              {{ exportBusy ? '生成中…' : '导出恢复码' }}
            </button>
            <button
              v-if="exportedCode"
              type="button"
              class="ghost-btn"
              data-testid="recovery-copy"
              @click="copyRecoveryCode"
            >
              复制恢复码
            </button>
          </div>
          <textarea
            v-if="exportedCode"
            class="recovery-code"
            data-testid="recovery-code-output"
            readonly
            rows="3"
            aria-label="导出的恢复码"
            :value="exportedCode"
          />
          <textarea
            v-model="importText"
            class="recovery-code"
            data-testid="recovery-code-input"
            rows="3"
            placeholder="把恢复码粘贴到这里，例如 ISLAND1.……"
            aria-label="输入恢复码"
          />
          <div class="recovery-row">
            <button type="button" class="primary-btn small" data-testid="recovery-import" :disabled="importBusy" @click="importRecovery">
              {{ importBusy ? '恢复中…' : '用恢复码恢复存档' }}
            </button>
          </div>
          <p
            v-if="recoveryMessage"
            class="recovery-message"
            data-testid="recovery-status"
            :data-tone="recoveryTone"
            aria-live="polite"
          >
            {{ recoveryMessage }}
          </p>
        </section>

        <p class="gate-tip">家长设置会立刻生效；关闭家长门后，孩子看到的是没有数值条的轻量界面。</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.gate-root {
  position: fixed;
  inset: 0;
  z-index: 80;
  pointer-events: auto;
  display: grid;
  place-items: center;
  padding: 14px;
  font-family: "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  color: #0d0d0d;
}

.gate-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(240, 246, 252, 0.86);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}

.gate-dialog {
  position: relative;
  width: min(460px, 100%);
  max-height: calc(100vh - 28px);
  overflow-y: auto;
  padding: 16px 18px 18px;
  border-radius: 28px;
  background: #ffffff;
  border: 1.5px solid #e9edf4;
  box-shadow: 0 24px 60px rgba(13, 13, 13, 0.18);
}

.gate-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}

.gate-eyebrow {
  font-size: 12px;
  font-weight: 800;
  color: #6e6e80;
  letter-spacing: 0.04em;
}

.gate-title {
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

.gate-intro {
  margin: 4px 0 12px;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.55;
  color: #3c3c4a;
}
.gate-intro[data-tone='warn'] {
  color: #a65c00;
}
.gate-intro[data-tone='ok'] {
  color: #0b7a60;
}

.challenge-card {
  padding: 16px 14px;
  border-radius: 22px;
  background: linear-gradient(180deg, #f8fbff 0%, #eef5fd 100%);
  border: 1.5px solid #e1ecfa;
  text-align: center;
}

.challenge-label {
  display: block;
  font-size: 12px;
  font-weight: 800;
  color: #6e6e80;
  letter-spacing: 0.05em;
}

.challenge-expression {
  display: block;
  margin: 8px 0 14px;
  font-size: clamp(30px, 8vw, 40px);
  font-weight: 900;
  letter-spacing: 0.03em;
  font-variant-numeric: tabular-nums;
  color: #0d0d0d;
}

.answer-row {
  display: flex;
  justify-content: center;
  gap: 10px;
}

.answer-input {
  width: 130px;
  min-height: 56px;
  padding: 8px 14px;
  border-radius: 16px;
  border: 2px solid #d7e0ec;
  background: #ffffff;
  font-size: 24px;
  font-weight: 800;
  text-align: center;
  color: #0d0d0d;
  font-family: inherit;
  font-variant-numeric: tabular-nums;
}
.answer-input:focus {
  outline: 3px solid rgba(16, 163, 127, 0.35);
  border-color: #10a37f;
}
.answer-input:disabled {
  background: #f2f4f8;
  color: #a0a0b0;
}

.challenge-meta {
  min-height: 24px;
  margin-top: 10px;
  font-size: 13px;
  font-weight: 700;
}

.lock-countdown {
  color: #a65c00;
  background: #fff4dd;
  border-radius: 999px;
  padding: 4px 12px;
  display: inline-block;
}

.attempts-left {
  color: #6e6e80;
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
  font-family: inherit;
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
}

.ghost-btn {
  min-height: 48px;
  padding: 9px 14px;
  border-radius: 16px;
  border: 1.5px solid #e2e6ee;
  background: #ffffff;
  color: #3c3c4a;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
  font-family: inherit;
}
.ghost-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.ghost-btn:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 2px;
}
.ghost-btn.wide {
  width: 100%;
  margin-top: 8px;
}

.gate-tip {
  margin: 12px 2px 0;
  font-size: 12px;
  line-height: 1.55;
  color: #6e6e80;
}

/* ---------------- 设置面板 ---------------- */
.settings-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.setting-block {
  padding: 12px;
  border-radius: 20px;
  border: 1.5px solid #ececf1;
  background: #fcfcfd;
}
.setting-block.compact {
  padding: 10px 12px;
}

.setting-title {
  margin: 0 0 8px;
  font-size: 14px;
  font-weight: 800;
}

.setting-note {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: #6e6e80;
}

.option-row {
  display: flex;
  gap: 8px;
}
.option-row.three .option-btn {
  flex: 1 1 0;
  padding-left: 6px;
  padding-right: 6px;
}

.option-btn {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-height: 58px;
  padding: 8px 10px;
  border-radius: 16px;
  border: 2px solid #e2e6ee;
  background: #ffffff;
  color: #3c3c4a;
  cursor: pointer;
  touch-action: manipulation;
  font-family: inherit;
  transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
}
.option-btn.is-selected {
  border-color: #10a37f;
  background: #ecfbf6;
  color: #0b7a60;
  box-shadow: 0 4px 12px rgba(16, 163, 127, 0.14);
}
.option-btn:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 2px;
}
.option-label {
  font-size: 15px;
  font-weight: 800;
  white-space: nowrap;
}
.option-hint {
  font-size: 11px;
  font-weight: 600;
  color: #6e6e80;
  white-space: nowrap;
}

.recovery-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}

.recovery-code {
  width: 100%;
  margin-top: 8px;
  padding: 10px 12px;
  border-radius: 14px;
  border: 1.5px solid #e2e6ee;
  background: #ffffff;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  color: #1f2430;
  resize: vertical;
  word-break: break-all;
}
.recovery-code:focus {
  outline: 3px solid rgba(16, 163, 127, 0.3);
  border-color: #10a37f;
}

.recovery-message {
  margin: 8px 2px 0;
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1.5;
  color: #0b7a60;
}
.recovery-message[data-tone='warn'] {
  color: #a65c00;
}
.recovery-message[data-tone='info'] {
  color: #6e6e80;
}

@media (max-width: 380px) {
  .gate-dialog {
    padding: 12px 12px 14px;
    border-radius: 24px;
  }
  .option-btn {
    padding: 6px 4px;
  }
  .option-label {
    font-size: 13px;
  }
}
</style>
