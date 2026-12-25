import { beforeAll, describe, expect, it } from 'vitest';
import {
  LEARNING_EVENTS,
  LearningService,
  SeededRandom,
  type LearningHintEvent,
  type LearningReviewEvent,
  type LearningRewardEvent,
} from '../../src/learning/index';
import type {
  AnswerPayload,
  ILearningService,
  JudgeResult,
  LearningNodeReward,
  LearningNodeV2,
  QuestionInstance,
} from '../../src/types/learning';
import { FakeClock, FakeEventBus } from '../helpers/fakes';
import type {
  GoldenAnswerExpected,
  GoldenSeedCase,
  GoldenSeedFile,
} from '../helpers/goldenTypes';
import { loadAllContentNodes, loadGoldenJson } from '../helpers/repoFiles';

let nodes: LearningNodeV2[] = [];

beforeAll(async () => {
  nodes = await loadAllContentNodes<LearningNodeV2>();
});

function createService(
  options: {
    clock?: FakeClock;
    eventBus?: FakeEventBus;
    seed?: number;
    hintConfig?: { hesitationThresholdMs?: number; narrowedChoiceLimit?: number };
    reviewIntervals?: { 1?: number; 2?: number; 3?: number };
  } = {},
) {
  const clock = options.clock ?? new FakeClock(5000, 3);
  const eventBus = options.eventBus ?? new FakeEventBus();
  const service = new LearningService({
    nodes,
    random: new SeededRandom(options.seed ?? 1),
    clock,
    eventBus,
    hintConfig: options.hintConfig,
    reviewIntervals: options.reviewIntervals,
  });
  return { service, clock, eventBus };
}

function towerStarter(service: LearningService): QuestionInstance {
  return service.buildNext('tower_takeoff_en_01', 'starter_6_7');
}

function assertJudgeResult(
  question: QuestionInstance,
  result: JudgeResult,
  expected: GoldenAnswerExpected,
): void {
  expect(result.correct, `correct for ${question.nodeId}`).toBe(expected.correct);
  expect(result.matchedKeyword, `matchedKeyword for ${question.nodeId}`).toBe(
    expected.matchedKeyword,
  );
  expect(result.hint, `hint for ${question.nodeId}`).toBe(expected.hint);
  expect(result.missCount, `missCount for ${question.nodeId}`).toBe(expected.missCount);
  expect(result.reward, `reward for ${question.nodeId}`).toEqual(expected.reward);
  if (expected.similarity !== undefined) {
    expect(result.similarity).toBeCloseTo(expected.similarity, 6);
  }
  if (expected.correct) {
    expect(result.similarity).toBeGreaterThanOrEqual(question.fuzzyThreshold - 1e-9);
  } else if (expected.similarity === undefined) {
    expect(result.similarity).toBeLessThan(question.fuzzyThreshold + 1e-9);
  }
}

describe('LearningService', () => {
  it('grants rewards, emits events and schedules the review queue on a hit', () => {
    const eventBus = new FakeEventBus();
    const clock = new FakeClock(5000, 3);
    const { service } = createService({ clock, eventBus });
    const question = towerStarter(service);
    const result = service.submitAnswer(question, { text: '  READY ' });

    expect(result.correct).toBe(true);
    expect(result.matchedKeyword).toBe('ready');
    expect(result.similarity).toBe(1);
    expect(result.hint).toBeNull();
    expect(result.missCount).toBe(0);
    const expectedReward: LearningNodeReward = { star: 2, energy: 20, diaryTag: '完成塔台英语起飞' };
    expect(result.reward).toEqual(expectedReward);
    const node = service.getQuestionGenerator().getNode(question.nodeId);
    expect(result.reward).not.toBe(node.reward);

    const rewardEvents = eventBus.eventsOfType<LearningRewardEvent>(
      LEARNING_EVENTS.rewardGranted,
    );
    expect(rewardEvents).toEqual([
      { nodeId: 'tower_takeoff_en_01', tier: 'starter_6_7', reward: expectedReward },
    ]);
    const reviewEvents = eventBus.eventsOfType<LearningReviewEvent>(
      LEARNING_EVENTS.reviewUpdated,
    );
    expect(reviewEvents).toEqual([
      {
        nodeId: 'tower_takeoff_en_01',
        outcome: 'hit',
        entry: { nodeId: 'tower_takeoff_en_01', box: 2, nextShowDay: 4 },
      },
    ]);
    expect(service.getReviewQueue().getEntry('tower_takeoff_en_01')).toEqual({
      nodeId: 'tower_takeoff_en_01',
      box: 2,
      nextShowDay: 4,
    });
  });

  it('keeps zero-penalty misses and escalates glow_target -> dog_fetch_demo', () => {
    const eventBus = new FakeEventBus();
    const clock = new FakeClock(1000, 2);
    const { service } = createService({ clock, eventBus });
    const question = towerStarter(service);

    const first = service.submitAnswer(question, { text: 'banana' });
    expect(first.correct).toBe(false);
    expect(first.matchedKeyword).toBeNull();
    expect(first.hint).toBe('glow_target');
    expect(first.reward).toBeNull();
    expect(first.missCount).toBe(1);
    expect(first.similarity).toBeLessThan(question.fuzzyThreshold);
    expect(service.getReviewQueue().getEntry(question.nodeId)).toEqual({
      nodeId: question.nodeId,
      box: 1,
      nextShowDay: 3,
    });
    expect(
      eventBus.eventsOfType<LearningHintEvent>(LEARNING_EVENTS.hintTriggered),
    ).toEqual([{ nodeId: question.nodeId, action: 'glow_target', trigger: 'miss' }]);

    const second = service.submitAnswer(
      { ...question, attemptCount: 1 },
      { text: 'banana' },
    );
    expect(second.correct).toBe(false);
    expect(second.hint).toBe('dog_fetch_demo');
    expect(second.reward).toBeNull();
    expect(second.missCount).toBe(2);
    expect(service.getHintLadder().getMissCount(question.nodeId)).toBe(2);
    expect(
      eventBus
        .eventsOfType<LearningHintEvent>(LEARNING_EVENTS.hintTriggered)
        .map((event) => event.action),
    ).toEqual(['glow_target', 'dog_fetch_demo']);
  });

  it('resets the hint ladder when a new question starts', () => {
    const { service } = createService();
    const question = towerStarter(service);
    service.submitAnswer(question, { text: 'banana' });
    expect(service.getHintLadder().getMissCount(question.nodeId)).toBe(1);
    const next = towerStarter(service);
    expect(next.attemptCount).toBe(0);
    expect(service.getHintLadder().getMissCount(question.nodeId)).toBe(0);
  });

  it('judges drag_tray numeric answers and enforces answer precedence', () => {
    const { service } = createService();
    const question = service.buildNext('market_buy_apple_01', 'starter_6_7');
    const answer = Number(question.params.answer);

    const hit = service.submitAnswer(question, { selectedValues: [2, 2] }); // 4
    expect(hit.correct).toBe(answer === 4);
    expect(hit.matchedKeyword).toBeNull();
    expect(hit.similarity).toBe(hit.correct ? 1 : 0);

    // selectedValues 优先于 text：金额不对时即便文本给出答案也算未命中
    const precedenceMiss = service.submitAnswer(question, {
      selectedValues: [1],
      text: String(answer),
    });
    expect(precedenceMiss.correct).toBe(false);

    const stringAnswer = service.submitAnswer(
      { ...question, params: { answer: '6' } },
      { selectedValues: [1, 5] },
    );
    expect(stringAnswer.correct).toBe(true);
    expect(stringAnswer.similarity).toBe(1);

    const missingAnswer = service.submitAnswer(
      { ...question, params: {} },
      { selectedValues: [1, 5] },
    );
    expect(missingAnswer.correct).toBe(false);

    const blankAnswer = service.submitAnswer(
      { ...question, params: { answer: '   ' } },
      { selectedValues: [] },
    );
    expect(blankAnswer.correct).toBe(false);
  });

  it('handles text, choiceIndex, miss and precedence edge cases', () => {
    const { service } = createService();
    const question = towerStarter(service);

    const textWins = service.submitAnswer(question, { text: 'ready', choiceIndex: 1 });
    expect(textWins.correct).toBe(true);
    expect(textWins.matchedKeyword).toBe('ready');

    const choiceHit = service.submitAnswer(question, { choiceIndex: 1 });
    expect(choiceHit.correct).toBe(true);
    expect(choiceHit.matchedKeyword).toBe('go');

    const choiceOutOfRange = service.submitAnswer(question, { choiceIndex: 9 });
    expect(choiceOutOfRange.correct).toBe(false);
    expect(choiceOutOfRange.similarity).toBe(0);
    expect(choiceOutOfRange.hint).toBe('glow_target');
    expect(choiceOutOfRange.missCount).toBe(1);

    const negativeChoice = service.submitAnswer(question, { choiceIndex: -1 });
    expect(negativeChoice.correct).toBe(false);

    const emptyPayload = service.submitAnswer(question, {});
    expect(emptyPayload.correct).toBe(false);
    expect(emptyPayload.similarity).toBe(0);

    const emptyText = service.submitAnswer(question, { text: '' });
    expect(emptyText.correct).toBe(false);

    const fuzzy = service.submitAnswer(question, { text: 'tAKeof' });
    expect(fuzzy.correct).toBe(true);
    expect(fuzzy.matchedKeyword).toBe('takeoff');
  });

  it('exposes hint details with narrowed choices', () => {
    const { service } = createService();
    const question = service.buildNext('market_apple_pinyin_01', 'advanced_8_10');
    expect(service.peekHint(question, 1)).toBe('glow_target');
    const detail = service.peekHintDetail(question, 1);
    expect(detail.action).toBe('glow_target');
    expect(detail.narrowedChoices).toHaveLength(2);
    expect(detail.narrowedChoices).toContain('píng guǒ');
    expect(service.peekHint(question, 2)).toBe('dog_fetch_demo');
    expect(service.peekHintDetail(question, 2).narrowedChoices).toBeNull();
  });

  it('tracks hesitation and escalates after recorded misses', () => {
    const eventBus = new FakeEventBus();
    const { service } = createService({ eventBus });
    const question = towerStarter(service);

    expect(service.trackHesitation(question, 3000)).toBeNull();
    const triggered = service.trackHesitation(question, 3000);
    expect(triggered?.action).toBe('glow_target');
    expect(triggered?.trigger).toBe('hesitation');
    expect(triggered?.narrowedChoices).not.toBeNull();
    expect(
      eventBus.eventsOfType<LearningHintEvent>(LEARNING_EVENTS.hintTriggered),
    ).toEqual([
      { nodeId: question.nodeId, action: 'glow_target', trigger: 'hesitation' },
    ]);

    service.submitAnswer(question, { text: 'banana' });
    expect(service.trackHesitation(question, 6000)?.action).toBe('glow_target');
    service.submitAnswer({ ...question, attemptCount: 1 }, { text: 'banana' });
    const demo = service.trackHesitation(question, 6000);
    expect(demo?.action).toBe('dog_fetch_demo');
    expect(demo?.narrowedChoices).toBeNull();
  });

  it('adopts a higher attemptCount from the question when hesitation starts', () => {
    const { service } = createService();
    const question = { ...towerStarter(service), attemptCount: 2 };
    const evaluation = service.trackHesitation(question, 6000);
    expect(evaluation?.action).toBe('dog_fetch_demo');
  });

  it('supports custom hint thresholds and review intervals', () => {
    const { service } = createService({
      hintConfig: { hesitationThresholdMs: 1000, narrowedChoiceLimit: 1 },
      reviewIntervals: { 1: 3 },
      clock: new FakeClock(0, 0),
    });
    const question = service.buildNext('market_apple_pinyin_01', 'advanced_8_10');
    expect(service.trackHesitation(question, 999)).toBeNull();
    const evaluation = service.trackHesitation(question, 1);
    expect(evaluation?.action).toBe('glow_target');
    expect(evaluation?.narrowedChoices).toEqual(['píng guǒ']);

    const result = service.submitAnswer(question, { text: 'píng guǒ' });
    expect(result.correct).toBe(true);
    expect(service.getReviewQueue().getEntry(question.nodeId)).toEqual({
      nodeId: question.nodeId,
      box: 2,
      nextShowDay: 3,
    });
  });

  it('completes the dog demo by resetting review to Box 1 and clearing hints', () => {
    const eventBus = new FakeEventBus();
    const clock = new FakeClock(0, 4);
    const { service } = createService({ clock, eventBus });
    const question = towerStarter(service);
    service.submitAnswer(question, { text: 'ready' }); // Box 2, next day 5
    expect(service.getReviewQueue().getEntry(question.nodeId)?.box).toBe(2);
    service.submitAnswer(question, { text: 'banana' }); // Box 1, next day 5
    service.submitAnswer({ ...question, attemptCount: 1 }, { text: 'banana' });
    expect(service.getHintLadder().getMissCount(question.nodeId)).toBe(2);

    clock.setDay(5);
    const entry = service.completeDemo(question.nodeId);
    expect(entry).toEqual({ nodeId: question.nodeId, box: 1, nextShowDay: 6 });
    expect(service.getHintLadder().getMissCount(question.nodeId)).toBe(0);
    expect(
      eventBus
        .eventsOfType<LearningReviewEvent>(LEARNING_EVENTS.reviewUpdated)
        .at(-1),
    ).toEqual({
      nodeId: question.nodeId,
      outcome: 'demo',
      entry: { nodeId: question.nodeId, box: 1, nextShowDay: 6 },
    });
    expect(() => service.completeDemo('missing_node')).toThrow(/unknown nodeId/);
  });

  it('works without an event bus and rejects unknown nodes', () => {
    const service = new LearningService({
      nodes,
      random: new SeededRandom(2),
      clock: new FakeClock(0, 0),
    });
    const question = towerStarter(service);
    expect(service.submitAnswer(question, { text: 'ready' }).correct).toBe(true);
    expect(service.submitAnswer(question, { text: 'banana' }).hint).toBe('glow_target');
    expect(() => service.submitAnswer({ ...question, nodeId: 'missing' }, { text: 'x' })).toThrow(
      /unknown nodeId/,
    );
    expect(service.getReviewQueue()).toBeDefined();
    expect(service.getHintLadder()).toBeDefined();
    expect(service.getQuestionGenerator()).toBeDefined();
  });

  it('satisfies the ILearningService contract', () => {
    const { service } = createService();
    const contract: ILearningService = service;
    const question = contract.buildNext('tower_takeoff_en_01', 'starter_6_7');
    const answer: AnswerPayload = { text: 'ready' };
    expect(contract.submitAnswer(question, answer).correct).toBe(true);
    expect(contract.peekHint(question, 1)).toBe('glow_target');
  });

  it('replays every case of tests/golden/learning_seed.json', async () => {
    const golden = await loadGoldenJson<GoldenSeedFile>('learning_seed.json');
    expect(golden.cases.length).toBeGreaterThanOrEqual(8);
    for (const testCase of golden.cases as GoldenSeedCase[]) {
      const { service } = createService();
      const question = testCase.question;
      if (testCase.operation === 'submitAnswer') {
        const result = service.submitAnswer(question, testCase.input);
        assertJudgeResult(
          question,
          result,
          testCase.expected as GoldenAnswerExpected,
        );
      } else {
        const missCount = testCase.input.missCount ?? 0;
        expect(service.peekHint(question, missCount)).toBe(
          (testCase.expected as { hint: string }).hint,
        );
      }
    }
  });
});
