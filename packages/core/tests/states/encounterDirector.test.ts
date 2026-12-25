import { beforeAll, describe, expect, it } from 'vitest';
import {
  ENCOUNTER_EVENTS,
  EncounterDirector,
  type EncounterTriggerEvent,
} from '../../src/states/EncounterDirector';
import { SuppressScope } from '../../src/states/SuppressScope';
import type { SafetyThresholdsConfig } from '../../src/states/safetyConfig';
import { FakeClock, FakeEventBus, ScriptedRandom } from '../helpers/fakes';
import { loadSafetyThresholds } from '../helpers/safetyFixture';

let config: SafetyThresholdsConfig;

beforeAll(async () => {
  config = await loadSafetyThresholds();
});

describe('EncounterDirector', () => {
  it('waits for the configured cooldown, then emits trigger commands', () => {
    const clock = new FakeClock(1000, 0);
    const scope = new SuppressScope();
    const eventBus = new FakeEventBus();
    const director = new EncounterDirector({
      thresholds: config,
      clock,
      random: new ScriptedRandom([200, 300, 180]),
      suppressScope: scope,
      eventBus,
    });
    expect(director.getNextEligibleAtMs()).toBe(201000);
    expect(director.tick()).toBeNull();

    clock.setNow(200999);
    expect(director.tick()).toBeNull();

    clock.setNow(201000);
    const first = director.tick();
    expect(first).toEqual({
      requestedAtMs: 201000,
      cooldownMs: 300000,
      nextEligibleAtMs: 501000,
    });
    expect(director.getNextEligibleAtMs()).toBe(501000);
    const events = eventBus.eventsOfType<EncounterTriggerEvent>(
      ENCOUNTER_EVENTS.triggered,
    );
    expect(events).toEqual([{ command: first }]);
  });

  it('stays pending inside SuppressScope and triggers after release', () => {
    const clock = new FakeClock(1000, 0);
    const scope = new SuppressScope();
    const director = new EncounterDirector({
      thresholds: config,
      clock,
      random: new ScriptedRandom([200, 300]),
      suppressScope: scope,
    });
    clock.setNow(201000);
    scope.enter('grass_slide');
    scope.enter('coaster');
    expect(director.tick()).toBeNull();
    expect(director.getNextEligibleAtMs()).toBe(201000);
    scope.exit('grass_slide');
    expect(director.tick()).toBeNull();
    scope.exit('coaster');
    const command = director.tick();
    expect(command).toEqual({
      requestedAtMs: 201000,
      cooldownMs: 300000,
      nextEligibleAtMs: 501000,
    });
    expect(director.tick()).toBeNull();
  });

  it('resets the cooldown and validates configuration', () => {
    const clock = new FakeClock(5000, 0);
    const scope = new SuppressScope();
    const director = new EncounterDirector({
      thresholds: config,
      clock,
      random: new ScriptedRandom([200, 250]),
      suppressScope: scope,
    });
    expect(director.getNextEligibleAtMs()).toBe(205000);
    clock.setNow(700000);
    director.reset();
    expect(director.getNextEligibleAtMs()).toBe(950000);

    const invalidOrder: SafetyThresholdsConfig = {
      ...config,
      encounter: { cooldownMinSec: 300, cooldownMaxSec: 100 },
    };
    expect(
      () =>
        new EncounterDirector({
          thresholds: invalidOrder,
          clock,
          random: new ScriptedRandom(),
          suppressScope: scope,
        }),
    ).toThrow(RangeError);

    const negative: SafetyThresholdsConfig = {
      ...config,
      encounter: { cooldownMinSec: -1, cooldownMaxSec: 100 },
    };
    expect(
      () =>
        new EncounterDirector({
          thresholds: negative,
          clock,
          random: new ScriptedRandom(),
          suppressScope: scope,
        }),
    ).toThrow(RangeError);
  });

  it('floors fractional second bounds when sampling integer seconds', () => {
    const fractional: SafetyThresholdsConfig = {
      ...config,
      encounter: { cooldownMinSec: 180.9, cooldownMaxSec: 300.9 },
    };
    const clock = new FakeClock(0, 0);
    const director = new EncounterDirector({
      thresholds: fractional,
      clock,
      random: new ScriptedRandom([180]),
      suppressScope: new SuppressScope(),
    });
    expect(director.getNextEligibleAtMs()).toBe(180000);
  });
});
