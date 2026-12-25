import type { IClock } from '../ports/IClock';
import type { IEventBus } from '../ports/IEventBus';
import type { IRandom } from '../ports/IRandom';
import type { SafetyThresholdsConfig } from './safetyConfig';
import type { SuppressScope } from './SuppressScope';

export const ENCOUNTER_EVENTS = {
  triggered: 'encounter.triggered',
} as const;

/** 奇遇触发指令：调用方据此在安全区域生成偶遇事件。 */
export interface EncounterTriggerCommand {
  requestedAtMs: number;
  cooldownMs: number;
  nextEligibleAtMs: number;
}

export interface EncounterTriggerEvent {
  command: EncounterTriggerCommand;
}

export interface EncounterDirectorOptions {
  /** 从 safety_thresholds.json 解析出的配置（读取 encounter.cooldownMinSec / cooldownMaxSec）。 */
  thresholds: SafetyThresholdsConfig;
  clock: IClock;
  random: IRandom;
  suppressScope: SuppressScope;
  eventBus?: IEventBus;
}

/**
 * 奇遇导演：冷却 180–300s（读取配置），仅在无 SuppressScope 时输出触发指令。
 * 冷却到期但处于静默作用域时保持待触发，作用域退出后的下一次 tick 立即触发。
 */
export class EncounterDirector {
  private readonly thresholds: SafetyThresholdsConfig;
  private readonly clock: IClock;
  private readonly random: IRandom;
  private readonly suppressScope: SuppressScope;
  private readonly eventBus: IEventBus | undefined;
  private nextEligibleAtMs: number;

  constructor(options: EncounterDirectorOptions) {
    this.thresholds = options.thresholds;
    this.clock = options.clock;
    this.random = options.random;
    this.suppressScope = options.suppressScope;
    this.eventBus = options.eventBus;
    this.validateCooldownConfig();
    this.nextEligibleAtMs = this.clock.nowMs() + this.rollCooldownMs();
  }

  getNextEligibleAtMs(): number {
    return this.nextEligibleAtMs;
  }

  /** 每帧调用；到期、未静默时返回触发指令并按新冷却排下一次。 */
  tick(): EncounterTriggerCommand | null {
    const now = this.clock.nowMs();
    if (now < this.nextEligibleAtMs) return null;
    if (this.suppressScope.isActive()) return null;

    const cooldownMs = this.rollCooldownMs();
    const command: EncounterTriggerCommand = {
      requestedAtMs: now,
      cooldownMs,
      nextEligibleAtMs: now + cooldownMs,
    };
    this.nextEligibleAtMs = command.nextEligibleAtMs;
    const event: EncounterTriggerEvent = { command };
    this.eventBus?.emit(ENCOUNTER_EVENTS.triggered, event);
    return command;
  }

  /** 重新开始冷却计时（新区域 / 读档后调用）。 */
  reset(): void {
    this.nextEligibleAtMs = this.clock.nowMs() + this.rollCooldownMs();
  }

  private validateCooldownConfig(): void {
    const { cooldownMinSec, cooldownMaxSec } = this.thresholds.encounter;
    if (
      !Number.isFinite(cooldownMinSec) ||
      !Number.isFinite(cooldownMaxSec) ||
      cooldownMinSec < 0 ||
      cooldownMaxSec < cooldownMinSec
    ) {
      throw new RangeError(
        'EncounterDirector: encounter cooldown must satisfy 0 <= minSec <= maxSec',
      );
    }
  }

  private rollCooldownMs(): number {
    const minSec = Math.floor(this.thresholds.encounter.cooldownMinSec);
    const maxSec = Math.floor(this.thresholds.encounter.cooldownMaxSec);
    return this.random.nextInt(minSec, maxSec) * 1000;
  }
}
