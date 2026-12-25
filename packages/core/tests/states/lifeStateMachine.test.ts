import { beforeAll, describe, expect, it } from 'vitest';
import {
  LIFE_EVENTS,
  LifeStateMachine,
  type LifePresentationEvent,
} from '../../src/states/LifeStateMachine';
import { SuppressScope } from '../../src/states/SuppressScope';
import { FakeEventBus } from '../helpers/fakes';
import { loadSafetyThresholds } from '../helpers/safetyFixture';

let lowThresholdRatio = 0.3;

beforeAll(async () => {
  const config = await loadSafetyThresholds();
  lowThresholdRatio = config.life.lowThresholdRatio;
});

function createMachine(initialSatiety = 1, initialEnergy = 1) {
  const eventBus = new FakeEventBus();
  const suppressScope = new SuppressScope();
  const machine = new LifeStateMachine({
    eventBus,
    suppressScope,
    lowThresholdRatio,
    initialSatiety,
    initialEnergy,
  });
  return { machine, eventBus, suppressScope };
}

describe('LifeStateMachine', () => {
  it('exposes only semantic presentation, never hidden percentages', () => {
    const { machine } = createMachine();
    const presentation = machine.getPresentation();
    expect(presentation).toEqual({
      mood: 'content',
      directive: 'none',
      suppressed: false,
    });
    expect(Object.keys(presentation).sort()).toEqual(['directive', 'mood', 'suppressed']);
    expect(machine.isLow()).toBe(false);
  });

  it('maps low satiety / energy to anthropomorphic directives with dedupe', () => {
    const { machine, eventBus } = createMachine();
    expect(machine.setHiddenState(0.2, 0.8)?.directive).toBe('dog_brings_bowl');
    expect(machine.isLow()).toBe(true);
    expect(machine.setHiddenState(0.2, 0.8)).toBeNull();

    expect(machine.setHiddenState(0.8, 0.2)?.directive).toBe('yawn');
    expect(machine.setHiddenState(0.29, 0.8)?.directive).toBe('dog_brings_bowl');
    expect(machine.setHiddenState(0.1, 0.1)?.directive).toBe('chest_light_orange');
    expect(machine.getPresentation().mood).toBe('low_both');

    // 恰好 30% 不算“低于阈值”
    expect(machine.setHiddenState(0.3, 0.3)).toBeNull();
    expect(machine.isLow()).toBe(false);
    expect(machine.getPresentation().mood).toBe('content');
    // 恢复后有再次低值会重新广播
    expect(machine.setHiddenState(0.1, 0.1)?.directive).toBe('chest_light_orange');

    const events = eventBus.eventsOfType<LifePresentationEvent>(
      LIFE_EVENTS.presentation,
    );
    expect(events).toEqual([
      { mood: 'low_satiety', directive: 'dog_brings_bowl' },
      { mood: 'low_energy', directive: 'yawn' },
      { mood: 'low_satiety', directive: 'dog_brings_bowl' },
      { mood: 'low_both', directive: 'chest_light_orange' },
      { mood: 'low_both', directive: 'chest_light_orange' },
    ]);
    for (const event of events) {
      expect(Object.keys(event).sort()).toEqual(['directive', 'mood']);
      expect(JSON.stringify(event)).not.toMatch(/\d/);
    }
  });

  it('suppresses low-value events inside SuppressScope and publishes on release', () => {
    const { machine, eventBus, suppressScope } = createMachine();
    suppressScope.enter('grass_slide');
    expect(machine.setHiddenState(0.1, 0.1)).toBeNull();
    expect(machine.getPresentation().suppressed).toBe(true);
    expect(eventBus.eventsOfType(LIFE_EVENTS.presentation)).toEqual([]);

    suppressScope.exit('grass_slide');
    const events = eventBus.eventsOfType<LifePresentationEvent>(
      LIFE_EVENTS.presentation,
    );
    expect(events).toEqual([{ mood: 'low_both', directive: 'chest_light_orange' }]);

    // 已发布过的相同低值状态在未强制时不重复广播
    expect(machine.setHiddenState(0.1, 0.1)).toBeNull();
    expect(eventBus.eventsOfType(LIFE_EVENTS.presentation)).toHaveLength(1);
  });

  it('replays forced publish on scope change listener correctly', () => {
    const { machine, suppressScope, eventBus } = createMachine();
    suppressScope.enter('coaster');
    machine.setHiddenState(0.8, 0.2);
    suppressScope.exit('coaster');
    suppressScope.enter('micro_interaction');
    // 状态未变，但退出静默后会再发一次当前表现（提醒不丢）
    suppressScope.exit('micro_interaction');
    expect(eventBus.eventsOfType(LIFE_EVENTS.presentation)).toEqual([
      { mood: 'low_energy', directive: 'yawn' },
      { mood: 'low_energy', directive: 'yawn' },
    ]);
  });

  it('supports delta updates with clamping and validates finite inputs', () => {
    const { machine } = createMachine();
    const presentation = machine.applyDelta(-0.8, -0.1);
    expect(presentation?.directive).toBe('dog_brings_bowl');
    expect(machine.applyDelta(-5, -5)?.directive).toBe('chest_light_orange');
    expect(machine.applyDelta(5, 5)).toBeNull();
    expect(machine.isLow()).toBe(false);
    expect(machine.getPresentation().mood).toBe('content');
    expect(() => machine.applyDelta(Number.NaN, 0)).toThrow(RangeError);
    expect(() => machine.applyDelta(0, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => machine.setHiddenState(Number.NaN, 0.5)).toThrow(RangeError);
  });

  it('publishes a full halo on replenish even when suppressed', () => {
    const { machine, eventBus, suppressScope } = createMachine(0.1, 0.1);
    suppressScope.enter('grass_slide');
    expect(machine.setHiddenState(0.1, 0.1)).toBeNull();
    const result = machine.replenish();
    expect(result).toEqual({
      mood: 'replenished',
      directive: 'full_halo',
      suppressed: true,
    });
    expect(machine.isLow()).toBe(false);
    expect(machine.getPresentation()).toEqual({
      mood: 'content',
      directive: 'none',
      suppressed: true,
    });
    expect(eventBus.eventsOfType<LifePresentationEvent>(LIFE_EVENTS.presentation)).toEqual([
      { mood: 'replenished', directive: 'full_halo' },
    ]);
  });

  it('clamps initial values and validates the threshold ratio', () => {
    const high = createMachine(5, -2);
    expect(high.machine.isLow()).toBe(true);
    expect(high.machine.getPresentation().mood).toBe('low_energy');

    const eventBus = new FakeEventBus();
    const scope = new SuppressScope();
    expect(
      () =>
        new LifeStateMachine({
          eventBus,
          suppressScope: scope,
          lowThresholdRatio: 0,
        }),
    ).toThrow(RangeError);
    expect(
      () =>
        new LifeStateMachine({
          eventBus,
          suppressScope: scope,
          lowThresholdRatio: 1.5,
        }),
    ).toThrow(RangeError);
  });

  it('disposes subscriptions and stops emitting events', () => {
    const { machine, eventBus, suppressScope } = createMachine();
    suppressScope.enter('grass_slide');
    machine.setHiddenState(0.1, 0.1);
    machine.dispose();
    machine.dispose();
    suppressScope.exit('grass_slide');
    expect(eventBus.eventsOfType(LIFE_EVENTS.presentation)).toEqual([]);
    expect(machine.setHiddenState(0.1, 0.1)).toBeNull();
    const result = machine.replenish();
    expect(result.directive).toBe('full_halo');
    expect(eventBus.eventsOfType(LIFE_EVENTS.presentation)).toEqual([]);
  });
});
