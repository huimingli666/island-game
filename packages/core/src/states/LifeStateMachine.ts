import type { IEventBus } from '../ports/IEventBus';
import type { SuppressScope } from './SuppressScope';

/**
 * 生活状态拟人化表现：
 * - 饱食 / 精力为内部隐藏数值（0..1），永不暴露百分比或进度条数据；
 * - 对外只输出语义状态枚举与表现指令（橙灯 / 哈欠 / 叼碗 / 满格光环）。
 */
export type LifeMood = 'content' | 'low_energy' | 'low_satiety' | 'low_both' | 'replenished';

export type LifeDirective =
  | 'none'
  | 'chest_light_orange'
  | 'yawn'
  | 'dog_brings_bowl'
  | 'full_halo';

export interface LifePresentation {
  mood: LifeMood;
  directive: LifeDirective;
  suppressed: boolean;
}

export interface LifePresentationEvent {
  mood: LifeMood;
  directive: LifeDirective;
}

export const LIFE_EVENTS = {
  presentation: 'life.presentation',
} as const;

export interface LifeStateMachineOptions {
  eventBus: IEventBus;
  suppressScope: SuppressScope;
  /** 来自 safety_thresholds.json 的 life.lowThresholdRatio（低于该比例触发拟人提示）。 */
  lowThresholdRatio: number;
  initialSatiety?: number;
  initialEnergy?: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError('LifeStateMachine: hidden values must be finite numbers');
  }
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

export class LifeStateMachine {
  private satiety: number;
  private energy: number;
  private readonly lowThresholdRatio: number;
  private readonly eventBus: IEventBus;
  private readonly suppressScope: SuppressScope;
  private readonly unsubscribeScope: () => void;
  private lastPublishedKey: string | null = null;
  private disposed = false;

  constructor(options: LifeStateMachineOptions) {
    if (!(options.lowThresholdRatio > 0 && options.lowThresholdRatio <= 1)) {
      throw new RangeError('LifeStateMachine: lowThresholdRatio must be within (0, 1]');
    }
    this.lowThresholdRatio = options.lowThresholdRatio;
    this.eventBus = options.eventBus;
    this.suppressScope = options.suppressScope;
    this.satiety = clamp01(options.initialSatiety ?? 1);
    this.energy = clamp01(options.initialEnergy ?? 1);
    this.unsubscribeScope = this.suppressScope.onChange((active) => {
      if (!active) this.publishIfNeeded(true);
    });
  }

  /** 以绝对隐藏值更新（0..1），返回本次发布的表现；被静默或无需重复发布时返回 null。 */
  setHiddenState(satiety: number, energy: number): LifePresentation | null {
    this.satiety = clamp01(satiety);
    this.energy = clamp01(energy);
    return this.publishIfNeeded(false);
  }

  /** 以增量更新隐藏值（0..1 比例），返回本次发布的表现或 null。 */
  applyDelta(satietyDelta: number, energyDelta: number): LifePresentation | null {
    if (!Number.isFinite(satietyDelta) || !Number.isFinite(energyDelta)) {
      throw new RangeError('LifeStateMachine: deltas must be finite numbers');
    }
    this.satiety = clamp01(this.satiety + satietyDelta);
    this.energy = clamp01(this.energy + energyDelta);
    return this.publishIfNeeded(false);
  }

  /** 吃饭 / 休息满格恢复：发布满格光环事件（正向反馈不受静默作用域抑制）。 */
  replenish(): LifePresentation {
    this.satiety = 1;
    this.energy = 1;
    this.lastPublishedKey = null;
    const presentation: LifePresentation = {
      mood: 'replenished',
      directive: 'full_halo',
      suppressed: this.suppressScope.isActive(),
    };
    if (!this.disposed) {
      const event: LifePresentationEvent = {
        mood: presentation.mood,
        directive: presentation.directive,
      };
      this.eventBus.emit(LIFE_EVENTS.presentation, event);
    }
    return presentation;
  }

  /** 对外只暴露语义状态与表现指令，绝不包含饱食 / 精力数值。 */
  getPresentation(): LifePresentation {
    const lowSatiety = this.satiety < this.lowThresholdRatio;
    const lowEnergy = this.energy < this.lowThresholdRatio;
    let mood: LifeMood;
    let directive: LifeDirective;

    if (lowSatiety && lowEnergy) {
      mood = 'low_both';
      directive = 'chest_light_orange';
    } else if (lowEnergy) {
      mood = 'low_energy';
      directive = 'yawn';
    } else if (lowSatiety) {
      mood = 'low_satiety';
      directive = 'dog_brings_bowl';
    } else {
      mood = 'content';
      directive = 'none';
    }

    return { mood, directive, suppressed: this.suppressScope.isActive() };
  }

  /** 是否处于任一隐藏值低于阈值（布尔语义，不暴露具体比例）。 */
  isLow(): boolean {
    return this.satiety < this.lowThresholdRatio || this.energy < this.lowThresholdRatio;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeScope();
  }

  private publishIfNeeded(force: boolean): LifePresentation | null {
    if (this.disposed) return null;
    const presentation = this.getPresentation();
    if (presentation.mood === 'content') {
      this.lastPublishedKey = null;
      return null;
    }
    if (this.suppressScope.isActive()) {
      return null;
    }
    const key = `${presentation.mood}:${presentation.directive}`;
    if (!force && key === this.lastPublishedKey) {
      return null;
    }
    this.lastPublishedKey = key;
    const event: LifePresentationEvent = {
      mood: presentation.mood,
      directive: presentation.directive,
    };
    this.eventBus.emit(LIFE_EVENTS.presentation, event);
    return presentation;
  }
}
