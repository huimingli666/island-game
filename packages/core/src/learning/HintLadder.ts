import type { HintAction, QuestionInstance } from '../types/learning';
import { matchKeywords } from './fuzzyMatch';

/**
 * 提示阶梯默认配置（与 GDD V1.3 / TDD 一致，可由调用方覆盖注入）：
 * - 第 1 次未命中：glow_target（并缩小选项范围）；
 * - 第 2 次未命中：dog_fetch_demo（小金毛示范）；
 * - 犹豫达到阈值（默认 6000ms）自动触发提示。
 */
export interface HintLadderConfig {
  steps: readonly HintAction[];
  hesitationThresholdMs: number;
  narrowedChoiceLimit: number;
}

export const DEFAULT_HINT_STEPS: readonly HintAction[] = ['glow_target', 'dog_fetch_demo'];
export const DEFAULT_HESITATION_THRESHOLD_MS = 6000;
export const DEFAULT_NARROWED_CHOICE_LIMIT = 2;

export type HintTrigger = 'miss' | 'hesitation';

export interface HintEvaluation {
  action: HintAction;
  /** 仅 glow_target 时返回缩小后的选项范围；dog_fetch_demo 为 null。 */
  narrowedChoices: string[] | null;
  trigger: HintTrigger;
}

/**
 * 阶梯提示器：记录每个节点的未命中次数与犹豫计时，全程零红叉、零扣分。
 * 选择范围收窄不改变正确答案，只减少干扰项。
 */
export class HintLadder {
  private readonly steps: readonly HintAction[];
  private readonly hesitationThresholdMs: number;
  private readonly narrowedChoiceLimit: number;
  private readonly missCounts = new Map<string, number>();
  private readonly hesitationMs = new Map<string, number>();

  constructor(config: Partial<HintLadderConfig> = {}) {
    this.steps =
      config.steps && config.steps.length > 0 ? [...config.steps] : [...DEFAULT_HINT_STEPS];
    this.hesitationThresholdMs = config.hesitationThresholdMs ?? DEFAULT_HESITATION_THRESHOLD_MS;
    this.narrowedChoiceLimit = config.narrowedChoiceLimit ?? DEFAULT_NARROWED_CHOICE_LIMIT;
    if (!(this.hesitationThresholdMs > 0)) {
      throw new RangeError('HintLadder: hesitationThresholdMs must be > 0');
    }
    if (!Number.isInteger(this.narrowedChoiceLimit) || this.narrowedChoiceLimit < 1) {
      throw new RangeError('HintLadder: narrowedChoiceLimit must be an integer >= 1');
    }
  }

  get hesitationThreshold(): number {
    return this.hesitationThresholdMs;
  }

  getMissCount(nodeId: string): number {
    return this.missCounts.get(nodeId) ?? 0;
  }

  getHesitationMs(nodeId: string): number {
    return this.hesitationMs.get(nodeId) ?? 0;
  }

  /** 同步当前题目的累计未命中次数（0 表示清除）。 */
  setMissCount(nodeId: string, missCount: number): void {
    if (missCount <= 0) {
      this.missCounts.delete(nodeId);
    } else {
      this.missCounts.set(nodeId, missCount);
    }
  }

  /** 记录一次未命中，返回累计次数；不产生任何扣分状态。 */
  recordMiss(nodeId: string): number {
    const next = this.getMissCount(nodeId) + 1;
    this.missCounts.set(nodeId, next);
    return next;
  }

  /** 命中或开启新题时清除未命中与犹豫计时。 */
  reset(nodeId: string): void {
    this.missCounts.delete(nodeId);
    this.hesitationMs.delete(nodeId);
  }

  /** 根据未命中次数选择提示动作（1 次 → 首步，2 次及以上 → 次步）。 */
  stepFor(missCount: number): HintAction {
    const index = missCount >= 2 && this.steps.length > 1 ? 1 : 0;
    const action = this.steps[index] ?? this.steps[0];
    if (!action) {
      throw new Error('HintLadder: at least one hint step is required');
    }
    return action;
  }

  evaluate(
    question: QuestionInstance,
    missCount: number,
    trigger: HintTrigger = 'miss',
  ): HintEvaluation {
    const action = this.stepFor(missCount);
    return {
      action,
      narrowedChoices: action === 'glow_target' ? this.narrowChoices(question) : null,
      trigger,
    };
  }

  /** 仅返回动作（ILearningService.peekHint 契约）。 */
  peekHint(question: QuestionInstance, missCount: number): HintAction {
    return this.evaluate(question, missCount).action;
  }

  /**
   * 缩小选项范围：保留匹配 acceptKeywords 的选项，再按原顺序补入干扰项，
   * 最多保留 narrowedChoiceLimit 个，并保持原相对顺序。
   */
  narrowChoices(question: QuestionInstance): string[] {
    const choices = question.choices;
    if (choices.length <= 1) return [...choices];
    const limit = Math.min(choices.length, this.narrowedChoiceLimit);
    const correct: string[] = [];
    const distractors: string[] = [];

    for (const choice of choices) {
      if (matchKeywords(choice, question.acceptKeywords, question.fuzzyThreshold).matched) {
        correct.push(choice);
      } else {
        distractors.push(choice);
      }
    }

    const selected = new Set<string>();
    for (const choice of correct) {
      if (selected.size < limit) selected.add(choice);
    }
    for (const choice of distractors) {
      if (selected.size < limit) selected.add(choice);
    }
    return choices.filter((choice) => selected.has(choice));
  }

  /**
   * 累计犹豫计时；达到阈值时重置计时并返回自动提示（不增加未命中次数）。
   * 未达阈值返回 null。
   */
  recordElapsed(
    nodeId: string,
    elapsedMs: number,
    question: QuestionInstance,
  ): HintEvaluation | null {
    if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) {
      return null;
    }
    const total = this.getHesitationMs(nodeId) + elapsedMs;
    if (total < this.hesitationThresholdMs) {
      this.hesitationMs.set(nodeId, total);
      return null;
    }
    this.hesitationMs.set(nodeId, 0);
    const effectiveMissCount = Math.max(1, this.getMissCount(nodeId));
    return this.evaluate(question, effectiveMissCount, 'hesitation');
  }
}
