<script setup lang="ts">
/**
 * DiarySummaryModal（T14）：《今日海岛探险日记》收尾弹窗。
 * - 展示当日新学词数、星星与安全习惯（数据由主控 / 会话传入，本组件不伪造真实数据）；
 * - 无数据时显示优雅空态；演示数据必须明确标注“演示数据”；
 * - 确认时 emit('confirm', data)，由主控 / GameUiRoot 调用加密存档回调（SaveManager.save）；
 *   保存中 / 保存成功 / 温柔失败状态由 props 传入，不出现吓人的报错。
 */
import { computed } from 'vue';
import type { Subject } from '@island/core/types';
import { normalizeDiarySummary, type DiarySummaryData } from './diarySummary';

const props = withDefaults(
  defineProps<{
    open?: boolean;
    data?: DiarySummaryData | null;
    /** 主控正在调用加密存档写入。 */
    saving?: boolean;
    /** 存档写入成功。 */
    saved?: boolean;
    savedSlot?: string | null;
    /** 存档写入失败的温和提示（为空表示无错误）。 */
    saveError?: string | null;
  }>(),
  {
    open: false,
    data: null,
    saving: false,
    saved: false,
    savedSlot: null,
    saveError: null,
  },
);

const emit = defineEmits<{
  (event: 'update:open', open: boolean): void;
  (event: 'confirm', data: DiarySummaryData): void;
  (event: 'close'): void;
}>();

const SUBJECT_TEXT: Record<Subject, string> = {
  hanzi: '汉字',
  pinyin: '拼音',
  english: '英语',
  math: '数学',
  safety: '安全',
};

const summary = computed<DiarySummaryData>(() => normalizeDiarySummary(props.data));
const isEmpty = computed(() => summary.value.source === 'empty');
const isDemo = computed(() => summary.value.isDemo === true);
const dateLabel = computed(() => summary.value.dateLabel ?? '今天');
const doneHabits = computed(() => summary.value.safetyHabits.filter((habit) => habit.done));
const words = computed(() => summary.value.newWords ?? []);

function close(): void {
  if (props.open) emit('update:open', false);
  emit('close');
}

function confirm(): void {
  if (props.saving) return;
  emit('confirm', summary.value);
}

defineExpose({
  close,
  confirm,
  getSummary: (): DiarySummaryData => summary.value,
});
</script>

<template>
  <div
    v-if="open"
    class="diary-root"
    data-testid="diary-summary-modal"
    :data-source="summary.source"
    :data-demo="isDemo ? 'true' : 'false'"
    role="dialog"
    aria-modal="true"
    aria-label="今日海岛探险日记"
  >
    <div class="diary-backdrop" aria-hidden="true" />
    <section class="diary-dialog">
      <header class="diary-head">
        <div class="diary-heading">
          <span class="diary-eyebrow">探险日记 · {{ dateLabel }}</span>
          <h2 class="diary-title">今日海岛探险日记</h2>
        </div>
        <button type="button" class="icon-btn" data-testid="diary-close" aria-label="关闭探险日记" @click="close">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" />
          </svg>
        </button>
      </header>

      <div v-if="isDemo" class="demo-badge" data-testid="diary-demo-badge" role="note">
        <span class="demo-dot" aria-hidden="true">✦</span>
        演示数据 · 仅用于预览收尾流程，不代表今天的真实记录
      </div>

      <!-- 优雅空态：不伪造任何数字 -->
      <div v-if="isEmpty" class="empty-state" data-testid="diary-empty">
        <svg class="empty-illustration" viewBox="0 0 120 96" aria-hidden="true">
          <ellipse cx="60" cy="82" rx="40" ry="8" fill="#eef3fa" />
          <rect x="30" y="22" width="60" height="52" rx="12" fill="#ffffff" stroke="#cfdcec" stroke-width="2.5" />
          <path d="M42 40h36M42 51h28M42 62h20" stroke="#dbe6f3" stroke-width="4" stroke-linecap="round" />
          <circle cx="82" cy="24" r="11" fill="#fff4dd" stroke="#ffd699" stroke-width="2.5" />
          <path d="M82 18l1.8 3.8 4.2.6-3 2.9.7 4.2-3.7-2-3.7 2 .7-4.2-3-2.9 4.2-.6L82 18Z" fill="#ffd65a" />
        </svg>
        <p class="empty-title">今天还没有探险记录</p>
        <p class="empty-desc">明天再来点亮新的发现吧！小岛和波比都在等你。</p>
      </div>

      <template v-else>
        <div class="stat-grid">
          <div class="stat-card words-card" data-testid="diary-new-words">
            <span class="stat-label">今日新学词</span>
            <span class="stat-value">
              <strong data-testid="diary-new-words-count">{{ summary.newWordsCount }}</strong>
              <small>个</small>
            </span>
            <span class="stat-note">汉字 · 拼音 · 英语</span>
          </div>
          <div class="stat-card stars-card" data-testid="diary-stars">
            <span class="stat-label">今日星星</span>
            <span class="stat-value">
              <strong data-testid="diary-stars-count">{{ summary.starsEarned }}</strong>
              <small>颗</small>
            </span>
            <span class="stat-note">每一颗都是好奇心的光</span>
          </div>
        </div>

        <div v-if="words.length > 0" class="word-list" data-testid="diary-word-list" aria-label="今日新学词条">
          <span v-for="(item, index) in words" :key="`${item.word}-${index}`" class="word-chip" :data-subject="item.subject">
            <span class="word-subject">{{ SUBJECT_TEXT[item.subject] ?? '词条' }}</span>
            <span class="word-text">{{ item.word }}</span>
          </span>
        </div>

        <section class="habit-card" data-testid="diary-safety-habits">
          <div class="habit-head">
            <h3 class="habit-title">安全好习惯</h3>
            <span class="habit-count" data-testid="diary-safety-count">完成 {{ doneHabits.length }} / {{ summary.safetyHabits.length }}</span>
          </div>
          <p v-if="summary.safetyHabits.length === 0" class="habit-empty">今天还没有记录到安全习惯，明天过马路记得看红绿灯哦。</p>
          <ul v-else class="habit-list">
            <li
              v-for="habit in summary.safetyHabits"
              :key="habit.id"
              class="habit-item"
              :class="{ 'is-done': habit.done }"
              :data-testid="`diary-habit-${habit.id}`"
            >
              <span class="habit-mark" aria-hidden="true">{{ habit.done ? '✓' : '○' }}</span>
              <span class="habit-label">{{ habit.label }}</span>
              <span class="habit-state">{{ habit.done ? '已做到' : '明天试试' }}</span>
            </li>
          </ul>
        </section>
      </template>

      <div class="save-area" aria-live="polite">
        <p v-if="saving" class="save-status saving" data-testid="diary-saving">
          正在把今天的探险安全地收进小保险箱…
        </p>
        <p v-else-if="saved" class="save-status saved" data-testid="diary-saved">
          今天的探险已经安全保存啦！{{ savedSlot ? `（存档槽 ${savedSlot}）` : '' }}
        </p>
        <p v-else-if="saveError" class="save-status error" data-testid="diary-save-error">
          {{ saveError }}
        </p>
        <p v-else class="save-status hint">确认后会把今天的日记加密保存在这台设备上，不会上传。</p>
      </div>

      <div class="diary-actions">
        <button
          type="button"
          class="primary-btn"
          data-testid="diary-confirm"
          :disabled="saving"
          @click="confirm"
        >
          {{ saving ? '保存中…' : saved ? '收下今天的日记' : '收下日记并保存' }}
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.diary-root {
  position: fixed;
  inset: 0;
  z-index: 78;
  pointer-events: auto;
  display: grid;
  place-items: center;
  padding: 14px;
  font-family: "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  color: #0d0d0d;
}

.diary-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(232, 240, 252, 0.86);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}

.diary-dialog {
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

.diary-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.diary-eyebrow {
  font-size: 12px;
  font-weight: 800;
  color: #10a37f;
  letter-spacing: 0.04em;
}

.diary-title {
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

.demo-badge {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  padding: 8px 12px;
  border-radius: 14px;
  background: #fff4dd;
  border: 1.5px dashed #ffce85;
  color: #8a4d00;
  font-size: 12px;
  font-weight: 800;
  line-height: 1.45;
}
.demo-dot {
  flex: none;
}

.empty-state {
  margin: 14px 0 6px;
  padding: 18px 14px 16px;
  border-radius: 22px;
  background: linear-gradient(180deg, #f8fbff 0%, #eef5fd 100%);
  border: 1.5px solid #e1ecfa;
  text-align: center;
}
.empty-illustration {
  width: 120px;
  height: 96px;
}
.empty-title {
  margin: 4px 0 4px;
  font-size: 17px;
  font-weight: 800;
}
.empty-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: #6e6e80;
}

.stat-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-top: 12px;
}

.stat-card {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 14px;
  border-radius: 20px;
  border: 1.5px solid #ececf1;
  background: #fcfcfd;
}
.words-card {
  background: linear-gradient(180deg, #f6fbff 0%, #eef6ff 100%);
  border-color: #dcebff;
}
.stars-card {
  background: linear-gradient(180deg, #fffdf5 0%, #fff6de 100%);
  border-color: #ffe6a8;
}

.stat-label {
  font-size: 12px;
  font-weight: 800;
  color: #6e6e80;
  letter-spacing: 0.02em;
}
.stat-value {
  display: flex;
  align-items: baseline;
  gap: 4px;
  color: #0d0d0d;
}
.stat-value strong {
  font-size: 34px;
  font-weight: 900;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}
.stat-value small {
  font-size: 13px;
  font-weight: 700;
  color: #6e6e80;
}
.stat-note {
  font-size: 11px;
  color: #8a8a9a;
}

.word-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

.word-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px 4px 5px;
  border-radius: 999px;
  background: #f4f7fb;
  border: 1px solid #e6edf6;
  font-size: 13px;
  font-weight: 700;
}
.word-subject {
  font-size: 10px;
  font-weight: 800;
  padding: 2px 5px;
  border-radius: 999px;
  background: #ffffff;
  color: #6e6e80;
}
.word-chip[data-subject='hanzi'] .word-subject {
  color: #a65c00;
  background: #fff0d9;
}
.word-chip[data-subject='pinyin'] .word-subject {
  color: #0b7a60;
  background: #dff7ef;
}
.word-chip[data-subject='english'] .word-subject {
  color: #1d5fbf;
  background: #e3eeff;
}

.habit-card {
  margin-top: 12px;
  padding: 12px 14px;
  border-radius: 20px;
  border: 1.5px solid #e6f3ee;
  background: linear-gradient(180deg, #fbfefd 0%, #f1fbf7 100%);
}

.habit-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.habit-title {
  margin: 0;
  font-size: 14px;
  font-weight: 800;
}
.habit-count {
  font-size: 12px;
  font-weight: 700;
  color: #0b7a60;
}
.habit-empty {
  margin: 2px 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: #6e6e80;
}

.habit-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.habit-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: #6e6e80;
}
.habit-item.is-done {
  color: #1f2430;
  font-weight: 700;
}
.habit-mark {
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 900;
  background: #f2f2f5;
  color: #8a8a9a;
}
.habit-item.is-done .habit-mark {
  background: #10a37f;
  color: #ffffff;
}
.habit-label {
  flex: 1;
  min-width: 0;
}
.habit-state {
  flex: none;
  font-size: 11px;
  font-weight: 700;
  color: #0b7a60;
}
.habit-item:not(.is-done) .habit-state {
  color: #8a8a9a;
}

.save-area {
  min-height: 22px;
  margin-top: 12px;
}
.save-status {
  margin: 0;
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1.5;
}
.save-status.saving {
  color: #1d5fbf;
}
.save-status.saved {
  color: #0b7a60;
}
.save-status.error {
  color: #a65c00;
}
.save-status.hint {
  color: #6e6e80;
  font-weight: 600;
}

.diary-actions {
  margin-top: 10px;
}

.primary-btn {
  width: 100%;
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
  font-family: inherit;
  transition: transform 0.12s ease, opacity 0.12s ease;
}
.primary-btn:active {
  transform: scale(0.98);
}
.primary-btn:disabled {
  opacity: 0.55;
  cursor: default;
  box-shadow: none;
}
.primary-btn:focus-visible {
  outline: 3px solid #1d5fbf;
  outline-offset: 2px;
}

@media (max-width: 380px) {
  .diary-dialog {
    padding: 12px 12px 14px;
    border-radius: 24px;
  }
  .stat-value strong {
    font-size: 28px;
  }
}
</style>
