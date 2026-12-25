/**
 * T16 量化实测脚本（在浏览器内同步运行，也可在 Node 中调用）：
 * - 平地巡航 30/60/120Hz：步耗时、垂直/横向抖动、触地率、悬挂行程；
 * - 整条测试赛道 30/60/120Hz：过坡/凸起/跳台/落地、触地率、最大倾角、滞空时间；
 * - 自动扶正 / 泡泡救援（侧翻 + 卡死）的触发延迟、持续时长、落点误差。
 * 所有数值均来自真实 Rapier 步进 + 计时，不做任何伪造或插值。
 */

import {
  VehiclePhysics,
  initRapierVehicle,
  type VehicleTelemetry,
} from './vehiclePhysics';
import type { RecoveryEvent, Vec3 } from './vehicleRecovery';
import { FollowCameraRig, yawFromQuat } from './followCameraRig';
import { VEHICLE_TUNING } from './vehicleConfig';

export interface BenchmarkEnvironment {
  userAgent: string;
  platform: string;
  hardwareConcurrency: number | null;
  deviceMemoryGb: number | null;
  devicePixelRatio: number;
  screen: string;
  webglRenderer: string;
  webglVendor: string;
  webglVersion: string;
  timestamp: string;
}

export interface FlatRateResult {
  hz: number;
  steps: number;
  simSec: number;
  endZ: number;
  speedAvgMps: number;
  speedMaxMps: number;
  endTiltDeg: number;
  yP2Pmm: number;
  yD2RmsMm: number;
  lateralDriftMm: number;
  all4ContactRate: number;
  wheelContactRates: number[];
  suspensionMinM: number[];
  suspensionMaxM: number[];
  suspensionMeanM: number[];
  stepMsAvg: number;
  stepMsP95: number;
  stepMsMax: number;
  worldStepMsAvg: number;
  worldStepMsP95: number;
  worldStepMsMax: number;
  controlMsAvg: number;
}

export interface TrackRateResult {
  hz: number;
  steps: number;
  endZ: number;
  maxSpeedMps: number;
  maxTiltDeg: number;
  airSec: number;
  all4ContactRate: number;
  wheelContactRates: number[];
  suspensionMinM: number[];
  suspensionMaxM: number[];
  suspensionMeanM: number[];
  stepMsAvg: number;
  stepMsP95: number;
  stepMsMax: number;
  worldStepMsAvg: number;
  worldStepMsP95: number;
  worldStepMsMax: number;
  endTiltDeg: number;
  endContactCount: number;
  rescueEvents: number;
  autoRightEvents: number;
}

export interface RecoveryBenchmarkResult {
  autoRight: {
    triggerDelaySec: number;
    durationSec: number;
    cooldownSec: number;
    endTiltDeg: number;
    endContactCount: number;
    endY: number;
    eventCount: number;
  };
  rescueRollover: {
    triggerDelaySec: number;
    durationSec: number;
    safePointIndex: number;
    targetErrorM: number;
    endTiltDeg: number;
    endContactCount: number;
    bubbleFrames: number;
    rescueSteps: number;
  };
  rescueStuck: {
    triggerDelayFromThrottleSec: number;
    durationSec: number;
    safePointIndex: number;
    targetErrorM: number;
    reason: string;
    endTiltDeg: number;
  };
}

export interface CameraFollowResult {
  renderFps: number;
  frames: number;
  /** 相机相对车体偏移的高频抖动（二阶差分 RMS / Max，mm）。 */
  offsetD2RmsMm: number;
  offsetD2MaxMm: number;
  /** 相机世界坐标的二阶差分 RMS（mm）。 */
  camPosD2RmsMm: number;
  /** 加速段相机相对理想刚性跟随位置的最大水平滞后（m）。 */
  maxHorizontalLagM: number;
  /** 末帧水平滞后（m，匀速后应收敛）。 */
  finalHorizontalLagM: number;
  finalSpeedMps: number;
}

export interface BenchmarkReport {
  environment: BenchmarkEnvironment;
  warmupMs: number;
  flat: FlatRateResult[];
  track: TrackRateResult[];
  recovery: RecoveryBenchmarkResult;
  camera: CameraFollowResult[];
}

const RATES = [30, 60, 120] as const;

function round(value: number, digits = 4): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function findByType(events: readonly RecoveryEvent[], type: RecoveryEvent['type']): RecoveryEvent | undefined {
  return events.find((event) => event.type === type);
}

async function measureFlatRate(hz: number): Promise<FlatRateResult> {
  const physics = await VehiclePhysics.create({ stepHz: hz });
  try {
    // 预热：落地静置 1s + 车道静置 0.3s（避免 JIT 首次调用污染步耗时）
    for (let i = 0; i < hz; i += 1) physics.step();
    physics.reset();
    physics.placeAt(-25, 0, -38, 0);
    for (let i = 0; i < Math.round(hz * 0.3); i += 1) physics.step();
    // 指标清零后从车道起点出发，全油门直行 6s
    physics.metrics.reset();
    physics.placeAt(-25, 0, -38, 0);
    physics.setInput({ throttle: 1, steer: 0, handbrake: false });

    const steps = hz * 6;
    const ys: number[] = [];
    const xs: number[] = [];
    const zs: number[] = [];
    const speeds: number[] = [];
    let maxSpeed = 0;
    let last: VehicleTelemetry | null = null;
    for (let i = 0; i < steps; i += 1) {
      last = physics.step();
      ys.push(last.position.y);
      xs.push(last.position.x);
      zs.push(last.position.z);
      speeds.push(last.speedMps);
      if (last.speedMps > maxSpeed) maxSpeed = last.speedMps;
    }
    const end = last!;
    const summary = physics.getMetricsSummary();
    // 抖动统计窗口：起步 0.5s 之后
    const startIdx = Math.round(hz * 0.5);
    const ySeg = ys.slice(startIdx);
    const yMean = ySeg.reduce((a, b) => a + b, 0) / ySeg.length;
    const yP2P = Math.max(...ySeg) - Math.min(...ySeg);
    let d2Sum = 0;
    let d2N = 0;
    for (let i = startIdx + 2; i < ys.length; i += 1) {
      const d2 = ys[i]! - 2 * ys[i - 1]! + ys[i - 2]!;
      d2Sum += d2 * d2;
      d2N += 1;
    }
    const xSeg = xs.slice(startIdx);
    const xMean = xSeg.reduce((a, b) => a + b, 0) / xSeg.length;
    const lateralDrift = Math.max(...xSeg.map((x) => Math.abs(x - xMean)));
    const speedAvg = speeds.slice(startIdx).reduce((a, b) => a + b, 0) / Math.max(1, speeds.length - startIdx);
    return {
      hz,
      steps,
      simSec: 6,
      endZ: round(end.position.z, 2),
      speedAvgMps: round(speedAvg, 2),
      speedMaxMps: round(maxSpeed, 2),
      endTiltDeg: round(end.tiltDeg, 2),
      yP2Pmm: round(yP2P * 1000, 2),
      yD2RmsMm: round(Math.sqrt(d2Sum / Math.max(1, d2N)) * 1000, 3),
      lateralDriftMm: round(lateralDrift * 1000, 3),
      all4ContactRate: summary.allWheelsContactRate,
      wheelContactRates: summary.wheelContactRate,
      suspensionMinM: summary.suspensionMinM,
      suspensionMaxM: summary.suspensionMaxM,
      suspensionMeanM: summary.suspensionMeanM,
      stepMsAvg: summary.stepMsAvg,
      stepMsP95: summary.stepMsP95,
      stepMsMax: summary.stepMsMax,
      worldStepMsAvg: summary.worldStepMsAvg,
      worldStepMsP95: summary.worldStepMsP95,
      worldStepMsMax: summary.worldStepMsMax,
      controlMsAvg: summary.controlMsAvg,
    };
  } finally {
    physics.dispose();
  }
}

async function measureTrackRate(hz: number): Promise<TrackRateResult> {
  const physics = await VehiclePhysics.create({ stepHz: hz });
  try {
    // 预热 + 落地静置
    for (let i = 0; i < hz; i += 1) physics.step();
    physics.reset();
    for (let i = 0; i < Math.round(hz * 0.3); i += 1) physics.step();
    physics.metrics.reset();
    physics.setInput({ throttle: 1, steer: 0, handbrake: false });
    const steps = hz * 11;
    let maxSpeed = 0;
    let maxTilt = 0;
    let airSteps = 0;
    let end: VehicleTelemetry | null = null;
    for (let i = 0; i < steps; i += 1) {
      end = physics.step();
      if (end.speedMps > maxSpeed) maxSpeed = end.speedMps;
      if (end.tiltDeg > maxTilt) maxTilt = end.tiltDeg;
      if (end.contactCount === 0) airSteps += 1;
    }
    const e = end!;
    const summary = physics.getMetricsSummary();
    const events = physics.getEvents();
    return {
      hz,
      steps,
      endZ: round(e.position.z, 2),
      maxSpeedMps: round(maxSpeed, 2),
      maxTiltDeg: round(maxTilt, 2),
      airSec: round(airSteps / hz, 2),
      all4ContactRate: summary.allWheelsContactRate,
      wheelContactRates: summary.wheelContactRate,
      suspensionMinM: summary.suspensionMinM,
      suspensionMaxM: summary.suspensionMaxM,
      suspensionMeanM: summary.suspensionMeanM,
      stepMsAvg: summary.stepMsAvg,
      stepMsP95: summary.stepMsP95,
      stepMsMax: summary.stepMsMax,
      worldStepMsAvg: summary.worldStepMsAvg,
      worldStepMsP95: summary.worldStepMsP95,
      worldStepMsMax: summary.worldStepMsMax,
      endTiltDeg: round(e.tiltDeg, 2),
      endContactCount: e.contactCount,
      rescueEvents: events.filter((ev) => ev.type === 'rescueStarted').length,
      autoRightEvents: events.filter((ev) => ev.type === 'autoRightStarted').length,
    };
  } finally {
    physics.dispose();
  }
}

async function measureRecovery(): Promise<RecoveryBenchmarkResult> {
  const physics = await VehiclePhysics.create({ stepHz: 60 });
  try {
    const hz = 60;
    // --- A. 自动扶正 ---
    for (let i = 0; i < hz; i += 1) physics.step();
    physics.reset();
    for (let i = 0; i < Math.round(hz * 0.4); i += 1) physics.step();
    physics.placeAt(0, 0, 2, 0);
    for (let i = 0; i < Math.round(hz * 0.3); i += 1) physics.step();
    physics.forceFlip();
    const autoFlipAt = physics.getSimTimeSec();
    for (let i = 0; i < hz * 4; i += 1) physics.step();
    const autoEvents = [...physics.getEvents()];
    const autoStarted = findByType(autoEvents, 'autoRightStarted');
    const autoFinished = findByType(autoEvents, 'autoRightFinished');
    const autoCooled = findByType(autoEvents, 'cooldownFinished');
    const autoEnd = physics.readTelemetry();
    const autoRight = {
      triggerDelaySec: round((autoStarted?.atSec ?? 0) - autoFlipAt, 3),
      durationSec: round((autoFinished?.atSec ?? 0) - (autoStarted?.atSec ?? 0), 3),
      cooldownSec: round((autoCooled?.atSec ?? 0) - (autoFinished?.atSec ?? 0), 3),
      endTiltDeg: round(autoEnd.tiltDeg, 2),
      endContactCount: autoEnd.contactCount,
      endY: round(autoEnd.position.y, 3),
      eventCount: autoEvents.length,
    };

    // --- B. 泡泡救援（关闭自动扶正 → 侧翻 4s 触发）---
    physics.setAutoRightEnabled(false);
    physics.reset();
    for (let i = 0; i < Math.round(hz * 0.4); i += 1) physics.step();
    physics.placeAt(16, 0, 10, 0);
    for (let i = 0; i < Math.round(hz * 0.3); i += 1) physics.step();
    physics.forceFlip();
    const rescueFlipAt = physics.getSimTimeSec();
    let bubbleFrames = 0;
    let rescueSteps = 0;
    let finishPos: { x: number; z: number } | null = null;
    for (let i = 0; i < hz * 5.6; i += 1) {
      const t = physics.step();
      if (t.bubbleVisible) bubbleFrames += 1;
      if (t.phase === 'bubbleRescuing') rescueSteps += 1;
      if (t.recovery.events.some((ev) => ev.type === 'rescueFinished')) {
        finishPos = { x: t.position.x, z: t.position.z };
      }
    }
    const rescueEvents = [...physics.getEvents()];
    const rescueStarted = findByType(rescueEvents, 'rescueStarted');
    const rescueFinished = findByType(rescueEvents, 'rescueFinished');
    const rescueEnd = physics.readTelemetry();
    const sp3 = physics.getSafePoints()[3];
    const targetError =
      sp3 && finishPos
        ? Math.hypot(finishPos.x - sp3.position.x, finishPos.z - sp3.position.z)
        : Number.NaN;
    const rescueRollover = {
      triggerDelaySec: round((rescueStarted?.atSec ?? 0) - rescueFlipAt, 3),
      durationSec: round((rescueFinished?.atSec ?? 0) - (rescueStarted?.atSec ?? 0), 3),
      safePointIndex:
        rescueStarted && rescueStarted.type === 'rescueStarted' ? rescueStarted.safePointIndex : -1,
      targetErrorM: round(Number.isFinite(targetError) ? targetError : -1, 4),
      endTiltDeg: round(rescueEnd.tiltDeg, 2),
      endContactCount: rescueEnd.contactCount,
      bubbleFrames,
      rescueSteps,
    };

    // --- C. 卡死救援（顶住测试墙持续给油）---
    physics.setAutoRightEnabled(true);
    physics.reset();
    for (let i = 0; i < Math.round(hz * 0.3); i += 1) physics.step();
    physics.placeAt(16, 0, 9.5, 0);
    for (let i = 0; i < Math.round(hz * 0.3); i += 1) physics.step();
    physics.setInput({ throttle: 1, steer: 0, handbrake: false });
    const throttleAt = physics.getSimTimeSec();
    let stuckFinishPos: { x: number; z: number } | null = null;
    for (let i = 0; i < hz * 7.5; i += 1) {
      const t = physics.step();
      if (t.recovery.events.some((ev) => ev.type === 'rescueFinished')) {
        stuckFinishPos = { x: t.position.x, z: t.position.z };
      }
    }
    const stuckEvents = [...physics.getEvents()];
    const stuckStarted = findByType(stuckEvents, 'rescueStarted');
    const stuckFinished = findByType(stuckEvents, 'rescueFinished');
    const stuckEnd = physics.readTelemetry();
    const stuckTargetError =
      sp3 && stuckFinishPos
        ? Math.hypot(stuckFinishPos.x - sp3.position.x, stuckFinishPos.z - sp3.position.z)
        : Number.NaN;
    const rescueStuck = {
      triggerDelayFromThrottleSec: round((stuckStarted?.atSec ?? 0) - throttleAt, 3),
      durationSec: round((stuckFinished?.atSec ?? 0) - (stuckStarted?.atSec ?? 0), 3),
      safePointIndex:
        stuckStarted && stuckStarted.type === 'rescueStarted' ? stuckStarted.safePointIndex : -1,
      targetErrorM: round(Number.isFinite(stuckTargetError) ? stuckTargetError : -1, 4),
      reason: stuckStarted && stuckStarted.type === 'rescueStarted' ? stuckStarted.reason : 'none',
      endTiltDeg: round(stuckEnd.tiltDeg, 2),
    };

    return { autoRight, rescueRollover, rescueStuck };
  } finally {
    physics.dispose();
  }
}

/** 固定渲染步长下仿真相机阻尼跟随：60Hz 物理 + 30/60/144fps 渲染，测量滞后与抖动。 */
async function measureCameraFollow(fpsList: readonly number[]): Promise<CameraFollowResult[]> {
  const results: CameraFollowResult[] = [];
  for (const fps of fpsList) {
    const physics = await VehiclePhysics.create({ stepHz: 60 });
    try {
      for (let i = 0; i < 60; i += 1) physics.step();
      physics.reset();
      physics.placeAt(-25, 0, -38, 0);
      for (let i = 0; i < 20; i += 1) physics.step();
      physics.setInput({ throttle: 1, steer: 0, handbrake: false });
      const stepSec = 1 / 60;
      const renderDt = 1 / fps;
      const rig = new FollowCameraRig();
      const pose0 = physics.getPose();
      rig.snap(pose0.position, pose0.quaternion);

      const frames: { car: Vec3; cam: Vec3; yaw: number; t: number }[] = [];
      const totalSimSec = 6;
      let simT = 0;
      let renderT = 0;
      let current = pose0;
      while (simT < totalSimSec - 1e-9) {
        const tele = physics.step();
        simT += stepSec;
        current = { position: tele.position, quaternion: tele.quaternion };
        while (renderT + renderDt <= simT + 1e-9) {
          renderT += renderDt;
          const alpha = Math.min(1, Math.max(0, 1 - (simT - renderT) / stepSec));
          const pose = physics.getInterpolatedPose(alpha);
          rig.update(pose.position, pose.quaternion, renderDt);
          const cam = rig.getState().position;
          const yaw = yawFromQuat(pose.quaternion) ?? 0;
          frames.push({
            car: { ...pose.position },
            cam: { x: cam.x, y: cam.y, z: cam.z },
            yaw,
            t: renderT,
          });
        }
      }
      void current;
      const offsets = frames.map((f) => ({
        x: f.cam.x - f.car.x,
        y: f.cam.y - f.car.y,
        z: f.cam.z - f.car.z,
      }));
      const start = Math.min(frames.length - 1, Math.round(0.5 * fps));
      let sumSq = 0;
      let n = 0;
      let maxD2 = 0;
      let camSumSq = 0;
      let camN = 0;
      let maxLag = 0;
      for (let i = start + 2; i < frames.length; i += 1) {
        const a = offsets[i - 2]!;
        const b = offsets[i - 1]!;
        const c = offsets[i]!;
        const dx = c.x - 2 * b.x + a.x;
        const dy = c.y - 2 * b.y + a.y;
        const dz = c.z - 2 * b.z + a.z;
        const d2 = Math.hypot(dx, dy, dz);
        sumSq += d2 * d2;
        n += 1;
        if (d2 > maxD2) maxD2 = d2;
        const pa = frames[i - 2]!.cam;
        const pb = frames[i - 1]!.cam;
        const pc = frames[i]!.cam;
        const cdx = pc.x - 2 * pb.x + pa.x;
        const cdy = pc.y - 2 * pb.y + pa.y;
        const cdz = pc.z - 2 * pb.z + pa.z;
        const cd2 = Math.hypot(cdx, cdy, cdz);
        camSumSq += cd2 * cd2;
        camN += 1;
        // 理想刚性跟随机位：车后 8.2m、高 4.1m
        const cfg = VEHICLE_TUNING.camera;
        const idealX = frames[i]!.car.x - Math.sin(frames[i]!.yaw) * cfg.offsetBackM;
        const idealZ = frames[i]!.car.z - Math.cos(frames[i]!.yaw) * cfg.offsetBackM;
        const lag = Math.hypot(pc.x - idealX, pc.z - idealZ);
        if (lag > maxLag) maxLag = lag;
      }
      const last = frames[frames.length - 1]!;
      const cfg = VEHICLE_TUNING.camera;
      const endIdealX = last.car.x - Math.sin(last.yaw) * cfg.offsetBackM;
      const endIdealZ = last.car.z - Math.cos(last.yaw) * cfg.offsetBackM;
      results.push({
        renderFps: fps,
        frames: frames.length,
        offsetD2RmsMm: round(Math.sqrt(sumSq / Math.max(1, n)) * 1000, 3),
        offsetD2MaxMm: round(maxD2 * 1000, 3),
        camPosD2RmsMm: round(Math.sqrt(camSumSq / Math.max(1, camN)) * 1000, 3),
        maxHorizontalLagM: round(maxLag, 3),
        finalHorizontalLagM: round(Math.hypot(last.cam.x - endIdealX, last.cam.z - endIdealZ), 4),
        finalSpeedMps: round(physics.readTelemetry().speedMps, 2),
      });
    } finally {
      physics.dispose();
    }
  }
  return results;
}

/** 运行全部量化场景（同步阻塞，浏览器中约 1~2 秒）。 */
export async function runVehicleBenchmark(
  environment: BenchmarkEnvironment,
): Promise<BenchmarkReport> {
  await initRapierVehicle();
  const t0 = performance.now();
  // 预热：先跑一次短驾驶触发 JIT
  const warm = await VehiclePhysics.create({ stepHz: 60 });
  try {
    for (let i = 0; i < 60; i += 1) warm.step();
    warm.setInput({ throttle: 1, steer: 0, handbrake: false });
    for (let i = 0; i < 60; i += 1) warm.step();
  } finally {
    warm.dispose();
  }
  const warmupMs = round(performance.now() - t0, 2);

  const flat: FlatRateResult[] = [];
  const track: TrackRateResult[] = [];
  for (const hz of RATES) {
    flat.push(await measureFlatRate(hz));
    track.push(await measureTrackRate(hz));
  }
  const recovery = await measureRecovery();
  const camera = await measureCameraFollow([30, 60, 144]);
  return {
    environment: { ...environment, timestamp: new Date().toISOString() },
    warmupMs,
    flat,
    track,
    recovery,
    camera,
  };
}
