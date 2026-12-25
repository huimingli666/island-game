<script setup lang="ts">
/**
 * HudOverlay（T13）：顶部极简 HUD —— 星星计数 + 视角切换 + 家长门小锁。
 * 严禁出现饥饿 / 体力等数值、进度条或红黄警示条。
 */
import { computed } from 'vue';

const props = withDefaults(
  defineProps<{
    stars: number;
    /** 当前视角：third（第三人称）/ first（第一人称）。 */
    viewMode?: 'third' | 'first';
    showParentLock?: boolean;
    showTitle?: boolean;
    title?: string;
  }>(),
  {
    viewMode: 'third',
    showParentLock: true,
    showTitle: true,
    title: '光之积木岛',
  },
);

const emit = defineEmits<{
  (event: 'toggle-view'): void;
  (event: 'open-parental-gate'): void;
}>();

const safeStars = computed(() => {
  const value = Number(props.stars);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
});

const viewLabel = computed(() => (props.viewMode === 'first' ? '第一人称' : '第三人称'));
const nextViewLabel = computed(() => (props.viewMode === 'first' ? '切换到第三人称' : '切换到第一人称'));

function onToggleView(): void {
  emit('toggle-view');
}

function onOpenParentalGate(): void {
  emit('open-parental-gate');
}
</script>

<template>
  <header class="hud" data-testid="hud-overlay" aria-label="顶部信息栏">
    <div class="hud-left">
      <div class="star-pill" data-testid="hud-star-count" :aria-label="`已获得 ${safeStars} 颗星星`">
        <svg class="star-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M12 2.6l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.5 6.1 20.6l1.2-6.5L2.5 9.5l6.6-.9L12 2.6Z"
            fill="#ffd65a"
            stroke="#f0a800"
            stroke-width="1.4"
            stroke-linejoin="round"
          />
        </svg>
        <span class="star-number" data-testid="hud-star-value">{{ safeStars }}</span>
        <span class="star-unit">颗星</span>
      </div>
      <span v-if="showTitle" class="hud-title">{{ title }}</span>
    </div>

    <div class="hud-right">
      <button
        type="button"
        class="hud-btn view-btn"
        data-testid="hud-view-toggle"
        :aria-label="`切换视角，当前${viewLabel}，点击${nextViewLabel}`"
        :title="nextViewLabel"
        @click="onToggleView"
      >
        <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M3.5 12c2.5-4.2 5.4-6.2 8.5-6.2s6 2 8.5 6.2c-2.5 4.2-5.4 6.2-8.5 6.2s-6-2-8.5-6.2Z"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linejoin="round"
          />
          <circle cx="12" cy="12" r="2.6" fill="currentColor" />
        </svg>
        <span class="hud-btn-text">{{ viewLabel }}</span>
      </button>

      <button
        v-if="showParentLock"
        type="button"
        class="hud-btn lock-btn"
        data-testid="hud-parent-lock"
        aria-label="家长门：请家长解锁"
        title="家长门"
        @click="onOpenParentalGate"
      >
        <svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="4.5" y="10.5" width="15" height="10" rx="3" fill="currentColor" opacity="0.9" />
          <path
            d="M8 10.5V8a4 4 0 0 1 8 0v2.5"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
          />
          <circle cx="12" cy="15.2" r="1.6" fill="#ffffff" />
        </svg>
        <span class="hud-btn-text">家长</span>
      </button>
    </div>
  </header>
</template>

<style scoped>
.hud {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 30;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: calc(10px + env(safe-area-inset-top, 0px)) max(14px, env(safe-area-inset-right, 0px) + 10px) 10px
    max(14px, env(safe-area-inset-left, 0px) + 10px);
  pointer-events: none;
  font-family: "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  color: #0d0d0d;
}

.hud-left,
.hud-right {
  display: flex;
  align-items: center;
  gap: 10px;
  pointer-events: auto;
}

.hud-left {
  min-width: 0;
}

.star-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px 7px 10px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.94);
  border: 1px solid #ececf1;
  box-shadow: 0 6px 18px rgba(13, 13, 13, 0.08);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.star-icon {
  width: 24px;
  height: 24px;
  flex: none;
}

.star-number {
  font-size: 20px;
  font-weight: 800;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: #0d0d0d;
}

.star-unit {
  font-size: 12px;
  font-weight: 600;
  color: #6e6e80;
}

.hud-title {
  font-size: 13px;
  font-weight: 700;
  color: #ffffff;
  text-shadow: 0 1px 6px rgba(13, 13, 13, 0.45);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.hud-right {
  flex: none;
}

.hud-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 48px;
  min-width: 48px;
  padding: 8px 14px;
  border-radius: 999px;
  border: 1px solid #ececf1;
  background: rgba(255, 255, 255, 0.94);
  color: #0d0d0d;
  box-shadow: 0 6px 18px rgba(13, 13, 13, 0.08);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  transition: transform 0.12s ease, background 0.12s ease;
}

.hud-btn:hover {
  background: #ffffff;
}

.hud-btn:active {
  transform: scale(0.95);
}

.hud-btn:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 3px;
}

.hud-icon {
  width: 20px;
  height: 20px;
  flex: none;
}

.hud-btn-text {
  font-size: 13px;
  font-weight: 700;
  white-space: nowrap;
}

.view-btn {
  color: #1d5fbf;
}

.lock-btn {
  color: #6e6e80;
}

/* 触控热区在移动端放大到 ≥56px，但保持视觉轻量 */
@media (pointer: coarse) {
  .hud-btn {
    min-height: 56px;
    padding: 10px 16px;
    border-radius: 20px;
  }
  .star-pill {
    min-height: 56px;
  }
}

@media (max-width: 420px) {
  .hud-title {
    display: none;
  }
  .hud-btn-text {
    display: none;
  }
  .hud-btn {
    padding: 8px 12px;
  }
}
</style>
