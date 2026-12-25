/**
 * ScannerEye 纯逻辑（T13）：
 * - 从题库 JSON 派生扫描目标（assets.target）与词条标签（汉字 / 拼音 / 英文）；
 *   同一目标（如 SM_Market_Apple）的多个学科节点会并列成一张立体标签卡；
 * - 组件与测试都不硬编码任何词条文案，全部来自 LearningNodeV2；
 * - ScannerController 封装“朗读 / 选择 / 小金毛示范 → 记录图鉴 + 奖励星星”的零压力流程：
 *   答错只给 glow_target 提示（无红叉、不扣星），第 2 次未命中给 dog_fetch_demo 示范。
 */

import { matchKeywords } from '@island/core/learning';
import type {
  DifficultyTier,
  HintAction,
  ILearningService,
  AnswerPayload,
  JudgeResult,
  LearningNodeReward,
  LearningNodeV2,
  QuestionInstance,
  Subject,
} from '@island/core/types';
import type { UiStore } from './uiState';

export type ScannerLearning = ILearningService & {
  completeDemo(nodeId: string): unknown;
};

export interface ScannerLabel {
  nodeId: string;
  targetName: string;
  subject: Subject;
  /** 词条文字（汉字 / 拼音 / 英文），派生自节点 choices 与 acceptKeywords。 */
  word: string;
  promptByTier: Record<DifficultyTier, string>;
  promptVoiceByTier: Record<DifficultyTier, string>;
  choicesByTier: Record<DifficultyTier, string[]>;
  acceptKeywords: readonly string[];
  fuzzyThreshold: number;
  reward: LearningNodeReward;
  hintLadder: readonly HintAction[];
}

export interface ScannerTarget {
  targetName: string;
  labels: ScannerLabel[];
}

export interface ScannerCardInfo {
  targetName: string;
  /** 汉字 / 拼音 / 英文（无对应节点时为空字符串）。 */
  hanzi: string;
  pinyin: string;
  english: string;
  /** 按展示顺序排好的全部标签（含其他学科）。 */
  labels: ScannerLabel[];
  tier: DifficultyTier;
  /** 当前档位的题面提示（来自 JSON promptText）。 */
  prompts: Partial<Record<string, string>>;
}

export interface ScannerFeedback {
  nodeId: string;
  targetName: string;
  subject: Subject;
  word: string;
  correct: boolean;
  hint: HintAction | null;
  /** 本次是否首次收录图鉴。 */
  isNew: boolean;
  /** 本次奖励的星星数（仅首次收录时 > 0）。 */
  starsAwarded: number;
  reward: LearningNodeReward | null;
  /** 累计未命中次数（用于阶梯提示，不扣分）。 */
  attemptCount: number;
  usedDemo: boolean;
}

const SUBJECT_ORDER: Record<Subject, number> = {
  hanzi: 0,
  pinyin: 1,
  english: 2,
  safety: 3,
  math: 4,
};

export const SUBJECT_BADGE: Record<Subject, string> = {
  hanzi: '汉字',
  pinyin: '拼音',
  english: 'English',
  safety: '安全',
  math: '数学',
};

const TIER_ORDER: readonly DifficultyTier[] = ['starter_6_7', 'advanced_8_10'];

function normalizeNodes(
  source: readonly LearningNodeV2[] | Readonly<Record<string, LearningNodeV2>> | ReadonlyMap<string, LearningNodeV2>,
): LearningNodeV2[] {
  if (source instanceof Map) return [...source.values()];
  if (Array.isArray(source)) return [...(source as readonly LearningNodeV2[])];
  return Object.values(source as Readonly<Record<string, LearningNodeV2>>);
}

function isPlaceholder(text: string): boolean {
  return /^\{[a-zA-Z0-9_]+\}$/.test(text.trim());
}

/**
 * 从节点的 choices 中找出命中 acceptKeywords 的正确词条；
 * 没有 choices 时回退到 acceptKeywords（排除 {placeholder}）。
 */
export function deriveScannerWord(node: LearningNodeV2): string {
  for (const tierName of TIER_ORDER) {
    const choices = node.tier[tierName]?.choices ?? [];
    for (const choice of choices) {
      if (matchKeywords(choice, node.acceptKeywords, node.fuzzyThreshold).matched) {
        return choice;
      }
    }
  }
  for (const tierName of TIER_ORDER) {
    const firstChoice = node.tier[tierName]?.choices?.[0];
    if (firstChoice) return firstChoice;
  }
  for (const keyword of node.acceptKeywords) {
    if (!isPlaceholder(keyword)) return keyword;
  }
  return node.nodeId;
}

/** 派生扫描目标列表（仅 uiComponent === 'scanner' 的节点）。 */
export function deriveScannerTargets(
  source: readonly LearningNodeV2[] | Readonly<Record<string, LearningNodeV2>> | ReadonlyMap<string, LearningNodeV2>,
): ScannerTarget[] {
  const byTarget = new Map<string, ScannerLabel[]>();
  for (const node of normalizeNodes(source)) {
    if (node.uiComponent !== 'scanner') continue;
    const targetName = node.assets.target ?? node.nodeId;
    const starter = node.tier.starter_6_7;
    const advanced = node.tier.advanced_8_10;
    const label: ScannerLabel = {
      nodeId: node.nodeId,
      targetName,
      subject: node.subject,
      word: deriveScannerWord(node),
      promptByTier: {
        starter_6_7: starter?.promptText ?? '',
        advanced_8_10: advanced?.promptText ?? '',
      },
      promptVoiceByTier: {
        starter_6_7: starter?.promptVoice ?? node.assets.voice,
        advanced_8_10: advanced?.promptVoice ?? node.assets.voice,
      },
      choicesByTier: {
        starter_6_7: [...(starter?.choices ?? [])],
        advanced_8_10: [...(advanced?.choices ?? [])],
      },
      acceptKeywords: [...node.acceptKeywords],
      fuzzyThreshold: node.fuzzyThreshold,
      reward: { ...node.reward },
      hintLadder: [...node.hintLadder],
    };
    const existing = byTarget.get(targetName);
    if (existing) existing.push(label);
    else byTarget.set(targetName, [label]);
  }

  return [...byTarget.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([targetName, labels]) => ({
      targetName,
      labels: labels.sort((left, right) => {
        const bySubject = SUBJECT_ORDER[left.subject] - SUBJECT_ORDER[right.subject];
        return bySubject !== 0 ? bySubject : left.nodeId.localeCompare(right.nodeId);
      }),
    }));
}

export function findScannerTarget(targets: readonly ScannerTarget[], targetName: string): ScannerTarget | undefined {
  return targets.find((target) => target.targetName === targetName);
}

/** 组装某个目标在指定档位下的立体标签卡数据。 */
export function buildScannerCard(target: ScannerTarget, tier: DifficultyTier): ScannerCardInfo {
  const prompts: Partial<Record<string, string>> = {};
  let hanzi = '';
  let pinyin = '';
  let english = '';
  for (const label of target.labels) {
    prompts[label.nodeId] = label.promptByTier[tier] ?? '';
    if (label.subject === 'hanzi' && !hanzi) hanzi = label.word;
    else if (label.subject === 'pinyin' && !pinyin) pinyin = label.word;
    else if (label.subject === 'english' && !english) english = label.word;
  }
  return {
    targetName: target.targetName,
    hanzi,
    pinyin,
    english,
    labels: target.labels.map((label) => ({
      ...label,
      choicesByTier: {
        starter_6_7: [...label.choicesByTier.starter_6_7],
        advanced_8_10: [...label.choicesByTier.advanced_8_10],
      },
    })),
    tier,
    prompts,
  };
}

export interface ScannerControllerDeps {
  targets: readonly ScannerTarget[];
  learning: ScannerLearning;
  store: Pick<UiStore, 'hasCodex' | 'recordCodex' | 'addStars'>;
  tier?: DifficultyTier;
  /** 注入时钟（毫秒）用于图鉴收录时间；缺省为 Date.now（UI 层允许）。 */
  nowMs?: () => number;
}

export class ScannerController {
  readonly targets: readonly ScannerTarget[];
  private readonly learning: ScannerLearning;
  private readonly store: Pick<UiStore, 'hasCodex' | 'recordCodex' | 'addStars'>;
  private readonly nowMs: () => number;
  private tier: DifficultyTier;
  private activeTargetName: string | null = null;
  private readonly questions = new Map<string, QuestionInstance>();
  private readonly attempts = new Map<string, number>();

  constructor(deps: ScannerControllerDeps) {
    this.targets = [...deps.targets];
    this.learning = deps.learning;
    this.store = deps.store;
    this.tier = deps.tier ?? 'starter_6_7';
    this.nowMs = deps.nowMs ?? (() => Date.now());
  }

  get activeTarget(): string | null {
    return this.activeTargetName;
  }

  get currentTier(): DifficultyTier {
    return this.tier;
  }

  setTier(tier: DifficultyTier): void {
    if (this.tier === tier) return;
    this.tier = tier;
    this.questions.clear();
    this.attempts.clear();
  }

  /** 打开某个扫描目标；未知 / 空目标安全返回 null（不抛错、不显示卡片）。 */
  open(targetName: string | null | undefined): ScannerCardInfo | null {
    if (!targetName) {
      this.activeTargetName = null;
      return null;
    }
    const target = findScannerTarget(this.targets, targetName);
    if (!target) {
      this.activeTargetName = null;
      return null;
    }
    this.activeTargetName = targetName;
    return buildScannerCard(target, this.tier);
  }

  close(): void {
    this.activeTargetName = null;
  }

  getCard(): ScannerCardInfo | null {
    if (!this.activeTargetName) return null;
    const target = findScannerTarget(this.targets, this.activeTargetName);
    if (!target) return null;
    return buildScannerCard(target, this.tier);
  }

  getActiveTarget(): ScannerTarget | null {
    if (!this.activeTargetName) return null;
    return findScannerTarget(this.targets, this.activeTargetName) ?? null;
  }

  getLabel(nodeId: string): ScannerLabel | undefined {
    for (const target of this.targets) {
      const label = target.labels.find((item) => item.nodeId === nodeId);
      if (label) return label;
    }
    return undefined;
  }

  getQuestion(nodeId: string): QuestionInstance {
    const cached = this.questions.get(nodeId);
    if (cached) return cached;
    const question = this.learning.buildNext(nodeId, this.tier);
    this.questions.set(nodeId, question);
    return question;
  }

  /** 首次扫描 / 朗读：以正确词条提交，命中后收录图鉴并奖励星星（首次收录才发星）。 */
  read(nodeId: string, atMs?: number): ScannerFeedback | null {
    const label = this.getLabel(nodeId);
    if (!label) return null;
    return this.submit(label, { text: label.word }, atMs);
  }

  /** 兜底点选：答对收录并发星；答错只给阶梯提示，无红叉、不扣星。 */
  choose(nodeId: string, choiceIndex: number, atMs?: number): ScannerFeedback | null {
    const label = this.getLabel(nodeId);
    if (!label) return null;
    return this.submit(label, { choiceIndex }, atMs);
  }

  /** 小金毛示范：调用 LearningService.completeDemo，并收录图鉴 + 奖励星星（首次收录）。 */
  demo(nodeId: string, atMs?: number): ScannerFeedback | null {
    const label = this.getLabel(nodeId);
    if (!label) return null;
    this.learning.completeDemo(nodeId);
    this.attempts.set(nodeId, 0);
    const { isNew, reward } = this.award(label, atMs);
    return {
      nodeId,
      targetName: label.targetName,
      subject: label.subject,
      word: label.word,
      correct: true,
      hint: null,
      isNew,
      starsAwarded: isNew ? reward?.star ?? 0 : 0,
      reward,
      attemptCount: 0,
      usedDemo: true,
    };
  }

  /** 打开目标时批量“点读”：对尚未收录的标签依次朗读并收录（零压力）。 */
  discoverActive(atMs?: number): ScannerFeedback[] {
    const card = this.getCard();
    if (!card) return [];
    const feedbacks: ScannerFeedback[] = [];
    for (const label of card.labels) {
      if (this.store.hasCodex(label.nodeId)) continue;
      const feedback = this.read(label.nodeId, atMs);
      if (feedback) feedbacks.push(feedback);
    }
    return feedbacks;
  }

  getAttempts(nodeId: string): number {
    return this.attempts.get(nodeId) ?? 0;
  }

  private submit(
    label: ScannerLabel,
    payload: AnswerPayload,
    atMs?: number,
  ): ScannerFeedback {
    const question = this.getQuestion(label.nodeId);
    const attemptCount = this.attempts.get(label.nodeId) ?? 0;
    const judged: JudgeResult = this.learning.submitAnswer({ ...question, attemptCount }, payload);

    if (judged.correct) {
      this.attempts.set(label.nodeId, 0);
      const { isNew, reward } = this.award(label, atMs);
      return {
        nodeId: label.nodeId,
        targetName: label.targetName,
        subject: label.subject,
        word: label.word,
        correct: true,
        hint: null,
        isNew,
        starsAwarded: isNew ? reward?.star ?? 0 : 0,
        reward,
        attemptCount,
        usedDemo: false,
      };
    }

    // 未命中：只记录累计次数并返回阶梯提示（1 次 glow_target → 2 次 dog_fetch_demo），绝不扣星。
    const nextAttempts = judged.missCount;
    this.attempts.set(label.nodeId, nextAttempts);
    return {
      nodeId: label.nodeId,
      targetName: label.targetName,
      subject: label.subject,
      word: label.word,
      correct: false,
      hint: judged.hint,
      isNew: false,
      starsAwarded: 0,
      reward: null,
      attemptCount: nextAttempts,
      usedDemo: false,
    };
  }

  private award(label: ScannerLabel, atMs?: number): { isNew: boolean; reward: LearningNodeReward | null } {
    const isNew = this.store.recordCodex({
      nodeId: label.nodeId,
      targetName: label.targetName,
      subject: label.subject,
      word: label.word,
      diaryTag: label.reward.diaryTag,
      discoveredAt: atMs ?? this.nowMs(),
    });
    if (!isNew) return { isNew: false, reward: null };
    this.store.addStars(label.reward.star, `scanner:${label.nodeId}`);
    return { isNew: true, reward: { ...label.reward } };
  }
}
