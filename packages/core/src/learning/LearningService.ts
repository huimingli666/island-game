import type { IClock } from '../ports/IClock';
import type { IEventBus } from '../ports/IEventBus';
import type { IRandom } from '../ports/IRandom';
import type {
  AnswerPayload,
  DifficultyTier,
  HintAction,
  ILearningService,
  JudgeResult,
  LearningNodeReward,
  QuestionInstance,
} from '../types/learning';
import { matchKeywords } from './fuzzyMatch';
import { HintLadder, type HintEvaluation, type HintLadderConfig } from './HintLadder';
import { QuestionGenerator, type LearningNodeSource } from './QuestionGenerator';
import {
  SoftReviewQueue,
  type ReviewEntry,
  type ReviewIntervals,
  type ReviewOutcome,
} from './SoftReviewQueue';

/** 学习事件类型（载荷只含语义枚举 / 奖励配置，不含隐藏数值）。 */
export const LEARNING_EVENTS = {
  rewardGranted: 'learning.reward.granted',
  hintTriggered: 'learning.hint.triggered',
  reviewUpdated: 'learning.review.updated',
} as const;

export interface LearningRewardEvent {
  nodeId: string;
  tier: DifficultyTier;
  reward: LearningNodeReward;
}

export interface LearningHintEvent {
  nodeId: string;
  action: HintAction;
  trigger: 'miss' | 'hesitation';
}

export interface LearningReviewEvent {
  nodeId: string;
  outcome: ReviewOutcome;
  entry: ReviewEntry;
}

export interface LearningServiceOptions {
  nodes: LearningNodeSource;
  random: IRandom;
  clock: IClock;
  eventBus?: IEventBus;
  hintConfig?: Partial<HintLadderConfig>;
  reviewIntervals?: Partial<ReviewIntervals>;
}

interface RawJudgeOutcome {
  correct: boolean;
  matchedKeyword: string | null;
  similarity: number;
}

/**
 * 学习服务：串联出题（QuestionGenerator）、判定（模糊编辑距离 / 数值比较）、
 * 阶梯提示（HintLadder）、软性重练（SoftReviewQueue）与奖励事件。
 * 全程零红叉、零扣分、不锁关；随机数与时间全部由注入端口提供。
 */
export class LearningService implements ILearningService {
  private readonly generator: QuestionGenerator;
  private readonly ladder: HintLadder;
  private readonly review: SoftReviewQueue;
  private readonly clock: IClock;
  private readonly eventBus: IEventBus | undefined;

  constructor(options: LearningServiceOptions) {
    this.generator = new QuestionGenerator(options.nodes, options.random);
    this.ladder = new HintLadder(options.hintConfig);
    this.review = new SoftReviewQueue(options.reviewIntervals);
    this.clock = options.clock;
    this.eventBus = options.eventBus;
  }

  buildNext(nodeId: string, tier: DifficultyTier): QuestionInstance {
    // 新题开始时清空该节点的阶梯提示状态，避免上一题未命中计数污染新题。
    this.ladder.reset(nodeId);
    return this.generator.buildNext(nodeId, tier);
  }

  submitAnswer(question: QuestionInstance, input: AnswerPayload): JudgeResult {
    // 先确认节点存在，避免未知节点进入奖励 / 复习队列。
    const node = this.generator.getNode(question.nodeId);
    const outcome = judge(question, input);
    const missCount = outcome.correct ? question.attemptCount : question.attemptCount + 1;
    const dayIndex = this.clock.todayIndex();

    let hint: HintAction | null = null;
    let reward: LearningNodeReward | null = null;

    if (outcome.correct) {
      reward = { ...node.reward };
      this.ladder.reset(question.nodeId);
      const entry = this.review.recordOutcome(question.nodeId, 'hit', dayIndex);
      this.emitReview(question.nodeId, 'hit', entry);
      this.emitReward(question.nodeId, question.tier, reward);
    } else {
      this.ladder.setMissCount(question.nodeId, missCount);
      hint = this.ladder.evaluate(question, missCount).action;
      const entry = this.review.recordOutcome(question.nodeId, 'miss', dayIndex);
      this.emitReview(question.nodeId, 'miss', entry);
      this.emitHint(question.nodeId, hint, 'miss');
    }

    return {
      correct: outcome.correct,
      matchedKeyword: outcome.matchedKeyword,
      similarity: outcome.similarity,
      hint,
      reward,
      missCount,
    };
  }

  peekHint(question: QuestionInstance, missCount: number): HintAction {
    return this.ladder.peekHint(question, missCount);
  }

  /** 返回提示细节（含 glow_target 时缩小后的选项范围）。 */
  peekHintDetail(question: QuestionInstance, missCount: number): HintEvaluation {
    return this.ladder.evaluate(question, missCount);
  }

  /**
   * 累计本题犹豫时长（由 UI 的 6 秒计时器或测试驱动）。
   * 达到阈值后返回自动提示（不增加未命中次数），未达阈值返回 null。
   */
  trackHesitation(question: QuestionInstance, elapsedMs: number): HintEvaluation | null {
    const knownMisses = Math.max(this.ladder.getMissCount(question.nodeId), question.attemptCount);
    if (knownMisses > 0) {
      this.ladder.setMissCount(question.nodeId, knownMisses);
    }
    const evaluation = this.ladder.recordElapsed(question.nodeId, elapsedMs, question);
    if (evaluation) {
      this.emitHint(question.nodeId, evaluation.action, 'hesitation');
    }
    return evaluation;
  }

  /** 小金毛示范播放完成：复习队列退回 Box 1（+1 天重逢）并清空本题提示状态。 */
  completeDemo(nodeId: string): ReviewEntry {
    this.generator.getNode(nodeId);
    const dayIndex = this.clock.todayIndex();
    const entry = this.review.recordOutcome(nodeId, 'demo', dayIndex);
    this.ladder.reset(nodeId);
    this.emitReview(nodeId, 'demo', entry);
    return entry;
  }

  getReviewQueue(): SoftReviewQueue {
    return this.review;
  }

  getHintLadder(): HintLadder {
    return this.ladder;
  }

  getQuestionGenerator(): QuestionGenerator {
    return this.generator;
  }

  private emitReward(nodeId: string, tier: DifficultyTier, reward: LearningNodeReward): void {
    const payload: LearningRewardEvent = { nodeId, tier, reward: { ...reward } };
    this.eventBus?.emit(LEARNING_EVENTS.rewardGranted, payload);
  }

  private emitHint(nodeId: string, action: HintAction, trigger: 'miss' | 'hesitation'): void {
    const payload: LearningHintEvent = { nodeId, action, trigger };
    this.eventBus?.emit(LEARNING_EVENTS.hintTriggered, payload);
  }

  private emitReview(nodeId: string, outcome: ReviewOutcome, entry: ReviewEntry): void {
    const payload: LearningReviewEvent = { nodeId, outcome, entry: { ...entry } };
    this.eventBus?.emit(LEARNING_EVENTS.reviewUpdated, payload);
  }
}

function judge(question: QuestionInstance, input: AnswerPayload): RawJudgeOutcome {
  // 优先级：selectedValues > text > choiceIndex。
  if (input.selectedValues !== undefined) {
    const rawAnswer = question.params.answer;
    const numericAnswer =
      typeof rawAnswer === 'number'
        ? rawAnswer
        : typeof rawAnswer === 'string' && rawAnswer.trim() !== ''
          ? Number(rawAnswer)
          : Number.NaN;
    const sum = input.selectedValues.reduce((total, value) => total + value, 0);
    const correct = Number.isFinite(numericAnswer) && sum === numericAnswer;
    return { correct, matchedKeyword: null, similarity: correct ? 1 : 0 };
  }

  let text: string | undefined = input.text;
  if (text === undefined && input.choiceIndex !== undefined) {
    if (
      Number.isInteger(input.choiceIndex) &&
      input.choiceIndex >= 0 &&
      input.choiceIndex < question.choices.length
    ) {
      text = question.choices[input.choiceIndex];
    }
  }

  if (typeof text === 'string') {
    const result = matchKeywords(text, question.acceptKeywords, question.fuzzyThreshold);
    return {
      correct: result.matched,
      matchedKeyword: result.matchedKeyword,
      similarity: result.similarity,
    };
  }

  return { correct: false, matchedKeyword: null, similarity: 0 };
}
