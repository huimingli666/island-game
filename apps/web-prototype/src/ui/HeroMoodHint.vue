<script setup lang="ts">
/**
 * HeroMoodHint（T13）：去数值条的生活状态拟人化提示。
 * 只显示语义表现：波比打哈欠 / 小金毛叼碗 / 胸口橙灯 / 满格光环；
 * 绝不显示饱食度、精力值或任何进度条 / 百分比。
 * 数据来源：life.presentation 事件（LifeStateMachine）或直接传入 presentation prop。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { IEventBus } from '@island/core/ports';
import {
  LIFE_EVENTS,
  type LifeDirective,
  type LifePresentation,
  type LifePresentationEvent,
} from '@island/core/states';

const props = withDefaults(
  defineProps<{
    presentation?: LifePresentation | null;
    /** 便于取初值：任何提供 getPresentation() 的对象（LifeStateMachine）。 */
    life?: { getPresentation(): LifePresentation } | null;
    eventBus?: IEventBus | null;
    /** 自动收起时间（ms）；<=0 表示不自动收起。 */
    autoHideMs?: number;
    /** 爽点锁定期间（滑草 / 过山车 / 飞行等）强制隐藏。 */
    suppressed?: boolean;
  }>(),
  {
    presentation: null,
    life: null,
    eventBus: null,
    autoHideMs: 6500,
    suppressed: false,
  },
);

const emit = defineEmits<{
  (event: 'show', directive: LifeDirective): void;
  (event: 'dismiss'): void;
}>();

interface MoodCopy {
  title: string;
  message: string;
  tone: 'energy' | 'satiety' | 'both' | 'replenished';
}

const COPY: Record<Exclude<LifeDirective, 'none'>, MoodCopy> = {
  yawn: {
    title: '波比打了个大哈欠',
    message: '波比有点困啦，我们回家充充电、休息一下吧。',
    tone: 'energy',
  },
  dog_brings_bowl: {
    title: '小金毛叼着饭碗来啦',
    message: '小金毛把空饭碗叼来了，我们一起回家吃点好吃的吧。',
    tone: 'satiety',
  },
  chest_light_orange: {
    title: '波比胸口的灯变成橙色啦',
    message: '波比胸口的指示灯暖暖地闪着橙色，它想歇一会儿啦。',
    tone: 'both',
  },
  full_halo: {
    title: '满满的活力！',
    message: '波比和小金毛都精神满满，继续开心探险吧！',
    tone: 'replenished',
  },
};

const current = ref<LifePresentation | null>(null);
let hideTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribe: (() => void) | null = null;

const visible = computed(() => {
  if (props.suppressed) return false;
  const value = current.value;
  if (!value) return false;
  if (value.suppressed) return false;
  return value.directive !== 'none';
});

const directive = computed<LifeDirective>(() => current.value?.directive ?? 'none');
const copy = computed<MoodCopy | null>(() => {
  if (!visible.value) return null;
  const key = directive.value;
  if (key === 'none') return null;
  return COPY[key];
});

function clearHideTimer(): void {
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function dismiss(): void {
  clearHideTimer();
  if (current.value === null) return;
  current.value = null;
  emit('dismiss');
}

function show(presentation: LifePresentation): void {
  if (!presentation) return;
  if (presentation.directive === 'none') {
    clearHideTimer();
    current.value = null;
    return;
  }
  current.value = {
    mood: presentation.mood,
    directive: presentation.directive,
    suppressed: Boolean(presentation.suppressed),
  };
  emit('show', presentation.directive);
  clearHideTimer();
  if (typeof window !== 'undefined' && props.autoHideMs > 0) {
    hideTimer = setTimeout(() => {
      hideTimer = null;
      current.value = null;
    }, props.autoHideMs);
  }
}

function handlePresentationEvent(payload: LifePresentationEvent): void {
  if (!payload) return;
  show({ mood: payload.mood, directive: payload.directive, suppressed: false });
}

function syncFromLife(): void {
  if (!props.life) return;
  try {
    const presentation = props.life.getPresentation();
    if (presentation.directive !== 'none') show(presentation);
  } catch {
    // 忽略：来源对象可能已销毁
  }
}

watch(
  () => props.presentation,
  (presentation) => {
    if (presentation) show(presentation);
    else if (props.life) syncFromLife();
    else dismiss();
  },
  { immediate: true },
);

watch(
  () => props.suppressed,
  (suppressed) => {
    if (suppressed) {
      clearHideTimer();
      current.value = null;
    }
  },
);

onMounted(() => {
  if (!props.presentation && props.life) syncFromLife();
  if (props.eventBus) {
    unsubscribe = props.eventBus.on<LifePresentationEvent>(
      LIFE_EVENTS.presentation,
      handlePresentationEvent,
    );
  }
});

onBeforeUnmount(() => {
  clearHideTimer();
  unsubscribe?.();
  unsubscribe = null;
});

defineExpose({
  show,
  dismiss,
  isVisible: (): boolean => visible.value,
});
</script>

<template>
  <section
      v-if="visible && copy"
      class="mood-hint"
      :class="`tone-${copy.tone}`"
      data-testid="hero-mood-hint"
      :data-directive="directive"
      role="status"
      aria-live="polite"
    >
      <div class="mood-illustration" aria-hidden="true">
        <!-- 打哈欠：闭眼波比 + 飘出的 zZ -->
        <svg v-if="directive === 'yawn'" viewBox="0 0 96 96" class="mood-svg">
          <circle cx="46" cy="52" r="30" fill="#f4f7fb" stroke="#0d0d0d" stroke-width="2.5" />
          <path d="M46 22v-8" stroke="#0d0d0d" stroke-width="2.5" stroke-linecap="round" />
          <circle cx="46" cy="12" r="5" fill="#10a37f" />
          <path d="M31 48c3 4 8 4 11 0M50 48c3 4 8 4 11 0" fill="none" stroke="#0d0d0d" stroke-width="2.6" stroke-linecap="round" />
          <ellipse cx="46" cy="63" rx="7" ry="8" fill="#1d5fbf" opacity="0.85" />
          <circle cx="30" cy="58" r="4" fill="#ffc9b8" opacity="0.8" />
          <circle cx="62" cy="58" r="4" fill="#ffc9b8" opacity="0.8" />
          <text x="70" y="22" font-size="15" font-weight="800" fill="#6e6e80" class="zz">z</text>
          <text x="80" y="12" font-size="11" font-weight="800" fill="#a7a7b5" class="zz zz-two">z</text>
        </svg>

        <!-- 叼碗：小金毛 + 饭碗 -->
        <svg v-else-if="directive === 'dog_brings_bowl'" viewBox="0 0 96 96" class="mood-svg">
          <ellipse cx="48" cy="44" rx="25" ry="22" fill="#ffe2b8" stroke="#0d0d0d" stroke-width="2.5" />
          <path d="M23 42c-8-6-10-16-4-20 6-3 12 3 14 10M73 42c8-6 10-16 4-20-6-3-12 3-14 10" fill="#f4c88c" stroke="#0d0d0d" stroke-width="2.5" stroke-linejoin="round" />
          <circle cx="39" cy="44" r="3.2" fill="#0d0d0d" />
          <circle cx="57" cy="44" r="3.2" fill="#0d0d0d" />
          <ellipse cx="48" cy="52" rx="4.2" ry="3.2" fill="#0d0d0d" />
          <path d="M48 55v5M42 61c3 3 9 3 12 0" fill="none" stroke="#0d0d0d" stroke-width="2.4" stroke-linecap="round" />
          <path d="M22 48c-7 4-8 12-3 17 4-6 6-9 6-17Z" fill="#e5484d" />
          <path d="M30 70h36l-4 14H34Z" fill="#10a37f" stroke="#0d0d0d" stroke-width="2.5" stroke-linejoin="round" />
          <ellipse cx="48" cy="70" rx="18" ry="5" fill="#d9f5ec" stroke="#0d0d0d" stroke-width="2.5" />
        </svg>

        <!-- 橙灯：胸口指示灯柔和闪橙色 -->
        <svg v-else-if="directive === 'chest_light_orange'" viewBox="0 0 96 96" class="mood-svg">
          <circle cx="48" cy="50" r="30" fill="#f4f7fb" stroke="#0d0d0d" stroke-width="2.5" />
          <rect x="34" y="40" width="28" height="14" rx="7" fill="#1d5fbf" opacity="0.85" />
          <circle cx="42" cy="47" r="3" fill="#ffffff" />
          <circle cx="54" cy="47" r="3" fill="#ffffff" />
          <circle cx="48" cy="62" r="8" class="orange-light" fill="#ff9f43" stroke="#f07c1e" stroke-width="2" />
          <path d="M48 20v-7" stroke="#0d0d0d" stroke-width="2.5" stroke-linecap="round" />
          <circle cx="48" cy="11" r="5" fill="#ff9f43" />
          <path d="M30 36c4-4 8-6 12-7M66 36c-4-4-8-6-12-7" fill="none" stroke="#0d0d0d" stroke-width="2.2" stroke-linecap="round" opacity="0.5" />
        </svg>

        <!-- 满格光环：金色光环 + 闪亮眼睛 -->
        <svg v-else viewBox="0 0 96 96" class="mood-svg">
          <ellipse cx="48" cy="18" rx="24" ry="7" fill="none" stroke="#ffd65a" stroke-width="5" class="halo" />
          <circle cx="48" cy="54" r="28" fill="#f4f7fb" stroke="#0d0d0d" stroke-width="2.5" />
          <circle cx="39" cy="52" r="3.6" fill="#0d0d0d" />
          <circle cx="57" cy="52" r="3.6" fill="#0d0d0d" />
          <path d="M40 63c4 4 12 4 16 0" fill="none" stroke="#0d0d0d" stroke-width="2.6" stroke-linecap="round" />
          <circle cx="48" cy="70" r="4.5" fill="#10a37f" />
          <circle cx="29" cy="60" r="4" fill="#ffc9b8" opacity="0.85" />
          <circle cx="67" cy="60" r="4" fill="#ffc9b8" opacity="0.85" />
          <path d="M16 30l2 4 4 2-4 2-2 4-2-4-4-2 4-2ZM80 32l1.6 3.4 3.4 1.6-3.4 1.6L80 42l-1.6-3.4-3.4-1.6 3.4-1.6Z" fill="#ffd65a" />
        </svg>
      </div>

      <div class="mood-text">
        <p class="mood-title">{{ copy.title }}</p>
        <p class="mood-message">{{ copy.message }}</p>
      </div>

      <button type="button" class="mood-dismiss" data-testid="hero-mood-dismiss" aria-label="知道啦，收起提示" @click="dismiss">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" />
        </svg>
      </button>
    </section>
</template>

<style scoped>
.mood-hint {
  position: absolute;
  top: calc(78px + env(safe-area-inset-top, 0px));
  left: 50%;
  transform: translateX(-50%);
  z-index: 28;
  display: flex;
  align-items: center;
  gap: 12px;
  width: min(440px, calc(100vw - 28px));
  padding: 12px 12px 12px 14px;
  border-radius: 24px;
  background: rgba(255, 255, 255, 0.96);
  border: 1px solid #ececf1;
  box-shadow: 0 14px 36px rgba(13, 13, 13, 0.14);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  font-family: "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  color: #0d0d0d;
  pointer-events: auto;
}

.mood-hint.tone-energy {
  border-color: #cfe0f8;
}
.mood-hint.tone-satiety {
  border-color: #bfe9dc;
}
.mood-hint.tone-both {
  border-color: #ffd6a8;
}
.mood-hint.tone-replenished {
  border-color: #ffe39a;
  background: linear-gradient(180deg, #ffffff 0%, #fffaf0 100%);
}

.mood-illustration {
  flex: none;
  width: 62px;
  height: 62px;
  border-radius: 18px;
  background: #f7f9fc;
  display: grid;
  place-items: center;
  overflow: hidden;
}

.mood-svg {
  width: 56px;
  height: 56px;
}

.mood-text {
  min-width: 0;
  flex: 1;
}

.mood-title {
  margin: 0 0 3px;
  font-size: 15px;
  font-weight: 800;
  line-height: 1.3;
}

.mood-message {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: #6e6e80;
}

.mood-dismiss {
  flex: none;
  width: 44px;
  height: 44px;
  min-width: 44px;
  min-height: 44px;
  border-radius: 50%;
  border: none;
  background: #f2f2f5;
  color: #6e6e80;
  display: grid;
  place-items: center;
  cursor: pointer;
  touch-action: manipulation;
}
.mood-dismiss svg {
  width: 18px;
  height: 18px;
}
.mood-dismiss:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 2px;
}

.orange-light {
  animation: orange-pulse 1.8s ease-in-out infinite;
  transform-origin: 48px 62px;
}

.halo {
  animation: halo-float 2.2s ease-in-out infinite;
}

.zz {
  animation: zz-float 2s ease-in-out infinite;
}
.zz-two {
  animation-delay: 0.5s;
}

@keyframes orange-pulse {
  0%,
  100% {
    opacity: 0.55;
    filter: drop-shadow(0 0 0 rgba(255, 159, 67, 0));
  }
  50% {
    opacity: 1;
    filter: drop-shadow(0 0 6px rgba(255, 159, 67, 0.9));
  }
}

@keyframes halo-float {
  0%,
  100% {
    transform: translateY(0);
    opacity: 0.85;
  }
  50% {
    transform: translateY(-2px);
    opacity: 1;
  }
}

@keyframes zz-float {
  0%,
  100% {
    transform: translateY(0);
    opacity: 0.5;
  }
  50% {
    transform: translateY(-3px);
    opacity: 1;
  }
}

.mood-hint {
  animation: mood-in 0.22s ease both;
}
@keyframes mood-in {
  0% {
    opacity: 0;
    translate: 0 -8px;
    scale: 0.96;
  }
  100% {
    opacity: 1;
    translate: 0 0;
    scale: 1;
  }
}

@media (max-width: 420px) {
  .mood-title {
    font-size: 14px;
  }
  .mood-message {
    font-size: 12px;
  }
  .mood-illustration {
    width: 52px;
    height: 52px;
  }
  .mood-svg {
    width: 46px;
    height: 46px;
  }
}
</style>
