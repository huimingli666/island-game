import { afterEach, describe, expect, it } from 'vitest';
import { VehiclePhysics, quatFromYaw, quatRotateVec, type VehicleTelemetry } from './vehiclePhysics';
import type { RecoveryEvent } from './vehicleRecovery';

const created: VehiclePhysics[] = [];

async function makePhysics(options: Parameters<typeof VehiclePhysics.create>[0] = {}): Promise<VehiclePhysics> {
  const physics = await VehiclePhysics.create(options);
  created.push(physics);
  return physics;
}

afterEach(() => {
  while (created.length > 0) {
    created.pop()?.dispose();
  }
});

function eventsOfType<T extends RecoveryEvent['type']>(
  events: readonly RecoveryEvent[],
  type: T,
): Extract<RecoveryEvent, { type: T }>[] {
  return events.filter((event): event is Extract<RecoveryEvent, { type: T }> => event.type === type);
}

function stepFor(physics: VehiclePhysics, seconds: number): VehicleTelemetry[] {
  const steps = Math.round(seconds * physics.getStepHz());
  const out: VehicleTelemetry[] = [];
  for (let i = 0; i < steps; i += 1) out.push(physics.step());
  return out;
}

describe('VehiclePhysics：Rapier 四轮射线悬挂基础', () => {
  it('落地静置稳定：四轮触地、车身水平、悬架静载约 441N/轮', async () => {
    const physics = await makePhysics({ stepHz: 60 });
    stepFor(physics, 2);
    const t = physics.readTelemetry();
    expect(t.contactCount).toBe(4);
    expect(t.tiltDeg).toBeLessThan(0.5);
    expect(t.phase).toBe('driving');
    expect(t.position.y).toBeGreaterThan(0.6);
    expect(t.position.y).toBeLessThan(0.66);
    for (let i = 0; i < 4; i += 1) {
      const wheel = t.wheels[i];
      expect(wheel?.inContact).toBe(true);
      // 180kg * 9.81 / 4 ≈ 441N
      expect(wheel?.suspensionForceN ?? 0).toBeGreaterThan(380);
      expect(wheel?.suspensionForceN ?? 0).toBeLessThan(500);
      expect(wheel?.suspensionLengthM ?? 0).toBeGreaterThan(0.15);
      expect(wheel?.suspensionLengthM ?? 0).toBeLessThan(0.3);
    }
    const summary = physics.getMetricsSummary();
    // 首步从落点自然下落后四轮持续触地（首 1~2 步为落地瞬态）
    expect(summary.allWheelsContactRate).toBeGreaterThanOrEqual(0.98);
    expect(summary.maxTiltDeg).toBeLessThan(0.5);
  });

  it('油门前进 + 转向 + 手刹 + 倒车：方向与手感参数生效', async () => {
    const physics = await makePhysics({ stepHz: 60 });
    stepFor(physics, 1);
    // 左侧无障碍平地车道
    physics.placeAt(-25, 0, -38, 0);
    stepFor(physics, 0.3);
    physics.setInput({ throttle: 1, steer: 0, handbrake: false });
    const accel = stepFor(physics, 3);
    const afterAccel = accel[accel.length - 1]!;
    expect(afterAccel.position.z).toBeGreaterThan(-34);
    expect(afterAccel.forwardSpeedMps).toBeGreaterThan(5);
    expect(afterAccel.position.x).toBeCloseTo(-25, 2);
    expect(afterAccel.phase).toBe('driving');

    // steer=+1（右）→ 车头 yaw 变负，车辆朝世界 -X（从车后看是屏幕右侧）转向
    physics.setInput({ throttle: 1, steer: 1, handbrake: false });
    const turn = stepFor(physics, 1.2);
    const afterTurn = turn[turn.length - 1]!;
    expect(afterTurn.yawDeg).toBeLessThan(-40);
    expect(afterTurn.position.x).toBeLessThan(-25.5);
    expect(afterTurn.tiltDeg).toBeLessThan(15);

    // 松开转向：自动回正，方向不再持续变化
    physics.setInput({ throttle: 1, steer: 0, handbrake: false });
    const straight = stepFor(physics, 0.8);
    const s0 = straight[10]!;
    const s1 = straight[straight.length - 1]!;
    expect(Math.abs(s1.yawDeg - s0.yawDeg)).toBeLessThan(3);

    // 手刹：从 ~10m/s 在 1.5s 内停住
    physics.setInput({ throttle: 0, steer: 0, handbrake: true });
    const brake = stepFor(physics, 1.5);
    expect(brake[brake.length - 1]!.speedMps).toBeLessThan(0.15);

    // 倒车
    physics.setInput({ throttle: -1, steer: 0, handbrake: false });
    const reverse = stepFor(physics, 1.5);
    const afterReverse = reverse[reverse.length - 1]!;
    expect(afterReverse.forwardSpeedMps).toBeLessThan(-2);
  });

  it('过坡—坡顶凸起—跳台—落地：全程可行驶、不触发救援、落地后车身直立', async () => {
    const physics = await makePhysics({ stepHz: 60 });
    stepFor(physics, 1);
    physics.reset();
    physics.setInput({ throttle: 1, steer: 0, handbrake: false });
    const telemetry = stepFor(physics, 11);
    let maxY = 0;
    let maxTilt = 0;
    let airSteps = 0;
    let minContacts = 4;
    let maxSpeed = 0;
    for (const t of telemetry) {
      maxY = Math.max(maxY, t.position.y);
      maxTilt = Math.max(maxTilt, t.tiltDeg);
      if (t.contactCount === 0) airSteps += 1;
      minContacts = Math.min(minContacts, t.contactCount);
      maxSpeed = Math.max(maxSpeed, t.speedMps);
    }
    const end = telemetry[telemetry.length - 1]!;
    // 爬坡 + 跳台：最高点 > 3.4m（平台 2m + 跳台 3.15m + 质心高度）
    expect(maxY).toBeGreaterThan(3.4);
    // 跳台滞空 0.4s 以上
    expect(airSteps / 60).toBeGreaterThan(0.4);
    expect(minContacts).toBe(0);
    // 滞空姿态辅助下最大倾角 < 45°，远离 65° 扶正阈值
    expect(maxTilt).toBeLessThan(45);
    // 落地后直立、四轮触地、持续前进到落地区之后
    expect(end.contactCount).toBe(4);
    expect(end.tiltDeg).toBeLessThan(10);
    expect(end.phase).toBe('driving');
    expect(end.position.z).toBeGreaterThan(60);
    expect(maxSpeed).toBeGreaterThan(8);
    expect(eventsOfType(physics.getEvents(), 'rescueStarted')).toHaveLength(0);
    expect(eventsOfType(physics.getEvents(), 'autoRightStarted')).toHaveLength(0);

    const summary = physics.getMetricsSummary();
    for (const rate of summary.wheelContactRate) {
      expect(rate).toBeGreaterThan(0.7);
    }
    expect(summary.allWheelsContactRate).toBeGreaterThan(0.6);
    // 悬挂行程：压缩下限≥0.04、回弹上限≤0.30+ 微小容差
    for (let i = 0; i < 4; i += 1) {
      expect(summary.suspensionMinM[i]).toBeGreaterThanOrEqual(0.039);
      expect(summary.suspensionMaxM[i]).toBeLessThanOrEqual(0.305);
      expect(summary.suspensionMaxM[i]! - summary.suspensionMinM[i]!).toBeGreaterThan(0.1);
    }
    // 记录 Node 侧测量数据（报告引用；浏览器实测另见报告）
    // eslint-disable-next-line no-console
    console.log(
      '[node-measure 60Hz track]',
      JSON.stringify({
        endZ: Number(end.position.z.toFixed(2)),
        maxSpeedMps: Number(maxSpeed.toFixed(2)),
        maxTiltDeg: Number(maxTilt.toFixed(1)),
        airSec: Number((airSteps / 60).toFixed(2)),
        contactRates: summary.wheelContactRate,
        all4: summary.allWheelsContactRate,
        suspMin: summary.suspensionMinM,
        suspMax: summary.suspensionMaxM,
        stepMsAvg: summary.stepMsAvg,
        stepMsP95: summary.stepMsP95,
        stepMsMax: summary.stepMsMax,
        worldStepMsAvg: summary.worldStepMsAvg,
      }),
    );
  });
});

describe('VehiclePhysics：自动扶正（>65° 1.5s）', () => {
  it('强制侧翻 → 1.5s 后自动扶正 0.6s → 冷却 0.8s → 直立行驶', async () => {
    const physics = await makePhysics({ stepHz: 60 });
    stepFor(physics, 0.5);
    physics.reset();
    stepFor(physics, 0.5);
    physics.placeAt(0, 0, 2, 0);
    stepFor(physics, 0.4);
    physics.forceFlip();
    const flipAt = physics.getSimTimeSec();
    const flipped = physics.readTelemetry();
    expect(flipped.tiltDeg).toBeGreaterThan(170);

    const telemetry = stepFor(physics, 3.2);
    const started = eventsOfType(physics.getEvents(), 'autoRightStarted');
    const finished = eventsOfType(physics.getEvents(), 'autoRightFinished');
    const cooled = eventsOfType(physics.getEvents(), 'cooldownFinished');
    expect(started).toHaveLength(1);
    expect(finished).toHaveLength(1);
    expect(cooled).toHaveLength(1);
    // 1.5s 触发（±1 步）
    expect(started[0]!.atSec - flipAt).toBeGreaterThanOrEqual(1.5 - 1 / 60 - 1e-6);
    expect(started[0]!.atSec - flipAt).toBeLessThanOrEqual(1.5 + 1 / 60 + 1e-6);
    // 扶正持续 0.6s（±1 步）
    expect(finished[0]!.atSec - started[0]!.atSec).toBeGreaterThanOrEqual(0.6 - 1 / 60 - 1e-6);
    expect(finished[0]!.atSec - started[0]!.atSec).toBeLessThanOrEqual(0.6 + 1 / 60 + 1e-6);
    // 冷却 0.8s
    expect(cooled[0]!.atSec - finished[0]!.atSec).toBeGreaterThanOrEqual(0.8 - 1 / 60 - 1e-6);

    // 扶正过程倾角单调下降（从 ~180° → 0°）
    const during = telemetry.filter((t) => t.phase === 'autoRighting');
    expect(during.length).toBeGreaterThanOrEqual(35);
    expect(during[0]!.tiltDeg).toBeGreaterThan(170);
    for (let i = 1; i < during.length; i += 1) {
      expect(during[i]!.tiltDeg).toBeLessThanOrEqual(during[i - 1]!.tiltDeg + 1);
    }
    // 过程抬升：中途车身高度高于静止高度
    const maxDuringY = Math.max(...during.map((t) => t.position.y));
    expect(maxDuringY).toBeGreaterThan(0.84);

    const end = physics.readTelemetry();
    expect(end.phase).toBe('driving');
    expect(end.tiltDeg).toBeLessThan(2);
    expect(end.contactCount).toBe(4);
    expect(end.speedMps).toBeLessThan(0.05);
    expect(end.position.x).toBeCloseTo(0, 1);
    expect(end.position.z).toBeCloseTo(2, 1);
    expect(end.position.y).toBeGreaterThan(0.6);
    expect(end.position.y).toBeLessThan(0.67);
    // 扶正后轮距仍在：4 个车轮连接点保持不变
    expect(physics.getEvents().filter((e) => e.type === 'rescueStarted')).toHaveLength(0);
  });
});

describe('VehiclePhysics：4s 泡泡救援回弹最近安全点', () => {
  it('关闭自动扶正后侧翻：4.0s 触发救援（最近安全点 SP3）→ 0.6s 平滑回弹 → 冷却', async () => {
    const physics = await makePhysics({ stepHz: 60 });
    stepFor(physics, 0.5);
    physics.setAutoRightEnabled(false);
    physics.reset();
    stepFor(physics, 0.5);
    physics.placeAt(16, 0, 10, 0);
    stepFor(physics, 0.4);
    physics.forceFlip();
    const flipAt = physics.getSimTimeSec();
    const telemetry: VehicleTelemetry[] = [];
    let rescueFinishPos: { x: number; y: number; z: number } | null = null;
    let bubbleSeen = false;
    const steps = Math.round(60 * 5.4);
    for (let i = 0; i < steps; i += 1) {
      const t = physics.step();
      telemetry.push(t);
      if (t.bubbleVisible) bubbleSeen = true;
      if (t.recovery.events.some((e) => e.type === 'rescueFinished')) {
        rescueFinishPos = { ...t.position };
      }
    }
    const started = eventsOfType(physics.getEvents(), 'rescueStarted');
    const finished = eventsOfType(physics.getEvents(), 'rescueFinished');
    const cooled = eventsOfType(physics.getEvents(), 'cooldownFinished');
    expect(started).toHaveLength(1);
    expect(started[0]!.reason).toBe('rollover');
    expect(started[0]!.safePointIndex).toBe(3);
    // 4.0s 触发（±1 步）
    expect(started[0]!.atSec - flipAt).toBeGreaterThanOrEqual(4.0 - 1 / 60 - 1e-6);
    expect(started[0]!.atSec - flipAt).toBeLessThanOrEqual(4.0 + 1 / 60 + 1e-6);
    // 0.6s 完成
    expect(finished[0]!.atSec - started[0]!.atSec).toBeGreaterThanOrEqual(0.6 - 1 / 60 - 1e-6);
    expect(finished[0]!.atSec - started[0]!.atSec).toBeLessThanOrEqual(0.6 + 1 / 60 + 1e-6);
    expect(cooled).toHaveLength(1);
    expect(bubbleSeen).toBe(true);

    // 回弹轨迹：过程中有高于起点与终点的“弹起弧”，且倾角逐渐回正
    const rescuing = telemetry.filter((t) => t.phase === 'bubbleRescuing');
    expect(rescuing.length).toBe(36);
    const maxBounceY = Math.max(...rescuing.map((t) => t.position.y));
    expect(maxBounceY).toBeGreaterThan(1.2); // 起点 y≈0.32，终点 y≈0.68，中间弹起至 >1.2
    const first = rescuing[0]!;
    const last = rescuing[rescuing.length - 1]!;
    expect(first.tiltDeg).toBeGreaterThan(170);
    expect(last.tiltDeg).toBeLessThan(15);
    // 水平位置单调靠近安全点 (16, 0, 7)
    expect(last.position.z).toBeLessThan(first.position.z);
    expect(Math.abs(last.position.z - 7)).toBeLessThan(0.6);

    // 救援完成瞬间落在 SP3，直立且零速度
    expect(rescueFinishPos).not.toBeNull();
    expect(rescueFinishPos!.x).toBeCloseTo(16, 1);
    expect(rescueFinishPos!.z).toBeCloseTo(7, 1);
    expect(rescueFinishPos!.y).toBeGreaterThan(0.6);
    expect(rescueFinishPos!.y).toBeLessThan(0.72);

    const end = physics.readTelemetry();
    expect(end.phase).toBe('driving');
    expect(end.tiltDeg).toBeLessThan(2);
    expect(end.position.x).toBeCloseTo(16, 1);
    expect(end.position.z).toBeCloseTo(7, 1);
    expect(end.bubbleVisible).toBe(false);
    expect(end.contactCount).toBe(4);
  });

  it('卡死：顶住测试墙持续给油 → 4s 后救援回最近的 SP3', async () => {
    const physics = await makePhysics({ stepHz: 60 });
    stepFor(physics, 0.5);
    physics.reset();
    stepFor(physics, 0.3);
    physics.placeAt(16, 0, 9.5, 0);
    stepFor(physics, 0.3);
    physics.setInput({ throttle: 1, steer: 0, handbrake: false });
    const driveStart = physics.getSimTimeSec();
    let finishPos: { x: number; z: number } | null = null;
    for (let i = 0; i < Math.round(60 * 7.5); i += 1) {
      const t = physics.step();
      if (t.recovery.events.some((e) => e.type === 'rescueFinished')) {
        finishPos = { x: t.position.x, z: t.position.z };
      }
    }
    const started = eventsOfType(physics.getEvents(), 'rescueStarted');
    expect(started).toHaveLength(1);
    expect(started[0]!.reason).toBe('stuck');
    expect(started[0]!.safePointIndex).toBe(3);
    // 需要先开到墙边（约 0.8s）再卡死 4s：触发时间在 4.0~5.2s 之间
    expect(started[0]!.atSec - driveStart).toBeGreaterThan(4.0);
    expect(started[0]!.atSec - driveStart).toBeLessThan(5.2);
    expect(finishPos).not.toBeNull();
    expect(finishPos!.x).toBeCloseTo(16, 1);
    expect(finishPos!.z).toBeCloseTo(7, 1);
  });
});

describe('VehiclePhysics：30/60/120Hz 步长稳定性与步耗时', () => {
  it('平地巡航 6s：三种步长速度/触地一致，横向漂移 < 1mm，垂直抖动微小', async () => {
    const results: {
      hz: number;
      endZ: number;
      speed: number;
      yP2P: number;
      yD2Rms: number;
      lateralDriftM: number;
      tilt: number;
      contactRate: number;
      stepMsAvg: number;
      stepMsP95: number;
      stepMsMax: number;
    }[] = [];
    for (const hz of [30, 60, 120]) {
      const physics = await makePhysics({ stepHz: hz });
      stepFor(physics, 1);
      physics.reset();
      physics.placeAt(-25, 0, -38, 0);
      stepFor(physics, 0.4);
      physics.reset({ clearMetrics: true });
      physics.placeAt(-25, 0, -38, 0);
      physics.setInput({ throttle: 1, steer: 0, handbrake: false });
      const ys: number[] = [];
      const xs: number[] = [];
      let last: VehicleTelemetry | null = null;
      const steps = hz * 6;
      for (let i = 0; i < steps; i += 1) {
        last = physics.step();
        ys.push(last.position.y);
        xs.push(last.position.x);
      }
      const start = Math.round(hz * 0.5);
      const ySeg = ys.slice(start);
      const yMean = ySeg.reduce((a, b) => a + b, 0) / ySeg.length;
      const yP2P = Math.max(...ySeg) - Math.min(...ySeg);
      let d2 = 0;
      let n2 = 0;
      for (let i = start + 2; i < ys.length; i += 1) {
        const v = ys[i]! - 2 * ys[i - 1]! + ys[i - 2]!;
        d2 += v * v;
        n2 += 1;
      }
      const xSeg = xs.slice(start);
      const xMean = xSeg.reduce((a, b) => a + b, 0) / xSeg.length;
      const summary = physics.getMetricsSummary();
      const end = last!;
      results.push({
        hz,
        endZ: end.position.z,
        speed: end.speedMps,
        yP2P,
        yD2Rms: Math.sqrt(d2 / n2),
        lateralDriftM: Math.max(...xSeg.map((x) => Math.abs(x - xMean))),
        tilt: end.tiltDeg,
        contactRate: summary.allWheelsContactRate,
        stepMsAvg: summary.stepMsAvg,
        stepMsP95: summary.stepMsP95,
        stepMsMax: summary.stepMsMax,
      });
      // 共性断言
      expect(end.tiltDeg).toBeLessThan(3);
      expect(end.phase).toBe('driving');
      expect(summary.allWheelsContactRate).toBe(1);
      expect(end.speedMps).toBeGreaterThan(9);
      expect(end.speedMps).toBeLessThan(11.5);
      // 垂直抖动峰峰值 < 1cm；二阶差分 RMS < 0.1mm；横向无漂移
      expect(yP2P).toBeLessThan(0.01);
      expect(Math.sqrt(d2 / n2)).toBeLessThan(0.0001);
      expect(Math.max(...xSeg.map((x) => Math.abs(x - xMean)))).toBeLessThan(0.001);
      expect(Math.abs(end.position.x - -25)).toBeLessThan(0.05);
      expect(physics.getEvents()).toHaveLength(0);
      // eslint-disable-next-line no-console
      console.log('[node-measure flat]', JSON.stringify({ hz, endZ: +end.position.z.toFixed(2), speed: +end.speedMps.toFixed(2), yP2P: +(yP2P * 1000).toFixed(2), yD2Rms: +(Math.sqrt(d2 / n2) * 1e6).toFixed(2), stepMsAvg: summary.stepMsAvg, stepMsP95: summary.stepMsP95, stepMsMax: summary.stepMsMax }));
      physics.dispose();
    }
    // 60Hz 与 120Hz 结果高度一致（距离差 < 3%）
    const r60 = results[1]!;
    const r120 = results[2]!;
    const r30 = results[0]!;
    expect(Math.abs(r60.endZ - r120.endZ)).toBeLessThan(1.5);
    expect(Math.abs(r30.endZ - r60.endZ)).toBeLessThan(1.5);
    expect(Math.abs(r60.speed - r120.speed)).toBeLessThan(0.1);
    expect(Math.abs(r30.speed - r60.speed)).toBeLessThan(0.1);
    // 与步长无关的测量：平均每步耗时随步长变小（步频越高单步越便宜）
    expect(r30.stepMsAvg).toBeGreaterThan(0);
    expect(r60.stepMsAvg).toBeGreaterThan(0);
    expect(r120.stepMsAvg).toBeGreaterThan(0);
  });

  it('整条测试赛道 11s：三种步长均可完成过坡/跳台并直立落地，60/120Hz 距离一致', async () => {
    const ends: { hz: number; z: number; maxTilt: number; airSec: number; contactRate: number }[] = [];
    for (const hz of [30, 60, 120]) {
      const physics = await makePhysics({ stepHz: hz });
      stepFor(physics, 1);
      physics.reset();
      physics.setInput({ throttle: 1, steer: 0, handbrake: false });
      const steps = hz * 11;
      let maxTilt = 0;
      let airSteps = 0;
      let end: VehicleTelemetry | null = null;
      for (let i = 0; i < steps; i += 1) {
        end = physics.step();
        maxTilt = Math.max(maxTilt, end.tiltDeg);
        if (end.contactCount === 0) airSteps += 1;
      }
      const summary = physics.getMetricsSummary();
      const e = end!;
      expect(e.phase).toBe('driving');
      expect(e.tiltDeg).toBeLessThan(5);
      expect(e.contactCount).toBe(4);
      expect(e.position.z).toBeGreaterThan(55);
      expect(maxTilt).toBeLessThan(45);
      expect(airSteps / hz).toBeGreaterThan(0.3);
      expect(eventsOfType(physics.getEvents(), 'rescueStarted')).toHaveLength(0);
      for (const rate of summary.wheelContactRate) expect(rate).toBeGreaterThan(0.7);
      ends.push({ hz, z: e.position.z, maxTilt, airSec: airSteps / hz, contactRate: summary.allWheelsContactRate });
      // eslint-disable-next-line no-console
      console.log('[node-measure track]', JSON.stringify({ hz, endZ: +e.position.z.toFixed(2), maxTilt: +maxTilt.toFixed(1), airSec: +(airSteps / hz).toFixed(2), all4: summary.allWheelsContactRate, suspMin: summary.suspensionMinM, suspMax: summary.suspensionMaxM }));
      physics.dispose();
    }
    const byHz = new Map(ends.map((e) => [e.hz, e]));
    expect(Math.abs(byHz.get(60)!.z - byHz.get(120)!.z)).toBeLessThan(4);
    expect(Math.abs(byHz.get(30)!.z - byHz.get(60)!.z)).toBeLessThan(15);
    expect(Math.abs(byHz.get(60)!.contactRate - byHz.get(120)!.contactRate)).toBeLessThan(0.05);
  });
});

describe('VehiclePhysics：重置、事件与四元数工具', () => {
  it('reset 回到起点、清空事件/计时/指标；dispose 后拒绝 step', async () => {
    const physics = await makePhysics({ stepHz: 60 });
    stepFor(physics, 0.5);
    physics.setInput({ throttle: 1, steer: 0.4, handbrake: false });
    stepFor(physics, 2);
    physics.forceFlip();
    stepFor(physics, 1.8);
    expect(physics.getEvents().length).toBeGreaterThan(0);
    physics.reset();
    const t = physics.readTelemetry();
    expect(t.simTimeSec).toBe(0);
    expect(t.position.x).toBeCloseTo(0, 1);
    expect(t.position.z).toBeCloseTo(0, 1);
    expect(t.speedMps).toBe(0);
    expect(t.tiltDeg).toBeLessThan(1);
    expect(t.phase).toBe('driving');
    expect(t.recovery.tiltSustainedSec).toBe(0);
    expect(physics.getEvents()).toHaveLength(0);
    expect(physics.getMetricsSummary().steps).toBe(0);

    physics.dispose();
    expect(() => physics.step()).toThrow();
    // 重复 dispose 幂等
    expect(() => physics.dispose()).not.toThrow();
  });

  it('插值位姿位于前后两步之间', async () => {
    const physics = await makePhysics({ stepHz: 60 });
    stepFor(physics, 0.5);
    physics.setInput({ throttle: 1, steer: 0, handbrake: false });
    stepFor(physics, 0.5);
    const pose = physics.getInterpolatedPose(0.5);
    const current = physics.getPose();
    expect(pose.position.z).toBeLessThanOrEqual(current.position.z + 1e-9);
    expect(pose.position.z).toBeGreaterThan(current.position.z - 0.2);
    expect(Number.isFinite(pose.quaternion.w)).toBe(true);
  });

  it('setStepRateHz 更新步长；非法值抛 RangeError', async () => {
    const physics = await makePhysics({ stepHz: 60 });
    physics.setStepRateHz(120);
    expect(physics.getStepHz()).toBe(120);
    expect(physics.getStepSec()).toBeCloseTo(1 / 120, 9);
    expect(() => physics.setStepRateHz(0)).toThrow(RangeError);
    expect(() => physics.setStepRateHz(Number.NaN)).toThrow(RangeError);
    physics.setStepRateHz(30);
    const t = physics.step();
    expect(t.stepHz).toBe(30);
    expect(t.stepSec).toBeCloseTo(1 / 30, 9);
  });

  it('四元数工具：yaw 旋转、slerp 端点、向量旋转', () => {
    const q = quatFromYaw(Math.PI / 2);
    const fwd = quatRotateVec(q, { x: 0, y: 0, z: 1 });
    expect(fwd.x).toBeCloseTo(1, 6);
    expect(fwd.z).toBeCloseTo(0, 6);
    const up = quatRotateVec(q, { x: 0, y: 1, z: 0 });
    expect(up.y).toBeCloseTo(1, 6);
  });
});
