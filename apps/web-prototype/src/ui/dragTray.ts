/**
 * DragTray 纯逻辑状态机（T14）：
 * - 真实面额硬币（来自 QuestionInstance.params.coins）拖入托盘求和，提交给 LearningService.submitAnswer；
 * - 未命中不出红叉、不扣分、不减少星星：
 *   第 1 次未命中 → glow_target（呼吸光晕 + 高亮可用的目标硬币）；
 *   第 2 次未命中 → dog_fetch_demo（小金毛示范并自动确认正确硬币组合，调用 completeDemo）；
 * - 犹豫 6 秒（默认阈值，可由 LearningService 配置覆盖）自动触发同样的提示；
 * - 命中或示范确认后奖励星星（每道题只发一次），可进入下一题；
 * - 时间全部来自 tick(deltaMs) 累加，组件用 setInterval / fake timers 驱动，逻辑内不用定时器。
 */

import type { HintEvaluation } from '@island/core/learning';
import type {
  DifficultyTier,
  HintAction,
  ILearningService,
  JudgeResult,
  LearningNodeReward,
  LearningNodeV2,
  QuestionInstance,
} from '@island/core/types';

export const DEFAULT_HESITATION_THRESHOLD_MS = 6000;

export type DragTrayPhase = 'answering' | 'correct';

/** none：无提示；glow_target：呼吸光晕；dog_fetch_demo：小金毛示范中/待确认。 */
export type DragTrayHintLevel = 'none' | 'glow_target' | 'dog_fetch_demo';

export type DragTrayLastAction =
  | 'idle'
  | 'add_coin'
  | 'remove_coin'
  | 'clear'
  | 'submit'
  | 'glow_hint'
  | 'demo'
  | 'confirm_demo'
  | 'next_question';

export interface TrayCoin {
  id: string;
  denomination: number;
}

export interface DragTraySnapshot {
  nodeId: string;
  tier: DifficultyTier;
  /** 题面文案（来自 QuestionInstance.promptText / 题库 JSON）。 */
  promptText: string;
  promptVoiceKey: string;
  /** 可拖拽的硬币面额（去重、正整数）。 */
  coins: readonly number[];
  tray: readonly TrayCoin[];
  sum: number;
  /** 目标金额（仅供逻辑与测试；UI 不直接展示答案数值）。 */
  target: number | null;
  phase: DragTrayPhase;
  hintLevel: DragTrayHintLevel;
  /** glow_target / dog_fetch_demo 提示的硬币组合（含重复面额）。 */
  hintCoins: readonly number[] | null;
  /** 需要在硬币面板上呼吸发光的硬币面额（去重）。 */
  glowDenominations: readonly number[];
  /** 小金毛示范的正确硬币组合（含重复面额）。 */
  demoCoins: readonly number[] | null;
  /** 累计未命中次数（不扣分）。 */
  missCount: number;
  /** 已提交次数。 */
  attempts: number;
  /** 当前这轮犹豫累计毫秒（展示/调试用）。 */
  hesitationMs: number;
  elapsedMs: number;
  correct: boolean;
  demoUsed: boolean;
  demoCompleted: boolean;
  rewarded: boolean;
  starsAwarded: number;
  lastAction: DragTrayLastAction;
}

export interface DragTrayOutcome {
  nodeId: string;
  correct: true;
  via: 'hit' | 'demo';
  reward: LearningNodeReward | null;
  starsAwarded: number;
  selectedValues: readonly number[];
}

export interface DragTraySubmitResult {
  judged: JudgeResult;
  outcome: DragTrayOutcome | null;
  snapshot: DragTraySnapshot;
}

export interface DragTrayRewardEvent {
  nodeId: string;
  reward: LearningNodeReward;
  starsAwarded: number;
  via: 'hit' | 'demo';
}

/** DragTrayModal 的 complete 事件载荷。 */
export interface DragTrayCompletePayload {
  nodeId: string;
  via: 'hit' | 'demo';
  starsAwarded: number;
  reward: LearningNodeReward | null;
  demoUsed: boolean;
  selectedValues: readonly number[];
  promptText: string;
}

/** DragTray 需要的 LearningService 能力（LearningService 实例天然满足）。 */
export interface DragTrayLearning extends ILearningService {
  completeDemo(nodeId: string): unknown;
  trackHesitation?(question: QuestionInstance, elapsedMs: number): HintEvaluation | null;
  peekHintDetail?(question: QuestionInstance, missCount: number): HintEvaluation;
  getQuestionGenerator?(): { getNode(nodeId: string): LearningNodeV2 };
}

export interface DragTrayControllerDeps {
  learning: DragTrayLearning;
  question: QuestionInstance;
  tier?: DifficultyTier;
  /** 命中 / 示范确认时回调（调用方据此把星星写入 UiStore）。 */
  onReward?: (event: DragTrayRewardEvent) => void;
  hesitationThresholdMs?: number;
  nowMs?: () => number;
}

/** 从 params.coins 解析可拖拽面额（去重、正整数，保持 JSON 中的顺序）。 */
export function resolveCoinDenominations(question: QuestionInstance): number[] {
  const raw = question.params.coins;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const result: number[] = [];
  for (const value of raw as readonly unknown[]) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue;
    const denomination = Math.round(value);
    if (denomination <= 0 || seen.has(denomination)) continue;
    seen.add(denomination);
    result.push(denomination);
  }
  return result;
}

/** 从 params.answer 解析目标金额；无法解析时返回 null。 */
export function resolveTargetAmount(question: QuestionInstance): number | null {
  const raw = question.params.answer;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const value = Number(raw);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

/**
 * 用最少的硬币凑出目标金额（无解返回 null）。
 * 例：suggestCoinCombination(6, [1,2,5]) → [5,1]；suggestCoinCombination(38, [1,5,10]) → [10,10,10,5,1,1,1]。
 */
export function suggestCoinCombination(target: number, coins: readonly number[]): number[] | null {
  if (!Number.isFinite(target) || target < 0) return null;
  const amountTarget = Math.round(target);
  if (amountTarget === 0) return [];
  const denominations = [...new Set(coins.filter((coin) => Number.isInteger(coin) && coin > 0))].sort(
    (left, right) => right - left,
  );
  if (denominations.length === 0) return null;

  const minCoins = new Array<number>(amountTarget + 1).fill(Number.POSITIVE_INFINITY);
  const chosen = new Array<number>(amountTarget + 1).fill(-1);
  minCoins[0] = 0;
  for (let amount = 1; amount <= amountTarget; amount += 1) {
    for (const coin of denominations) {
      if (coin > amount) continue;
      const previous = minCoins[amount - coin] ?? Number.POSITIVE_INFINITY;
      if (previous + 1 < (minCoins[amount] ?? Number.POSITIVE_INFINITY)) {
        minCoins[amount] = previous + 1;
        chosen[amount] = coin;
      }
    }
  }
  if (!Number.isFinite(minCoins[amountTarget] ?? Number.POSITIVE_INFINITY)) return null;

  const combination: number[] = [];
  let remaining = amountTarget;
  let guard = 0;
  while (remaining > 0 && guard <= amountTarget) {
    const coin = chosen[remaining] ?? -1;
    if (coin <= 0) return null;
    combination.push(coin);
    remaining -= coin;
    guard += 1;
  }
  return remaining === 0 ? combination : null;
}

/**
 * DragTray 控制器：不触碰 DOM / 定时器，交互由组件转发调用。
 */
export class DragTrayController {
  private readonly learning: DragTrayLearning;
  private readonly onReward: ((event: DragTrayRewardEvent) => void) | undefined;
  private readonly hesitationThresholdMs: number;
  private readonly nowMs: () => number;

  private question: QuestionInstance;
  private tier: DifficultyTier;
  private coinDenominations: number[];
  private targetAmount: number | null;
  private tray: TrayCoin[] = [];
  private nextCoinId = 1;

  private phase: DragTrayPhase = 'answering';
  private hintLevel: DragTrayHintLevel = 'none';
  private hintCoins: number[] | null = null;
  private glowDenominations: number[] = [];
  private demoCoins: number[] | null = null;
  private missCount = 0;
  private attempts = 0;
  private hesitationMs = 0;
  private elapsedMs = 0;
  private correct = false;
  private demoUsed = false;
  private demoCompleted = false;
  private rewarded = false;
  private starsAwarded = 0;
  private lastAction: DragTrayLastAction = 'idle';
  private lastOutcome: DragTrayOutcome | null = null;
  private readonly createdAtMs: number;

  constructor(deps: DragTrayControllerDeps) {
    this.learning = deps.learning;
    this.onReward = deps.onReward;
    this.question = deps.question;
    this.tier = deps.tier ?? deps.question.tier;
    this.hesitationThresholdMs = Math.max(
      1,
      deps.hesitationThresholdMs ?? DEFAULT_HESITATION_THRESHOLD_MS,
    );
    this.nowMs = deps.nowMs ?? (() => Date.now());
    this.createdAtMs = this.nowMs();
    this.coinDenominations = resolveCoinDenominations(deps.question);
    this.targetAmount = resolveTargetAmount(deps.question);
  }

  // ---------------- 只读状态 ----------------

  get snapshot(): DragTraySnapshot {
    return {
      nodeId: this.question.nodeId,
      tier: this.tier,
      promptText: this.question.promptText,
      promptVoiceKey: this.question.promptVoiceKey,
      coins: [...this.coinDenominations],
      tray: this.tray.map((coin) => ({ ...coin })),
      sum: this.sum(),
      target: this.targetAmount,
      phase: this.phase,
      hintLevel: this.hintLevel,
      hintCoins: this.hintCoins ? [...this.hintCoins] : null,
      glowDenominations: [...this.glowDenominations],
      demoCoins: this.demoCoins ? [...this.demoCoins] : null,
      missCount: this.missCount,
      attempts: this.attempts,
      hesitationMs: this.hesitationMs,
      elapsedMs: this.elapsedMs,
      correct: this.correct,
      demoUsed: this.demoUsed,
      demoCompleted: this.demoCompleted,
      rewarded: this.rewarded,
      starsAwarded: this.starsAwarded,
      lastAction: this.lastAction,
    };
  }

  get currentQuestion(): QuestionInstance {
    return this.question;
  }

  get currentOutcome(): DragTrayOutcome | null {
    return this.lastOutcome ? { ...this.lastOutcome, selectedValues: [...this.lastOutcome.selectedValues] } : null;
  }

  get isLocked(): boolean {
    return this.phase === 'correct' || this.hintLevel === 'dog_fetch_demo';
  }

  sum(): number {
    return this.tray.reduce((total, coin) => total + coin.denomination, 0);
  }

  // ---------------- 硬币操作 ----------------

  /** 放入一枚硬币；已通关或小金毛示范期间锁定，未知面额忽略。 */
  addCoin(denomination: number): boolean {
    if (this.isLocked) return false;
    if (!this.coinDenominations.includes(denomination)) return false;
    this.tray.push({ id: `coin-${this.nextCoinId}`, denomination });
    this.nextCoinId += 1;
    this.lastAction = 'add_coin';
    return true;
  }

  /** 从托盘移除指定硬币（按 id）。 */
  removeCoin(coinId: string): boolean {
    if (this.isLocked) return false;
    const index = this.tray.findIndex((coin) => coin.id === coinId);
    if (index < 0) return false;
    this.tray.splice(index, 1);
    this.lastAction = 'remove_coin';
    return true;
  }

  /** 移除托盘最后一枚硬币（键盘 / 快捷撤销）。 */
  removeLastCoin(): boolean {
    const last = this.tray[this.tray.length - 1];
    if (!last) return false;
    return this.removeCoin(last.id);
  }

  clearTray(): boolean {
    if (this.isLocked || this.tray.length === 0) return false;
    this.tray = [];
    this.lastAction = 'clear';
    return true;
  }

  // ---------------- 提交 / 提示 / 示范 ----------------

  /** 把托盘里的硬币提交给 LearningService 判定。未命中无红叉、不扣分。 */
  submit(): DragTraySubmitResult {
    if (this.phase === 'correct') {
      // 已通关：幂等返回最后一次结果，不重复发星。
      const judged: JudgeResult = {
        correct: true,
        matchedKeyword: null,
        similarity: 1,
        hint: null,
        reward: this.lastOutcome?.reward ?? null,
        missCount: this.missCount,
      };
      return { judged, outcome: null, snapshot: this.snapshot };
    }
    if (this.hintLevel === 'dog_fetch_demo') {
      // 示范待确认期间提交视为确认示范，避免重复扣判。
      const outcome = this.confirmDemo();
      const judged: JudgeResult = {
        correct: true,
        matchedKeyword: null,
        similarity: 1,
        hint: null,
        reward: outcome?.reward ?? null,
        missCount: this.missCount,
      };
      return { judged, outcome: null, snapshot: this.snapshot };
    }

    const selectedValues = this.tray.map((coin) => coin.denomination);
    const attemptQuestion: QuestionInstance = { ...this.question, attemptCount: this.missCount };
    const judged = this.learning.submitAnswer(attemptQuestion, {
      selectedValues,
      elapsedMs: this.elapsedMs,
    });
    this.attempts += 1;
    this.lastAction = 'submit';

    if (judged.correct) {
      this.phase = 'correct';
      this.correct = true;
      this.hintLevel = 'none';
      this.hintCoins = null;
      this.glowDenominations = [];
      this.demoCoins = null;
      const outcome = this.award(judged.reward, 'hit', selectedValues);
      return { judged, outcome, snapshot: this.snapshot };
    }

    // 未命中：累计次数（Hupper 无上限、不扣分、不扣星），按阶梯给提示。
    this.missCount = judged.missCount;
    const hint: HintAction | null = judged.hint;
    if (hint === 'dog_fetch_demo') {
      this.enterDemo();
    } else {
      this.enterGlowHint();
      this.lastAction = 'submit';
    }
    return { judged, outcome: null, snapshot: this.snapshot };
  }

  /**
   * 犹豫计时推进（毫秒）。累计到阈值后自动触发提示：
   * - 未命中次数 < 2 时触发 glow_target；
   * - 已第 2 次未命中时触发 dog_fetch_demo。
   * 命中 / 通关后忽略。
   */
  tick(deltaMs: number): HintEvaluation | null {
    if (this.phase === 'correct') return null;
    if (!Number.isFinite(deltaMs) || deltaMs <= 0) return null;
    this.elapsedMs += deltaMs;
    this.hesitationMs += deltaMs;

    if (this.hintLevel === 'dog_fetch_demo') return null;

    let evaluation: HintEvaluation | null = null;
    if (typeof this.learning.trackHesitation === 'function') {
      evaluation = this.learning.trackHesitation(this.question, deltaMs);
    } else if (this.hesitationMs >= this.hesitationThresholdMs) {
      this.hesitationMs = 0;
      const action: HintAction = this.missCount >= 2 ? 'dog_fetch_demo' : 'glow_target';
      evaluation = { action, narrowedChoices: null, trigger: 'hesitation' };
    }
    if (!evaluation) return null;

    if (evaluation.action === 'dog_fetch_demo') {
      this.enterDemo();
    } else {
      this.enterGlowHint();
      this.lastAction = 'glow_hint';
    }
    return evaluation;
  }

  /** 家长 / 孩子主动请求小金毛示范（随时可用，零压力兜底）。 */
  requestDemo(): DragTraySnapshot {
    if (this.phase === 'correct') return this.snapshot;
    this.enterDemo();
    return this.snapshot;
  }

  /**
   * 确认小金毛示范：把正确硬币组合放入托盘并通关、奖励星星（每题仅一次）。
   * 仅在 demo 提示状态有效，否则返回 null。
   */
  confirmDemo(): DragTrayOutcome | null {
    if (this.phase === 'correct' || this.hintLevel !== 'dog_fetch_demo' || this.demoCoins === null) {
      return null;
    }
    const demoCoins = [...this.demoCoins];
    this.tray = demoCoins.map((denomination, index) => ({
      id: `demo-${index + 1}`,
      denomination,
    }));
    this.phase = 'correct';
    this.correct = true;
    this.demoUsed = true;
    this.hintLevel = 'none';
    this.hintCoins = null;
    this.glowDenominations = [];
    this.lastAction = 'confirm_demo';
    this.demoCoins = demoCoins;
    const reward = this.resolveNodeReward();
    const outcome = this.award(reward, 'demo', demoCoins);
    return outcome;
  }

  /** 命中 / 示范确认后开启下一题（调用 buildNext 重置该节点阶梯提示）。 */
  nextQuestion(): QuestionInstance | null {
    if (this.phase !== 'correct') return null;
    const next = this.learning.buildNext(this.question.nodeId, this.tier);
    this.loadQuestion(next, this.tier);
    return next;
  }

  /** 替换当前题目（例如外部切换了 nodeId / tier）并重置全部交互状态。 */
  loadQuestion(question: QuestionInstance, tier?: DifficultyTier): void {
    this.question = question;
    this.tier = tier ?? question.tier;
    this.coinDenominations = resolveCoinDenominations(question);
    this.targetAmount = resolveTargetAmount(question);
    this.tray = [];
    this.nextCoinId = 1;
    this.phase = 'answering';
    this.hintLevel = 'none';
    this.hintCoins = null;
    this.glowDenominations = [];
    this.demoCoins = null;
    this.missCount = 0;
    this.attempts = 0;
    this.hesitationMs = 0;
    this.elapsedMs = 0;
    this.correct = false;
    this.demoUsed = false;
    this.demoCompleted = false;
    this.rewarded = false;
    this.starsAwarded = 0;
    this.lastAction = 'next_question';
    this.lastOutcome = null;
  }

  // ---------------- 内部 ----------------

  private enterGlowHint(): void {
    this.hintLevel = 'glow_target';
    const combo = this.targetAmount === null
      ? null
      : suggestCoinCombination(this.targetAmount, this.coinDenominations);
    this.hintCoins = combo;
    this.glowDenominations = combo
      ? [...new Set(combo)].sort((left, right) => left - right)
      : [...this.coinDenominations];
    this.lastAction = 'glow_hint';
  }

  private enterDemo(): void {
    if (this.hintLevel === 'dog_fetch_demo' && this.demoCompleted) return;
    const combo = this.targetAmount === null
      ? null
      : suggestCoinCombination(this.targetAmount, this.coinDenominations);
    if (combo === null) {
      // 数据异常时退化为 glow_target，绝不阻断或报错。
      this.enterGlowHint();
      return;
    }
    this.hintLevel = 'dog_fetch_demo';
    this.hintCoins = combo;
    this.demoCoins = combo;
    this.glowDenominations = [];
    this.lastAction = 'demo';
    if (!this.demoCompleted) {
      // 标记隔日复现并重置阶梯提示；小金毛示范 = 温柔兜底，不扣分。
      this.learning.completeDemo(this.question.nodeId);
      this.demoCompleted = true;
    }
  }

  private resolveNodeReward(): LearningNodeReward | null {
    try {
      const node = this.learning.getQuestionGenerator?.().getNode(this.question.nodeId);
      return node ? { ...node.reward } : null;
    } catch {
      return null;
    }
  }

  private award(
    reward: LearningNodeReward | null,
    via: 'hit' | 'demo',
    selectedValues: readonly number[],
  ): DragTrayOutcome {
    let starsForThis = 0;
    let grantedReward: LearningNodeReward | null = reward ? { ...reward } : null;
    if (grantedReward && !this.rewarded) {
      this.rewarded = true;
      starsForThis = Math.max(0, Math.floor(grantedReward.star));
      this.starsAwarded += starsForThis;
      this.onReward?.({
        nodeId: this.question.nodeId,
        reward: { ...grantedReward },
        starsAwarded: starsForThis,
        via,
      });
    }
    const outcome: DragTrayOutcome = {
      nodeId: this.question.nodeId,
      correct: true,
      via,
      reward: grantedReward,
      starsAwarded: starsForThis,
      selectedValues: [...selectedValues],
    };
    this.lastOutcome = outcome;
    return outcome;
  }
}

/** 便捷导出：当前题目对应的目标字段与面额（供 UI 在创建 controller 前渲染）。 */
export function describeDragTrayQuestion(question: QuestionInstance): {
  coins: number[];
  target: number | null;
  promptText: string;
} {
  return {
    coins: resolveCoinDenominations(question),
    target: resolveTargetAmount(question),
    promptText: question.promptText,
  };
}

export { DEFAULT_HESITATION_THRESHOLD_MS as DRAG_TRAY_HESITATION_THRESHOLD_MS };
