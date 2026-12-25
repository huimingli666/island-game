/**
 * 护眼计时会话（T14 纯逻辑，不依赖 Vue / DOM / Three.js）：
 * - 支持 20 / 30 分钟正式时长（到点前 3 分钟进入黄昏过渡，到点入夜收尾）；
 * - 支持“快速演示”短时长（默认 30 秒，其中提前 12 秒触发黄昏过渡）；
 * - 通过注入 clock / timer 驱动，测试可用 Vitest fake timers 或 fastForward() 快进；
 * - 到点前 3 分钟回调 onSunsetStart（主控据此调用 SunsetController.goToNight(durationMs)）；
 * - 到点回调 onNightStart（主控据此展示 DiarySummaryModal 并调用存档回调）；
 * - 绝不黑屏、不强退：只发出温和的阶段事件，由 UI/渲染层自然收尾。
 */

export type EyeCareMinutes = 20 | 30;

export type EyeCareSetting =
  | { kind: 'minutes'; minutes: EyeCareMinutes }
  | { kind: 'demo'; totalMs: number; sunsetLeadMs: number };

export interface EyeCareSchedule {
  totalMs: number;
  /** 到点前多久开始黄昏过渡（毫秒）。 */
  sunsetLeadMs: number;
  /** 黄昏 → 入夜过渡时长（毫秒），与 sunsetLeadMs 一致，到点刚好入夜。 */
  sunsetDurationMs: number;
}

export const EYE_CARE_MINUTE_OPTIONS: readonly EyeCareMinutes[] = [20, 30];
export const EYE_CARE_SUNSET_LEAD_MS = 3 * 60 * 1000;
export const EYE_CARE_DEMO_TOTAL_MS = 30 * 1000;
export const EYE_CARE_DEMO_SUNSET_LEAD_MS = 12 * 1000;

export function resolveEyeCareSchedule(setting: EyeCareSetting): EyeCareSchedule {
  if (setting.kind === 'demo') {
    const totalMs = Math.max(1, Math.round(setting.totalMs));
    const sunsetLeadMs = Math.max(0, Math.min(totalMs, Math.round(setting.sunsetLeadMs)));
    return { totalMs, sunsetLeadMs, sunsetDurationMs: Math.max(1, sunsetLeadMs) };
  }
  const totalMs = setting.minutes * 60 * 1000;
  return {
    totalMs,
    sunsetLeadMs: EYE_CARE_SUNSET_LEAD_MS,
    sunsetDurationMs: EYE_CARE_SUNSET_LEAD_MS,
  };
}

export function defaultEyeCareSetting(minutes: EyeCareMinutes = 20): EyeCareSetting {
  return { kind: 'minutes', minutes };
}

export function quickDemoEyeCareSetting(): EyeCareSetting {
  return { kind: 'demo', totalMs: EYE_CARE_DEMO_TOTAL_MS, sunsetLeadMs: EYE_CARE_DEMO_SUNSET_LEAD_MS };
}

export function describeEyeCareSetting(setting: EyeCareSetting): string {
  if (setting.kind === 'demo') return '快速演示（约 30 秒入夜）';
  return `${setting.minutes} 分钟`;
}

export function eyeCareSettingEquals(left: EyeCareSetting, right: EyeCareSetting): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'minutes' && right.kind === 'minutes') return left.minutes === right.minutes;
  if (left.kind === 'demo' && right.kind === 'demo') {
    return left.totalMs === right.totalMs && left.sunsetLeadMs === right.sunsetLeadMs;
  }
  return false;
}

export type EyeCarePhase = 'day' | 'sunset' | 'night';

export interface EyeCareSnapshot {
  /** 当前阶段：白天 → 黄昏过渡 → 入夜。 */
  phase: EyeCarePhase;
  /** 已进行毫秒数（0..totalMs）。 */
  elapsedMs: number;
  /** 距离入夜收尾的剩余毫秒数（0..totalMs）。 */
  remainingMs: number;
  /** 距离黄昏过渡开始的剩余毫秒数（0..totalMs）。 */
  msUntilSunset: number;
  totalMs: number;
  sunsetLeadMs: number;
  /** 建议的 SunsetController nightFactor（白天 0，黄昏阶段 0→1 平滑，入夜 1）。 */
  nightFactor: number;
  running: boolean;
  finished: boolean;
}

export interface EyeCareClock {
  nowMs(): number;
}

export interface EyeCareTimer {
  setTimeout(handler: () => void, delayMs: number): unknown;
  clearTimeout(id: unknown): void;
}

export interface EyeCareSessionOptions {
  setting: EyeCareSetting;
  clock?: EyeCareClock;
  timer?: EyeCareTimer;
  /** 任意阶段变化时回调（可用于驱动 SunsetController.setTargetNightFactor）。 */
  onUpdate?: (snapshot: EyeCareSnapshot) => void;
  /** 到点前 sunsetLeadMs 时回调一次。 */
  onSunsetStart?: (snapshot: EyeCareSnapshot, schedule: EyeCareSchedule) => void;
  /** 到点回调一次（请求展示日记 + 存档）。 */
  onNightStart?: (snapshot: EyeCareSnapshot, schedule: EyeCareSchedule) => void;
  /** 构造后立即开始（默认 false，由调用方 start()）。 */
  autoStart?: boolean;
}

const defaultClock: EyeCareClock = { nowMs: () => Date.now() };

const defaultTimer: EyeCareTimer = {
  setTimeout: (handler, delayMs) => setTimeout(handler, delayMs),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * 护眼计时会话。时间来源完全可注入：
 * - 正式运行：start() 后由注入 timer 的 setTimeout 在黄昏起点与入夜点触发 refresh()；
 * - 测试：vi.useFakeTimers() 推进时间即可，或直接 fastForward(ms) / triggerNightNow()。
 */
export class EyeCareSession {
  private setting: EyeCareSetting;
  private schedule: EyeCareSchedule;
  private readonly clock: EyeCareClock;
  private readonly timer: EyeCareTimer;
  private readonly callbacks: Pick<EyeCareSessionOptions, 'onUpdate' | 'onSunsetStart' | 'onNightStart'>;
  private running = false;
  private startedAt = 0;
  private extraMs = 0;
  private frozenElapsedMs = 0;
  private sunsetFired = false;
  private nightFired = false;
  private timerIds: unknown[] = [];
  private disposed = false;

  constructor(options: EyeCareSessionOptions) {
    this.setting = options.setting;
    this.schedule = resolveEyeCareSchedule(options.setting);
    this.clock = options.clock ?? defaultClock;
    this.timer = options.timer ?? defaultTimer;
    this.callbacks = {
      ...(options.onUpdate ? { onUpdate: options.onUpdate } : {}),
      ...(options.onSunsetStart ? { onSunsetStart: options.onSunsetStart } : {}),
      ...(options.onNightStart ? { onNightStart: options.onNightStart } : {}),
    };
    if (options.autoStart) this.start();
  }

  get isRunning(): boolean {
    return this.running;
  }

  get isFinished(): boolean {
    return this.nightFired;
  }

  get currentSetting(): EyeCareSetting {
    return this.setting;
  }

  get currentSchedule(): EyeCareSchedule {
    return { ...this.schedule };
  }

  /** 当前快照（纯计算，不触发回调）。 */
  get snapshot(): EyeCareSnapshot {
    return this.computeSnapshot(this.elapsedMs());
  }

  /** 开始（或重新开始）计时并安排两个阶段定时器。 */
  start(atMs?: number): void {
    if (this.disposed) return;
    this.clearTimers();
    this.startedAt = atMs ?? this.clock.nowMs();
    this.extraMs = 0;
    this.frozenElapsedMs = 0;
    this.sunsetFired = false;
    this.nightFired = false;
    this.running = true;
    this.scheduleTimers();
    this.emitUpdate();
  }

  stop(): void {
    if (!this.running) return;
    this.frozenElapsedMs = this.elapsedMs();
    this.running = false;
    this.clearTimers();
    this.emitUpdate();
  }

  /** 切换护眼时长 / 档位后重新开始计时。 */
  restart(setting?: EyeCareSetting, atMs?: number): void {
    if (setting) {
      this.setting = setting;
      this.schedule = resolveEyeCareSchedule(setting);
    }
    this.stop();
    this.start(atMs);
  }

  /** 依据当前时钟重新计算并触发到期阶段（幂等，定时器与快进共用）。 */
  refresh(): void {
    if (this.disposed) return;
    const elapsed = this.elapsedMs();
    this.processElapsed(elapsed);
  }

  /**
   * 快进指定毫秒（用于“快速演示”或测试）。按时间顺序触发黄昏与入夜回调，绝不跳过黄昏。
   */
  fastForward(deltaMs: number): void {
    if (this.disposed) return;
    if (!Number.isFinite(deltaMs) || deltaMs <= 0) return;
    if (this.running) {
      this.extraMs += deltaMs;
    } else {
      this.frozenElapsedMs = Math.min(this.schedule.totalMs, this.frozenElapsedMs + deltaMs);
    }
    this.processElapsed(this.elapsedMs());
  }

  /** 立即进入黄昏过渡（跳过白天等待，仍按正常过渡时长走向入夜）。 */
  triggerSunsetNow(): void {
    if (this.disposed) return;
    const target = this.sunsetStartMs();
    const elapsed = this.elapsedMs();
    if (elapsed < target) this.fastForward(target - elapsed);
    else this.refresh();
  }

  /** 立即入夜收尾：依次触发黄昏与入夜回调（用于“立即演示”按钮）。 */
  triggerNightNow(): void {
    if (this.disposed) return;
    if (this.nightFired) return;
    const total = this.schedule.totalMs;
    if (this.running) {
      const elapsed = this.elapsedMs();
      if (elapsed < total) this.fastForward(total - elapsed);
      else this.refresh();
      return;
    }
    // 未运行（尚未 start 或已 stop）：直接按冻结时间推进，保证“先黄昏、后入夜”的回调顺序。
    const sunsetStart = this.sunsetStartMs();
    if (!this.sunsetFired) {
      if (this.frozenElapsedMs < sunsetStart) this.frozenElapsedMs = sunsetStart;
      this.processElapsed(this.frozenElapsedMs);
    }
    if (!this.nightFired) {
      this.frozenElapsedMs = total;
      this.processElapsed(total);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.clearTimers();
    this.running = false;
    this.disposed = true;
  }

  // ---------------- 内部 ----------------

  private sunsetStartMs(): number {
    return Math.max(0, this.schedule.totalMs - this.schedule.sunsetLeadMs);
  }

  private elapsedMs(): number {
    if (!this.running) return this.frozenElapsedMs;
    const delta = this.clock.nowMs() - this.startedAt;
    const elapsed = (Number.isFinite(delta) ? delta : 0) + this.extraMs;
    return Math.max(0, Math.min(this.schedule.totalMs, elapsed));
  }

  private computeSnapshot(elapsed: number): EyeCareSnapshot {
    const total = this.schedule.totalMs;
    const sunsetStart = this.sunsetStartMs();
    const clamped = Math.max(0, Math.min(total, elapsed));
    let phase: EyeCarePhase = 'day';
    let nightFactor = 0;
    if (this.nightFired || clamped >= total) {
      phase = 'night';
      nightFactor = 1;
    } else if (this.sunsetFired || clamped >= sunsetStart) {
      phase = 'sunset';
      const duration = Math.max(1, total - sunsetStart);
      nightFactor = clamp01((clamped - sunsetStart) / duration);
    }
    return {
      phase,
      elapsedMs: clamped,
      remainingMs: Math.max(0, total - clamped),
      msUntilSunset: Math.max(0, sunsetStart - clamped),
      totalMs: total,
      sunsetLeadMs: this.schedule.sunsetLeadMs,
      nightFactor,
      running: this.running,
      finished: this.nightFired || clamped >= total,
    };
  }

  private processElapsed(elapsed: number): void {
    const total = this.schedule.totalMs;
    const sunsetStart = this.sunsetStartMs();

    if (!this.sunsetFired && elapsed >= sunsetStart) {
      this.sunsetFired = true;
      const snapshot = this.computeSnapshot(Math.max(elapsed, sunsetStart));
      this.callbacks.onSunsetStart?.({ ...snapshot, phase: 'sunset', nightFactor: 0 }, {
        ...this.schedule,
      });
    }

    if (!this.nightFired && elapsed >= total) {
      this.nightFired = true;
      this.frozenElapsedMs = total;
      this.running = false;
      this.clearTimers();
      const snapshot = this.computeSnapshot(total);
      this.callbacks.onNightStart?.({ ...snapshot, phase: 'night', nightFactor: 1 }, {
        ...this.schedule,
      });
      this.callbacks.onUpdate?.(snapshot);
      return;
    }

    this.emitUpdate();
  }

  private emitUpdate(): void {
    this.callbacks.onUpdate?.(this.snapshot);
  }

  private scheduleTimers(): void {
    this.clearTimers();
    const total = this.schedule.totalMs;
    const sunsetStart = this.sunsetStartMs();
    if (sunsetStart > 0) {
      this.timerIds.push(
        this.timer.setTimeout(() => {
          // 定时器可能比时钟早不到 1ms 触发：补齐差值，避免漏掉黄昏阶段。
          const need = this.sunsetStartMs() - this.elapsedMs();
          if (need > 0) this.extraMs += need;
          this.refresh();
        }, sunsetStart),
      );
    }
    this.timerIds.push(
      this.timer.setTimeout(() => {
        const need = this.schedule.totalMs - this.elapsedMs();
        if (need > 0) this.extraMs += need;
        this.refresh();
      }, total),
    );
  }

  private clearTimers(): void {
    for (const id of this.timerIds) {
      try {
        this.timer.clearTimeout(id);
      } catch {
        // 忽略清理异常
      }
    }
    this.timerIds = [];
  }
}

/** 剩余毫秒 → 倒计时文案（向上取整到秒，最少 0 秒）。 */
export function formatCountdownSeconds(remainingMs: number): string {
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  return `${seconds} 秒`;
}
