/**
 * 画质档位调参读取与校验：
 * 唯一数据源为 packages/content/config/quality_tiers.json（通过 Vite `?raw` 读取，
 * 避免在业务代码中硬编码 DrawCall / 草片 / FPS 阈值等 magic number）。
 */

import qualityTiersRaw from '../../../../packages/content/config/quality_tiers.json?raw';

export type QualityTierName = 'Low' | 'Med' | 'High';

export interface ShadowQualityConfig {
  enabled: boolean;
  mapSize: number;
  distanceM: number;
}

export interface QualityTierConfig {
  antialias: boolean;
  pixelRatioCap: number;
  shadows: ShadowQualityConfig;
  dofEnabled: boolean;
  grassDensityScale: number;
}

export interface QualityBudgets {
  maxDrawCalls: number;
  maxTriangles: number;
  maxGrassInstances: number;
  targetFps: number;
  minTabletFps: number;
}

export type DegradeAction = 'dof.off' | 'shadow.distance.half' | 'pixelRatio.set';

export interface QualityDowngradeStep {
  id: string;
  action: DegradeAction;
  value?: number;
}

export interface QualityDowngradeConfig {
  sampleWindowSec: number;
  lowFpsThreshold: number;
  sustainedSec: number;
  steps: QualityDowngradeStep[];
}

export interface QualityTiersConfig {
  version: number;
  defaultTier: QualityTierName;
  tiers: Record<QualityTierName, QualityTierConfig>;
  budgets: QualityBudgets;
  downgrade: QualityDowngradeConfig;
}

const TIER_NAMES: readonly QualityTierName[] = ['Low', 'Med', 'High'];
const DEGRADE_ACTIONS: readonly DegradeAction[] = [
  'dof.off',
  'shadow.distance.half',
  'pixelRatio.set',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`quality_tiers: ${path} must be an object`);
  }
  return value;
}

function requireNumber(source: Record<string, unknown>, key: string, path: string): number {
  const value = source[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`quality_tiers: ${path}.${key} must be a finite number`);
  }
  return value;
}

function requireBoolean(source: Record<string, unknown>, key: string, path: string): boolean {
  const value = source[key];
  if (typeof value !== 'boolean') {
    throw new Error(`quality_tiers: ${path}.${key} must be a boolean`);
  }
  return value;
}

function parseTier(raw: unknown, name: QualityTierName): QualityTierConfig {
  const record = requireRecord(raw, `tiers.${name}`);
  const shadows = requireRecord(record.shadows, `tiers.${name}.shadows`);
  const tier: QualityTierConfig = {
    antialias: requireBoolean(record, 'antialias', `tiers.${name}`),
    pixelRatioCap: requireNumber(record, 'pixelRatioCap', `tiers.${name}`),
    shadows: {
      enabled: requireBoolean(shadows, 'enabled', `tiers.${name}.shadows`),
      mapSize: requireNumber(shadows, 'mapSize', `tiers.${name}.shadows`),
      distanceM: requireNumber(shadows, 'distanceM', `tiers.${name}.shadows`),
    },
    dofEnabled: requireBoolean(record, 'dofEnabled', `tiers.${name}`),
    grassDensityScale: requireNumber(record, 'grassDensityScale', `tiers.${name}`),
  };
  if (!(tier.pixelRatioCap > 0 && tier.pixelRatioCap <= 2)) {
    throw new Error(`quality_tiers: tiers.${name}.pixelRatioCap must be within (0, 2]`);
  }
  if (!(tier.grassDensityScale >= 0 && tier.grassDensityScale <= 1)) {
    throw new Error(`quality_tiers: tiers.${name}.grassDensityScale must be within [0, 1]`);
  }
  if (!(tier.shadows.distanceM > 0) || !(tier.shadows.mapSize >= 256)) {
    throw new Error(`quality_tiers: tiers.${name}.shadows has invalid distanceM / mapSize`);
  }
  return tier;
}

/** 校验并解析 quality_tiers.json 的原始对象。 */
export function parseQualityConfig(raw: unknown): QualityTiersConfig {
  const root = requireRecord(raw, 'root');
  const tiersRecord = requireRecord(root.tiers, 'tiers');
  const tiers = {} as Record<QualityTierName, QualityTierConfig>;
  for (const name of TIER_NAMES) {
    tiers[name] = parseTier(tiersRecord[name], name);
  }

  const budgetsRecord = requireRecord(root.budgets, 'budgets');
  const budgets: QualityBudgets = {
    maxDrawCalls: requireNumber(budgetsRecord, 'maxDrawCalls', 'budgets'),
    maxTriangles: requireNumber(budgetsRecord, 'maxTriangles', 'budgets'),
    maxGrassInstances: requireNumber(budgetsRecord, 'maxGrassInstances', 'budgets'),
    targetFps: requireNumber(budgetsRecord, 'targetFps', 'budgets'),
    minTabletFps: requireNumber(budgetsRecord, 'minTabletFps', 'budgets'),
  };
  if (budgets.maxDrawCalls > 120) {
    throw new Error('quality_tiers: budgets.maxDrawCalls must be <= 120');
  }
  if (budgets.maxGrassInstances > 60000) {
    throw new Error('quality_tiers: budgets.maxGrassInstances must be <= 60000');
  }

  const downgradeRecord = requireRecord(root.downgrade, 'downgrade');
  const stepsRaw = downgradeRecord.steps;
  if (!Array.isArray(stepsRaw) || stepsRaw.length === 0) {
    throw new Error('quality_tiers: downgrade.steps must be a non-empty array');
  }
  const steps: QualityDowngradeStep[] = stepsRaw.map((entry, index) => {
    const step = requireRecord(entry, `downgrade.steps[${index}]`);
    const action = step.action;
    if (typeof action !== 'string' || !DEGRADE_ACTIONS.includes(action as DegradeAction)) {
      throw new Error(`quality_tiers: downgrade.steps[${index}].action is unsupported`);
    }
    const id = step.id;
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error(`quality_tiers: downgrade.steps[${index}].id must be a non-empty string`);
    }
    const value = step.value;
    if (action === 'pixelRatio.set' && typeof value !== 'number') {
      throw new Error(`quality_tiers: downgrade.steps[${index}] pixelRatio.set requires value`);
    }
    return {
      id,
      action: action as DegradeAction,
      ...(typeof value === 'number' ? { value } : {}),
    };
  });

  const defaultTier = root.defaultTier;
  if (defaultTier !== 'Low' && defaultTier !== 'Med' && defaultTier !== 'High') {
    throw new Error('quality_tiers: defaultTier must be Low / Med / High');
  }
  const downgrade: QualityDowngradeConfig = {
    sampleWindowSec: requireNumber(downgradeRecord, 'sampleWindowSec', 'downgrade'),
    lowFpsThreshold: requireNumber(downgradeRecord, 'lowFpsThreshold', 'downgrade'),
    sustainedSec: requireNumber(downgradeRecord, 'sustainedSec', 'downgrade'),
    steps,
  };
  if (!(downgrade.sampleWindowSec > 0) || !(downgrade.sustainedSec > 0)) {
    throw new Error('quality_tiers: downgrade sampleWindowSec / sustainedSec must be > 0');
  }

  return {
    version: requireNumber(root, 'version', 'root'),
    defaultTier,
    tiers,
    budgets,
    downgrade,
  };
}

export const QUALITY_TIERS_JSON_TEXT: string = qualityTiersRaw;
export const QUALITY_TIERS_CONFIG: QualityTiersConfig = parseQualityConfig(
  JSON.parse(qualityTiersRaw) as unknown,
);
