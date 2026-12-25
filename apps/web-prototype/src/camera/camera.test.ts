import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import {
  CAMERA_CONFIG,
  CAMERA_JSON_TEXT,
  parseCameraConfig,
  type CameraConfig,
} from './cameraConfig';
import { OrbitFollowCamera, type FollowCameraTarget } from './OrbitFollowCamera';
import type { CameraCollisionProbe } from '../physics/CameraCollisionProbe';

function makeCamera(config?: CameraConfig): PerspectiveCamera {
  return new PerspectiveCamera(75, 16 / 9, 0.1, 1000);
}

function makeTarget(facingYaw = Math.PI, moving = false): FollowCameraTarget {
  return { position: new Vector3(0, 0, 0), facingYaw, moving };
}

const ZERO_LOOK = { lookX: 0, lookY: 0 };
const DT = 1 / 60;

describe('camera.json config', () => {
  it('parses the shared config with expected values', () => {
    expect(CAMERA_CONFIG.version).toBe(1);
    expect(CAMERA_CONFIG.fovMinDeg).toBe(60);
    expect(CAMERA_CONFIG.fovMaxDeg).toBe(70);
    expect(CAMERA_CONFIG.defaultFovDeg).toBe(65);
    expect(CAMERA_CONFIG.returnToBackDelaySec).toBe(1.5);
    expect(CAMERA_CONFIG.returnToBackSmoothSec).toBe(0.6);
    expect(CAMERA_CONFIG.springArm.distanceM).toBe(4.2);
    expect(CAMERA_CONFIG.springArm.minDistanceM).toBe(1.1);
    expect(CAMERA_CONFIG.springArm.pitchMinDeg).toBe(-35);
    expect(CAMERA_CONFIG.springArm.pitchMaxDeg).toBe(55);
  });

  it('rejects malformed configs', () => {
    const raw = JSON.parse(CAMERA_JSON_TEXT) as Record<string, unknown>;
    expect(() => parseCameraConfig('{bad json')).toThrow(/invalid JSON/);
    expect(() => parseCameraConfig('[]')).toThrow(/root must be an object/);
    expect(() => parseCameraConfig(JSON.stringify({ ...raw, fovMinDeg: '60' }))).toThrow(
      /fovMinDeg/,
    );
    expect(() =>
      parseCameraConfig(JSON.stringify({ ...raw, fovMinDeg: 70, fovMaxDeg: 60 })),
    ).toThrow(/invalid fov range/);
    expect(() =>
      parseCameraConfig(JSON.stringify({ ...raw, defaultFovDeg: 80 })),
    ).toThrow(/defaultFovDeg/);
    expect(() =>
      parseCameraConfig(JSON.stringify({ ...raw, returnToBackSmoothSec: 0 })),
    ).toThrow(/return-to-back/);
    expect(() =>
      parseCameraConfig(
        JSON.stringify({
          ...raw,
          springArm: { ...(raw.springArm as Record<string, unknown>), minDistanceM: 0 },
        }),
      ),
    ).toThrow(/springArm/);
  });
});

describe('OrbitFollowCamera', () => {
  it('follows target behind the shoulder, clamps FOV and pitch, and applies look deltas', () => {
    const camera = makeCamera();
    const follow = new OrbitFollowCamera({ camera });
    const target = makeTarget();
    follow.update(DT, target, ZERO_LOOK);
    const state = follow.state;
    expect(state.fovDeg).toBe(65);
    expect(camera.fov).toBe(65);
    expect(state.distance).toBeCloseTo(4.2, 6);
    expect(state.pitch).toBeCloseTo((18 * Math.PI) / 180, 6);
    expect(camera.position.z).toBeCloseTo(Math.cos((18 * Math.PI) / 180) * 4.2, 2);
    expect(camera.position.x).toBeCloseTo(0.55, 2);
    expect(camera.position.y).toBeCloseTo(1.35 + Math.sin((18 * Math.PI) / 180) * 4.2, 2);
    expect(camera.getWorldDirection(new Vector3()).z).toBeLessThan(0);

    follow.update(DT, target, { lookX: 0.25, lookY: 0.1 });
    expect(state.yaw).toBeCloseTo(-0.25, 6);
    expect(state.pitch).toBeGreaterThan((18 * Math.PI) / 180);
    follow.update(DT, target, { lookX: 0, lookY: 100 });
    expect(state.pitch).toBeCloseTo((55 * Math.PI) / 180, 6);
    follow.update(DT, target, { lookX: 0, lookY: -100 });
    expect(state.pitch).toBeCloseTo((-35 * Math.PI) / 180, 6);
  });

  it('auto-returns behind the character only after 1.5s of continuous movement without manual look', () => {
    const camera = makeCamera();
    const follow = new OrbitFollowCamera({ camera, initialYaw: 0 });
    const target = makeTarget(0.6, true);

    // 前 1.4s（84 帧）不自动回正
    for (let index = 0; index < 84; index += 1) {
      follow.update(DT, target, ZERO_LOOK);
    }
    expect(follow.state.yaw).toBeCloseTo(0, 6);
    expect(follow.state.autoReturning).toBe(false);

    // 超过 1.5s 后开始向 facingYaw + π 回正
    let autoReturnedFrames = 0;
    for (let index = 0; index < 240; index += 1) {
      follow.update(DT, target, ZERO_LOOK);
      if (follow.state.autoReturning) autoReturnedFrames += 1;
    }
    const expectedYaw = Math.atan2(Math.sin(0.6 + Math.PI), Math.cos(0.6 + Math.PI));
    expect(follow.state.yaw).toBeCloseTo(expectedYaw, 2);
    expect(autoReturnedFrames).toBeGreaterThan(0);

    // 手动转视角会打断回正，并重新等待 1.5s
    follow.update(DT, target, { lookX: -0.5, lookY: 0 });
    expect(follow.state.autoReturning).toBe(false);
    const yawAfterManual = follow.state.yaw;
    for (let index = 0; index < 84; index += 1) {
      follow.update(DT, target, ZERO_LOOK);
    }
    expect(follow.state.yaw).toBeCloseTo(yawAfterManual, 6);
    for (let index = 0; index < 120; index += 1) {
      follow.update(DT, target, ZERO_LOOK);
    }
    expect(follow.state.yaw).toBeCloseTo(expectedYaw, 2);

    // 停止移动后不会自动回正
    follow.update(DT, makeTarget(0.6, false), { lookX: -0.3, lookY: 0 });
    const stoppedYaw = follow.state.yaw;
    for (let index = 0; index < 200; index += 1) {
      follow.update(DT, makeTarget(0.6, false), ZERO_LOOK);
    }
    expect(follow.state.yaw).toBeCloseTo(stoppedYaw, 6);
  });

  it('pulls the spring arm in on ray hits and springs back when clear', () => {
    const camera = makeCamera();
    const probeCalls: number[] = [];
    let hitDistance: number | null = 1.6;
    const probe: CameraCollisionProbe = {
      castRay(_origin, _direction, maxDistance) {
        probeCalls.push(maxDistance);
        return hitDistance === null ? null : Math.min(hitDistance, maxDistance);
      },
    };
    const follow = new OrbitFollowCamera({ camera, probe });
    const target = makeTarget();
    follow.update(DT, target, ZERO_LOOK);
    expect(probeCalls.length).toBe(1);
    // 命中 1.6m - 碰撞半径 0.22m = 1.38m
    expect(follow.state.allowedDistance).toBeCloseTo(1.38, 6);
    expect(follow.state.distance).toBeCloseTo(1.38, 3);
    const pivot = new Vector3(0.55, 1.35, 0);
    expect(camera.position.distanceTo(pivot)).toBeCloseTo(1.38, 2);

    // 很近的墙 → 不小于 minDistance 1.1
    hitDistance = 0.4;
    follow.update(DT, target, ZERO_LOOK);
    expect(follow.state.allowedDistance).toBeCloseTo(1.1, 6);
    expect(follow.state.distance).toBeGreaterThanOrEqual(1.1 - 1e-6);

    // 障碍消失 → 弹簧柔和伸回 4.2m
    hitDistance = null;
    for (let index = 0; index < 180; index += 1) {
      follow.update(DT, target, ZERO_LOOK);
    }
    expect(follow.state.allowedDistance).toBeCloseTo(4.2, 6);
    expect(follow.state.distance).toBeGreaterThan(4.0);
    expect(camera.position.distanceTo(pivot)).toBeGreaterThan(4.0);
    expect(probeCalls.some((maxDistance) => maxDistance > 4.2)).toBe(true);
  });

  it('snaps behind the target without smearing and handles invalid dt', () => {
    const camera = makeCamera();
    const follow = new OrbitFollowCamera({ camera });
    follow.update(0, makeTarget(), ZERO_LOOK);
    expect(follow.state.distance).toBe(4.2);
    follow.snapTo({ position: new Vector3(5, 2, 5), facingYaw: 0.8 });
    const expectedYaw = Math.atan2(Math.sin(0.8 + Math.PI), Math.cos(0.8 + Math.PI));
    expect(follow.state.yaw).toBeCloseTo(expectedYaw, 6);
    expect(follow.state.distance).toBeCloseTo(4.2, 6);
    expect(camera.position.distanceTo(new Vector3(5, 2, 5))).toBeGreaterThan(3);
    follow.update(Number.NaN, makeTarget(), ZERO_LOOK);
    follow.dispose();
    expect(follow.state.fovDeg).toBeGreaterThanOrEqual(60);
    expect(follow.state.fovDeg).toBeLessThanOrEqual(70);
  });
});
