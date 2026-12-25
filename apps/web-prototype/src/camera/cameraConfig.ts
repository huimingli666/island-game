import cameraJsonText from '../../../../packages/content/config/camera.json?raw';

export interface SpringArmConfig {
  targetHeightM: number;
  distanceM: number;
  minDistanceM: number;
  shoulderOffsetM: number;
  collisionRadiusM: number;
  stiffness: number;
  damping: number;
  pitchMinDeg: number;
  pitchMaxDeg: number;
}

export interface CameraConfig {
  version: number;
  fovMinDeg: number;
  fovMaxDeg: number;
  defaultFovDeg: number;
  returnToBackDelaySec: number;
  returnToBackSmoothSec: number;
  springArm: SpringArmConfig;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`camera.json: ${label} must be an object`);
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
    throw new Error(`camera.json: ${label}.${key} must be a finite number`);
  }
  return value;
}

/** 解析并校验共享配置 packages/content/config/camera.json。 */
export function parseCameraConfig(rawText: string): CameraConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new Error(
      `camera.json: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const root = asRecord(parsed, 'root');
  const version = requireNumber(root, 'version', 'root');
  const fovMinDeg = requireNumber(root, 'fovMinDeg', 'root');
  const fovMaxDeg = requireNumber(root, 'fovMaxDeg', 'root');
  const defaultFovDeg = requireNumber(root, 'defaultFovDeg', 'root');
  const returnToBackDelaySec = requireNumber(root, 'returnToBackDelaySec', 'root');
  const returnToBackSmoothSec = requireNumber(root, 'returnToBackSmoothSec', 'root');
  if (!(fovMinDeg > 0 && fovMaxDeg > fovMinDeg && fovMaxDeg <= 90)) {
    throw new Error('camera.json: invalid fov range');
  }
  if (defaultFovDeg < fovMinDeg || defaultFovDeg > fovMaxDeg) {
    throw new Error('camera.json: defaultFovDeg must be inside [fovMinDeg, fovMaxDeg]');
  }
  if (returnToBackDelaySec < 0 || returnToBackSmoothSec <= 0) {
    throw new Error('camera.json: invalid return-to-back timing');
  }

  const spring = asRecord(root.springArm, 'springArm');
  const springArm: SpringArmConfig = {
    targetHeightM: requireNumber(spring, 'targetHeightM', 'springArm'),
    distanceM: requireNumber(spring, 'distanceM', 'springArm'),
    minDistanceM: requireNumber(spring, 'minDistanceM', 'springArm'),
    shoulderOffsetM: requireNumber(spring, 'shoulderOffsetM', 'springArm'),
    collisionRadiusM: requireNumber(spring, 'collisionRadiusM', 'springArm'),
    stiffness: requireNumber(spring, 'stiffness', 'springArm'),
    damping: requireNumber(spring, 'damping', 'springArm'),
    pitchMinDeg: requireNumber(spring, 'pitchMinDeg', 'springArm'),
    pitchMaxDeg: requireNumber(spring, 'pitchMaxDeg', 'springArm'),
  };
  if (
    !(springArm.minDistanceM > 0) ||
    !(springArm.distanceM >= springArm.minDistanceM) ||
    springArm.shoulderOffsetM < 0 ||
    !(springArm.collisionRadiusM > 0) ||
    !(springArm.stiffness > 0) ||
    !(springArm.damping > 0) ||
    !(springArm.pitchMinDeg < springArm.pitchMaxDeg)
  ) {
    throw new Error('camera.json: invalid springArm parameters');
  }
  return {
    version,
    fovMinDeg,
    fovMaxDeg,
    defaultFovDeg,
    returnToBackDelaySec,
    returnToBackSmoothSec,
    springArm,
  };
}

export const CAMERA_JSON_TEXT = cameraJsonText;
export const CAMERA_CONFIG: CameraConfig = parseCameraConfig(cameraJsonText);
