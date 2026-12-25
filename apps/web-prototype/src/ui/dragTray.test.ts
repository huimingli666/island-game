import { describe, expect, it, vi } from 'vitest';
import { LearningService, SeededRandom } from '@island/core/learning';
import type { IClock } from '@island/core/ports';
import type { QuestionInstance } from '@island/core/types';
import { createDefaultLearningService, DEFAULT_LEARNING_NODES } from './learningContent';
import {
  DragTrayController,
  describeDragTrayQuestion,
  resolveCoinDenominations,
  resolveTargetAmount,
  suggestCoinCombination,
  type DragTrayRewardEvent,
} from './dragTray';

const fakeClock: IClock = { nowMs: () => 1_700_000_000_000, todayIndex: () => 20_000 };

function buildService(seed = 7): LearningService {
  return new LearningService({
    nodes: DEFAULT_LEARNING_NODES,
    random: new SeededRandom(seed),
    clock: fakeClock,
  });
}

function buildQuestion(
  learning: LearningService,
  nodeId = 'market_buy_apple_01',
  tier: QuestionInstance['tier'] = 'starter_6_7',
): QuestionInstance {
  return learning.buildNext(nodeId, tier);
}

function withParams(question: QuestionInstance, params: QuestionInstance['params']): QuestionInstance {
  return { ...question, params };
}

describe('coin combination solver', () => {
  it('finds the minimal coin combination for exact payment and change', () => {
    expect(suggestCoinCombination(6, [1, 2, 5])).toEqual([5, 1]);
    expect(suggestCoinCombination(9, [1, 2, 5])).toEqual([5, 2, 2]);
    expect(suggestCoinCombination(4, [1, 2, 5])).toEqual([2, 2]);
    expect(suggestCoinCombination(38, [1, 5, 10])).toEqual([10, 10, 10, 5, 1, 1, 1]);
    expect(suggestCoinCombination(0, [1, 2])).toEqual([]);
    expect(suggestCoinCombination(3, [2, 5])).toBeNull();
    expect(suggestCoinCombination(3, [])).toBeNull();
    for (const target of [1, 2, 5, 6, 10, 17, 38]) {
      const combo = suggestCoinCombination(target, [1, 5, 10]);
      expect(combo?.reduce((sum, coin) => sum + coin, 0)).toBe(target);
    }
  });

  it('parses coins and answer from QuestionInstance params', () => {
    const learning = buildService();
    const question = buildQuestion(learning);
    expect(resolveCoinDenominations(question)).toEqual([1, 2, 5]);
    expect(resolveTargetAmount(question)).toBe(question.params.answer);
    const parsed = describeDragTrayQuestion(question);
    expect(parsed.coins).toEqual([1, 2, 5]);
    expect(parsed.promptText).toContain('苹果');
    expect(resolveCoinDenominations(withParams(question, { coins: [5, 5, -1, 0, 2] }))).toEqual([5, 2]);
    expect(resolveTargetAmount(withParams(question, { answer: '7' }))).toBe(7);
    expect(resolveTargetAmount(withParams(question, {}))).toBeNull();
  });
});

describe('DragTrayController', () => {
  function setup(overrides: Partial<QuestionInstance> = {}) {
    const learning = buildService();
    const base = buildQuestion(learning);
    const question: QuestionInstance = {
      ...base,
      ...overrides,
      params: overrides.params ?? { ...base.params, answer: 6, coins: [1, 2, 5] },
    };
    const rewards: DragTrayRewardEvent[] = [];
    const controller = new DragTrayController({
      learning,
      question,
      onReward: (event) => rewards.push(event),
    });
    return { learning, question, controller, rewards };
  }

  it('loads content-driven prompt and [1,2,5] coins from market_buy_apple_01 starter', () => {
    const learning = createDefaultLearningService({ seed: 11 });
    const question = buildQuestion(learning);
    const controller = new DragTrayController({ learning, question });
    const snapshot = controller.snapshot;
    expect(snapshot.nodeId).toBe('market_buy_apple_01');
    expect(snapshot.coins).toEqual([1, 2, 5]);
    expect(snapshot.promptText).not.toContain('{');
    expect(snapshot.promptText.length).toBeGreaterThan(4);
    expect(snapshot.target).toBeGreaterThanOrEqual(2);
    expect(snapshot.target).toBeLessThanOrEqual(10);
    expect(snapshot.tray).toEqual([]);
    expect(snapshot.phase).toBe('answering');
    expect(snapshot.hintLevel).toBe('none');
    expect(snapshot.missCount).toBe(0);
  });

  it('adds, removes and clears real-denomination coins; rejects unknown coins', () => {
    const { controller } = setup();
    expect(controller.addCoin(5)).toBe(true);
    expect(controller.addCoin(1)).toBe(true);
    expect(controller.addCoin(100)).toBe(false);
    expect(controller.sum()).toBe(6);
    const snapshot = controller.snapshot;
    expect(snapshot.tray.map((coin) => coin.denomination)).toEqual([5, 1]);
    const firstId = snapshot.tray[0]!.id;
    expect(controller.removeCoin('missing')).toBe(false);
    expect(controller.removeCoin(firstId)).toBe(true);
    expect(controller.sum()).toBe(1);
    expect(controller.addCoin(2)).toBe(true);
    expect(controller.clearTray()).toBe(true);
    expect(controller.sum()).toBe(0);
    expect(controller.clearTray()).toBe(false);
  });

  it('first miss shows glow_target with highlighted target coins and never penalizes', () => {
    const { controller, rewards } = setup();
    controller.addCoin(1);
    const result = controller.submit();

    expect(result.judged.correct).toBe(false);
    expect(result.judged.hint).toBe('glow_target');
    expect(result.outcome).toBeNull();
    const snapshot = controller.snapshot;
    expect(snapshot.phase).toBe('answering');
    expect(snapshot.hintLevel).toBe('glow_target');
    expect(snapshot.missCount).toBe(1);
    expect(snapshot.attempts).toBe(1);
    expect(snapshot.correct).toBe(false);
    expect(snapshot.starsAwarded).toBe(0);
    expect(snapshot.rewarded).toBe(false);
    expect(rewards).toHaveLength(0);
    // 高亮硬币必须来自可用面额，且提示组合之和等于目标金额
    expect(snapshot.glowDenominations.length).toBeGreaterThan(0);
    for (const denomination of snapshot.glowDenominations) {
      expect(snapshot.coins).toContain(denomination);
    }
    expect(snapshot.hintCoins?.reduce((sum, coin) => sum + coin, 0)).toBe(6);
    // 未命中不扣硬币、不扣星星
    expect(snapshot.tray.map((coin) => coin.denomination)).toEqual([1]);
    expect(snapshot.starsAwarded).toBe(0);
    expect(snapshot.lastAction).toBe('submit');
  });

  it('auto-triggers glow_target after 6 seconds of hesitation without any miss', () => {
    const { controller } = setup();
    for (let second = 1; second <= 5; second += 1) {
      expect(controller.tick(1000)).toBeNull();
      expect(controller.snapshot.hintLevel).toBe('none');
    }
    const evaluation = controller.tick(1000);
    expect(evaluation?.action).toBe('glow_target');
    expect(evaluation?.trigger).toBe('hesitation');
    const snapshot = controller.snapshot;
    expect(snapshot.hintLevel).toBe('glow_target');
    expect(snapshot.lastAction).toBe('glow_hint');
    expect(snapshot.missCount).toBe(0);
    expect(snapshot.starsAwarded).toBe(0);
    expect(snapshot.elapsedMs).toBe(6000);
  });

  it('second miss triggers dog_fetch_demo, calls completeDemo, and auto-confirms the correct combination', () => {
    const { learning, controller, rewards } = setup();
    const completeDemoSpy = vi.spyOn(learning, 'completeDemo');
    controller.submit();
    expect(controller.snapshot.hintLevel).toBe('glow_target');

    const second = controller.submit();
    expect(second.judged.correct).toBe(false);
    expect(second.judged.hint).toBe('dog_fetch_demo');
    expect(controller.snapshot.hintLevel).toBe('dog_fetch_demo');
    expect(controller.snapshot.demoCoins).toEqual([5, 1]);
    expect(controller.snapshot.demoCoins?.reduce((sum, coin) => sum + coin, 0)).toBe(6);
    expect(completeDemoSpy).toHaveBeenCalledTimes(1);
    expect(completeDemoSpy).toHaveBeenCalledWith('market_buy_apple_01');
    expect(controller.isLocked).toBe(true);
    expect(controller.addCoin(2)).toBe(false);

    const outcome = controller.confirmDemo();
    expect(outcome).not.toBeNull();
    expect(outcome?.via).toBe('demo');
    expect(outcome?.correct).toBe(true);
    expect(outcome?.starsAwarded).toBe(2);
    expect(outcome?.selectedValues).toEqual([5, 1]);

    const snapshot = controller.snapshot;
    expect(snapshot.phase).toBe('correct');
    expect(snapshot.correct).toBe(true);
    expect(snapshot.demoUsed).toBe(true);
    expect(snapshot.demoCompleted).toBe(true);
    expect(snapshot.rewarded).toBe(true);
    expect(snapshot.starsAwarded).toBe(2);
    expect(snapshot.sum).toBe(6);
    expect(rewards).toHaveLength(1);
    expect(rewards[0]).toMatchObject({ nodeId: 'market_buy_apple_01', starsAwarded: 2, via: 'demo' });

    // 示范确认后不重复发星、不重复 completeDemo
    expect(controller.confirmDemo()).toBeNull();
    const after = controller.submit();
    expect(after.outcome).toBeNull();
    expect(controller.snapshot.starsAwarded).toBe(2);
    expect(rewards).toHaveLength(1);
    expect(completeDemoSpy).toHaveBeenCalledTimes(1);

    // 下一题：重置状态并换新题面
    const next = controller.nextQuestion();
    expect(next).not.toBeNull();
    expect(controller.snapshot.phase).toBe('answering');
    expect(controller.snapshot.tray).toEqual([]);
    expect(controller.snapshot.missCount).toBe(0);
    expect(controller.snapshot.hintLevel).toBe('none');
    expect(controller.snapshot.starsAwarded).toBe(0);
    expect(controller.snapshot.promptText).toBe(next?.promptText);
  });

  it('correct submission rewards stars once and supports next question', () => {
    const { controller, rewards } = setup({ params: { answer: 6, coins: [1, 2, 5] } });
    controller.addCoin(5);
    controller.addCoin(1);
    const result = controller.submit();
    expect(result.judged.correct).toBe(true);
    expect(result.outcome?.via).toBe('hit');
    expect(result.outcome?.starsAwarded).toBe(2);
    expect(result.snapshot.phase).toBe('correct');
    expect(result.snapshot.hintLevel).toBe('none');
    expect(result.snapshot.correct).toBe(true);
    expect(result.snapshot.demoUsed).toBe(false);
    expect(rewards).toHaveLength(1);
    expect(rewards[0]?.via).toBe('hit');

    // 再次提交幂等，不重复发星
    controller.submit();
    controller.submit();
    expect(controller.snapshot.starsAwarded).toBe(2);
    expect(rewards).toHaveLength(1);
    expect(controller.addCoin(2)).toBe(false);

    // 下一题由 buildNext 生成，学习服务已重置阶梯提示
    const next = controller.nextQuestion();
    expect(next?.nodeId).toBe('market_buy_apple_01');
    expect(controller.snapshot.phase).toBe('answering');
    expect(controller.snapshot.rewarded).toBe(false);
    expect(controller.nextQuestion()).toBeNull();
  });

  it('supports explicit "ask puppy for demo" at any time, awarding stars on confirm', () => {
    const { learning, controller, rewards } = setup();
    const completeDemoSpy = vi.spyOn(learning, 'completeDemo');
    const snapshot = controller.requestDemo();
    expect(snapshot.hintLevel).toBe('dog_fetch_demo');
    expect(snapshot.demoCoins).toEqual([5, 1]);
    expect(completeDemoSpy).toHaveBeenCalledTimes(1);
    // 演示期间犹豫计时不再叠加提示
    expect(controller.tick(10_000)).toBeNull();
    const outcome = controller.confirmDemo();
    expect(outcome?.via).toBe('demo');
    expect(outcome?.starsAwarded).toBe(2);
    expect(rewards).toHaveLength(1);
    expect(controller.snapshot.correct).toBe(true);
  });

  it('works for the advanced tier (make change from 50) with [1,5,10] coins', () => {
    const learning = buildService(3);
    const question = buildQuestion(learning, 'market_buy_apple_01', 'advanced_8_10');
    expect(question.params.coins).toEqual([1, 5, 10]);
    const target = Number(question.params.answer);
    expect(Number.isInteger(target)).toBe(true);
    expect(target).toBeGreaterThanOrEqual(10);
    expect(target).toBeLessThanOrEqual(38);
    const controller = new DragTrayController({ learning, question });
    expect(controller.submit().judged.hint).toBe('glow_target');
    expect(controller.submit().judged.hint).toBe('dog_fetch_demo');
    const outcome = controller.confirmDemo();
    expect(outcome?.starsAwarded).toBe(2);
    expect(controller.sum()).toBe(target);
    expect(controller.snapshot.demoCoins?.every((coin) => [1, 5, 10].includes(coin))).toBe(true);
  });

  it('never exposes any penalty / red-cross semantics on repeated misses', () => {
    const { controller } = setup();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      controller.addCoin(2);
      controller.addCoin(2);
      // 目标 6，两个 2 元 = 4，未命中
      const result = controller.submit();
      expect(result.judged.correct).toBe(false);
      expect(result.judged.reward).toBeNull();
      expect(controller.snapshot.starsAwarded).toBe(0);
      expect(controller.snapshot.tray.length).toBeGreaterThan(0);
    }
    expect(controller.snapshot.missCount).toBe(2);
    expect(controller.snapshot.hintLevel).toBe('dog_fetch_demo');
    // 不存在扣分 / 红叉类字段
    const keys = Object.keys(controller.snapshot);
    expect(keys.some((key) => /penalty|deduct|wrong|fail/i.test(key))).toBe(false);
  });

  it('falls back to glow_target safely when a target is not representable', () => {
    const learning = buildService(5);
    const base = buildQuestion(learning);
    const controller = new DragTrayController({
      learning,
      question: { ...base, params: { answer: 3, coins: [2, 5] } },
    });
    expect(controller.submit().judged.hint).toBe('glow_target');
    expect(controller.snapshot.glowDenominations).toEqual([2, 5]);
    const second = controller.submit();
    expect(second.judged.hint).toBe('dog_fetch_demo');
    // 无解时 enterDemo 退化为 glow_target，不抛错、不锁定
    expect(controller.snapshot.hintLevel).toBe('glow_target');
    expect(controller.confirmDemo()).toBeNull();
  });

  it('tracks hesitation with the injected threshold when learning has no trackHesitation', () => {
    const learning = buildService(9);
    const question = buildQuestion(learning);
    const minimalLearning = {
      buildNext: learning.buildNext.bind(learning),
      submitAnswer: learning.submitAnswer.bind(learning),
      peekHint: learning.peekHint.bind(learning),
      completeDemo: learning.completeDemo.bind(learning),
    };
    const controller = new DragTrayController({
      learning: minimalLearning,
      question,
      hesitationThresholdMs: 1500,
    });
    expect(controller.tick(1000)).toBeNull();
    expect(controller.snapshot.hintLevel).toBe('none');
    const evaluation = controller.tick(500);
    expect(evaluation?.action).toBe('glow_target');
    expect(controller.snapshot.hintLevel).toBe('glow_target');
  });
});
