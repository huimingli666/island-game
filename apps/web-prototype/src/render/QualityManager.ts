/**
 * 画质管理器（T06）：
 * - 从 quality_tiers.json 读取 Low / Med / High 三档与预算；
 * - 以 10s 滑动窗口采样帧时间，连续 10s 平均帧率低于 42fps 时严格按配置顺序降级：
 *   ① 关闭 DoF（并撤销拍照模式 DoF 许可）→ ② 阴影距离减半 → ③ pixelRatio 1.0 → 0.8；
 * - 所有时间由调用方传入 nowMs（引擎主循环的 rAF 时间戳），便于确定性测试。
 */

import {
  QUALITY_TIERS_CONFIG,
  type QualityDowngradeStep,
  type QualityTierConfig,
  type QualityTierName,
  type QualityTiersConfig,
} from './qualityConfig';

export interface QualityState {
  tier: QualityTierName;
  /** 已执行的降级步骤数（0..steps.length），PerfHud 展示用。 */
  degradeStepIndex: number;
  lastDegradeStepId: string | null;
  /** 日常漫游基线是否开启 DoF（来自档位配置，默认 false）。 */
  dofEnabled: boolean;
  /** 拍照模式是否仍允许开启轻量 DoF；执行 dof.off 降级后为 false。 */
  dofAllowed: boolean;
  shadowsEnabled: boolean;
  shadowMapSize: number;
  shadowDistanceM: number;
  pixelRatio: number;
  grassDensityScale: number;
  antialias: boolean;
  maxDrawCalls: number;
  maxTriangles: number;
  maxGrassInstances: number;
  targetFps: number;
  minTabletFps: number;
}

export interface QualityManagerOptions {
  config?: QualityTiersConfig;
  initialTier?: QualityTierName;
  /** 初始设备像素比（默认读取 window.devicePixelRatio，缺省 1）。 */
  devicePixelRatio?: number;
  onChange?: (state: QualityState) => void;
}

interface FrameSample {
  timeMs: number;
  fps: number;
}

function defaultDevicePixelRatio(): number {
  if (typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number') {
    return window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  }
  return 1;
}

export class QualityManager {
  private readonly config: QualityTiersConfig;
  private readonly listeners = new Set<(state: QualityState) => void>();
  private tier: QualityTierName;
  private devicePixelRatio: number;
  private degradeStepIndex = 0;
  private lastDegradeStepId: string | null = null;
  private dofEnabled = false;
  private dofAllowed = true;
  private shadowDistanceM = 0;
  private appliedPixelRatioCaps: number[] = [];
  private readonly samples: FrameSample[] = [];

  constructor(options: QualityManagerOptions = {}) {
    this.config = options.config ?? QUALITY_TIERS_CONFIG;
    const initialTier = options.initialTier ?? this.config.defaultTier;
    if (!(initialTier in this.config.tiers)) {
      throw new Error(`QualityManager: unknown tier "${String(initialTier)}"`);
    }
    const dpr = options.devicePixelRatio ?? defaultDevicePixelRatio();
    if (!Number.isFinite(dpr) || dpr <= 0) {
      throw new RangeError('QualityManager: devicePixelRatio must be > 0');
    }
    this.tier = initialTier;
    this.devicePixelRatio = dpr;
    this.resetToTier(initialTier);
    if (options.onChange) {
      this.listeners.add(options.onChange);
      options.onChange(this.getState());
    }
  }

  get currentTier(): QualityTierName {
    return this.tier;
  }

  get degradeLevel(): number {
    return this.degradeStepIndex;
  }

  get configRef(): QualityTiersConfig {
    return this.config;
  }

  onChange(listener: (state: QualityState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): QualityState {
    const tierConfig = this.tierConfig();
    const budgets = this.config.budgets;
    return {
      tier: this.tier,
      degradeStepIndex: this.degradeStepIndex,
      lastDegradeStepId: this.lastDegradeStepId,
      dofEnabled: this.dofEnabled,
      dofAllowed: this.dofAllowed,
      shadowsEnabled: tierConfig.shadows.enabled,
      shadowMapSize: tierConfig.shadows.mapSize,
      shadowDistanceM: this.shadowDistanceM,
      pixelRatio: this.computePixelRatio(),
      grassDensityScale: tierConfig.grassDensityScale,
      antialias: tierConfig.antialias,
      maxDrawCalls: budgets.maxDrawCalls,
      maxTriangles: budgets.maxTriangles,
      maxGrassInstances: budgets.maxGrassInstances,
      targetFps: budgets.targetFps,
      minTabletFps: budgets.minTabletFps,
    };
  }

  setTier(tier: QualityTierName): void {
    if (!(tier in this.config.tiers)) {
      throw new Error(`QualityManager: unknown tier "${String(tier)}"`);
    }
    if (tier === this.tier && this.degradeStepIndex === 0) return;
    this.tier = tier;
    this.resetToTier(tier);
    this.notify();
  }

  setDevicePixelRatio(dpr: number): void {
    if (!Number.isFinite(dpr) || dpr <= 0) {
      throw new RangeError('QualityManager: devicePixelRatio must be > 0');
    }
    if (dpr === this.devicePixelRatio) return;
    this.devicePixelRatio = dpr;
    this.notify();
  }

  /**
   * 记录一帧耗时（frameMs 为原始帧间隔，nowMs 为单调时间戳）。
   * 返回当前画质状态；达到降级条件时执行下一步并通知监听者。
   */
  recordFrame(frameMs: number, nowMs: number): QualityState {
    if (!Number.isFinite(nowMs)) {
      throw new RangeError('QualityManager: nowMs must be finite');
    }
    if (!Number.isFinite(frameMs) || frameMs <= 0) {
      return this.getState();
    }

    const { sampleWindowSec, sustainedSec, lowFpsThreshold, steps } = this.config.downgrade;
    const windowMs = sampleWindowSec * 1000;
    const sustainedMs = sustainedSec * 1000;
    const cutoff = nowMs - windowMs;
    this.samples.push({ timeMs: nowMs, fps: 1000 / frameMs });
    while (this.samples.length > 0) {
      const oldest = this.samples[0];
      if (!oldest || oldest.timeMs >= cutoff) break;
      this.samples.shift();
    }

    if (this.degradeStepIndex >= steps.length) {
      return this.getState();
    }
    const oldest = this.samples[0];
    if (!oldest || this.samples.length < 2) {
      return this.getState();
    }
    const spanMs = nowMs - oldest.timeMs;
    if (spanMs < sustainedMs - 1e-6) {
      return this.getState();
    }

    const totalFps = this.samples.reduce((sum, sample) => sum + sample.fps, 0);
    const averageFps = totalFps / this.samples.length;
    if (averageFps >= lowFpsThreshold) {
      return this.getState();
    }

    this.applyDegradeStep(steps[this.degradeStepIndex]);
    this.samples.length = 0;
    this.notify();
    return this.getState();
  }

  /** 清空帧采样窗口（例如场景切换后重新计时）。 */
  resetFrameWindow(): void {
    this.samples.length = 0;
  }

  private applyDegradeStep(step: QualityDowngradeStep | undefined): void {
    if (!step) return;
    this.degradeStepIndex += 1;
    this.lastDegradeStepId = step.id;
    switch (step.action) {
      case 'dof.off':
        this.dofAllowed = false;
        this.dofEnabled = false;
        break;
      case 'shadow.distance.half':
        this.shadowDistanceM *= 0.5;
        break;
      case 'pixelRatio.set':
        if (typeof step.value === 'number') {
          this.appliedPixelRatioCaps.push(step.value);
        }
        break;
    }
  }

  private resetToTier(tier: QualityTierName): void {
    const tierConfig = this.config.tiers[tier];
    this.degradeStepIndex = 0;
    this.lastDegradeStepId = null;
    this.dofEnabled = tierConfig.dofEnabled;
    this.dofAllowed = true;
    this.shadowDistanceM = tierConfig.shadows.distanceM;
    this.appliedPixelRatioCaps = [];
    this.samples.length = 0;
  }

  private tierConfig(): QualityTierConfig {
    return this.config.tiers[this.tier];
  }

  private computePixelRatio(): number {
    const caps = [this.devicePixelRatio, this.tierConfig().pixelRatioCap, ...this.appliedPixelRatioCaps];
    const ratio = Math.min(...caps);
    return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  }

  private notify(): void {
    const state = this.getState();
    for (const listener of [...this.listeners]) {
      listener(state);
    }
  }
}
