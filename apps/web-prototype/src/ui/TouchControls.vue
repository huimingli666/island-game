<script setup lang="ts">
/**
 * TouchControls（T13）：左手动态浮动虚拟摇杆 + 右手 ≤3 个大按钮。
 * - 摇杆：在左下区域任意位置按下即在指尖生成摇杆底盘，拖出即走，松手回中；
 *   通过 emit('move') 与可选 inputManager.setTouchMove() 双通道输出。
 * - 右手按钮：扫描眼 / 跳跃 / 万能胶囊（≤3 个，热区 ≥ 64px，避开屏幕中央）。
 * - 所有按钮使用原生 <button>，支持键盘与无障碍；带稳定 data-testid 供 T17 使用。
 */
import { onBeforeUnmount, reactive, ref, watch } from 'vue';
import type { InputManager } from '../input/InputManager';

export interface TouchMoveVector {
  /** 左右：-1（左）..1（右） */
  x: number;
  /** 前后：-1（后）..1（前） */
  y: number;
}

const props = withDefaults(
  defineProps<{
    disabled?: boolean;
    /** 可选：直接绑定 InputManager（移动 / 跳跃持有状态 / 触发跳跃）。 */
    inputManager?: InputManager | null;
    showScan?: boolean;
    showJump?: boolean;
    showCapsule?: boolean;
    scanLabel?: string;
    jumpLabel?: string;
    capsuleLabel?: string;
  }>(),
  {
    disabled: false,
    inputManager: null,
    showScan: true,
    showJump: true,
    showCapsule: true,
    scanLabel: '扫描眼',
    jumpLabel: '跳跃',
    capsuleLabel: '万能胶囊',
  },
);

const emit = defineEmits<{
  (event: 'move', vector: TouchMoveVector): void;
  (event: 'jump'): void;
  (event: 'scan'): void;
  (event: 'capsule'): void;
  (event: 'jump-held', held: boolean): void;
}>();

const JOYSTICK_RADIUS = 54;
const DEADZONE = 0.12;

const zoneRef = ref<HTMLElement | null>(null);
const joyActive = ref(false);
const joyPointerId = ref<number | null>(null);
const base = reactive({ x: 0, y: 0 });
const knob = reactive({ x: 0, y: 0 });
const vector = reactive<TouchMoveVector>({ x: 0, y: 0 });
const jumpHeld = ref(false);

const scanCount = ref(0);

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function applyVector(x: number, y: number): void {
  const magnitude = Math.hypot(x, y);
  let nextX = x;
  let nextY = y;
  if (magnitude < DEADZONE) {
    nextX = 0;
    nextY = 0;
  } else {
    // 重新归一化到 0..1，同时保留方向
    const limited = Math.min(1, magnitude);
    nextX = (x / magnitude) * limited;
    nextY = (y / magnitude) * limited;
    nextX = Math.round(nextX * 1000) / 1000;
    nextY = Math.round(nextY * 1000) / 1000;
  }
  vector.x = nextX;
  vector.y = nextY;
  emit('move', { x: nextX, y: nextY });
  props.inputManager?.setTouchMove(nextX, nextY);
}

function resetJoystick(): void {
  const wasActive = joyActive.value;
  joyActive.value = false;
  joyPointerId.value = null;
  knob.x = 0;
  knob.y = 0;
  vector.x = 0;
  vector.y = 0;
  if (wasActive || props.inputManager) {
    emit('move', { x: 0, y: 0 });
    props.inputManager?.setTouchMove(0, 0);
  }
}

function onZonePointerDown(event: PointerEvent): void {
  if (props.disabled) return;
  if (joyActive.value) return;
  if (event.button !== undefined && event.button !== 0 && event.pointerType === 'mouse') return;
  event.preventDefault();
  joyActive.value = true;
  joyPointerId.value = event.pointerId;
  base.x = event.clientX;
  base.y = event.clientY;
  knob.x = 0;
  knob.y = 0;
  try {
    zoneRef.value?.setPointerCapture?.(event.pointerId);
  } catch {
    // 某些环境不支持 pointer capture，退化为普通事件
  }
  applyVector(0, 0);
}

function onZonePointerMove(event: PointerEvent): void {
  if (!joyActive.value || props.disabled) return;
  if (joyPointerId.value !== null && event.pointerId !== joyPointerId.value) return;
  event.preventDefault();
  const dx = event.clientX - base.x;
  const dy = event.clientY - base.y;
  const distance = Math.hypot(dx, dy);
  const scale = distance > JOYSTICK_RADIUS ? JOYSTICK_RADIUS / distance : 1;
  knob.x = dx * scale;
  knob.y = dy * scale;
  const nx = clamp(dx / JOYSTICK_RADIUS, -1, 1);
  const ny = clamp(-dy / JOYSTICK_RADIUS, -1, 1);
  applyVector(nx, ny);
}

function onZonePointerUp(event: PointerEvent): void {
  if (!joyActive.value) return;
  if (joyPointerId.value !== null && event.pointerId !== joyPointerId.value) return;
  try {
    zoneRef.value?.releasePointerCapture?.(event.pointerId);
  } catch {
    // 忽略
  }
  resetJoystick();
}

function onScan(): void {
  if (props.disabled) return;
  scanCount.value += 1;
  emit('scan');
}

function onJumpClick(): void {
  if (props.disabled) return;
  emit('jump');
  props.inputManager?.triggerJump();
}

function setJumpHeld(held: boolean): void {
  if (props.disabled) {
    if (jumpHeld.value) {
      jumpHeld.value = false;
      props.inputManager?.setTouchJumpHeld(false);
      emit('jump-held', false);
    }
    return;
  }
  if (jumpHeld.value === held) return;
  jumpHeld.value = held;
  props.inputManager?.setTouchJumpHeld(held);
  emit('jump-held', held);
}

function onJumpDown(): void {
  setJumpHeld(true);
}

function onJumpUp(): void {
  setJumpHeld(false);
}

function onCapsule(): void {
  if (props.disabled) return;
  emit('capsule');
}

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) {
      resetJoystick();
      setJumpHeld(false);
    }
  },
);

onBeforeUnmount(() => {
  resetJoystick();
  if (jumpHeld.value) {
    jumpHeld.value = false;
    props.inputManager?.setTouchJumpHeld(false);
  }
});

defineExpose({
  resetJoystick,
  getVector: (): TouchMoveVector => ({ x: vector.x, y: vector.y }),
  isJoystickActive: (): boolean => joyActive.value,
  getScanPressCount: (): number => scanCount.value,
});
</script>

<template>
  <div class="touch-controls" :class="{ 'is-disabled': disabled }" data-testid="touch-controls">
    <!-- 左手：动态浮动虚拟摇杆触控区（仅占左下角，不遮挡中央视线） -->
    <div
      ref="zoneRef"
      class="joystick-zone"
      data-testid="touch-joystick-zone"
      role="group"
      aria-label="移动摇杆：在左下角按住并拖动，松手回到中间"
      @pointerdown="onZonePointerDown"
      @pointermove="onZonePointerMove"
      @pointerup="onZonePointerUp"
      @pointercancel="onZonePointerUp"
      @lostpointercapture="onZonePointerUp"
    >
      <div v-if="!joyActive" class="joystick-dock" aria-hidden="true">
        <span class="dock-arrow dock-arrow-up" />
        <span class="dock-arrow dock-arrow-down" />
        <span class="dock-arrow dock-arrow-left" />
        <span class="dock-arrow dock-arrow-right" />
        <span class="dock-label">按住这里拖动</span>
      </div>
      <div
        v-if="joyActive"
        class="joystick-base"
        data-testid="touch-joystick-base"
        :style="{ left: `${base.x}px`, top: `${base.y}px` }"
        aria-hidden="true"
      >
        <span class="base-ring" />
        <span
          class="joystick-knob"
          data-testid="touch-joystick-knob"
          :style="{ transform: `translate(${knob.x}px, ${knob.y}px)` }"
        />
      </div>
      <span class="joystick-state" data-testid="touch-joystick-vector" aria-hidden="true">
        {{ Math.round(vector.x * 100) / 100 }},{{ Math.round(vector.y * 100) / 100 }}
      </span>
    </div>

    <!-- 右手：≤3 个大图标按钮 -->
    <div class="action-cluster" role="group" aria-label="动作按钮">
      <button
        v-if="showScan"
        type="button"
        class="action-btn action-scan"
        data-testid="touch-scan"
        :disabled="disabled"
        :aria-label="`${scanLabel}：扫描眼前的事物`"
        @click="onScan"
      >
        <svg class="btn-icon" viewBox="0 0 48 48" aria-hidden="true">
          <path
            d="M6 24c5-8 11-12 18-12s13 4 18 12c-5 8-11 12-18 12S11 32 6 24Z"
            fill="none"
            stroke="currentColor"
            stroke-width="3.2"
            stroke-linejoin="round"
          />
          <circle cx="24" cy="24" r="6.2" fill="currentColor" />
          <circle cx="26.2" cy="21.8" r="2.1" fill="#ffffff" />
          <path d="M38 8l1.4 3.6L43 13l-3.6 1.4L38 18l-1.4-3.6L33 13l3.6-1.4Z" fill="#ffd65a" />
        </svg>
        <span class="btn-label">{{ scanLabel }}</span>
      </button>

      <button
        v-if="showJump"
        type="button"
        class="action-btn action-jump"
        :class="{ 'is-held': jumpHeld }"
        data-testid="touch-jump"
        :disabled="disabled"
        :aria-label="`${jumpLabel}：轻轻跳一下`"
        @pointerdown="onJumpDown"
        @pointerup="onJumpUp"
        @pointercancel="onJumpUp"
        @pointerleave="onJumpUp"
        @click="onJumpClick"
      >
        <svg class="btn-icon" viewBox="0 0 48 48" aria-hidden="true">
          <path
            d="M24 8l11 14h-7v10h-8V22h-7Z"
            fill="currentColor"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linejoin="round"
          />
          <path d="M12 38c4 2.4 8 3.6 12 3.6s8-1.2 12-3.6" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" />
        </svg>
        <span class="btn-label">{{ jumpLabel }}</span>
      </button>

      <button
        v-if="showCapsule"
        type="button"
        class="action-btn action-capsule"
        data-testid="touch-capsule"
        :disabled="disabled"
        :aria-label="`${capsuleLabel}：随叫随到的万能胶囊袋`"
        @click="onCapsule"
      >
        <svg class="btn-icon" viewBox="0 0 48 48" aria-hidden="true">
          <rect x="11" y="18" width="26" height="22" rx="8" fill="currentColor" />
          <path d="M17 18c0-6 3.2-10 7-10s7 4 7 10" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" />
          <circle cx="20" cy="28" r="2.2" fill="#ffffff" />
          <circle cx="28" cy="28" r="2.2" fill="#ffffff" />
          <path d="M20 34c2.4 1.8 5.6 1.8 8 0" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" />
        </svg>
        <span class="btn-label">{{ capsuleLabel }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.touch-controls {
  position: absolute;
  inset: 0;
  z-index: 20;
  pointer-events: none;
  font-family: "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  color: #0d0d0d;
  user-select: none;
  -webkit-user-select: none;
}

.touch-controls.is-disabled {
  opacity: 0.45;
}

/* ---------------- 左手摇杆 ---------------- */
.joystick-zone {
  position: absolute;
  left: 0;
  bottom: 0;
  width: min(46vw, 340px);
  height: min(52vh, 380px);
  min-height: 200px;
  pointer-events: auto;
  touch-action: none;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.joystick-dock {
  position: absolute;
  left: max(28px, env(safe-area-inset-left, 0px) + 20px);
  bottom: max(28px, env(safe-area-inset-bottom, 0px) + 20px);
  width: 112px;
  height: 112px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.62);
  border: 2px solid rgba(13, 13, 13, 0.1);
  box-shadow: 0 8px 22px rgba(13, 13, 13, 0.08);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  display: grid;
  place-items: center;
}

.dock-label {
  position: absolute;
  bottom: -26px;
  left: 50%;
  transform: translateX(-50%);
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
  color: #6e6e80;
  background: rgba(255, 255, 255, 0.8);
  padding: 2px 10px;
  border-radius: 999px;
}

.dock-arrow {
  position: absolute;
  width: 0;
  height: 0;
  opacity: 0.35;
}
.dock-arrow-up {
  top: 12px;
  border-left: 7px solid transparent;
  border-right: 7px solid transparent;
  border-bottom: 10px solid #10a37f;
}
.dock-arrow-down {
  bottom: 12px;
  border-left: 7px solid transparent;
  border-right: 7px solid transparent;
  border-top: 10px solid #10a37f;
}
.dock-arrow-left {
  left: 12px;
  border-top: 7px solid transparent;
  border-bottom: 7px solid transparent;
  border-right: 10px solid #10a37f;
}
.dock-arrow-right {
  right: 12px;
  border-top: 7px solid transparent;
  border-bottom: 7px solid transparent;
  border-left: 10px solid #10a37f;
}

.joystick-base {
  position: fixed;
  width: 128px;
  height: 128px;
  margin-left: -64px;
  margin-top: -64px;
  border-radius: 50%;
  pointer-events: none;
  display: grid;
  place-items: center;
  background: rgba(255, 255, 255, 0.35);
  box-shadow: 0 10px 30px rgba(13, 13, 13, 0.12);
}

.base-ring {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  border: 2.5px dashed rgba(16, 163, 127, 0.55);
}

.joystick-knob {
  width: 60px;
  height: 60px;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 30%, #ffffff 0%, #d9f5ec 55%, #8fe0c8 100%);
  border: 2px solid rgba(16, 163, 127, 0.6);
  box-shadow: 0 6px 16px rgba(16, 163, 127, 0.28);
  will-change: transform;
}

.joystick-state {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

/* ---------------- 右手动作按钮 ---------------- */
.action-cluster {
  position: absolute;
  right: max(16px, env(safe-area-inset-right, 0px) + 12px);
  bottom: max(20px, env(safe-area-inset-bottom, 0px) + 14px);
  display: flex;
  flex-direction: column-reverse;
  align-items: flex-end;
  gap: 12px;
  pointer-events: none;
}

.action-btn {
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: 72px;
  min-height: 72px;
  padding: 8px 10px 7px;
  border-radius: 24px;
  border: 2px solid rgba(13, 13, 13, 0.08);
  background: rgba(255, 255, 255, 0.92);
  color: #0d0d0d;
  box-shadow: 0 10px 24px rgba(13, 13, 13, 0.12);
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  transition: transform 0.12s ease, box-shadow 0.12s ease, background 0.12s ease;
}

.action-btn:active {
  transform: scale(0.94);
}

.action-btn:focus-visible {
  outline: 3px solid #10a37f;
  outline-offset: 3px;
}

.action-btn:disabled {
  cursor: default;
}

.btn-icon {
  width: 34px;
  height: 34px;
  flex: none;
}

.btn-label {
  font-size: 12px;
  font-weight: 700;
  line-height: 1.2;
  white-space: nowrap;
}

.action-scan {
  background: linear-gradient(160deg, #10a37f 0%, #0d8a6b 100%);
  color: #ffffff;
  border-color: rgba(255, 255, 255, 0.5);
  box-shadow: 0 12px 26px rgba(16, 163, 127, 0.34);
  min-width: 84px;
  min-height: 84px;
  border-radius: 28px;
}
.action-scan .btn-icon {
  width: 40px;
  height: 40px;
}
.action-scan .btn-label {
  font-size: 13px;
}

.action-jump {
  color: #1d5fbf;
  background: rgba(255, 255, 255, 0.94);
}
.action-jump.is-held {
  background: #e7f1ff;
  box-shadow: 0 6px 14px rgba(29, 95, 191, 0.22) inset;
}

.action-capsule {
  color: #a65c00;
  background: rgba(255, 255, 255, 0.94);
}

@media (max-height: 430px) {
  .joystick-zone {
    height: 76vh;
    width: 40vw;
  }
  .action-btn {
    min-width: 64px;
    min-height: 64px;
    padding: 5px 7px;
    border-radius: 20px;
  }
  .action-scan {
    min-width: 72px;
    min-height: 72px;
  }
  .btn-icon {
    width: 28px;
    height: 28px;
  }
  .action-cluster {
    gap: 8px;
  }
}
</style>
