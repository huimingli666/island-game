import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RECOVERY_CONFIG,
  VehicleRecovery,
  easeInOutCubic,
  pickNearestSafePointIndex,
  tiltDegFromUpY,
  type RecoveryEvent,
  type RecoverySnapshot,
  type RecoveryTelemetry,
  type SafePoint,
} from './vehicleRecovery';

const SAFE_POINTS: SafePoint[] = [
  { id: 'sp0', label: '起点', position: { x: 0, y: 0, z: 0 }, yaw: 0 },
  { id: 'sp1', label: '坡顶平台', position: { x: 0, y: 2, z: 26 }, yaw: 0 },
  { id: 'sp2', label: '跳台落地区', position: { x: 0, y: 0, z: 46 }, yaw: 0 },
  { id: 'sp3', label: '卡死测试墙前', position: { x: 16, y: 0, z: 7 }, yaw: 0 },
];

function makeTelemetry(overrides: Partial<RecoveryTelemetry> = {}): RecoveryTelemetry {
  return {
    dt: 1 / 60,
    tiltDeg: 0,
    speed: 0,
    angularSpeed: 0,
    position: { x: 0, y: 0.6, z: 0 },
    driveIntent: false,
    outOfBounds: false,
    ...overrides,
  };
}

interface RunResult {
  snapshots: RecoverySnapshot[];
  events: RecoveryEvent[];
  steps: number;
  totalSec: number;
}

/** 以固定步长推进若干秒；telemetry 可随步数/快照动态变化。 */
function run(
  recovery: VehicleRecovery,
  hz: number,
  seconds: number,
  make: (ctx: { step: number; timeSec: number; prev: RecoverySnapshot }) => Partial<RecoveryTelemetry>,
  options: { stopOnPhase?: RecoverySnapshot['phase'] } = {},
): RunResult {
  const dt = 1 / hz;
  const steps = Math.round(seconds * hz);
  const snapshots: RecoverySnapshot[] = [];
  const events: RecoveryEvent[] = [];
  let prev = recovery.peek();
  let done = 0;
  for (let step = 1; step <= steps; step += 1) {
    const telemetry = makeTelemetry({ dt, ...make({ step, timeSec: step * dt, prev }) });
    const snap = recovery.update(telemetry);
    snapshots.push(snap);
    events.push(...snap.events);
    prev = snap;
    done = step;
    if (options.stopOnPhase && snap.phase === options.stopOnPhase) break;
  }
  return { snapshots, events, steps: done, totalSec: done / hz };
}

function findEvent(events: RecoveryEvent[], type: RecoveryEvent['type']): RecoveryEvent | undefined {
  return events.find((event) => event.type === type);
}

describe('VehicleRecovery：倾角 >65° 持续 1.5s 自动扶正', () => {
  it('默认配置与任务卡一致（65° / 1.5s / 4s / 0.6s）', () => {
    expect(DEFAULT_RECOVERY_CONFIG.tiltEnterDeg).toBe(65);
    expect(DEFAULT_RECOVERY_CONFIG.tiltExitDeg).toBe(60);
    expect(DEFAULT_RECOVERY_CONFIG.tiltSustainSec).toBe(1.5);
    expect(DEFAULT_RECOVERY_CONFIG.rescueSustainSec).toBe(4);
    expect(DEFAULT_RECOVERY_CONFIG.autoRightDurationSec).toBe(0.6);
    expect(DEFAULT_RECOVERY_CONFIG.rescueDurationSec).toBe(0.6);
  });

  it('倾角 80° 持续 1.5s 触发，之前不触发', () => {
    const recovery = new VehicleRecovery(SAFE_POINTS);
    const result = run(recovery, 60, 1.6, () => ({ tiltDeg: 80 }));
    expect(result.events).toHaveLength(1);
    const started = result.events[0];
    expect(started?.type).toBe('autoRightStarted');
    expect(started?.atSec).toBeCloseTo(1.5, 6);
    // 第 90 步（1.5s）才进入 autoRighting，第 89 步仍在 driving
    expect(result.snapshots[88]?.phase).toBe('driving');
    expect(result.snapshots[89]?.phase).toBe('autoRighting');
  });

  it('恰好 65° 不算超过；65.01° 才算', () => {
    const atThreshold = new VehicleRecovery(SAFE_POINTS);
    const r1 = run(atThreshold, 60, 3, () => ({ tiltDeg: 65 }));
    expect(findEvent(r1.events, 'autoRightStarted')).toBeUndefined();
    expect(atThreshold.getPhase()).toBe('driving');

    const above = new VehicleRecovery(SAFE_POINTS);
    const r2 = run(above, 60, 1.6, () => ({ tiltDeg: 65.01 }));
    expect(findEvent(r2.events, 'autoRightStarted')?.atSec).toBeCloseTo(1.5, 6);
  });

  it('迟滞防抖：60°~65° 死区保持计时，跌破 60° 立即清零', () => {
    // 1.0s 在 70°，0.5s 在 62°（死区，保持），再 0.5s 在 70° → 累计 1.5s 才触发
    const recovery = new VehicleRecovery(SAFE_POINTS);
    const result = run(recovery, 60, 2.0, ({ timeSec }) => ({
      tiltDeg: timeSec <= 1.0 ? 70 : timeSec <= 1.5 ? 62 : 70,
    }));
    const started = findEvent(result.events, 'autoRightStarted');
    expect(started?.type).toBe('autoRightStarted');
    expect(started?.atSec).toBeCloseTo(2.0, 6);

    // 1.4s 在 70° 后跌到 55° 一步 → 清零；再持续 1.4s 仍不触发
    const resetRecovery = new VehicleRecovery(SAFE_POINTS);
    const resetResult = run(resetRecovery, 60, 3.2, ({ step }) => ({
      tiltDeg: step === 85 ? 55 : 70,
    }));
    // 第 85 步（1.4167s）跌破 60° 清零；第 86 步起重新累计 1.5s → 第 175 步（2.9167s）触发
    const resetStarted = findEvent(resetResult.events, 'autoRightStarted');
    expect(resetStarted?.type).toBe('autoRightStarted');
    expect(resetStarted?.atSec).toBeCloseTo(1.4 + 1 / 60 + 1.5, 6);
  });

  it('自动扶正 0.6s 完成 → 冷却 0.8s → 回到 driving，期间进度单调递增', () => {
    const recovery = new VehicleRecovery(SAFE_POINTS);
    let progressValues: number[] = [];
    const result = run(recovery, 60, 3.0, ({ prev }) => {
      if (prev.phase === 'autoRighting') progressValues.push(prev.autoRightProgress);
      return { tiltDeg: 0 };
    });
    // 前 1.5s 倾角 0，之后的步倾角为 0，不会触发；这里手工构造：先倾斜 1.6s 再回正
    expect(result.events).toHaveLength(0);

    const recovery2 = new VehicleRecovery(SAFE_POINTS);
    progressValues = [];
    const result2 = run(recovery2, 60, 3.2, ({ prev, timeSec }) => {
      if (prev.phase === 'autoRighting') progressValues.push(prev.autoRightProgress);
      return { tiltDeg: timeSec < 1.6 ? 80 : 0 };
    });
    const types = result2.events.map((event) => event.type);
    expect(types).toEqual(['autoRightStarted', 'autoRightFinished', 'cooldownFinished']);
    expect(findEvent(result2.events, 'autoRightStarted')?.atSec).toBeCloseTo(1.5, 6);
    expect(findEvent(result2.events, 'autoRightFinished')?.atSec).toBeCloseTo(2.1, 6);
    expect(findEvent(result2.events, 'cooldownFinished')?.atSec).toBeCloseTo(2.9, 6);
    // 进度从 <1 单调递增到 1 前，且 final 后阶段回到 driving
    expect(progressValues.length).toBeGreaterThan(30);
    for (let i = 1; i < progressValues.length; i += 1) {
      expect(progressValues[i]!).toBeGreaterThanOrEqual(progressValues[i - 1]!);
    }
    expect(progressValues[progressValues.length - 1]!).toBeLessThanOrEqual(1);
    expect(result2.snapshots[result2.snapshots.length - 1]?.phase).toBe('driving');
    expect(recovery2.getPhase()).toBe('driving');
  });

  it('配置可覆盖时长/抬升等参数', () => {
    const recovery = new VehicleRecovery(SAFE_POINTS, {
      tiltEnterDeg: 45,
      tiltExitDeg: 40,
      tiltSustainSec: 0.5,
      autoRightDurationSec: 0.2,
    });
    const result = run(recovery, 60, 1.0, () => ({ tiltDeg: 50 }));
    expect(findEvent(result.events, 'autoRightStarted')?.atSec).toBeCloseTo(0.5, 6);
    expect(findEvent(result.events, 'autoRightFinished')?.atSec).toBeCloseTo(0.7, 6);
  });

  it('autoRightEnabled=false 时不会自动扶正（留给 4s 泡泡救援）', () => {
    const recovery = new VehicleRecovery(SAFE_POINTS, { autoRightEnabled: false });
    const result = run(recovery, 60, 1.8, () => ({ tiltDeg: 80 }));
    expect(result.events).toHaveLength(0);
    expect(recovery.getPhase()).toBe('driving');
    recovery.setAutoRightEnabled(true);
    const result2 = run(recovery, 60, 1.7, () => ({ tiltDeg: 80 }));
    expect(findEvent(result2.events, 'autoRightStarted')).toBeDefined();
  });
});

describe('VehicleRecovery：侧翻/卡死 4s 泡泡救援', () => {
  it('关闭自动扶正时，侧翻 80° 持续 4s 触发救援 → 0.6s 完成 → 冷却 → driving', () => {
    const recovery = new VehicleRecovery(SAFE_POINTS, { autoRightEnabled: false });
    const result = run(recovery, 60, 5.6, ({ prev }) => {
      if (prev.phase === 'bubbleRescuing') return { tiltDeg: 0 };
      return { tiltDeg: 80, position: { x: 15.5, y: 0.6, z: 9.5 } };
    });
    const types = result.events.map((event) => event.type);
    expect(types).toEqual(['rescueStarted', 'rescueFinished', 'cooldownFinished']);
    const started = findEvent(result.events, 'rescueStarted');
    expect(started?.type).toBe('rescueStarted');
    if (started?.type === 'rescueStarted') {
      expect(started.atSec).toBeCloseTo(4.0, 6);
      expect(started.reason).toBe('rollover');
      // 最近安全点：位置 (15.5,0.6,9.5) 最近的是 sp3 (16,0,7)
      expect(started.safePointIndex).toBe(3);
    }
    expect(findEvent(result.events, 'rescueFinished')?.atSec).toBeCloseTo(4.6, 6);
    expect(findEvent(result.events, 'cooldownFinished')?.atSec).toBeCloseTo(5.4, 6);
    // 救援阶段：触发步进度 0，随后 36 步内推进到 1（共 0.6s）；进度单调递增
    const rescuing = result.snapshots.filter((snap) => snap.phase === 'bubbleRescuing');
    expect(rescuing.length).toBe(36);
    expect(rescuing[0]?.rescueProgress).toBe(0);
    expect(rescuing[rescuing.length - 1]?.rescueProgress).toBeCloseTo(35 / 36, 6);
    expect(rescuing[0]?.rescueSafePointIndex).toBe(3);
    for (let i = 1; i < rescuing.length; i += 1) {
      expect(rescuing[i]!.rescueProgress).toBeGreaterThan(rescuing[i - 1]!.rescueProgress);
    }
  });

  it('卡死：给油但速度/角速度都很小持续 4s → 救援（reason=stuck）', () => {
    const recovery = new VehicleRecovery(SAFE_POINTS);
    const result = run(recovery, 60, 4.05, () => ({
      tiltDeg: 5,
      speed: 0.05,
      angularSpeed: 0.1,
      driveIntent: true,
      position: { x: 16, y: 0.6, z: 11.5 },
    }));
    const started = findEvent(result.events, 'rescueStarted');
    expect(started?.type).toBe('rescueStarted');
    if (started?.type === 'rescueStarted') {
      expect(started.atSec).toBeCloseTo(4.0, 6);
      expect(started.reason).toBe('stuck');
      expect(started.safePointIndex).toBe(3);
    }
  });

  it('卡死防抖：低于阈值但未给油不累计；给油中恢复移动立即清零', () => {
    // 不给油停在原地 6s → 不触发
    const idle = new VehicleRecovery(SAFE_POINTS);
    const idleResult = run(idle, 60, 6, () => ({ tiltDeg: 0, speed: 0, driveIntent: false }));
    expect(idleResult.events).toHaveLength(0);

    // 给油卡死 3.5s，然后正常行驶 0.2s（speed=2）→ 清零；再卡死 3.9s 仍不触发
    const moving = new VehicleRecovery(SAFE_POINTS);
    const movingResult = run(moving, 60, 7.6, ({ timeSec }) => {
      if (timeSec > 3.5 && timeSec <= 3.7) {
        return { tiltDeg: 0, speed: 2.0, angularSpeed: 0.1, driveIntent: true };
      }
      if (timeSec <= 7.4) {
        return { tiltDeg: 0, speed: 0.05, angularSpeed: 0.1, driveIntent: true };
      }
      return { tiltDeg: 0, speed: 0, angularSpeed: 0, driveIntent: false };
    });
    expect(movingResult.events).toHaveLength(0);
    expect(moving.getPhase()).toBe('driving');
  });

  it('卡死死区：速度处于 0.25~0.5 m/s 且仍给油时计时保持；松开油门则清零', () => {
    // 3s 卡死（speed=0）→ 0.5s 慢挪（speed=0.35，给油，死区保持不计时）→ 再卡死 1s → 累计 4s
    // 累计满 4s 发生在 3.0 + 0.5 + 1.0 = 4.5s
    const hold = new VehicleRecovery(SAFE_POINTS);
    const holdResult = run(hold, 60, 4.7, ({ step }) => {
      if (step > 180 && step <= 210) {
        return { tiltDeg: 0, speed: 0.35, angularSpeed: 0.1, driveIntent: true };
      }
      return { tiltDeg: 0, speed: 0.05, angularSpeed: 0.1, driveIntent: true };
    });
    const holdStarted = findEvent(holdResult.events, 'rescueStarted');
    expect(holdStarted?.type).toBe('rescueStarted');
    if (holdStarted?.type === 'rescueStarted') {
      expect(holdStarted.atSec).toBeCloseTo(4.5, 6);
    }

    // 3s 卡死 → 慢挪（speed=0.35）但松开油门 0.2s → 死区不成立，清零
    const release = new VehicleRecovery(SAFE_POINTS);
    const releaseResult = run(release, 60, 3.2, ({ timeSec }) => {
      if (timeSec > 3.0) {
        return { tiltDeg: 0, speed: 0.35, angularSpeed: 0.1, driveIntent: false };
      }
      return { tiltDeg: 0, speed: 0.05, angularSpeed: 0.1, driveIntent: true };
    });
    expect(releaseResult.events).toHaveLength(0);
    expect(release.peek().stuckSustainedSec).toBe(0);
  });

  it('跌出边界持续 4s → 泡泡救援（reason=outOfBounds）', () => {
    const recovery = new VehicleRecovery(SAFE_POINTS);
    const result = run(recovery, 60, 4.05, () => ({
      tiltDeg: 40,
      speed: 6,
      position: { x: 0, y: -8, z: 30 },
      outOfBounds: true,
    }));
    const started = findEvent(result.events, 'rescueStarted');
    expect(started?.type).toBe('rescueStarted');
    if (started?.type === 'rescueStarted') {
      expect(started.atSec).toBeCloseTo(4.0, 6);
      expect(started.reason).toBe('outOfBounds');
      expect(started.safePointIndex).toBe(1);
    }
  });

  it('自动扶正无法解除失控时：失控累计不丢失，满 4s 由泡泡救援接管', () => {
    // 倾角恒 80°（模拟扶正被卡住/无效）、不给油
    const recovery = new VehicleRecovery(SAFE_POINTS);
    const result = run(recovery, 60, 5.6, ({ prev }) => {
      if (prev.phase === 'bubbleRescuing') return { tiltDeg: 0 };
      return { tiltDeg: 80 };
    });
    const autoRights = result.events.filter((event) => event.type === 'autoRightStarted');
    const rescue = findEvent(result.events, 'rescueStarted');
    const rescued = findEvent(result.events, 'rescueFinished');
    // 第一次扶正后倾角仍 80°，2.9s 冷却结束，4.4s 再次尝试扶正；4.8s 失控累计满 4s，救援接管
    expect(autoRights).toHaveLength(2);
    expect(rescue?.type).toBe('rescueStarted');
    if (rescue?.type === 'rescueStarted') {
      expect(rescue.reason).toBe('rollover');
      // 1.5s 扶正 0.6s → 2.1s；冷却 0.8s 期间失控计时冻结（2.1s），2.9s 后继续累计至 4.0s → 4.8s
      expect(rescue.atSec).toBeCloseTo(4.8, 6);
    }
    expect(rescued?.type).toBe('rescueFinished');
    if (rescued?.type === 'rescueFinished') {
      expect(rescued.atSec).toBeCloseTo(5.4, 6);
    }
  });

  it('救援优先于自动扶正：同一步内两侧阈值都满足时进入泡泡救援', () => {
    const recovery = new VehicleRecovery(SAFE_POINTS, { autoRightEnabled: false });
    // 10Hz（dt=0.1s）下 3.9s 时 tilt 累计 3.9s、失控累计 3.9s，且都未触发
    const before = run(recovery, 10, 3.9, () => ({ tiltDeg: 80 }));
    expect(before.events).toHaveLength(0);
    expect(recovery.peek().tiltSustainedSec).toBeCloseTo(3.9, 6);
    expect(recovery.peek().stuckSustainedSec).toBeCloseTo(3.9, 6);
    // 开启自动扶正，再走一步 dt=0.1：倾角 4.0s >= 1.5s 且失控 4.0s >= 4s → 救援优先
    recovery.setAutoRightEnabled(true);
    const snap = recovery.update(makeTelemetry({ dt: 0.1, tiltDeg: 80 }));
    expect(snap.phase).toBe('bubbleRescuing');
    expect(snap.events.map((event) => event.type)).toEqual(['rescueStarted']);
    expect(snap.rescueProgress).toBe(0);
    if (snap.events[0]?.type === 'rescueStarted') {
      expect(snap.events[0].reason).toBe('rollover');
      expect(snap.events[0].atSec).toBeCloseTo(4.0, 6);
    }
  });

  it('手动 reset 在救援中途调用：立即回到 driving 并清空计时/进度', () => {
    const recovery = new VehicleRecovery(SAFE_POINTS, { autoRightEnabled: false });
    run(recovery, 60, 4.3, () => ({ tiltDeg: 80, position: { x: 0, y: 0.6, z: 1 } }));
    expect(recovery.getPhase()).toBe('bubbleRescuing');
    const snap = recovery.reset();
    expect(snap.phase).toBe('driving');
    expect(snap.simTimeSec).toBe(0);
    expect(snap.tiltSustainedSec).toBe(0);
    expect(snap.stuckSustainedSec).toBe(0);
    expect(snap.rescueProgress).toBe(0);
    expect(snap.events.map((event) => event.type)).toEqual(['reset']);
    // 重置后不会立刻再次触发
    const again = run(recovery, 60, 1.0, () => ({ tiltDeg: 0 }));
    expect(again.events).toHaveLength(0);
  });

  it('大步长被 maxStepSec 限幅（切后台后不会一步跳完 1.5s）', () => {
    const recovery = new VehicleRecovery(SAFE_POINTS);
    const snap = recovery.update(makeTelemetry({ dt: 5, tiltDeg: 80 }));
    expect(snap.tiltSustainedSec).toBeCloseTo(0.1, 6);
    expect(snap.phase).toBe('driving');
  });

  it('非法输入不抛错：dt<=0 / NaN 不推进', () => {
    const recovery = new VehicleRecovery(SAFE_POINTS);
    expect(recovery.update(makeTelemetry({ dt: 0, tiltDeg: 80 })).tiltSustainedSec).toBe(0);
    expect(recovery.update(makeTelemetry({ dt: Number.NaN, tiltDeg: 80 })).tiltSustainedSec).toBe(0);
    expect(recovery.update(makeTelemetry({ dt: 1 / 60, tiltDeg: Number.NaN })).tiltSustainedSec).toBe(0);
    const snap = recovery.update(makeTelemetry({ dt: 1 / 60, tiltDeg: 0, speed: Number.NaN }));
    expect(snap.phase).toBe('driving');
  });

  it('构造参数校验：阈值迟滞与安全点', () => {
    expect(() => new VehicleRecovery([])).toThrow(RangeError);
    expect(() => new VehicleRecovery(SAFE_POINTS, { tiltEnterDeg: 60, tiltExitDeg: 60 })).toThrow(
      RangeError,
    );
    expect(() => new VehicleRecovery(SAFE_POINTS, { rescueDurationSec: 0 })).toThrow(RangeError);
  });
});

describe('VehicleRecovery：30/60/120Hz 步长独立性', () => {
  const RATES = [30, 60, 120] as const;

  it('自动扶正触发/完成/冷却时间在不同步长下一致（±1 步）', () => {
    const results = RATES.map((hz) => {
      const recovery = new VehicleRecovery(SAFE_POINTS);
      const result = run(recovery, hz, 3.2, ({ prev, timeSec }) => {
        if (prev.phase === 'autoRighting' || timeSec < 1.6) return { tiltDeg: 80 };
        return { tiltDeg: 0 };
      });
      return { hz, result };
    });
    for (const { hz, result } of results) {
      const tolerance = 1 / hz + 1e-6;
      const started = findEvent(result.events, 'autoRightStarted');
      const finished = findEvent(result.events, 'autoRightFinished');
      const cooled = findEvent(result.events, 'cooldownFinished');
      expect(started?.type).toBe('autoRightStarted');
      expect(finished?.type).toBe('autoRightFinished');
      expect(cooled?.type).toBe('cooldownFinished');
      expect(Math.abs((started?.atSec ?? 0) - 1.5)).toBeLessThanOrEqual(tolerance);
      expect(Math.abs((finished?.atSec ?? 0) - 2.1)).toBeLessThanOrEqual(tolerance);
      expect(Math.abs((cooled?.atSec ?? 0) - 2.9)).toBeLessThanOrEqual(tolerance);
    }
    // 30/60/120Hz 触发时间差不超过最大步长（1/30s）
    const triggerTimes = results.map(({ result }) => findEvent(result.events, 'autoRightStarted')?.atSec ?? 0);
    const spread = Math.max(...triggerTimes) - Math.min(...triggerTimes);
    expect(spread).toBeLessThanOrEqual(1 / 30 + 1e-6);
  });

  it('泡泡救援触发/完成时间在不同步长下一致（±1 步）', () => {
    for (const hz of RATES) {
      const recovery = new VehicleRecovery(SAFE_POINTS, { autoRightEnabled: false });
      const result = run(recovery, hz, 5.8, ({ prev, timeSec }) => {
        if (prev.phase === 'bubbleRescuing' || timeSec >= 4.6) return { tiltDeg: 0 };
        return { tiltDeg: 80, position: { x: 0, y: 0.6, z: 2 } };
      });
      const tolerance = 1 / hz + 1e-6;
      const started = findEvent(result.events, 'rescueStarted');
      const finished = findEvent(result.events, 'rescueFinished');
      const cooled = findEvent(result.events, 'cooldownFinished');
      expect(started?.type).toBe('rescueStarted');
      expect(finished?.type).toBe('rescueFinished');
      expect(cooled?.type).toBe('cooldownFinished');
      expect(Math.abs((started?.atSec ?? 0) - 4.0)).toBeLessThanOrEqual(tolerance);
      expect(Math.abs((finished?.atSec ?? 0) - 4.6)).toBeLessThanOrEqual(tolerance);
      expect(Math.abs((cooled?.atSec ?? 0) - 5.4)).toBeLessThanOrEqual(tolerance);
    }
  });

  it('计时进度本身与步长无关：t=1.0s 时三种步长的累计值一致', () => {
    const values = RATES.map((hz) => {
      const recovery = new VehicleRecovery(SAFE_POINTS);
      run(recovery, hz, 1.0, () => ({ tiltDeg: 80 }));
      return recovery.peek().tiltSustainedSec;
    });
    for (const value of values) {
      expect(value).toBeCloseTo(1.0, 6);
    }
  });
});

describe('VehicleRecovery：安全点与辅助函数', () => {
  it('pickNearestSafePointIndex 选择最近安全点，平局取更小下标，空列表返回 -1', () => {
    expect(pickNearestSafePointIndex({ x: 0, y: 0.6, z: 1 }, SAFE_POINTS)).toBe(0);
    expect(pickNearestSafePointIndex({ x: 0, y: 0.6, z: 24 }, SAFE_POINTS)).toBe(1);
    expect(pickNearestSafePointIndex({ x: 0, y: 0.6, z: 44 }, SAFE_POINTS)).toBe(2);
    expect(pickNearestSafePointIndex({ x: 16, y: 0.6, z: 9 }, SAFE_POINTS)).toBe(3);
    // 平局取更小下标
    const ties: SafePoint[] = [
      { id: 'a', label: 'a', position: { x: -2, y: 0, z: 0 }, yaw: 0 },
      { id: 'b', label: 'b', position: { x: 2, y: 0, z: 0 }, yaw: 0 },
    ];
    expect(pickNearestSafePointIndex({ x: 0, y: 0, z: 0 }, ties)).toBe(0);
    expect(pickNearestSafePointIndex({ x: 0, y: 0, z: 0 }, [])).toBe(-1);
  });

  it('easeInOutCubic 边界与单调性', () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5, 9);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(-1)).toBe(0);
    expect(easeInOutCubic(2)).toBe(1);
    expect(easeInOutCubic(0.25)).toBeCloseTo(0.0625, 9);
    expect(easeInOutCubic(0.75)).toBeCloseTo(0.9375, 9);
  });

  it('tiltDegFromUpY 换算', () => {
    expect(tiltDegFromUpY(1)).toBeCloseTo(0, 6);
    expect(tiltDegFromUpY(0)).toBeCloseTo(90, 6);
    expect(tiltDegFromUpY(-1)).toBeCloseTo(180, 6);
    expect(tiltDegFromUpY(0.5)).toBeCloseTo(60, 6);
    expect(tiltDegFromUpY(Number.NaN)).toBe(0);
    expect(tiltDegFromUpY(3)).toBe(0);
  });
});
