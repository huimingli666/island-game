import { describe, expect, it } from 'vitest';
import { FollowCameraRig, yawFromQuat } from './followCameraRig';
import { quatFromYaw, quatSlerp } from './vehiclePhysics';

const CAM = {
  offsetBackM: 8.2,
  offsetHeightM: 4.1,
  lookAheadM: 1.6,
  lookHeightM: 1.0,
  yawFollowRate: 3.2,
  positionFollowRate: 5.5,
  lookFollowRate: 7.5,
  minHeightAboveGroundM: 1.1,
};

interface SimResult {
  fps: number;
  lagAtAccelEnd: number;
  finalLag: number;
  offsetD2Rms: number;
}

/**
 * 模拟：车沿 +Z 匀加速 3s（0→10m/s）再匀速 2s，相机以固定渲染帧率（30/60/144fps）指数阻尼跟随。
 * 统计加速结束时的滞后、匀速收敛后的残余滞后、以及相机相对车体偏移的二阶差分抖动。
 */
function simulate(fps: number): SimResult {
  const rig = new FollowCameraRig(CAM);
  const renderDt = 1 / fps;
  const totalSec = 5;
  const frames: { offsetZ: number; t: number; carZ: number }[] = [];
  const carAt = (t: number): { pos: { x: number; y: number; z: number }; yaw: number } => {
    const accelTime = 3;
    const topSpeed = 10;
    const accel = topSpeed / accelTime;
    const z =
      t <= accelTime
        ? 0.5 * accel * t * t
        : 0.5 * accel * accelTime * accelTime + topSpeed * (t - accelTime);
    return { pos: { x: 0, y: 0.63, z }, yaw: 0 };
  };
  const start = carAt(0);
  rig.snap(start.pos, quatFromYaw(start.yaw));
  const maxSteps = Math.ceil(totalSec * fps);
  for (let i = 1; i <= maxSteps; i += 1) {
    const t = i * renderDt;
    if (t > totalSec) break;
    const car = carAt(t);
    const state = rig.update(car.pos, quatFromYaw(car.yaw), renderDt);
    frames.push({ offsetZ: state.position.z - car.pos.z, t, carZ: car.pos.z });
  }
  const lagAt = (t: number): number => {
    let best = frames[0]!;
    for (const f of frames) if (Math.abs(f.t - t) < Math.abs(best.t - t)) best = f;
    const car = carAt(t);
    // 车头 +Z 时理想相机在车后 offsetBackM，滞后 = |实际相对 z 偏移 - (-offsetBackM)|
    return Math.abs(best.offsetZ + CAM.offsetBackM);
  };
  let sumSq = 0;
  let n = 0;
  const startIdx = frames.findIndex((f) => f.t >= 0.5);
  for (let i = startIdx + 2; i < frames.length && frames[i]!.t <= 3.0; i += 1) {
    const a = frames[i - 2]!.offsetZ;
    const b = frames[i - 1]!.offsetZ;
    const c = frames[i]!.offsetZ;
    const d2 = c - 2 * b + a;
    sumSq += d2 * d2;
    n += 1;
  }
  return {
    fps,
    lagAtAccelEnd: lagAt(3.0),
    finalLag: lagAt(4.8),
    offsetD2Rms: Math.sqrt(sumSq / Math.max(1, n)),
  };
}

/** 车原地从 yaw=0 瞬间转到 -π/2，相机 yaw 以 3.2/s 指数收敛；比较不同帧率收敛 1.5s 后的状态。 */
function simulateTurn(fps: number): { yaw: number; residualRad: number } {
  const rig = new FollowCameraRig(CAM);
  rig.snap({ x: 0, y: 0.63, z: 0 }, quatFromYaw(0));
  const target = -Math.PI / 2;
  const renderDt = 1 / fps;
  const steps = Math.round(1.5 * fps);
  for (let i = 0; i < steps; i += 1) {
    rig.update({ x: 0, y: 0.63, z: 0 }, quatFromYaw(target), renderDt);
  }
  return { yaw: rig.getState().yaw, residualRad: Math.abs(target - rig.getState().yaw) };
}

describe('FollowCameraRig：指数阻尼相机帧率无关性', () => {
  it('yawFromQuat 从车头朝向提取 yaw，竖直时返回 null', () => {
    expect(yawFromQuat(quatFromYaw(0))).toBeCloseTo(0, 6);
    expect(yawFromQuat(quatFromYaw(Math.PI / 2))).toBeCloseTo(Math.PI / 2, 6);
    expect(yawFromQuat(quatFromYaw(-Math.PI / 3))).toBeCloseTo(-Math.PI / 3, 6);
    // 车头绕 X 轴转到竖直（pitch 90°）：水平分量≈0 → null
    const qFlip = quatSlerp(quatFromYaw(0), { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 }, 1);
    expect(yawFromQuat(qFlip)).toBeNull();
  });

  it('snap 立即对齐到车后；静止时无抖动', () => {
    const rig = new FollowCameraRig(CAM);
    const pose = { position: { x: 3, y: 0.63, z: 4 }, quaternion: quatFromYaw(Math.PI / 2) };
    rig.snap(pose.position, pose.quaternion);
    const s = rig.getState();
    // 车头朝 +X（yaw=π/2）→ 相机在车后（-X 方向 8.2m）、高 4.1m
    expect(s.position.x).toBeCloseTo(3 - 8.2, 5);
    expect(s.position.y).toBeCloseTo(0.63 + 4.1, 5);
    expect(s.position.z).toBeCloseTo(4, 5);
    expect(s.look.x).toBeCloseTo(3 + 1.6, 5);
    const before = { ...s.position };
    for (let i = 0; i < 60; i += 1) rig.update(pose.position, pose.quaternion, 1 / 60);
    expect(rig.getState().position.x).toBeCloseTo(before.x, 6);
    expect(rig.getState().position.z).toBeCloseTo(before.z, 6);
  });

  it('30/60/144fps 下加速滞后接近、匀速后收敛、偏移抖动微小', () => {
    const r30 = simulate(30);
    const r60 = simulate(60);
    const r144 = simulate(144);
    const turns = [30, 60, 144].map((fps) => ({ fps, ...simulateTurn(fps) }));
    // eslint-disable-next-line no-console
    console.log(
      '[node-measure camera]',
      JSON.stringify({
        follow: [r30, r60, r144].map((r) => ({
          fps: r.fps,
          lagAtAccelEndM: +r.lagAtAccelEnd.toFixed(3),
          finalLagM: +r.finalLag.toFixed(4),
          offsetD2RmsMm: +(r.offsetD2Rms * 1000).toFixed(3),
        })),
        turn: turns.map((t) => ({
          fps: t.fps,
          yawRad: +t.yaw.toFixed(4),
          residualRad: +t.residualRad.toFixed(4),
        })),
      }),
    );
    for (const r of [r30, r60, r144]) {
      // 10m/s 匀速稳态滞后 ≈ v / positionFollowRate = 1.82m（指数平滑固有速度滞后，等效相机略拉远）
      expect(r.finalLag).toBeGreaterThan(1.4);
      expect(r.finalLag).toBeLessThan(2.0);
      // 加速段滞后受控（< 2.2m）
      expect(r.lagAtAccelEnd).toBeLessThan(2.2);
      // 相机偏移高频抖动（二阶差分）极小
      expect(r.offsetD2Rms).toBeLessThan(0.002);
    }
    // 帧率无关性：30fps 与 144fps 的滞后差 < 0.25m（约 1.2 个车长的 13%），且高频抖动不随帧率放大
    expect(Math.abs(r30.lagAtAccelEnd - r144.lagAtAccelEnd)).toBeLessThan(0.25);
    expect(Math.abs(r30.finalLag - r144.finalLag)).toBeLessThan(0.2);
    expect(r144.offsetD2Rms).toBeLessThan(0.002);
    // 转向：指数平滑 1.5s 后残余 yaw 误差 < 0.03rad（≈1.7°），且 30/60/144fps 状态一致（差 < 0.01rad）
    for (const t of turns) {
      expect(t.residualRad).toBeLessThan(0.03);
    }
    expect(Math.abs(turns[0]!.yaw - turns[2]!.yaw)).toBeLessThan(0.01);
  });

  it('相机不穿到地面以下（minHeightAboveGroundM 夹取）', () => {
    const rig = new FollowCameraRig({ ...CAM, offsetHeightM: -2 });
    rig.snap({ x: 0, y: 0.6, z: 0 }, quatFromYaw(0));
    expect(rig.getState().position.y).toBeGreaterThanOrEqual(CAM.minHeightAboveGroundM);
    rig.update({ x: 0, y: 0.6, z: 0 }, quatFromYaw(0), 1 / 60);
    expect(rig.getState().position.y).toBeGreaterThanOrEqual(CAM.minHeightAboveGroundM);
  });
});
