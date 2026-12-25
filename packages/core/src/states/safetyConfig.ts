import { SafetyState } from '../types/safety';

/**
 * packages/content/config/safety_thresholds.json 的类型化契约。
 * 所有阈值由调用方从 JSON 读取后注入，core 内不写死任何水深 / 移速 / 冷却数值。
 */
export interface SafetyThresholdsConfig {
  version: number;
  waterDepthM: {
    safeMax: number;
    buoyMax: number;
    warnMax: number;
  };
  speedMultiplier: {
    S0_Safe: number;
    S1_Buoy: number;
    S2_Warn: number;
    S3_Rescue: number;
  };
  rescue: {
    autoReturnToS0: boolean;
    returnInvulnerabilityMs: number;
    bubbleVfxCue: string;
  };
  divingGear: {
    exemptStates: string[];
  };
  life: {
    lowThresholdRatio: number;
    suppressOnSlide: boolean;
  };
  encounter: {
    cooldownMinSec: number;
    cooldownMaxSec: number;
  };
}

export type SpeedMultiplierKey = keyof SafetyThresholdsConfig['speedMultiplier'];

const SPEED_MULTIPLIER_KEYS: Readonly<Record<SafetyState, SpeedMultiplierKey>> = {
  [SafetyState.S0_Safe]: 'S0_Safe',
  [SafetyState.S1_Buoy]: 'S1_Buoy',
  [SafetyState.S2_Warn]: 'S2_Warn',
  [SafetyState.S3_Rescue]: 'S3_Rescue',
};

export function speedMultiplierKeyForState(state: SafetyState): SpeedMultiplierKey {
  return SPEED_MULTIPLIER_KEYS[state];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`safety_thresholds: ${path} must be an object`);
  }
  return value;
}

function requireNumber(source: Record<string, unknown>, key: string, path: string): number {
  const value = source[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`safety_thresholds: ${path}.${key} must be a finite number`);
  }
  return value;
}

function requireBoolean(source: Record<string, unknown>, key: string, path: string): boolean {
  const value = source[key];
  if (typeof value !== 'boolean') {
    throw new Error(`safety_thresholds: ${path}.${key} must be a boolean`);
  }
  return value;
}

function requireString(source: Record<string, unknown>, key: string, path: string): string {
  const value = source[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`safety_thresholds: ${path}.${key} must be a non-empty string`);
  }
  return value;
}

function requireStringArray(source: Record<string, unknown>, key: string, path: string): string[] {
  const value = source[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`safety_thresholds: ${path}.${key} must be a string array`);
  }
  return [...(value as string[])];
}

/** 校验并解析 safety_thresholds.json；字段缺失或阈值顺序非法时抛出可定位的错误。 */
export function parseSafetyThresholds(raw: unknown): SafetyThresholdsConfig {
  const root = requireRecord(raw, 'root');
  const water = requireRecord(root.waterDepthM, 'waterDepthM');
  const speed = requireRecord(root.speedMultiplier, 'speedMultiplier');
  const rescue = requireRecord(root.rescue, 'rescue');
  const gear = requireRecord(root.divingGear, 'divingGear');
  const life = requireRecord(root.life, 'life');
  const encounter = requireRecord(root.encounter, 'encounter');

  const config: SafetyThresholdsConfig = {
    version: requireNumber(root, 'version', 'root'),
    waterDepthM: {
      safeMax: requireNumber(water, 'safeMax', 'waterDepthM'),
      buoyMax: requireNumber(water, 'buoyMax', 'waterDepthM'),
      warnMax: requireNumber(water, 'warnMax', 'waterDepthM'),
    },
    speedMultiplier: {
      S0_Safe: requireNumber(speed, 'S0_Safe', 'speedMultiplier'),
      S1_Buoy: requireNumber(speed, 'S1_Buoy', 'speedMultiplier'),
      S2_Warn: requireNumber(speed, 'S2_Warn', 'speedMultiplier'),
      S3_Rescue: requireNumber(speed, 'S3_Rescue', 'speedMultiplier'),
    },
    rescue: {
      autoReturnToS0: requireBoolean(rescue, 'autoReturnToS0', 'rescue'),
      returnInvulnerabilityMs: requireNumber(rescue, 'returnInvulnerabilityMs', 'rescue'),
      bubbleVfxCue: requireString(rescue, 'bubbleVfxCue', 'rescue'),
    },
    divingGear: {
      exemptStates: requireStringArray(gear, 'exemptStates', 'divingGear'),
    },
    life: {
      lowThresholdRatio: requireNumber(life, 'lowThresholdRatio', 'life'),
      suppressOnSlide: requireBoolean(life, 'suppressOnSlide', 'life'),
    },
    encounter: {
      cooldownMinSec: requireNumber(encounter, 'cooldownMinSec', 'encounter'),
      cooldownMaxSec: requireNumber(encounter, 'cooldownMaxSec', 'encounter'),
    },
  };

  const { safeMax, buoyMax, warnMax } = config.waterDepthM;
  if (!(safeMax > 0 && safeMax < buoyMax && buoyMax < warnMax)) {
    throw new Error('safety_thresholds: waterDepthM must satisfy 0 < safeMax < buoyMax < warnMax');
  }
  for (const key of Object.keys(config.speedMultiplier) as SpeedMultiplierKey[]) {
    const value = config.speedMultiplier[key];
    if (value < 0 || value > 1) {
      throw new Error(`safety_thresholds: speedMultiplier.${key} must be within [0, 1]`);
    }
  }
  if (!(config.life.lowThresholdRatio > 0 && config.life.lowThresholdRatio <= 1)) {
    throw new Error('safety_thresholds: life.lowThresholdRatio must be within (0, 1]');
  }
  if (
    config.encounter.cooldownMinSec < 0 ||
    config.encounter.cooldownMaxSec < config.encounter.cooldownMinSec
  ) {
    throw new Error('safety_thresholds: encounter cooldown must satisfy 0 <= minSec <= maxSec');
  }
  return config;
}
