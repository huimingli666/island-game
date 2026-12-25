import { beforeAll, describe, expect, it } from 'vitest';
import {
  CapsuleService,
  DiaryService,
  EncounterDirector,
  LIFE_EVENTS,
  LifeStateMachine,
  SafetyStateMachine,
  SuppressScope,
  evalWaterSafety,
  safetyStateName,
  speedMultiplierKeyForState,
  type LifePresentationEvent,
  type SafetyThresholdsConfig,
} from '../../src/states/index';
import { SafetyState } from '../../src/types/safety';
import { FakeClock, FakeEventBus, ScriptedRandom } from '../helpers/fakes';
import type {
  GoldenCapsuleCase,
  GoldenDiaryCase,
  GoldenEncounterCase,
  GoldenEvalSafetyCase,
  GoldenLifeCase,
  GoldenSafetyMachineCase,
  GoldenStateCase,
  GoldenStateFile,
  GoldenSuppressCase,
} from '../helpers/goldenTypes';
import { loadGoldenJson } from '../helpers/repoFiles';
import { loadSafetyThresholds } from '../helpers/safetyFixture';

let config: SafetyThresholdsConfig;

const SAFETY_BY_NAME: Record<string, SafetyState> = {
  S0_Safe: SafetyState.S0_Safe,
  S1_Buoy: SafetyState.S1_Buoy,
  S2_Warn: SafetyState.S2_Warn,
  S3_Rescue: SafetyState.S3_Rescue,
};

function safetyEnum(name: string): SafetyState {
  const state = SAFETY_BY_NAME[name];
  if (state === undefined) throw new Error(`Unknown SafetyState name: ${name}`);
  return state;
}

beforeAll(async () => {
  config = await loadSafetyThresholds();
});

function runEvalSafety(testCase: GoldenEvalSafetyCase): void {
  const state = evalWaterSafety(
    testCase.input.depthM,
    testCase.input.hasDivingGear,
    config,
  );
  expect(safetyStateName(state), testCase.caseId).toBe(testCase.expected.state);
  expect(state, testCase.caseId).toBe(testCase.expected.stateId);
  expect(state, testCase.caseId).toBe(safetyEnum(testCase.expected.state));
  expect(
    config.speedMultiplier[speedMultiplierKeyForState(state)],
    testCase.caseId,
  ).toBe(testCase.expected.speedMultiplier);
}

function runSafetyMachine(testCase: GoldenSafetyMachineCase): void {
  const machine = new SafetyStateMachine(config);
  const results = testCase.steps.map((step) => {
    const result = machine.update(step.depthM, step.hasDivingGear);
    return {
      detectedState: safetyStateName(result.detectedState),
      currentState: safetyStateName(result.currentState),
      speedMultiplier: result.speedMultiplier,
      rescueTriggered: result.rescueTriggered,
    };
  });
  expect(results, testCase.caseId).toEqual(testCase.expected);
}

function runSuppress(testCase: GoldenSuppressCase): void {
  const scope = new SuppressScope();
  const changeEvents: boolean[] = [];
  scope.onChange((active) => changeEvents.push(active));
  const activeAfterSteps: boolean[] = [];
  for (const step of testCase.steps) {
    if (step.action === 'enter') scope.enter(step.source);
    else scope.exit(step.source);
    activeAfterSteps.push(scope.isActive());
  }
  expect(activeAfterSteps, testCase.caseId).toEqual(testCase.expected.activeAfterSteps);
  expect(changeEvents, testCase.caseId).toEqual(testCase.expected.changeEvents);
  expect(scope.count, testCase.caseId).toBe(testCase.expected.finalCount);
}

function runLife(testCase: GoldenLifeCase): void {
  const eventBus = new FakeEventBus();
  const scope = new SuppressScope();
  const machine = new LifeStateMachine({
    eventBus,
    suppressScope: scope,
    lowThresholdRatio: testCase.input.lowThresholdRatio,
    initialSatiety: testCase.input.initialSatiety,
    initialEnergy: testCase.input.initialEnergy,
  });
  for (const step of testCase.steps) {
    switch (step.action) {
      case 'set':
        machine.setHiddenState(step.satiety, step.energy);
        break;
      case 'applyDelta':
        machine.applyDelta(step.satietyDelta, step.energyDelta);
        break;
      case 'enterSuppress':
        scope.enter(step.source);
        break;
      case 'exitSuppress':
        scope.exit(step.source);
        break;
      case 'replenish':
        machine.replenish();
        break;
    }
  }
  const events = eventBus
    .eventsOfType<LifePresentationEvent>(LIFE_EVENTS.presentation)
    .map((event) => ({ mood: event.mood, directive: event.directive }));
  expect(events, testCase.caseId).toEqual(testCase.expected.events);
  const finalPresentation = machine.getPresentation();
  expect(finalPresentation.mood, testCase.caseId).toBe(testCase.expected.finalMood);
  expect(finalPresentation.directive, testCase.caseId).toBe(
    testCase.expected.finalDirective,
  );
}

function runEncounter(testCase: GoldenEncounterCase): void {
  const thresholds: SafetyThresholdsConfig = {
    ...config,
    encounter: {
      cooldownMinSec: testCase.input.cooldownMinSec,
      cooldownMaxSec: testCase.input.cooldownMaxSec,
    },
  };
  const clock = new FakeClock(testCase.input.initialNowMs, 0);
  const scope = new SuppressScope();
  const director = new EncounterDirector({
    thresholds,
    clock,
    random: new ScriptedRandom(testCase.input.randomInts),
    suppressScope: scope,
  });
  const triggers: NonNullable<ReturnType<EncounterDirector['tick']>>[] = [];
  let suppressed = false;
  for (const step of testCase.steps) {
    if (step.suppress && !suppressed) {
      scope.enter('golden');
      suppressed = true;
    } else if (!step.suppress && suppressed) {
      scope.exit('golden');
      suppressed = false;
    }
    clock.advance(step.advanceMs);
    if (step.tick) {
      const command = director.tick();
      if (command) triggers.push(command);
    }
  }
  expect(triggers, testCase.caseId).toEqual(testCase.expected.triggers);
}

function runCapsule(testCase: GoldenCapsuleCase): void {
  const service = new CapsuleService(testCase.input.initialUnlocked);
  const stepResults: unknown[] = [];
  for (const step of testCase.steps) {
    if (step.action === 'unlock') {
      stepResults.push(service.unlock(step.capsuleId));
    } else {
      stepResults.push(
        service.validateSummon({
          capsuleId: step.capsuleId,
          desiredSpot: step.desiredSpot ?? testCase.input.desiredSpot,
          searchResults: testCase.input.searchResults,
        }),
      );
    }
  }
  expect(stepResults, testCase.caseId).toEqual(testCase.expected.stepResults);
  expect(service.getUnlockedCapsules(), testCase.caseId).toEqual(
    testCase.expected.finalUnlocked,
  );
}

function runDiary(testCase: GoldenDiaryCase): void {
  const clock = new FakeClock(0, testCase.input.startDayIndex);
  const diary = new DiaryService({
    clock,
    retentionDays: testCase.input.retentionDays,
  });
  for (const step of testCase.steps) {
    clock.setDay(step.dayIndex);
    for (const nodeId of step.recordLearning) diary.recordLearning(nodeId);
    if (step.recordSafetyHabit) diary.recordSafetyHabit();
    for (const snapshot of step.snapshots) diary.addSnapshotRef(snapshot);
  }
  const entries = diary.getEntries();
  expect(entries.length, testCase.caseId).toBe(testCase.expected.entryCount);
  expect(entries[0]?.dayIndex, testCase.caseId).toBe(
    testCase.expected.firstRetainedDayIndex,
  );
  expect(entries.at(-1)?.dayIndex, testCase.caseId).toBe(
    testCase.expected.lastRetainedDayIndex,
  );
  for (const absentDay of testCase.expected.absentDayIndexes) {
    expect(diary.getEntry(absentDay), `${testCase.caseId} day ${absentDay}`).toBeUndefined();
  }
  expect(diary.getTodaySummary(), testCase.caseId).toEqual(
    testCase.expected.todaySummary,
  );
  expect(diary.getCurrentSafetyHabitStreak(), testCase.caseId).toBe(
    testCase.expected.todaySummary.safetyHabitStreak,
  );
}

describe('tests/golden/state_cases.json', () => {
  it('runs every cross-language state case', async () => {
    const golden = await loadGoldenJson<GoldenStateFile>('state_cases.json');
    expect(golden.cases.length).toBeGreaterThanOrEqual(12);
    for (const testCase of golden.cases as GoldenStateCase[]) {
      switch (testCase.operation) {
        case 'evalWaterSafety':
          runEvalSafety(testCase);
          break;
        case 'safetyMachine':
          runSafetyMachine(testCase);
          break;
        case 'suppressScope':
          runSuppress(testCase);
          break;
        case 'life':
          runLife(testCase);
          break;
        case 'encounter':
          runEncounter(testCase);
          break;
        case 'capsule':
          runCapsule(testCase);
          break;
        case 'diary':
          runDiary(testCase);
          break;
      }
    }
  });
});
