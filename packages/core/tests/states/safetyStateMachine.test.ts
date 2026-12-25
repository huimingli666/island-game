import { beforeAll, describe, expect, it } from 'vitest';
import {
  SAFETY_EVENTS,
  SafetyStateMachine,
  evalWaterSafety,
  safetyStateName,
  type SafetyRescueEvent,
  type SafetyStateChangedEvent,
} from '../../src/states/SafetyStateMachine';
import {
  parseSafetyThresholds,
  speedMultiplierKeyForState,
  type SafetyThresholdsConfig,
} from '../../src/states/safetyConfig';
import { SafetyState } from '../../src/types/safety';
import { FakeEventBus } from '../helpers/fakes';
import { loadSafetyThresholds } from '../helpers/safetyFixture';
import { loadContentJson } from '../helpers/repoFiles';

let config: SafetyThresholdsConfig;
let rawConfig: Record<string, unknown>;

beforeAll(async () => {
  config = await loadSafetyThresholds();
  rawConfig = await loadContentJson<Record<string, unknown>>(
    'config/safety_thresholds.json',
  );
});

function cloneRaw(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(rawConfig)) as Record<string, unknown>;
}

function nested(raw: Record<string, unknown>, key: string): Record<string, unknown> {
  return raw[key] as Record<string, unknown>;
}

describe('parseSafetyThresholds', () => {
  it('parses the real content JSON', () => {
    expect(config.version).toBe(1);
    expect(config.waterDepthM).toEqual({ safeMax: 0.6, buoyMax: 0.9, warnMax: 1.3 });
    expect(config.speedMultiplier).toEqual({
      S0_Safe: 1,
      S1_Buoy: 1,
      S2_Warn: 0.55,
      S3_Rescue: 0,
    });
    expect(config.rescue.autoReturnToS0).toBe(true);
    expect(config.life.lowThresholdRatio).toBe(0.3);
    expect(config.encounter).toEqual({ cooldownMinSec: 180, cooldownMaxSec: 300 });
  });

  it('rejects malformed roots and fields', () => {
    expect(() => parseSafetyThresholds(null)).toThrow(/root must be an object/);
    expect(() => parseSafetyThresholds([])).toThrow(/root must be an object/);

    const missingWater = cloneRaw();
    delete missingWater.waterDepthM;
    expect(() => parseSafetyThresholds(missingWater)).toThrow(/waterDepthM must be an object/);

    const badNumber = cloneRaw();
    nested(badNumber, 'waterDepthM').safeMax = '0.6';
    expect(() => parseSafetyThresholds(badNumber)).toThrow(/safeMax must be a finite number/);

    const badBoolean = cloneRaw();
    nested(badBoolean, 'rescue').autoReturnToS0 = 'yes';
    expect(() => parseSafetyThresholds(badBoolean)).toThrow(/autoReturnToS0 must be a boolean/);

    const badCue = cloneRaw();
    nested(badCue, 'rescue').bubbleVfxCue = '';
    expect(() => parseSafetyThresholds(badCue)).toThrow(/bubbleVfxCue must be a non-empty string/);

    const badExempt = cloneRaw();
    nested(badExempt, 'divingGear').exemptStates = ['S2_Warn', 3];
    expect(() => parseSafetyThresholds(badExempt)).toThrow(/exemptStates must be a string array/);
  });

  it('rejects invalid threshold ordering and ranges', () => {
    const unordered = cloneRaw();
    nested(unordered, 'waterDepthM').safeMax = 2;
    expect(() => parseSafetyThresholds(unordered)).toThrow(/safeMax < buoyMax < warnMax/);

    const badSpeed = cloneRaw();
    nested(badSpeed, 'speedMultiplier').S2_Warn = 2;
    expect(() => parseSafetyThresholds(badSpeed)).toThrow(/speedMultiplier\.S2_Warn/);

    const badLife = cloneRaw();
    nested(badLife, 'life').lowThresholdRatio = 0;
    expect(() => parseSafetyThresholds(badLife)).toThrow(/lowThresholdRatio/);

    const badCooldown = cloneRaw();
    nested(badCooldown, 'encounter').cooldownMinSec = 400;
    expect(() => parseSafetyThresholds(badCooldown)).toThrow(/encounter cooldown/);
  });
});

describe('evalWaterSafety', () => {
  it('covers all depth boundaries', () => {
    expect(evalWaterSafety(0, false, config)).toBe(SafetyState.S0_Safe);
    expect(evalWaterSafety(0.59, false, config)).toBe(SafetyState.S0_Safe);
    expect(evalWaterSafety(0.6, false, config)).toBe(SafetyState.S1_Buoy);
    expect(evalWaterSafety(0.89, false, config)).toBe(SafetyState.S1_Buoy);
    expect(evalWaterSafety(0.9, false, config)).toBe(SafetyState.S2_Warn);
    expect(evalWaterSafety(1.29, false, config)).toBe(SafetyState.S2_Warn);
    expect(evalWaterSafety(1.3, false, config)).toBe(SafetyState.S3_Rescue);
    expect(evalWaterSafety(5, false, config)).toBe(SafetyState.S3_Rescue);
  });

  it('exempts S2 and S3 when hasDivingGear === true', () => {
    expect(evalWaterSafety(0.9, true, config)).toBe(SafetyState.S1_Buoy);
    expect(evalWaterSafety(1.29, true, config)).toBe(SafetyState.S1_Buoy);
    expect(evalWaterSafety(1.3, true, config)).toBe(SafetyState.S1_Buoy);
    expect(evalWaterSafety(1.3, false, config)).toBe(SafetyState.S3_Rescue);
  });

  it('rejects negative or non-finite depths', () => {
    expect(() => evalWaterSafety(-0.1, false, config)).toThrow(RangeError);
    expect(() => evalWaterSafety(Number.NaN, false, config)).toThrow(RangeError);
    expect(() => evalWaterSafety(Number.POSITIVE_INFINITY, false, config)).toThrow(RangeError);
  });

  it('maps every state to its name and speed multiplier key', () => {
    expect(safetyStateName(SafetyState.S0_Safe)).toBe('S0_Safe');
    expect(safetyStateName(SafetyState.S1_Buoy)).toBe('S1_Buoy');
    expect(safetyStateName(SafetyState.S2_Warn)).toBe('S2_Warn');
    expect(safetyStateName(SafetyState.S3_Rescue)).toBe('S3_Rescue');
    expect(speedMultiplierKeyForState(SafetyState.S0_Safe)).toBe('S0_Safe');
    expect(speedMultiplierKeyForState(SafetyState.S1_Buoy)).toBe('S1_Buoy');
    expect(speedMultiplierKeyForState(SafetyState.S2_Warn)).toBe('S2_Warn');
    expect(speedMultiplierKeyForState(SafetyState.S3_Rescue)).toBe('S3_Rescue');
  });
});

describe('SafetyStateMachine', () => {
  it('tracks state transitions, emits events and returns rescue to S0', () => {
    const eventBus = new FakeEventBus();
    const machine = new SafetyStateMachine(config, { eventBus });
    expect(machine.getCurrentState()).toBe(SafetyState.S0_Safe);
    expect(machine.evaluate(0.9, false)).toBe(SafetyState.S2_Warn);
    expect(machine.getSpeedMultiplier(SafetyState.S2_Warn)).toBe(0.55);
    expect(machine.getSpeedMultiplier(SafetyState.S0_Safe)).toBe(1);

    const safe = machine.update(0.3, false);
    expect(safe).toEqual({
      detectedState: SafetyState.S0_Safe,
      currentState: SafetyState.S0_Safe,
      speedMultiplier: 1,
      rescueTriggered: false,
    });
    expect(machine.getCurrentState()).toBe(SafetyState.S0_Safe);

    // 同一状态不重复广播 stateChanged
    machine.update(0.3, false);
    expect(
      eventBus.eventsOfType<SafetyStateChangedEvent>(SAFETY_EVENTS.stateChanged),
    ).toHaveLength(1);

    const warn = machine.update(1.0, false);
    expect(warn).toEqual({
      detectedState: SafetyState.S2_Warn,
      currentState: SafetyState.S2_Warn,
      speedMultiplier: 0.55,
      rescueTriggered: false,
    });

    const deep = machine.update(1.5, false);
    expect(deep).toEqual({
      detectedState: SafetyState.S3_Rescue,
      currentState: SafetyState.S0_Safe,
      speedMultiplier: 0,
      rescueTriggered: true,
    });
    expect(machine.getCurrentState()).toBe(SafetyState.S0_Safe);

    const stateEvents = eventBus.eventsOfType<SafetyStateChangedEvent>(
      SAFETY_EVENTS.stateChanged,
    );
    expect(stateEvents.map((event) => event.stateName)).toEqual([
      'S0_Safe',
      'S2_Warn',
      'S3_Rescue',
    ]);
    const rescueEvents = eventBus.eventsOfType<SafetyRescueEvent>(SAFETY_EVENTS.rescue);
    expect(rescueEvents).toEqual([
      {
        state: SafetyState.S3_Rescue,
        bubbleVfxCue: 'fx_bubble_rescue',
        autoReturnToS0: true,
        invulnerabilityMs: 1200,
      },
    ]);

    const safeAgain = machine.update(0.2, false);
    expect(safeAgain.currentState).toBe(SafetyState.S0_Safe);
    expect(
      eventBus.eventsOfType<SafetyStateChangedEvent>(SAFETY_EVENTS.stateChanged),
    ).toHaveLength(4);
  });

  it('keeps S3 when autoReturnToS0 is disabled and supports reset', () => {
    const noAutoReturn: SafetyThresholdsConfig = {
      ...config,
      rescue: { ...config.rescue, autoReturnToS0: false },
    };
    const machine = new SafetyStateMachine(noAutoReturn);
    const deep = machine.update(1.5, false);
    expect(deep.detectedState).toBe(SafetyState.S3_Rescue);
    expect(deep.currentState).toBe(SafetyState.S3_Rescue);
    expect(deep.rescueTriggered).toBe(false);
    expect(machine.getCurrentState()).toBe(SafetyState.S3_Rescue);
    expect(machine.getSpeedMultiplier()).toBe(0);

    machine.reset();
    expect(machine.getCurrentState()).toBe(SafetyState.S0_Safe);
    machine.update(0.2, false);
    expect(machine.getCurrentState()).toBe(SafetyState.S0_Safe);
  });

  it('exempts deep water with diving gear', () => {
    const machine = new SafetyStateMachine(config);
    const result = machine.update(1.5, true);
    expect(result.detectedState).toBe(SafetyState.S1_Buoy);
    expect(result.currentState).toBe(SafetyState.S1_Buoy);
    expect(result.speedMultiplier).toBe(1);
    expect(result.rescueTriggered).toBe(false);
  });
});
