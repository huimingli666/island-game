import type {
  DifficultyTier,
  HintAction,
  LearningNodeReward,
  QuestionInstance,
  UiComponentKind,
} from '../../src/types/learning';
import type { ReviewBox, ReviewOutcome } from '../../src/learning/SoftReviewQueue';

export interface GoldenQuestion extends QuestionInstance {}

export interface GoldenAnswerExpected {
  correct: boolean;
  matchedKeyword: string | null;
  similarity?: number;
  hint: HintAction | null;
  missCount: number;
  reward: LearningNodeReward | null;
}

export interface GoldenSeedCase {
  caseId: string;
  operation: 'submitAnswer' | 'peekHint';
  question: GoldenQuestion;
  input: {
    text?: string;
    choiceIndex?: number;
    missCount?: number;
  };
  expected: GoldenAnswerExpected | { hint: HintAction };
  note?: string;
}

export interface GoldenSeedFile {
  schemaVersion: number;
  contract: string;
  cases: GoldenSeedCase[];
}

export interface GoldenBuildNextCase {
  caseId: string;
  operation: 'buildNext';
  input: { nodeId: string; tier: DifficultyTier; seed: number };
  expected: { question: GoldenQuestion };
}

export interface GoldenSubmitCase {
  caseId: string;
  operation: 'submitAnswer';
  question: GoldenQuestion;
  input: {
    text?: string;
    choiceIndex?: number;
    selectedValues?: number[];
  };
  expected: GoldenAnswerExpected;
}

export interface GoldenHintCase {
  caseId: string;
  operation: 'peekHint';
  question: GoldenQuestion;
  input: { missCount: number };
  expected: { hint: HintAction; narrowedChoices: string[] | null };
}

export interface GoldenHesitationCase {
  caseId: string;
  operation: 'hesitation';
  question: GoldenQuestion;
  input: { hesitationThresholdMs: number; elapsedMsSequence: number[] };
  expected: { triggeredAtIndexes: number[]; actions: HintAction[] };
}

export interface GoldenReviewCase {
  caseId: string;
  operation: 'reviewSchedule';
  input: {
    steps: Array<{ nodeId: string; outcome: ReviewOutcome; dayIndex: number }>;
  };
  expected: {
    snapshot: Array<{ nodeId: string; box: ReviewBox; nextShowDay: number }>;
    dueAtDay7: string[];
    dueAtDay8: string[];
    dueAtDay9: string[];
  };
}

export interface GoldenFuzzyCase {
  caseId: string;
  operation: 'fuzzyMatch';
  input: { text: string; acceptKeywords: string[]; fuzzyThreshold: number };
  expected: { matched: boolean; matchedKeyword: string | null; similarity?: number };
}

export type GoldenLearningCase =
  | GoldenBuildNextCase
  | GoldenSubmitCase
  | GoldenHintCase
  | GoldenHesitationCase
  | GoldenReviewCase
  | GoldenFuzzyCase;

export interface GoldenLearningFile {
  schemaVersion: number;
  contract: string;
  cases: GoldenLearningCase[];
}

// ---- state_cases.json ----

export interface GoldenEvalSafetyCase {
  caseId: string;
  operation: 'evalWaterSafety';
  input: { depthM: number; hasDivingGear: boolean };
  expected: { state: string; stateId: number; speedMultiplier: number };
}

export interface GoldenSafetyMachineCase {
  caseId: string;
  operation: 'safetyMachine';
  steps: Array<{ depthM: number; hasDivingGear: boolean }>;
  expected: Array<{
    detectedState: string;
    currentState: string;
    speedMultiplier: number;
    rescueTriggered: boolean;
  }>;
}

export interface GoldenSuppressCase {
  caseId: string;
  operation: 'suppressScope';
  steps: Array<{ action: 'enter' | 'exit'; source: string }>;
  expected: { activeAfterSteps: boolean[]; changeEvents: boolean[]; finalCount: number };
}

export interface GoldenLifeCase {
  caseId: string;
  operation: 'life';
  input: { lowThresholdRatio: number; initialSatiety: number; initialEnergy: number };
  steps: Array<
    | { action: 'set'; satiety: number; energy: number }
    | { action: 'applyDelta'; satietyDelta: number; energyDelta: number }
    | { action: 'enterSuppress'; source: string }
    | { action: 'exitSuppress'; source: string }
    | { action: 'replenish' }
  >;
  expected: {
    events: Array<{ mood: string; directive: string }>;
    finalMood: string;
    finalDirective: string;
  };
}

export interface GoldenEncounterCase {
  caseId: string;
  operation: 'encounter';
  input: {
    cooldownMinSec: number;
    cooldownMaxSec: number;
    randomInts: number[];
    initialNowMs: number;
  };
  steps: Array<{ advanceMs: number; suppress: boolean; tick: boolean }>;
  expected: {
    triggers: Array<{ requestedAtMs: number; cooldownMs: number; nextEligibleAtMs: number }>;
  };
}

export interface GoldenCapsuleCase {
  caseId: string;
  operation: 'capsule';
  input: {
    initialUnlocked: string[];
    desiredSpot: { x: number; z: number; flatAndEmpty: boolean };
    searchResults: Array<{ x: number; z: number; flatAndEmpty: boolean }>;
  };
  steps: Array<{
    action: 'validateSummon' | 'unlock';
    capsuleId: string;
    desiredSpot?: { x: number; z: number; flatAndEmpty: boolean };
  }>;
  expected: {
    stepResults: unknown[];
    finalUnlocked: string[];
  };
}

export interface GoldenDiaryCase {
  caseId: string;
  operation: 'diary';
  input: { retentionDays: number; startDayIndex: number };
  steps: Array<{
    dayIndex: number;
    recordLearning: string[];
    recordSafetyHabit: boolean;
    snapshots: string[];
  }>;
  expected: {
    entryCount: number;
    firstRetainedDayIndex: number;
    lastRetainedDayIndex: number;
    absentDayIndexes: number[];
    todaySummary: {
      dayIndex: number;
      learnedCount: number;
      safetyHabitStreak: number;
      snapshotRefs: string[];
    };
  };
}

export type GoldenStateCase =
  | GoldenEvalSafetyCase
  | GoldenSafetyMachineCase
  | GoldenSuppressCase
  | GoldenLifeCase
  | GoldenEncounterCase
  | GoldenCapsuleCase
  | GoldenDiaryCase;

export interface GoldenStateFile {
  schemaVersion: number;
  contract: string;
  cases: GoldenStateCase[];
}
