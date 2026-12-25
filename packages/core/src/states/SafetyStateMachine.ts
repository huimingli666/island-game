import type { IEventBus } from '../ports/IEventBus';
import { SafetyState } from '../types/safety';
import {
  speedMultiplierKeyForState,
  type SafetyThresholdsConfig,
} from './safetyConfig';

export const SAFETY_EVENTS = {
  stateChanged: 'safety.state.changed',
  rescue: 'safety.rescue',
} as const;

export interface SafetyStateChangedEvent {
  state: SafetyState;
  stateName: string;
  speedMultiplier: number;
}

export interface SafetyRescueEvent {
  state: SafetyState;
  bubbleVfxCue: string;
  autoReturnToS0: boolean;
  invulnerabilityMs: number;
}

export interface SafetyUpdateResult {
  /** 本帧水深 / 装备判定出的原始状态（测试与表现层使用）。 */
  detectedState: SafetyState;
  /** 状态机当前状态；S3 触发且 autoReturnToS0 时为 S0_Safe。 */
  currentState: SafetyState;
  /** 当前应对应的移速倍率（来自 safety_thresholds.json）。 */
  speedMultiplier: number;
  /** 本次是否触发救生圈回推。 */
  rescueTriggered: boolean;
}

const STATE_NAMES: Readonly<Record<SafetyState, string>> = {
  [SafetyState.S0_Safe]: 'S0_Safe',
  [SafetyState.S1_Buoy]: 'S1_Buoy',
  [SafetyState.S2_Warn]: 'S2_Warn',
  [SafetyState.S3_Rescue]: 'S3_Rescue',
};

export function safetyStateName(state: SafetyState): string {
  return STATE_NAMES[state];
}

/**
 * 深水四态判定（边界左闭右开）：
 * - depth < safeMax → S0_Safe；
 * - safeMax <= depth < buoyMax → S1_Buoy；
 * - buoyMax <= depth < warnMax 且无装备 → S2_Warn；
 * - depth >= warnMax 且无装备 → S3_Rescue；
 * - hasDivingGear === true 豁免 S2 / S3（统一回落到 S1_Buoy 以下的安全表现）。
 */
export function evalWaterSafety(
  depthM: number,
  hasDivingGear: boolean,
  thresholds: SafetyThresholdsConfig,
): SafetyState {
  if (!Number.isFinite(depthM) || depthM < 0) {
    throw new RangeError('evalWaterSafety: depthM must be a finite number >= 0');
  }
  const { safeMax, buoyMax, warnMax } = thresholds.waterDepthM;
  if (depthM < safeMax) return SafetyState.S0_Safe;
  if (depthM < buoyMax) return SafetyState.S1_Buoy;
  if (hasDivingGear === true) return SafetyState.S1_Buoy;
  if (depthM < warnMax) return SafetyState.S2_Warn;
  return SafetyState.S3_Rescue;
}

export interface SafetyStateMachineOptions {
  eventBus?: IEventBus;
}

export class SafetyStateMachine {
  private readonly thresholds: SafetyThresholdsConfig;
  private readonly eventBus: IEventBus | undefined;
  private currentState: SafetyState = SafetyState.S0_Safe;
  private lastDetectedState: SafetyState | null = null;

  constructor(thresholds: SafetyThresholdsConfig, options: SafetyStateMachineOptions = {}) {
    this.thresholds = thresholds;
    this.eventBus = options.eventBus;
  }

  evaluate(depthM: number, hasDivingGear: boolean): SafetyState {
    return evalWaterSafety(depthM, hasDivingGear, this.thresholds);
  }

  getCurrentState(): SafetyState {
    return this.currentState;
  }

  getSpeedMultiplier(state: SafetyState = this.currentState): number {
    return this.thresholds.speedMultiplier[speedMultiplierKeyForState(state)];
  }

  update(depthM: number, hasDivingGear: boolean): SafetyUpdateResult {
    const detectedState = this.evaluate(depthM, hasDivingGear);
    const speedMultiplier =
      this.thresholds.speedMultiplier[speedMultiplierKeyForState(detectedState)];
    const rescueTriggered =
      detectedState === SafetyState.S3_Rescue && this.thresholds.rescue.autoReturnToS0;

    if (this.lastDetectedState !== detectedState) {
      const changed: SafetyStateChangedEvent = {
        state: detectedState,
        stateName: safetyStateName(detectedState),
        speedMultiplier,
      };
      this.eventBus?.emit(SAFETY_EVENTS.stateChanged, changed);
    }

    if (rescueTriggered) {
      const rescue: SafetyRescueEvent = {
        state: detectedState,
        bubbleVfxCue: this.thresholds.rescue.bubbleVfxCue,
        autoReturnToS0: this.thresholds.rescue.autoReturnToS0,
        invulnerabilityMs: this.thresholds.rescue.returnInvulnerabilityMs,
      };
      this.eventBus?.emit(SAFETY_EVENTS.rescue, rescue);
      this.currentState = SafetyState.S0_Safe;
    } else {
      this.currentState = detectedState;
    }
    this.lastDetectedState = detectedState;

    return {
      detectedState,
      currentState: this.currentState,
      speedMultiplier,
      rescueTriggered,
    };
  }

  reset(): void {
    this.currentState = SafetyState.S0_Safe;
    this.lastDetectedState = null;
  }
}
