/**
 * T16 轮式载具 Spike 挂载入口。
 *
 * 对外提供：
 *   mountVehicleSpike(container) => { dispose(), reset(), ready }
 * 隔离路由接入方式（主控负责在 App.vue 中懒加载，本 Spike 不修改 App）：
 *   const { mountVehicleSpike } = await import('./spikes/vehicle');
 *   const handle = mountVehicleSpike(containerEl);   // 容器需有尺寸（建议 100vw × 100vh）
 *   onBeforeUnmount(() => handle.dispose());
 *
 * 自行构建 DOM/HUD/键盘与触控输入/物理固定步循环/渲染；不依赖也不修改主线 App、UI、渲染、相机、物理模块。
 */

import {
  STEP_RATE_OPTIONS_HZ,
  DEFAULT_STEP_RATE_HZ,
  VEHICLE_TUNING,
  type StepRateHz,
} from './vehicleConfig';
import {
  VehiclePhysics,
  type VehicleInput,
  type VehicleTelemetry,
} from './vehiclePhysics';
import type { MetricsSummary, FrameJitterSummary } from './vehicleMetrics';
import type { RecoveryEvent, RecoveryPhase, RescueReason } from './vehicleRecovery';
import { pickNearestSafePointIndex } from './vehicleRecovery';
import { VehicleScene } from './vehicleScene';
import {
  runVehicleBenchmark,
  type BenchmarkEnvironment,
  type BenchmarkReport,
} from './vehicleBenchmark';

export interface VehicleSpikeHandle {
  /** 卸载：停止循环、移除监听与 DOM、释放 WebGL/Rapier 资源、移除调试 API。 */
  dispose(): void;
  /** 重置到起点（速度/计时/事件/指标/HUD/相机全部复位）。 */
  reset(): void;
  /** 异步初始化完成（true=成功；false=失败，界面会显示错误提示）。 */
  ready: Promise<boolean>;
}

export interface SpikeSnapshot {
  ready: boolean;
  frame: number;
  stepHz: number;
  phase: RecoveryPhase;
  simTimeSec: number;
  stepMs: number;
  worldStepMs: number;
  speedMps: number;
  speedKmh: number;
  forwardSpeedMps: number;
  tiltDeg: number;
  pitchDeg: number;
  rollDeg: number;
  yawDeg: number;
  angularSpeed: number;
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  contactCount: number;
  wheels: {
    inContact: boolean;
    suspensionLengthM: number;
    suspensionForceN: number;
    rotationRad: number;
    steeringRad: number;
  }[];
  recovery: {
    tiltOver: boolean;
    blocked: boolean;
    tiltSustainedSec: number;
    stuckSustainedSec: number;
    autoRightProgress: number;
    rescueProgress: number;
    rescueReason: RescueReason | null;
    rescueSafePointIndex: number;
    autoRightEnabled: boolean;
    rescueEnabled: boolean;
  };
  bubbleVisible: boolean;
  events: RecoveryEvent[];
  metrics: MetricsSummary;
  frameJitter: FrameJitterSummary;
  camera: [number, number, number];
  safePoints: { id: string; label: string; x: number; y: number; z: number }[];
  render: { calls: number; triangles: number };
  autoRightEnabled: boolean;
  rescueEnabled: boolean;
  hudText: string;
  bannerText: string;
}

export interface VehicleSpikeDebug {
  readonly version: string;
  isReady(): boolean;
  getSnapshot(): SpikeSnapshot;
  getMetrics(): MetricsSummary;
  getFrameJitter(reset?: boolean): FrameJitterSummary;
  resetFrameMetrics(): void;
  getEvents(): RecoveryEvent[];
  getEnvironment(): BenchmarkEnvironment;
  runBenchmark(): Promise<BenchmarkReport>;
  reset(): void;
  forceFlip(): void;
  placeAt(x: number, groundY: number, z: number, yaw?: number): void;
  setAutoRightEnabled(enabled: boolean): void;
  setStepRateHz(hz: number): void;
  setInput(input: Partial<VehicleInput> | null): void;
  dispose(): void;
}

declare global {
  interface Window {
    __vehicleSpike?: VehicleSpikeDebug;
  }
}

const SPIKE_VERSION = 'vehicle-spike-1.0.0';
const HUD_UPDATE_INTERVAL_MS = 70;
const MAX_STEPS_PER_FRAME = 12;
const WHEEL_LABELS = ['左前', '右前', '左后', '右后'] as const;
const MIN_SUSP_LEN = 0.04;
const MAX_SUSP_LEN = 0.3;

const STYLE_TEXT = `
.vspike-root {
  --ink: #0d0d0d;
  --muted: #6e6e80;
  --line: #ececf1;
  --accent: #10a37f;
  --amber: #b97a1a;
  --pink: #c2185b;
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 420px;
  overflow: hidden;
  background: #bfe2ff;
  color: var(--ink);
  font-family: "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
}
.vspike-root * { box-sizing: border-box; }
.vspike-canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.vspike-card {
  background: rgba(255, 255, 255, 0.93);
  border: 1px solid var(--line);
  border-radius: 14px;
  box-shadow: 0 8px 24px rgba(13, 13, 13, 0.10);
  backdrop-filter: blur(6px);
}
.vspike-title { position: absolute; top: 14px; left: 14px; padding: 12px 16px; max-width: min(430px, 46vw); z-index: 4; }
.vspike-badge { display: inline-block; font-size: 11px; font-weight: 700; letter-spacing: 0.04em; color: var(--accent); background: rgba(16, 163, 127, 0.10); border-radius: 999px; padding: 3px 9px; margin-bottom: 6px; }
.vspike-title h1 { margin: 0 0 4px; font-size: 18px; line-height: 1.3; }
.vspike-title p { margin: 0; font-size: 12px; line-height: 1.5; color: var(--muted); }
.vspike-hud { position: absolute; top: 14px; right: 14px; width: 304px; padding: 12px 14px; z-index: 4; font-size: 12.5px; }
.vspike-hud-row { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; padding: 3px 0; }
.vspike-hud-row > span { color: var(--muted); white-space: nowrap; }
.vspike-hud-row > strong { font-weight: 650; font-variant-numeric: tabular-nums; text-align: right; }
.vspike-hud-row.vspike-sub { font-size: 11.5px; padding: 1px 0; }
.vspike-hud-row.vspike-sub > span:last-child { color: var(--ink); font-variant-numeric: tabular-nums; }
.vspike-hud-sep { height: 1px; background: var(--line); margin: 5px 0; }
.vspike-wheels { display: grid; grid-template-columns: 34px 12px 1fr 48px; align-items: center; gap: 6px; padding: 1px 0; font-size: 11.5px; }
.vspike-wheel-label { color: var(--muted); }
.vspike-wheel-dot { width: 9px; height: 9px; border-radius: 50%; background: #c7c9d1; display: inline-block; }
.vspike-wheel-dot[data-on="true"] { background: var(--accent); }
.vspike-wheel-bar { position: relative; height: 6px; border-radius: 999px; background: #eef0f4; overflow: hidden; }
.vspike-wheel-bar > i { position: absolute; inset: 0 auto 0 0; width: 0%; border-radius: 999px; background: #10a37f; transition: width 60ms linear; }
.vspike-wheel-text { text-align: right; font-variant-numeric: tabular-nums; color: var(--ink); }
.vspike-phase { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 650; }
.vspike-phase[data-phase="driving"] { color: #0b7a5f; background: rgba(16, 163, 127, 0.12); }
.vspike-phase[data-phase="autoRighting"] { color: var(--amber); background: rgba(242, 178, 75, 0.18); }
.vspike-phase[data-phase="bubbleRescuing"] { color: var(--pink); background: rgba(255, 190, 224, 0.35); }
.vspike-phase[data-phase="cooldown"] { color: var(--muted); background: #f0f1f5; }
.vspike-banner {
  position: absolute; top: 16px; left: 50%; transform: translateX(-50%);
  z-index: 6; padding: 8px 16px; border-radius: 999px; font-size: 13px; font-weight: 650;
  white-space: nowrap; pointer-events: none;
  box-shadow: 0 6px 18px rgba(13, 13, 13, 0.12);
  border: 1px solid rgba(255, 255, 255, 0.8);
  transition: opacity 140ms ease;
}
.vspike-banner[hidden] { display: none; }
.vspike-banner[data-kind="autoRight"] { background: rgba(255, 243, 204, 0.96); color: #7a5410; }
.vspike-banner[data-kind="rescue"] { background: rgba(255, 224, 240, 0.97); color: #8c1c4f; }
.vspike-controls { position: absolute; left: 14px; bottom: 14px; z-index: 4; padding: 10px 12px; max-width: min(560px, 62vw); }
.vspike-buttons { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.vspike-btn {
  appearance: none; border: 1px solid #d9dbe3; background: #fff; color: var(--ink);
  border-radius: 10px; padding: 7px 12px; font-size: 12.5px; font-weight: 600; cursor: pointer;
  font-family: inherit; line-height: 1.2;
}
.vspike-btn:hover { border-color: #b9bcc8; }
.vspike-btn:active { transform: translateY(1px); }
.vspike-btn[data-active="true"] { border-color: var(--accent); color: #0b7a5f; background: rgba(16, 163, 127, 0.08); }
.vspike-select { border: 1px solid #d9dbe3; border-radius: 10px; padding: 6px 8px; font-size: 12.5px; background: #fff; color: var(--ink); font-family: inherit; }
.vspike-help { margin: 7px 0 0; font-size: 11.5px; color: var(--muted); line-height: 1.55; }
.vspike-help kbd { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; background: #f3f4f7; border: 1px solid #e3e5ea; border-radius: 4px; padding: 0 4px; color: var(--ink); }
.vspike-touch { position: absolute; right: 14px; bottom: 14px; z-index: 5; display: grid; grid-template-columns: repeat(3, 54px); grid-template-rows: repeat(2, 48px); gap: 6px; }
.vspike-touch button {
  appearance: none; border: 1px solid rgba(255, 255, 255, 0.9); background: rgba(255, 255, 255, 0.82);
  color: var(--ink); border-radius: 12px; font-size: 17px; font-weight: 700; font-family: inherit;
  box-shadow: 0 4px 12px rgba(13, 13, 13, 0.12); cursor: pointer; touch-action: none;
}
.vspike-touch button[data-down="true"] { background: rgba(16, 163, 127, 0.22); border-color: var(--accent); }
.vspike-touch .vspike-touch-brake { grid-column: 2 / 4; grid-row: 2; font-size: 13px; }
.vspike-touch .vspike-touch-back { grid-column: 1; grid-row: 2; }
.vspike-touch .vspike-touch-forward { grid-column: 2; grid-row: 1; }
.vspike-touch .vspike-touch-left { grid-column: 1; grid-row: 1; }
.vspike-touch .vspike-touch-right { grid-column: 3; grid-row: 1; }
.vspike-loading {
  position: absolute; inset: 0; z-index: 10; display: grid; place-items: center;
  background: rgba(191, 226, 255, 0.92); color: var(--ink); font-size: 14px; font-weight: 600;
  text-align: center; padding: 24px; line-height: 1.7;
}
.vspike-loading[hidden] { display: none; }
@media (max-width: 980px) {
  .vspike-title p { display: none; }
  .vspike-title { max-width: 42vw; }
  .vspike-hud { width: 262px; font-size: 11.5px; }
  .vspike-banner { top: auto; bottom: 176px; max-width: 92vw; white-space: normal; text-align: center; }
  .vspike-controls { max-width: 54vw; }
  .vspike-help { display: none; }
}
@media (max-width: 720px) {
  .vspike-title { display: none; }
  .vspike-hud { top: 8px; right: 8px; width: 236px; padding: 8px 10px; }
  .vspike-controls { left: 8px; bottom: 8px; max-width: 46vw; }
  .vspike-touch { right: 8px; bottom: 8px; grid-template-columns: repeat(3, 46px); grid-template-rows: repeat(2, 42px); }
}
`;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function phaseLabel(phase: RecoveryPhase): string {
  switch (phase) {
    case 'driving':
      return '驾驶中';
    case 'autoRighting':
      return '自动扶正';
    case 'bubbleRescuing':
      return '泡泡救援';
    case 'cooldown':
      return '冷却防抖';
    default:
      return phase;
  }
}

function fmt(value: number, digits = 1): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '—';
}

interface DomRefs {
  root: HTMLDivElement;
  canvasHost: HTMLDivElement;
  loading: HTMLDivElement;
  banner: HTMLDivElement;
  speed: HTMLElement;
  tilt: HTMLElement;
  tiltTimer: HTMLElement;
  stuckTimer: HTMLElement;
  contacts: HTMLElement;
  step: HTMLElement;
  rate: HTMLElement;
  phase: HTMLElement;
  nearestSafe: HTMLElement;
  wheelDots: HTMLElement[];
  wheelBars: HTMLElement[];
  wheelTexts: HTMLElement[];
  resetBtn: HTMLButtonElement;
  flipBtn: HTMLButtonElement;
  autoRightBtn: HTMLButtonElement;
  rateSelect: HTMLSelectElement;
  touchButtons: Record<'forward' | 'back' | 'left' | 'right' | 'brake', HTMLButtonElement>;
}

function buildDom(container: HTMLElement): { refs: DomRefs; style: HTMLStyleElement } {
  const style = document.createElement('style');
  style.setAttribute('data-vspike-style', 'true');
  style.textContent = STYLE_TEXT;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.className = 'vspike-root';
  root.setAttribute('data-vspike-root', 'true');
  root.setAttribute('data-ready', 'false');
  if (!container.style.position) container.style.position = 'relative';
  if (container.clientHeight < 200) root.style.height = '100vh';
  root.innerHTML = `
    <div class="vspike-canvas-host" style="position:absolute;inset:0;"></div>
    <div class="vspike-title vspike-card">
      <span class="vspike-badge">T16 · 独立 Spike（不入主线）</span>
      <h1>Rapier 轮式载具预研</h1>
      <p>DynamicRayCastVehicleController · 四轮射线悬挂 · 倾角 &gt;65° 1.5s 自动扶正 · 侧翻/卡死 4s 泡泡救援</p>
    </div>
    <div class="vspike-hud vspike-card" aria-label="遥测面板">
      <div class="vspike-hud-row"><span>速度</span><strong data-hud="speed">0.0 km/h</strong></div>
      <div class="vspike-hud-row"><span>车身倾角</span><strong data-hud="tilt">0.0°</strong></div>
      <div class="vspike-hud-row vspike-sub"><span>倾角计时（阈值 65°）</span><span data-hud="tilt-timer">0.00 / 1.50 s</span></div>
      <div class="vspike-hud-row vspike-sub"><span>失控计时（侧翻/卡死）</span><span data-hud="stuck-timer">0.00 / 4.00 s</span></div>
      <div class="vspike-hud-row"><span>触地车轮</span><strong data-hud="contacts">4 / 4</strong></div>
      <div class="vspike-wheels" aria-label="四轮悬挂">
        ${WHEEL_LABELS.map(
          (label, i) => `
          <span class="vspike-wheel-label">${label}</span>
          <span class="vspike-wheel-dot" data-wheel-dot="${i}" data-on="false"></span>
          <span class="vspike-wheel-bar"><i data-wheel-bar="${i}"></i></span>
          <span class="vspike-wheel-text" data-wheel-text="${i}">0.000 m</span>`,
        ).join('')}
      </div>
      <div class="vspike-hud-sep"></div>
      <div class="vspike-hud-row"><span>物理步耗时</span><strong data-hud="step">avg 0.00 / max 0.00 ms</strong></div>
      <div class="vspike-hud-row"><span>步长 / 状态</span><strong><span data-hud="rate">60 Hz</span> · <span class="vspike-phase" data-hud="phase" data-phase="driving">驾驶中</span></strong></div>
      <div class="vspike-hud-row vspike-sub"><span>最近安全点</span><span data-hud="nearest-safe">起点</span></div>
    </div>
    <div class="vspike-banner" data-banner hidden></div>
    <div class="vspike-controls vspike-card">
      <div class="vspike-buttons">
        <button type="button" class="vspike-btn" data-action="reset" title="R">↺ 重新开始</button>
        <button type="button" class="vspike-btn" data-action="flip" title="F">⟲ 模拟侧翻</button>
        <button type="button" class="vspike-btn" data-action="auto-right-toggle" aria-pressed="true" data-active="true">自动扶正：开</button>
        <label style="font-size:12px;color:#6e6e80;display:inline-flex;align-items:center;gap:5px;">步长
          <select class="vspike-select" data-action="step-rate" aria-label="物理步长">
            ${STEP_RATE_OPTIONS_HZ.map((hz) => `<option value="${hz}" ${hz === DEFAULT_STEP_RATE_HZ ? 'selected' : ''}>${hz} Hz</option>`).join('')}
          </select>
        </label>
      </div>
      <p class="vspike-help"><kbd>W</kbd>/<kbd>↑</kbd> 前进 · <kbd>S</kbd>/<kbd>↓</kbd> 倒车/刹车 · <kbd>A</kbd><kbd>D</kbd>/<kbd>←</kbd><kbd>→</kbd> 转向 · <kbd>空格</kbd> 手刹 · <kbd>R</kbd> 重置 · <kbd>F</kbd> 模拟侧翻</p>
    </div>
    <div class="vspike-touch" aria-label="触控驾驶">
      <button type="button" class="vspike-touch-left" data-drive="left" aria-label="左转">◀</button>
      <button type="button" class="vspike-touch-forward" data-drive="forward" aria-label="前进">▲</button>
      <button type="button" class="vspike-touch-right" data-drive="right" aria-label="右转">▶</button>
      <button type="button" class="vspike-touch-back" data-drive="back" aria-label="倒车/刹车">▼</button>
      <button type="button" class="vspike-touch-brake" data-drive="brake" aria-label="手刹">手刹 / 刹车</button>
    </div>
    <div class="vspike-loading" data-loading>正在加载 Rapier WASM 与白盒场景…</div>
  `;
  container.appendChild(root);

  const q = <T extends HTMLElement>(selector: string): T => {
    const el = root.querySelector<T>(selector);
    if (!el) throw new Error(`VehicleSpike: 缺少 DOM 节点 ${selector}`);
    return el;
  };
  const canvasHost = q<HTMLDivElement>('.vspike-canvas-host');
  const touch = (name: string): HTMLButtonElement => q<HTMLButtonElement>(`[data-drive="${name}"]`);
  const refs: DomRefs = {
    root,
    canvasHost,
    loading: q('[data-loading]'),
    banner: q('[data-banner]'),
    speed: q('[data-hud="speed"]'),
    tilt: q('[data-hud="tilt"]'),
    tiltTimer: q('[data-hud="tilt-timer"]'),
    stuckTimer: q('[data-hud="stuck-timer"]'),
    contacts: q('[data-hud="contacts"]'),
    step: q('[data-hud="step"]'),
    rate: q('[data-hud="rate"]'),
    phase: q('[data-hud="phase"]'),
    nearestSafe: q('[data-hud="nearest-safe"]'),
    wheelDots: [0, 1, 2, 3].map((i) => q(`[data-wheel-dot="${i}"]`)),
    wheelBars: [0, 1, 2, 3].map((i) => q(`[data-wheel-bar="${i}"]`)),
    wheelTexts: [0, 1, 2, 3].map((i) => q(`[data-wheel-text="${i}"]`)),
    resetBtn: q<HTMLButtonElement>('[data-action="reset"]'),
    flipBtn: q<HTMLButtonElement>('[data-action="flip"]'),
    autoRightBtn: q<HTMLButtonElement>('[data-action="auto-right-toggle"]'),
    rateSelect: q<HTMLSelectElement>('[data-action="step-rate"]'),
    touchButtons: {
      forward: touch('forward'),
      back: touch('back'),
      left: touch('left'),
      right: touch('right'),
      brake: touch('brake'),
    },
  };
  return { refs, style };
}

interface InputState {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
  brake: boolean;
}

function emptyInputState(): InputState {
  return { forward: false, back: false, left: false, right: false, brake: false };
}

export function mountVehicleSpike(container: HTMLElement): VehicleSpikeHandle {
  if (!container || !(container instanceof HTMLElement)) {
    throw new TypeError('mountVehicleSpike: 需要一个 HTMLElement 容器');
  }
  const previousContainerPosition = container.style.position;
  const containerPositionWasSet = previousContainerPosition === '';
  const { refs, style } = buildDom(container);
  let disposed = false;
  let ready = false;
  let physics: VehiclePhysics | null = null;
  let scene: VehicleScene | null = null;
  let telemetry: VehicleTelemetry | null = null;
  let rafId = 0;
  let lastFrameMs = 0;
  let accumulator = 0;
  let frameCount = 0;
  let lastHudMs = 0;
  let resizeObserver: ResizeObserver | null = null;
  let frameJitterRecorded = true;

  const keyboard = emptyInputState();
  const touchState = emptyInputState();
  const pointerHeld = new Set<number>();
  let debugInput: VehicleInput | null = null;
  let activeStepHz: StepRateHz = DEFAULT_STEP_RATE_HZ;
  let bannerKind: 'autoRight' | 'rescue' | null = null;
  let bannerText = '';

  // ---------- 输入 ----------
  const keyToAction = (code: string): keyof InputState | 'reset' | 'flip' | null => {
    switch (code) {
      case 'KeyW':
      case 'ArrowUp':
        return 'forward';
      case 'KeyS':
      case 'ArrowDown':
        return 'back';
      case 'KeyA':
      case 'ArrowLeft':
        return 'left';
      case 'KeyD':
      case 'ArrowRight':
        return 'right';
      case 'Space':
        return 'brake';
      case 'KeyR':
        return 'reset';
      case 'KeyF':
        return 'flip';
      default:
        return null;
    }
  };

  const isEditableTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (disposed) return;
    if (isEditableTarget(event.target)) return;
    const action = keyToAction(event.code);
    if (!action) return;
    if (action === 'reset') {
      event.preventDefault();
      if (!event.repeat) doReset();
      return;
    }
    if (action === 'flip') {
      event.preventDefault();
      if (!event.repeat) doFlip();
      return;
    }
    if (event.code === 'Space' || event.code.startsWith('Arrow')) event.preventDefault();
    if (!event.repeat) keyboard[action] = true;
    refs.touchButtons[action].setAttribute('data-down', 'true');
  };

  const onKeyUp = (event: KeyboardEvent): void => {
    if (disposed) return;
    const action = keyToAction(event.code);
    if (!action || action === 'reset' || action === 'flip') return;
    keyboard[action] = false;
    refs.touchButtons[action].setAttribute('data-down', touchState[action] ? 'true' : 'false');
  };

  const clearInputs = (): void => {
    Object.assign(keyboard, emptyInputState());
    Object.assign(touchState, emptyInputState());
    pointerHeld.clear();
    for (const btn of Object.values(refs.touchButtons)) btn.setAttribute('data-down', 'false');
  };

  const onWindowBlur = (): void => clearInputs();

  const bindTouch = (name: keyof InputState, button: HTMLButtonElement): void => {
    const down = (event: PointerEvent): void => {
      if (disposed) return;
      event.preventDefault();
      pointerHeld.add(event.pointerId);
      touchState[name] = true;
      button.setAttribute('data-down', 'true');
    };
    const up = (event: PointerEvent): void => {
      if (!pointerHeld.has(event.pointerId) && !event.isPrimary) return;
      touchState[name] = false;
      button.setAttribute('data-down', keyboard[name] ? 'true' : 'false');
    };
    button.addEventListener('pointerdown', down);
    button.addEventListener('pointerup', up);
    button.addEventListener('pointercancel', up);
    button.addEventListener('pointerleave', up);
    button.addEventListener('contextmenu', (e) => e.preventDefault());
  };

  const onGlobalPointerUp = (): void => {
    // 手指/鼠标在按钮外松开时兜底清空触控状态
    let anyHeld = false;
    for (const btn of Object.values(refs.touchButtons)) {
      if (btn.getAttribute('data-down') === 'true' && pointerHeld.size <= 1) {
        anyHeld = true;
        break;
      }
    }
    pointerHeld.clear();
    if (anyHeld) {
      Object.assign(touchState, emptyInputState());
      for (const btn of Object.values(refs.touchButtons)) btn.setAttribute('data-down', 'false');
    }
  };

  const computeInput = (): VehicleInput => {
    if (debugInput) return debugInput;
    const forward = keyboard.forward || touchState.forward;
    const back = keyboard.back || touchState.back;
    const left = keyboard.left || touchState.left;
    const right = keyboard.right || touchState.right;
    const brake = keyboard.brake || touchState.brake;
    return {
      throttle: (forward ? 1 : 0) - (back ? 1 : 0),
      steer: (right ? 1 : 0) - (left ? 1 : 0),
      handbrake: brake,
    };
  };

  // ---------- 动作 ----------
  const doReset = (): void => {
    if (!physics || !scene) return;
    physics.reset();
    accumulator = 0;
    telemetry = physics.readTelemetry();
    const pose = physics.getPose();
    scene.snapCamera(pose);
    clearInputs();
    debugInput = null;
    updateHud(true);
  };

  const doFlip = (): void => {
    if (!physics || !scene) return;
    physics.forceFlip();
    telemetry = physics.readTelemetry();
    scene.snapCamera(physics.getPose());
    frameJitterRecorded = false;
    updateHud(true);
  };

  const setStepRate = (hz: number): void => {
    if (!physics) return;
    const allowed = (STEP_RATE_OPTIONS_HZ as readonly number[]).includes(hz);
    if (!allowed) return;
    activeStepHz = hz as StepRateHz;
    physics.setStepRateHz(hz);
    accumulator = 0;
    refs.rateSelect.value = String(hz);
    updateHud(true);
  };

  const setAutoRightEnabled = (enabled: boolean): void => {
    if (!physics) return;
    physics.setAutoRightEnabled(enabled);
    refs.autoRightBtn.textContent = `自动扶正：${enabled ? '开' : '关'}`;
    refs.autoRightBtn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    refs.autoRightBtn.setAttribute('data-active', enabled ? 'true' : 'false');
    updateHud(true);
  };

  // ---------- HUD ----------
  const updateHud = (force = false): void => {
    if (!physics || !telemetry) return;
    const nowMs = performance.now();
    if (!force && nowMs - lastHudMs < HUD_UPDATE_INTERVAL_MS) return;
    lastHudMs = nowMs;
    const t = telemetry;
    const summary = physics.getMetricsSummary();
    const recovery = t.recovery;
    refs.speed.textContent = `${fmt(t.speedMps * 3.6, 1)} km/h · ${fmt(t.forwardSpeedMps, 1)} m/s`;
    refs.tilt.textContent = `${fmt(t.tiltDeg, 1)}°`;
    refs.tiltTimer.textContent = `${fmt(recovery.tiltSustainedSec, 2)} / ${fmt(VEHICLE_TUNING.recovery.tiltSustainSec, 2)} s`;
    refs.stuckTimer.textContent = `${fmt(recovery.stuckSustainedSec, 2)} / ${fmt(VEHICLE_TUNING.recovery.rescueSustainSec, 2)} s`;
    refs.contacts.textContent = `${t.contactCount} / 4`;
    refs.step.textContent = `avg ${fmt(summary.stepMsAvg, 3)} / max ${fmt(summary.stepMsMax, 3)} ms`;
    refs.rate.textContent = `${t.stepHz} Hz`;
    refs.phase.textContent = phaseLabel(t.phase);
    refs.phase.dataset.phase = t.phase;
    const nearestIndex = pickNearestSafePointIndex(t.position, physics.getSafePoints());
    const nearest = nearestIndex >= 0 ? physics.getSafePoints()[nearestIndex] : undefined;
    refs.nearestSafe.textContent = nearest ? `${nearest.label}` : '—';
    for (let i = 0; i < 4; i += 1) {
      const wheel = t.wheels[i];
      const inContact = wheel?.inContact ?? false;
      const length = wheel?.suspensionLengthM ?? VEHICLE_TUNING.wheels.suspensionRestLength;
      const dot = refs.wheelDots[i];
      const bar = refs.wheelBars[i];
      const text = refs.wheelTexts[i];
      if (dot) dot.dataset.on = inContact ? 'true' : 'false';
      if (bar) {
        const pct = clamp((length - MIN_SUSP_LEN) / (MAX_SUSP_LEN - MIN_SUSP_LEN), 0, 1) * 100;
        bar.style.width = `${pct.toFixed(1)}%`;
      }
      if (text) text.textContent = `${length.toFixed(3)} m`;
    }
    // 救援/扶正横幅（柔和文案，不制造惊吓）
    if (t.phase === 'autoRighting') {
      setBanner('autoRight', '🛠 正在自动扶正…（车身倾角 >65° 持续 1.5s）');
    } else if (t.phase === 'bubbleRescuing') {
      const spName =
        recovery.rescueSafePointIndex >= 0
          ? physics.getSafePoints()[recovery.rescueSafePointIndex]?.label ?? '最近安全点'
          : '最近安全点';
      setBanner('rescue', `🫧 泡泡救援中：正在轻轻回到「${spName}」…`);
    } else {
      setBanner(null, '');
    }
    refs.root.dataset.phase = t.phase;
    refs.root.dataset.bubble = t.bubbleVisible ? 'true' : 'false';
  };

  const setBanner = (kind: 'autoRight' | 'rescue' | null, text: string): void => {
    if (bannerKind === kind && bannerText === text) return;
    bannerKind = kind;
    bannerText = text;
    if (!kind) {
      refs.banner.hidden = true;
      refs.banner.textContent = '';
      return;
    }
    refs.banner.hidden = false;
    refs.banner.dataset.kind = kind;
    refs.banner.textContent = text;
  };

  // ---------- 事件监听 ----------
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('pointerup', onGlobalPointerUp);
  window.addEventListener('pointercancel', onGlobalPointerUp);

  for (const [name, button] of Object.entries(refs.touchButtons)) {
    bindTouch(name as keyof InputState, button);
  }

  const onResetClick = (): void => {
    refs.resetBtn.blur();
    doReset();
  };
  const onFlipClick = (): void => {
    refs.flipBtn.blur();
    doFlip();
  };
  const onAutoRightClick = (): void => {
    refs.autoRightBtn.blur();
    if (!physics) return;
    setAutoRightEnabled(!physics.isAutoRightEnabled());
  };
  const onRateChange = (): void => {
    setStepRate(Number(refs.rateSelect.value));
  };
  refs.resetBtn.addEventListener('click', onResetClick);
  refs.flipBtn.addEventListener('click', onFlipClick);
  refs.autoRightBtn.addEventListener('click', onAutoRightClick);
  refs.rateSelect.addEventListener('change', onRateChange);

  // ---------- 主循环 ----------
  const frame = (nowMs: number): void => {
    if (disposed) return;
    rafId = requestAnimationFrame(frame);
    const p = physics;
    const sc = scene;
    if (!p || !sc) return;
    const rawDt = (nowMs - lastFrameMs) / 1000;
    lastFrameMs = nowMs;
    // 渲染帧间隔上限 0.2s（最多追 12 个 1/60 物理步）：低帧率时仍尽量贴近实时；相机阻尼内部按 0.1s 夹取
    const frameDt = clamp(Number.isFinite(rawDt) ? rawDt : 0, 0.001, 0.2);

    p.setInput(computeInput());

    const stepSec = p.getStepSec();
    accumulator += frameDt;
    let steps = 0;
    while (accumulator >= stepSec && steps < MAX_STEPS_PER_FRAME) {
      telemetry = p.step();
      accumulator -= stepSec;
      steps += 1;
    }
    if (steps >= MAX_STEPS_PER_FRAME) accumulator = 0; // 丢帧后丢弃积压，避免螺旋追赶
    if (!telemetry) telemetry = p.readTelemetry();

    const alpha = clamp(accumulator / stepSec, 0, 1);
    const pose = p.getInterpolatedPose(alpha);
    sc.renderFrame(pose, telemetry, frameDt);
    frameCount += 1;

    if (frameJitterRecorded) {
      p.metrics.recordFrame(sc.getCameraPosition(), sc.getCarRenderPosition());
    }
    updateHud(false);
  };

  // ---------- 异步初始化 ----------
  let resizeCleanup: (() => void) | null = null;
  const readyPromise = (async (): Promise<boolean> => {
    try {
      // 让加载遮罩先绘制
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (disposed) return false;
      const p = await VehiclePhysics.create({ stepHz: DEFAULT_STEP_RATE_HZ });
      if (disposed) {
        p.dispose();
        return false;
      }
      // 预热 36 步：让 WASM/JIT 与落地静置完成，避免首步 100ms+ 的冷启动耗时污染 HUD 的步耗时统计
      for (let i = 0; i < 36; i += 1) p.step();
      p.metrics.reset();
      p.clearEvents();
      physics = p;
      telemetry = p.readTelemetry();
      scene = new VehicleScene({ container: refs.canvasHost });
      scene.snapCamera(p.getPose());
      ready = true;
      refs.root.dataset.ready = 'true';
      refs.loading.hidden = true;
      refs.rateSelect.value = String(DEFAULT_STEP_RATE_HZ);
      setAutoRightEnabled(true);
      telemetry = p.readTelemetry();
      scene.renderFrame(p.getPose(), telemetry, 1 / 60);
      updateHud(true);
      lastFrameMs = performance.now();
      rafId = requestAnimationFrame(frame);

      resizeObserver = new ResizeObserver(() => {
        if (!disposed) scene?.resize();
      });
      resizeObserver.observe(refs.root);
      const onResize = (): void => {
        if (!disposed) scene?.resize();
      };
      window.addEventListener('resize', onResize);
      resizeCleanup = onResize;
      return true;
    } catch (error) {
      if (!disposed) {
        refs.root.dataset.ready = 'error';
        refs.loading.hidden = false;
        refs.loading.textContent = `载具 Spike 初始化失败：${
          error instanceof Error ? error.message : String(error)
        }。请确认浏览器支持 WebGL 与 WASM。`;
      }
      // eslint-disable-next-line no-console
      console.error('[vehicle-spike] 初始化失败', error);
      return false;
    }
  })();
  // 避免调用方未 await 时触发 unhandledrejection（内部已 catch，这里再兜底）
  readyPromise.catch(() => undefined);

  // ---------- 调试/测试 API ----------
  const ensureActive = (): VehiclePhysics => {
    if (disposed || !physics) throw new Error('VehicleSpike 尚未就绪或已 dispose');
    return physics;
  };

  const getEnvironment = (): BenchmarkEnvironment => ({
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
    platform: typeof navigator !== 'undefined' ? navigator.platform : 'unknown',
    hardwareConcurrency:
      typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
        ? navigator.hardwareConcurrency
        : null,
    deviceMemoryGb:
      typeof navigator !== 'undefined' &&
      typeof (navigator as Navigator & { deviceMemory?: number }).deviceMemory === 'number'
        ? ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null)
        : null,
    devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio : 1,
    screen:
      typeof screen !== 'undefined' ? `${screen.width}x${screen.height}@${screen.colorDepth}` : 'unknown',
    webglRenderer: scene?.getRendererInfo().renderer ?? 'unknown',
    webglVendor: scene?.getRendererInfo().vendor ?? 'unknown',
    webglVersion: scene?.getRendererInfo().version ?? 'unknown',
    timestamp: new Date().toISOString(),
  });

  const buildSnapshot = (): SpikeSnapshot => {
    const p = ensureActive();
    const t = telemetry ?? p.readTelemetry();
    return {
      ready,
      frame: frameCount,
      stepHz: t.stepHz,
      phase: t.phase,
      simTimeSec: t.simTimeSec,
      stepMs: t.stepMs,
      worldStepMs: t.worldStepMs,
      speedMps: t.speedMps,
      speedKmh: t.speedKmh,
      forwardSpeedMps: t.forwardSpeedMps,
      tiltDeg: t.tiltDeg,
      pitchDeg: t.pitchDeg,
      rollDeg: t.rollDeg,
      yawDeg: t.yawDeg,
      angularSpeed: t.angularSpeed,
      position: { ...t.position },
      velocity: { ...t.velocity },
      contactCount: t.contactCount,
      wheels: t.wheels.map((w) => ({
        inContact: w.inContact,
        suspensionLengthM: w.suspensionLengthM,
        suspensionForceN: w.suspensionForceN,
        rotationRad: w.rotationRad,
        steeringRad: w.steeringRad,
      })),
      recovery: {
        tiltOver: t.recovery.tiltOver,
        blocked: t.recovery.blocked,
        tiltSustainedSec: t.recovery.tiltSustainedSec,
        stuckSustainedSec: t.recovery.stuckSustainedSec,
        autoRightProgress: t.recovery.autoRightProgress,
        rescueProgress: t.recovery.rescueProgress,
        rescueReason: t.recovery.rescueReason,
        rescueSafePointIndex: t.recovery.rescueSafePointIndex,
        autoRightEnabled: t.recovery.autoRightEnabled,
        rescueEnabled: t.recovery.rescueEnabled,
      },
      bubbleVisible: t.bubbleVisible,
      events: p.getEvents().slice(-24),
      metrics: p.getMetricsSummary(),
      frameJitter: p.getFrameJitterSummary(),
      camera: scene?.getCameraPosition() ?? [0, 0, 0],
      safePoints: p.getSafePoints().map((sp) => ({
        id: sp.id,
        label: sp.label,
        x: sp.position.x,
        y: sp.position.y,
        z: sp.position.z,
      })),
      render: scene?.getDrawCallInfo() ?? { calls: 0, triangles: 0 },
      autoRightEnabled: p.isAutoRightEnabled(),
      rescueEnabled: p.isRescueEnabled(),
      hudText: refs.root.textContent?.replace(/\s+/g, ' ').trim().slice(0, 600) ?? '',
      bannerText,
    };
  };

  const debugApi: VehicleSpikeDebug = {
    version: SPIKE_VERSION,
    isReady: () => ready && !disposed,
    getSnapshot: () => buildSnapshot(),
    getMetrics: () => ensureActive().getMetricsSummary(),
    getFrameJitter: (reset = false) => {
      const p = ensureActive();
      const summary = p.getFrameJitterSummary();
      if (reset) p.metrics.resetFrames();
      return summary;
    },
    resetFrameMetrics: () => {
      frameJitterRecorded = true;
      ensureActive().metrics.resetFrames();
    },
    getEvents: () => [...ensureActive().getEvents()],
    getEnvironment: () => getEnvironment(),
    runBenchmark: async () => {
      const env = getEnvironment();
      return runVehicleBenchmark(env);
    },
    reset: () => {
      ensureActive();
      doReset();
    },
    forceFlip: () => {
      ensureActive();
      doFlip();
    },
    placeAt: (x, groundY, z, yaw = 0) => {
      const p = ensureActive();
      p.placeAt(x, groundY, z, yaw);
      accumulator = 0;
      telemetry = p.readTelemetry();
      scene?.snapCamera(p.getPose());
      frameJitterRecorded = false;
      updateHud(true);
    },
    setAutoRightEnabled: (enabled) => {
      ensureActive();
      setAutoRightEnabled(enabled);
    },
    setStepRateHz: (hz) => {
      ensureActive();
      setStepRate(hz);
    },
    setInput: (input) => {
      if (input === null) {
        debugInput = null;
        return;
      }
      debugInput = {
        throttle: clamp(input.throttle ?? debugInput?.throttle ?? 0, -1, 1),
        steer: clamp(input.steer ?? debugInput?.steer ?? 0, -1, 1),
        handbrake: input.handbrake ?? debugInput?.handbrake ?? false,
      };
    },
    dispose: () => handle.dispose(),
  };

  window.__vehicleSpike = debugApi;

  const handle: VehicleSpikeHandle = {
    ready: readyPromise,
    reset: () => {
      if (disposed || !physics) return;
      doReset();
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      ready = false;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('pointerup', onGlobalPointerUp);
      window.removeEventListener('pointercancel', onGlobalPointerUp);
      refs.resetBtn.removeEventListener('click', onResetClick);
      refs.flipBtn.removeEventListener('click', onFlipClick);
      refs.autoRightBtn.removeEventListener('click', onAutoRightClick);
      refs.rateSelect.removeEventListener('change', onRateChange);
      resizeObserver?.disconnect();
      resizeObserver = null;
      if (resizeCleanup) window.removeEventListener('resize', resizeCleanup);
      resizeCleanup = null;
      if (physics) {
        try {
          physics.dispose();
        } catch {
          // 忽略重复释放
        }
        physics = null;
      }
      if (scene) {
        try {
          scene.dispose();
        } catch {
          // 忽略重复释放
        }
        scene = null;
      }
      telemetry = null;
      if (refs.root.parentElement) refs.root.parentElement.removeChild(refs.root);
      if (style.parentElement) style.parentElement.removeChild(style);
      // 还原挂载前由本模块临时设置的容器定位（若宿主未改过）
      if (containerPositionWasSet && container.style.position === 'relative') {
        container.style.position = previousContainerPosition;
      }
      if (window.__vehicleSpike === debugApi) delete window.__vehicleSpike;
    },
  };

  return handle;
}
