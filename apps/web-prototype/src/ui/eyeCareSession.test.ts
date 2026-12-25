import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EYE_CARE_DEMO_SUNSET_LEAD_MS,
  EYE_CARE_DEMO_TOTAL_MS,
  EYE_CARE_MINUTE_OPTIONS,
  EYE_CARE_SUNSET_LEAD_MS,
  EyeCareSession,
  defaultEyeCareSetting,
  describeEyeCareSetting,
  eyeCareSettingEquals,
  formatCountdownSeconds,
  quickDemoEyeCareSetting,
  resolveEyeCareSchedule,
  type EyeCareSnapshot,
  type EyeCareTimer,
} from './eyeCareSession';

const noopTimer: EyeCareTimer = {
  setTimeout: () => 0,
  clearTimeout: () => undefined,
};

describe('eye care schedule helpers', () => {
  it('resolves 20 / 30 minute presets with a 3 minute sunset lead', () => {
    expect(EYE_CARE_MINUTE_OPTIONS).toEqual([20, 30]);
    expect(resolveEyeCareSchedule({ kind: 'minutes', minutes: 20 })).toEqual({
      totalMs: 20 * 60 * 1000,
      sunsetLeadMs: EYE_CARE_SUNSET_LEAD_MS,
      sunsetDurationMs: EYE_CARE_SUNSET_LEAD_MS,
    });
    expect(resolveEyeCareSchedule({ kind: 'minutes', minutes: 30 }).totalMs).toBe(30 * 60 * 1000);
    expect(EYE_CARE_SUNSET_LEAD_MS).toBe(3 * 60 * 1000);
  });

  it('resolves the quick demo preset (30s total, 12s sunset lead)', () => {
    const demo = quickDemoEyeCareSetting();
    expect(demo).toEqual({
      kind: 'demo',
      totalMs: EYE_CARE_DEMO_TOTAL_MS,
      sunsetLeadMs: EYE_CARE_DEMO_SUNSET_LEAD_MS,
    });
    const schedule = resolveEyeCareSchedule(demo);
    expect(schedule.totalMs).toBe(30_000);
    expect(schedule.sunsetLeadMs).toBe(12_000);
    expect(schedule.sunsetDurationMs).toBe(12_000);
    expect(describeEyeCareSetting(demo)).toContain('演示');
    expect(describeEyeCareSetting(defaultEyeCareSetting(30))).toContain('30');
    expect(
      eyeCareSettingEquals({ kind: 'minutes', minutes: 20 }, { kind: 'minutes', minutes: 20 }),
    ).toBe(true);
    expect(
      eyeCareSettingEquals({ kind: 'minutes', minutes: 20 }, { kind: 'minutes', minutes: 30 }),
    ).toBe(false);
    expect(formatCountdownSeconds(1500)).toBe('2 秒');
    expect(formatCountdownSeconds(-5)).toBe('0 秒');
  });

  it('clamps invalid demo lead values into range', () => {
    expect(resolveEyeCareSchedule({ kind: 'demo', totalMs: 1000, sunsetLeadMs: 5000 })).toEqual({
      totalMs: 1000,
      sunsetLeadMs: 1000,
      sunsetDurationMs: 1000,
    });
    expect(resolveEyeCareSchedule({ kind: 'demo', totalMs: 1000, sunsetLeadMs: -3 })).toEqual({
      totalMs: 1000,
      sunsetLeadMs: 0,
      sunsetDurationMs: 1,
    });
  });
});

describe('EyeCareSession with fake timers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T10:00:00+08:00'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits sunset 3 minutes before night and night at the configured end time', () => {
    const events: string[] = [];
    const observedSnapshots: EyeCareSnapshot[] = [];
    const session = new EyeCareSession({
      setting: { kind: 'minutes', minutes: 20 },
      timer: {
        setTimeout: (handler, delayMs) => setTimeout(handler, delayMs),
        clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      },
      onUpdate: (snapshot) => {
        observedSnapshots.push(snapshot);
      },
      onSunsetStart: (snapshot, schedule) => {
        events.push(`sunset:${schedule.sunsetLeadMs}:${snapshot.phase}:${snapshot.remainingMs}`);
      },
      onNightStart: (snapshot) => {
        events.push(`night:${snapshot.phase}:${snapshot.nightFactor}`);
      },
    });

    session.start();
    expect(session.snapshot.phase).toBe('day');
    expect(session.snapshot.remainingMs).toBe(20 * 60 * 1000);
    expect(session.snapshot.nightFactor).toBe(0);

    vi.advanceTimersByTime(20 * 60 * 1000 - 3 * 60 * 1000 - 1);
    expect(events).toEqual([]);
    expect(session.snapshot.phase).toBe('day');
    expect(session.snapshot.msUntilSunset).toBe(1);

    vi.advanceTimersByTime(1);
    expect(events).toEqual(['sunset:180000:sunset:180000']);
    expect(session.snapshot.phase).toBe('sunset');
    expect(session.snapshot.nightFactor).toBe(0);
    expect(session.snapshot.remainingMs).toBe(180_000);

    vi.advanceTimersByTime(90_000);
    expect(session.snapshot.phase).toBe('sunset');
    expect(session.snapshot.nightFactor).toBeCloseTo(0.5, 2);

    vi.advanceTimersByTime(89_999);
    expect(events).toHaveLength(1);
    expect(session.snapshot.phase).toBe('sunset');

    vi.advanceTimersByTime(1);
    expect(events).toEqual(['sunset:180000:sunset:180000', 'night:night:1']);
    expect(session.snapshot.phase).toBe('night');
    expect(session.snapshot.nightFactor).toBe(1);
    expect(session.snapshot.remainingMs).toBe(0);
    expect(session.snapshot.finished).toBe(true);
    expect(session.snapshot.running).toBe(false);
    expect(observedSnapshots.at(-1)?.phase).toBe('night');
    expect(observedSnapshots.at(-1)?.nightFactor).toBe(1);

    // 到点后继续推进不重复回调
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(events).toHaveLength(2);
    expect(session.isFinished).toBe(true);
  });

  it('runs the 30 second quick demo with sunset at 18s and night at 30s', () => {
    const events: string[] = [];
    const session = new EyeCareSession({
      setting: quickDemoEyeCareSetting(),
      timer: {
        setTimeout: (handler, delayMs) => setTimeout(handler, delayMs),
        clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      },
      onSunsetStart: () => events.push('sunset'),
      onNightStart: () => events.push('night'),
    });
    session.start();
    vi.advanceTimersByTime(17_999);
    expect(events).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(events).toEqual(['sunset']);
    vi.advanceTimersByTime(6_000);
    expect(session.snapshot.nightFactor).toBeCloseTo(0.5, 2);
    vi.advanceTimersByTime(6_000);
    expect(events).toEqual(['sunset', 'night']);
    expect(session.snapshot.finished).toBe(true);
  });
});

describe('EyeCareSession manual control / fast-forward', () => {
  it('fast-forward drives smooth sunset progress then night in order', () => {
    let now = 1_000;
    const events: string[] = [];
    const snapshots: EyeCareSnapshot[] = [];
    const session = new EyeCareSession({
      setting: { kind: 'demo', totalMs: 60_000, sunsetLeadMs: 30_000 },
      clock: { nowMs: () => now },
      timer: noopTimer,
      onUpdate: (snapshot) => snapshots.push(snapshot),
      onSunsetStart: (snapshot) => events.push(`sunset:${Math.round(snapshot.nightFactor)}`),
      onNightStart: (snapshot) => events.push(`night:${snapshot.nightFactor}`),
    });
    session.start();
    expect(session.isRunning).toBe(true);

    now += 10_000;
    session.refresh();
    expect(session.snapshot.phase).toBe('day');
    expect(events).toEqual([]);

    // 快进到黄昏中段：先触发 sunset，再按进度计算 nightFactor
    session.fastForward(35_000); // elapsed = 45_000 → 黄昏已过 15_000 / 30_000
    expect(events).toEqual(['sunset:0']);
    expect(session.snapshot.phase).toBe('sunset');
    expect(session.snapshot.nightFactor).toBeCloseTo(0.5, 3);

    session.fastForward(15_000); // elapsed = 60_000 → 入夜
    expect(events).toEqual(['sunset:0', 'night:1']);
    expect(session.snapshot.phase).toBe('night');
    expect(session.snapshot.nightFactor).toBe(1);
    expect(session.isFinished).toBe(true);
    expect(session.isRunning).toBe(false);
    expect(snapshots.length).toBeGreaterThan(0);

    // 入夜后继续快进不重复触发
    session.fastForward(10_000);
    expect(events).toHaveLength(2);
    expect(session.snapshot.elapsedMs).toBe(60_000);
  });

  it('triggerSunsetNow and triggerNightNow fire callbacks in order', () => {
    const events: string[] = [];
    const session = new EyeCareSession({
      setting: { kind: 'minutes', minutes: 30 },
      clock: { nowMs: () => 5_000 },
      timer: noopTimer,
      onSunsetStart: () => events.push('sunset'),
      onNightStart: () => events.push('night'),
    });
    session.triggerSunsetNow();
    expect(events).toEqual(['sunset']);
    expect(session.snapshot.phase).toBe('sunset');
    expect(session.snapshot.remainingMs).toBe(3 * 60 * 1000);

    session.triggerNightNow();
    expect(events).toEqual(['sunset', 'night']);
    expect(session.snapshot.phase).toBe('night');
    expect(session.snapshot.nightFactor).toBe(1);
  });

  it('triggerNightNow from idle fires sunset then night immediately', () => {
    const events: string[] = [];
    const session = new EyeCareSession({
      setting: quickDemoEyeCareSetting(),
      clock: { nowMs: () => 0 },
      timer: noopTimer,
      onSunsetStart: () => events.push('sunset'),
      onNightStart: () => events.push('night'),
    });
    session.triggerNightNow();
    expect(events).toEqual(['sunset', 'night']);
    expect(session.snapshot.phase).toBe('night');
    expect(session.snapshot.finished).toBe(true);
  });

  it('stop freezes progress; restart with a new setting resets the cycle', () => {
    let now = 0;
    const events: string[] = [];
    const session = new EyeCareSession({
      setting: { kind: 'demo', totalMs: 60_000, sunsetLeadMs: 30_000 },
      clock: { nowMs: () => now },
      timer: noopTimer,
      onSunsetStart: () => events.push('sunset'),
      onNightStart: () => events.push('night'),
    });
    session.start();
    now += 5_000;
    session.refresh();
    session.stop();
    now += 100_000;
    session.refresh();
    expect(session.snapshot.phase).toBe('day');
    expect(session.snapshot.elapsedMs).toBe(5_000);
    expect(events).toEqual([]);

    session.restart(quickDemoEyeCareSetting(), 200_000);
    expect(session.snapshot.phase).toBe('day');
    expect(session.snapshot.totalMs).toBe(30_000);
    expect(session.isRunning).toBe(true);
    now = 200_000 + 30_000;
    session.refresh();
    expect(events).toEqual(['sunset', 'night']);
    expect(session.isFinished).toBe(true);
  });

  it('dispose clears timers and makes later calls safe', () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const session = new EyeCareSession({
      setting: quickDemoEyeCareSetting(),
      timer: {
        setTimeout: (handler, delayMs) => setTimeout(handler, delayMs),
        clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      },
      onNightStart: () => events.push('night'),
    });
    session.start();
    session.dispose();
    vi.advanceTimersByTime(60_000);
    expect(events).toEqual([]);
    expect(() => {
      session.start();
      session.fastForward(1000);
      session.triggerNightNow();
      session.refresh();
      session.dispose();
    }).not.toThrow();
    vi.useRealTimers();
  });
});
