import { beforeAll, describe, expect, it } from 'vitest';
import {
  HintLadder,
  LearningService,
  SeededRandom,
  SoftReviewQueue,
  QuestionGenerator,
  matchKeywords,
} from '../../src/learning/index';
import type {
  HintAction,
  LearningNodeV2,
  QuestionInstance,
} from '../../src/types/learning';
import type {
  GoldenAnswerExpected,
  GoldenBuildNextCase,
  GoldenFuzzyCase,
  GoldenHesitationCase,
  GoldenHintCase,
  GoldenLearningCase,
  GoldenLearningFile,
  GoldenReviewCase,
  GoldenSubmitCase,
} from '../helpers/goldenTypes';
import { FakeClock } from '../helpers/fakes';
import { loadAllContentNodes, loadGoldenJson } from '../helpers/repoFiles';

let nodes: LearningNodeV2[] = [];

beforeAll(async () => {
  nodes = await loadAllContentNodes<LearningNodeV2>();
});

function runBuildNext(testCase: GoldenBuildNextCase): void {
  const generator = new QuestionGenerator(nodes, new SeededRandom(testCase.input.seed));
  const question = generator.buildNext(testCase.input.nodeId, testCase.input.tier);
  expect(question).toEqual(testCase.expected.question);
}

function runSubmit(testCase: GoldenSubmitCase): void {
  const service = new LearningService({
    nodes,
    random: new SeededRandom(1),
    clock: new FakeClock(0, 0),
  });
  const result = service.submitAnswer(testCase.question, testCase.input);
  const expected: GoldenAnswerExpected = testCase.expected;
  expect(result.correct, testCase.caseId).toBe(expected.correct);
  expect(result.matchedKeyword, testCase.caseId).toBe(expected.matchedKeyword);
  expect(result.hint, testCase.caseId).toBe(expected.hint);
  expect(result.missCount, testCase.caseId).toBe(expected.missCount);
  expect(result.reward, testCase.caseId).toEqual(expected.reward);
  if (expected.similarity !== undefined) {
    expect(result.similarity, testCase.caseId).toBeCloseTo(expected.similarity, 6);
  }
}

function runPeekHint(testCase: GoldenHintCase): void {
  const ladder = new HintLadder();
  const evaluation = ladder.evaluate(testCase.question, testCase.input.missCount);
  expect(evaluation.action, testCase.caseId).toBe(testCase.expected.hint);
  expect(evaluation.narrowedChoices, testCase.caseId).toEqual(
    testCase.expected.narrowedChoices,
  );
}

function runHesitation(testCase: GoldenHesitationCase): void {
  const ladder = new HintLadder({
    hesitationThresholdMs: testCase.input.hesitationThresholdMs,
  });
  const question: QuestionInstance = testCase.question;
  const triggeredAtIndexes: number[] = [];
  const actions: HintAction[] = [];
  testCase.input.elapsedMsSequence.forEach((elapsedMs, index) => {
    const evaluation = ladder.recordElapsed(question.nodeId, elapsedMs, question);
    if (evaluation) {
      triggeredAtIndexes.push(index);
      actions.push(evaluation.action);
    }
  });
  expect(triggeredAtIndexes, testCase.caseId).toEqual(
    testCase.expected.triggeredAtIndexes,
  );
  expect(actions, testCase.caseId).toEqual(testCase.expected.actions);
}

function runReview(testCase: GoldenReviewCase): void {
  const queue = new SoftReviewQueue();
  for (const step of testCase.input.steps) {
    queue.recordOutcome(step.nodeId, step.outcome, step.dayIndex);
  }
  expect(queue.snapshot(), testCase.caseId).toEqual(testCase.expected.snapshot);
  expect(queue.dueNodeIds(7), testCase.caseId).toEqual(testCase.expected.dueAtDay7);
  expect(queue.dueNodeIds(8), testCase.caseId).toEqual(testCase.expected.dueAtDay8);
  expect(queue.dueNodeIds(9), testCase.caseId).toEqual(testCase.expected.dueAtDay9);
}

function runFuzzy(testCase: GoldenFuzzyCase): void {
  const result = matchKeywords(
    testCase.input.text,
    testCase.input.acceptKeywords,
    testCase.input.fuzzyThreshold,
  );
  expect(result.matched, testCase.caseId).toBe(testCase.expected.matched);
  expect(result.matchedKeyword, testCase.caseId).toBe(testCase.expected.matchedKeyword);
  if (testCase.expected.similarity !== undefined) {
    expect(result.similarity, testCase.caseId).toBeCloseTo(testCase.expected.similarity, 6);
  }
}

describe('tests/golden/learning_cases.json', () => {
  it('contains at least 12 cross-language cases and all assertions pass', async () => {
    const golden = await loadGoldenJson<GoldenLearningFile>('learning_cases.json');
    expect(golden.cases.length).toBeGreaterThanOrEqual(12);
    for (const testCase of golden.cases as GoldenLearningCase[]) {
      switch (testCase.operation) {
        case 'buildNext':
          runBuildNext(testCase);
          break;
        case 'submitAnswer':
          runSubmit(testCase);
          break;
        case 'peekHint':
          runPeekHint(testCase);
          break;
        case 'hesitation':
          runHesitation(testCase);
          break;
        case 'reviewSchedule':
          runReview(testCase);
          break;
        case 'fuzzyMatch':
          runFuzzy(testCase);
          break;
      }
    }
  });
});
