/**
 * T16 轮式载具 —— 防翻/救援纯逻辑状态机（零 Three.js / 零 Rapier / 零 DOM 依赖）。
 *
 * 规格（phase_a_dev_plan.md T16 / TDD V1.1 第 3 章 / GDD V1.3 防卡死兜底）：
 * - 车身倾角 > 65° 且持续 1.5s → 自动扶正（平滑插值底盘 up 回世界 up，时长/抬升可配）；
 * - 侧翻/卡死/跌出边界持续 4s → 泡泡救援（0.6s 平滑回弹到最近安全点）；
 * - 迟滞防抖：倾角 60°~65° 为死区（计时保持），跌破 60° 立即清零；
 *   卡死计时在“正在给油但速度/角速度都很小”时累计，明确移动（≥0.5m/s）或松开油门且不倾斜时清零；
 * - 所有计时按 dt 累加（秒），30/60/120Hz 固定步长下行为一致（±1 步）；
 * - 手动 reset 立即回到 driving 并清空计时。
 *
 * 该模块只产出“阶段 + 进度 + 事件”，具体位姿插值/物理写入由 VehiclePhysics 完成，
 * 便于单测（tests 直接驱动）与路径 U（Unity C#）1:1 迁移。
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface SafePoint {
  id: string;
  label: string;
  /** 安全点处地面高度（世界坐标 y）。 */
  position: Vec3;
  /** 复活后车头朝向（绕 Y 轴弧度，0 = +Z）。 */
  yaw: number;
}

export type RecoveryPhase = 'driving' | 'autoRighting' | 'bubbleRescuing' | 'cooldown';
export type RescueReason = 'rollover' | 'stuck' | 'outOfBounds';

export interface VehicleRecoveryConfig {
  /** 进入自动扶正计时的高倾角阈值（度）。 */
  tiltEnterDeg: number;
  /** 退出高倾角计时的迟滞阈值（度）。 */
  tiltExitDeg: number;
  /** 高倾角持续多久触发自动扶正（秒）。 */
  tiltSustainSec: number;
  /** 侧翻/卡死持续多久触发泡泡救援（秒）。 */
  rescueSustainSec: number;
  /** 给油但水平速度低于该值视为“卡死”（m/s）。 */
  stuckSpeedThreshold: number;
  /** 给油但角速度低于该值视为“卡死”（rad/s）。 */
  stuckAngularThreshold: number;
  /** 未倾斜时，速度恢复到该值即清零卡死计时（m/s）。 */
  moveExitSpeedThreshold: number;
  /** 自动扶正总时长（秒）。 */
  autoRightDurationSec: number;
  /** 自动扶正时底盘抬升弧高（米）。 */
  autoRightLiftM: number;
  /** 泡泡救援总时长（秒）。 */
  rescueDurationSec: number;
  /** 泡泡救援回弹弧高（米）。 */
  rescueBounceHeightM: number;
  /** 救援/扶正结束后的防抖冷却（秒）。 */
  cooldownSec: number;
  /** 单步 dt 上限（秒），防止切后台后的巨大步长跳过整段计时。 */
  maxStepSec: number;
}

export const DEFAULT_RECOVERY_CONFIG: VehicleRecoveryConfig = {
  tiltEnterDeg: 65,
  tiltExitDeg: 60,
  tiltSustainSec: 1.5,
  rescueSustainSec: 4.0,
  stuckSpeedThreshold: 0.25,
  stuckAngularThreshold: 0.6,
  moveExitSpeedThreshold: 0.5,
  autoRightDurationSec: 0.6,
  autoRightLiftM: 0.35,
  rescueDurationSec: 0.6,
  rescueBounceHeightM: 1.1,
  cooldownSec: 0.8,
  maxStepSec: 0.1,
};

export interface RecoveryTelemetry {
  dt: number;
  /** 底盘 up 与世界 up 的夹角（度）。 */
  tiltDeg: number;
  /** 底盘水平速度（m/s）。 */
  speed: number;
  /** 底盘角速度模长（rad/s）。 */
  angularSpeed: number;
  /** 底盘世界坐标。 */
  position: Vec3;
  /** 玩家是否正在给油（卡死判定只在有驱动意图时累计）。 */
  driveIntent: boolean;
  /** 是否跌出测试地形（y 低于阈值等）。 */
  outOfBounds: boolean;
}

export type RecoveryEvent =
  | { type: 'autoRightStarted'; atSec: number }
  | { type: 'autoRightFinished'; atSec: number }
  | { type: 'rescueStarted'; atSec: number; safePointIndex: number; reason: RescueReason }
  | { type: 'rescueFinished'; atSec: number; safePointIndex: number }
  | { type: 'cooldownFinished'; atSec: number }
  | { type: 'reset'; atSec: number };

export interface RecoverySnapshot {
  phase: RecoveryPhase;
  simTimeSec: number;
  tiltOver: boolean;
  blocked: boolean;
  tiltSustainedSec: number;
  stuckSustainedSec: number;
  /** 自动扶正进度 0..1（仅 autoRighting 阶段非 0）。 */
  autoRightProgress: number;
  /** 泡泡救援进度 0..1（仅 bubbleRescuing 阶段非 0）。 */
  rescueProgress: number;
  rescueReason: RescueReason | null;
  rescueSafePointIndex: number;
  autoRightEnabled: boolean;
  rescueEnabled: boolean;
  /** 本次 update 产生的事件（按发生顺序）。 */
  events: RecoveryEvent[];
}

export type VehicleRecoveryOptions = Partial<VehicleRecoveryConfig> & {
  autoRightEnabled?: boolean;
  rescueEnabled?: boolean;
};

const EPS = 1e-9;

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** 选择最近安全点（3D 距离，平局取更小下标）；无安全点返回 -1。 */
export function pickNearestSafePointIndex(
  position: Vec3,
  safePoints: readonly SafePoint[],
): number {
  let bestIndex = -1;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (let i = 0; i < safePoints.length; i += 1) {
    const point = safePoints[i];
    if (!point) continue;
    const dx = point.position.x - position.x;
    const dy = point.position.y - position.y;
    const dz = point.position.z - position.z;
    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq < bestDistSq - EPS) {
      bestDistSq = distSq;
      bestIndex = i;
    }
  }
  return bestIndex;
}

/**
 * 倾角 > 65° 持续 1.5s 自动扶正；侧翻/卡死/跌出边界持续 4s 泡泡救援。
 * 每物理步调用一次 update()，读取 snapshot 决定位姿覆盖或正常驾驶。
 */
export class VehicleRecovery {
  private readonly config: VehicleRecoveryConfig;
  private readonly safePoints: readonly SafePoint[];
  private phase: RecoveryPhase = 'driving';
  private simTimeSec = 0;
  private tiltSustainedSec = 0;
  private stuckSustainedSec = 0;
  private autoRightElapsedSec = 0;
  private rescueElapsedSec = 0;
  private cooldownElapsedSec = 0;
  private rescueReason: RescueReason | null = null;
  private rescueSafePointIndex = -1;
  private autoRightEnabled: boolean;
  private rescueEnabled: boolean;
  private lastTiltOver = false;
  private lastBlocked = false;

  constructor(safePoints: readonly SafePoint[], options: VehicleRecoveryOptions = {}) {
    if (!Array.isArray(safePoints) || safePoints.length === 0) {
      throw new RangeError('VehicleRecovery: 至少需要一个安全点');
    }
    const { autoRightEnabled, rescueEnabled, ...overrides } = options;
    this.safePoints = safePoints;
    this.config = { ...DEFAULT_RECOVERY_CONFIG, ...overrides };
    if (this.config.tiltExitDeg >= this.config.tiltEnterDeg) {
      throw new RangeError('VehicleRecovery: tiltExitDeg 必须小于 tiltEnterDeg（迟滞）');
    }
    if (!(this.config.autoRightDurationSec > 0) || !(this.config.rescueDurationSec > 0)) {
      throw new RangeError('VehicleRecovery: 扶正/救援时长必须为正数');
    }
    this.autoRightEnabled = autoRightEnabled ?? true;
    this.rescueEnabled = rescueEnabled ?? true;
  }

  getConfig(): Readonly<VehicleRecoveryConfig> {
    return this.config;
  }

  getPhase(): RecoveryPhase {
    return this.phase;
  }

  setAutoRightEnabled(enabled: boolean): void {
    this.autoRightEnabled = enabled;
  }

  setRescueEnabled(enabled: boolean): void {
    this.rescueEnabled = enabled;
  }

  /** 手动重置：回到 driving、清空所有计时与救援信息。 */
  reset(): RecoverySnapshot {
    this.phase = 'driving';
    this.simTimeSec = 0;
    this.clearTimers();
    this.autoRightElapsedSec = 0;
    this.rescueElapsedSec = 0;
    this.cooldownElapsedSec = 0;
    this.rescueReason = null;
    this.rescueSafePointIndex = -1;
    this.lastTiltOver = false;
    this.lastBlocked = false;
    return this.snapshot([{ type: 'reset', atSec: this.simTimeSec }]);
  }

  /** 当前快照（不推进时间，events 为空）。 */
  peek(): RecoverySnapshot {
    return this.snapshot([]);
  }

  update(telemetry: RecoveryTelemetry): RecoverySnapshot {
    const events: RecoveryEvent[] = [];
    const rawDt = finiteOr(telemetry.dt, 0);
    const dt = clamp(rawDt, 0, this.config.maxStepSec);
    if (!(dt > 0)) {
      return this.snapshot(events);
    }
    this.simTimeSec += dt;

    const tiltDeg = finiteOr(telemetry.tiltDeg, 0);
    const speed = Math.max(0, finiteOr(telemetry.speed, 0));
    const angularSpeed = Math.max(0, finiteOr(telemetry.angularSpeed, 0));
    const driveIntent = telemetry.driveIntent === true;
    const outOfBounds = telemetry.outOfBounds === true;

    const tiltOver = tiltDeg > this.config.tiltEnterDeg;
    const tiltBelowExit = tiltDeg < this.config.tiltExitDeg;
    const blocked =
      driveIntent &&
      speed < this.config.stuckSpeedThreshold &&
      angularSpeed < this.config.stuckAngularThreshold;
    this.lastTiltOver = tiltOver;
    this.lastBlocked = blocked;

    // ---- 1. 计时（仅在 driving / autoRighting 阶段累计；救援与冷却期间冻结） ----
    let transitionedThisStep = false;
    if (this.phase === 'driving' || this.phase === 'autoRighting') {
      // 倾角计时：>65° 累计；60°~65° 死区保持；<60° 清零
      if (tiltOver) {
        this.tiltSustainedSec += dt;
      } else if (tiltBelowExit) {
        this.tiltSustainedSec = 0;
      }

      // 失控计时：侧翻 / 卡死 / 跌出边界 累计；未倾斜且明确恢复（移动或松开油门）则清零
      const incident = outOfBounds || tiltOver || blocked;
      if (incident) {
        this.stuckSustainedSec += dt;
      } else {
        const inDeadband =
          tiltDeg >= this.config.tiltExitDeg ||
          (driveIntent && speed < this.config.moveExitSpeedThreshold);
        if (!inDeadband) {
          this.stuckSustainedSec = 0;
        }
      }

      // ---- 2. 状态转移（救援优先于自动扶正） ----
      if (this.rescueEnabled && this.stuckSustainedSec >= this.config.rescueSustainSec - EPS) {
        const reason: RescueReason = outOfBounds ? 'outOfBounds' : tiltOver ? 'rollover' : 'stuck';
        this.phase = 'bubbleRescuing';
        this.rescueElapsedSec = 0;
        this.cooldownElapsedSec = 0;
        this.rescueReason = reason;
        this.rescueSafePointIndex = pickNearestSafePointIndex(
          telemetry.position,
          this.safePoints,
        );
        events.push({
          type: 'rescueStarted',
          atSec: this.simTimeSec,
          safePointIndex: this.rescueSafePointIndex,
          reason,
        });
        transitionedThisStep = true;
      } else if (
        this.phase === 'driving' &&
        this.autoRightEnabled &&
        this.tiltSustainedSec >= this.config.tiltSustainSec - EPS
      ) {
        this.phase = 'autoRighting';
        this.autoRightElapsedSec = 0;
        events.push({ type: 'autoRightStarted', atSec: this.simTimeSec });
        transitionedThisStep = true;
      }
    }

    // ---- 3. 阶段推进（转移发生的这一步进度为 0，下一步起按 dt 均速推进） ----
    if (transitionedThisStep) {
      // 转移步只记录事件，不计入新阶段时长，保证 1.5s→2.1s、4.0s→4.6s 与步长无关
    } else if (this.phase === 'autoRighting') {
      this.autoRightElapsedSec += dt;
      if (this.autoRightElapsedSec >= this.config.autoRightDurationSec - EPS) {
        events.push({ type: 'autoRightFinished', atSec: this.simTimeSec });
        this.phase = 'cooldown';
        this.cooldownElapsedSec = 0;
        // 扶正只清倾角计时；若底盘仍处于失控（如被卡住），失控累计继续，满 4s 交由泡泡救援。
        this.tiltSustainedSec = 0;
      }
    } else if (this.phase === 'bubbleRescuing') {
      this.rescueElapsedSec += dt;
      if (this.rescueElapsedSec >= this.config.rescueDurationSec - EPS) {
        events.push({
          type: 'rescueFinished',
          atSec: this.simTimeSec,
          safePointIndex: this.rescueSafePointIndex,
        });
        this.phase = 'cooldown';
        this.cooldownElapsedSec = 0;
        this.clearTimers();
      }
    } else if (this.phase === 'cooldown') {
      this.cooldownElapsedSec += dt;
      if (this.cooldownElapsedSec >= this.config.cooldownSec - EPS) {
        events.push({ type: 'cooldownFinished', atSec: this.simTimeSec });
        this.phase = 'driving';
        this.cooldownElapsedSec = 0;
        // 注意：不在此清零计时。若扶正后仍处于失控（如被卡住），失控累计继续，满 4s 交由泡泡救援；
        // 正常回到路面时，下一步会因“未倾斜且恢复移动/松开油门”自然清零。
      }
    }

    return this.snapshot(events);
  }

  private clearTimers(): void {
    this.tiltSustainedSec = 0;
    this.stuckSustainedSec = 0;
  }

  private snapshot(events: RecoveryEvent[]): RecoverySnapshot {
    let autoRightProgress = 0;
    if (this.phase === 'autoRighting') {
      autoRightProgress = clamp(
        this.autoRightElapsedSec / this.config.autoRightDurationSec,
        0,
        1,
      );
    }
    let rescueProgress = 0;
    if (this.phase === 'bubbleRescuing') {
      rescueProgress = clamp(this.rescueElapsedSec / this.config.rescueDurationSec, 0, 1);
    }
    return {
      phase: this.phase,
      simTimeSec: this.simTimeSec,
      tiltOver: this.lastTiltOver,
      blocked: this.lastBlocked,
      tiltSustainedSec: this.tiltSustainedSec,
      stuckSustainedSec: this.stuckSustainedSec,
      autoRightProgress,
      rescueProgress,
      rescueReason: this.rescueReason,
      rescueSafePointIndex: this.rescueSafePointIndex,
      autoRightEnabled: this.autoRightEnabled,
      rescueEnabled: this.rescueEnabled,
      events,
    };
  }
}

/** 缓动：easeInOutCubic（救援/扶正位姿插值统一使用）。 */
export function easeInOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** 缓动：smoothstep。 */
export function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/** 由 up 向量 y 分量求倾角（度），输入越界自动夹取。 */
export function tiltDegFromUpY(upY: number): number {
  const clamped = clamp(finiteOr(upY, 1), -1, 1);
  return (Math.acos(clamped) * 180) / Math.PI;
}
