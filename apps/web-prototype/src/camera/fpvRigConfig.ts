import fpvJsonText from '../../../../packages/content/config/fpv_rig.json?raw';

export interface FpvForegroundMounts {
  grassSlideHands: string;
  grassSlideBar: string;
  coasterSafetyBar: string;
}

export interface FpvRigConfig {
  version: number;
  fovMinDeg: number;
  fovMaxDeg: number;
  defaultFovDeg: number;
  maxRollDeg: number;
  positionDamping: number;
  rotationDamping: number;
  accelerationLowPassHz: number;
  toggleThirdPersonTransitionSec: number;
  foregroundMounts: FpvForegroundMounts;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`fpv_rig.json: ${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requireNumber(
  record: Record<string, unknown>,
  key: string,
  label: string,
): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`fpv_rig.json: ${label}.${key} must be a finite number`);
  }
  return value;
}

function requireNonEmptyString(
  record: Record<string, unknown>,
  key: string,
  label: string,
): string {
  const value = record[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`fpv_rig.json: ${label}.${key} must be a non-empty string`);
  }
  return value;
}

/** 解析并校验共享配置 packages/content/config/fpv_rig.json（FOV / Roll / 挂点）。 */
export function parseFpvRigConfig(rawText: string): FpvRigConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new Error(
      `fpv_rig.json: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const root = asRecord(parsed, 'root');
  const version = requireNumber(root, 'version', 'root');
  const fovMinDeg = requireNumber(root, 'fovMinDeg', 'root');
  const fovMaxDeg = requireNumber(root, 'fovMaxDeg', 'root');
  const defaultFovDeg = requireNumber(root, 'defaultFovDeg', 'root');
  const maxRollDeg = requireNumber(root, 'maxRollDeg', 'root');
  const positionDamping = requireNumber(root, 'positionDamping', 'root');
  const rotationDamping = requireNumber(root, 'rotationDamping', 'root');
  const accelerationLowPassHz = requireNumber(root, 'accelerationLowPassHz', 'root');
  const toggleThirdPersonTransitionSec = requireNumber(
    root,
    'toggleThirdPersonTransitionSec',
    'root',
  );
  if (!(fovMinDeg > 0 && fovMaxDeg > fovMinDeg && fovMaxDeg <= 90)) {
    throw new Error('fpv_rig.json: invalid fov range');
  }
  if (defaultFovDeg < fovMinDeg || defaultFovDeg > fovMaxDeg) {
    throw new Error('fpv_rig.json: defaultFovDeg must be inside [fovMinDeg, fovMaxDeg]');
  }
  if (!(maxRollDeg > 0 && maxRollDeg <= 30)) {
    throw new Error('fpv_rig.json: maxRollDeg must be within (0, 30]');
  }
  if (
    !(positionDamping > 0) ||
    !(rotationDamping > 0) ||
    !(accelerationLowPassHz > 0) ||
    !(toggleThirdPersonTransitionSec > 0)
  ) {
    throw new Error('fpv_rig.json: damping / transition parameters must be positive');
  }
  const mountsRecord = asRecord(root.foregroundMounts, 'foregroundMounts');
  const foregroundMounts: FpvForegroundMounts = {
    grassSlideHands: requireNonEmptyString(
      mountsRecord,
      'grassSlideHands',
      'foregroundMounts',
    ),
    grassSlideBar: requireNonEmptyString(mountsRecord, 'grassSlideBar', 'foregroundMounts'),
    coasterSafetyBar: requireNonEmptyString(
      mountsRecord,
      'coasterSafetyBar',
      'foregroundMounts',
    ),
  };
  return {
    version,
    fovMinDeg,
    fovMaxDeg,
    defaultFovDeg,
    maxRollDeg,
    positionDamping,
    rotationDamping,
    accelerationLowPassHz,
    toggleThirdPersonTransitionSec,
    foregroundMounts,
  };
}

export const FPV_RIG_JSON_TEXT = fpvJsonText;
export const FPV_RIG_CONFIG: FpvRigConfig = parseFpvRigConfig(fpvJsonText);
