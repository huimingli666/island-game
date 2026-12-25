import type { IRandom } from '../ports/IRandom';
import type {
  DifficultyTier,
  LearningNodeTierConfig,
  LearningNodeV2,
  ParamRange,
  QuestionInstance,
} from '../types/learning';
import { matchKeywords } from './fuzzyMatch';

/** 题库来源：节点数组、nodeId → 节点映射，或 Map。 */
export type LearningNodeSource =
  | readonly LearningNodeV2[]
  | Readonly<Record<string, LearningNodeV2>>
  | ReadonlyMap<string, LearningNodeV2>;

export type QuestionParams = Record<string, number | string | readonly number[]>;

function indexNodes(source: LearningNodeSource): Map<string, LearningNodeV2> {
  const nodes = new Map<string, LearningNodeV2>();
  if (source instanceof Map) {
    for (const [nodeId, node] of source) nodes.set(nodeId, node);
  } else if (Array.isArray(source)) {
    for (const node of source as readonly LearningNodeV2[]) {
      nodes.set(node.nodeId, node);
    }
  } else {
    const record = source as Readonly<Record<string, LearningNodeV2>>;
    for (const node of Object.values(record)) nodes.set(node.nodeId, node);
  }
  return nodes;
}

function shuffleInPlace<T>(items: T[], random: IRandom): T[] {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swapIndex = random.nextInt(0, index);
    const current = items[index];
    const swapValue = items[swapIndex];
    if (current === undefined || swapValue === undefined) continue;
    items[index] = swapValue;
    items[swapIndex] = current;
  }
  return items;
}

function sampleRange(range: ParamRange, random: IRandom): number {
  const min = range[0];
  const max = range[1];
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
    throw new RangeError(`QuestionGenerator: invalid paramRange [${min}, ${max}]`);
  }
  if (Number.isInteger(min) && Number.isInteger(max)) {
    return random.nextInt(min, max);
  }
  return min + random.next() * (max - min);
}

/**
 * 替换题面 / 关键词中的 {param} 占位符。
 * 缺少占位值直接抛错，避免把 "undefined" 或未替换文本带给孩子。
 */
export function substitutePlaceholders(
  template: string,
  values: Readonly<Record<string, string | number>>,
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match: string, key: string) => {
    const value = values[key];
    if (value === undefined) {
      throw new Error(`QuestionGenerator: missing placeholder value for "{${key}}"`);
    }
    return String(value);
  });
}

function computeAnswer(tier: LearningNodeTierConfig, rawParams: Readonly<Record<string, number>>): number {
  const price = rawParams.price;
  const qty = rawParams.qty;
  const count = rawParams.count;

  switch (tier.mode) {
    case 'exact_payment': {
      if (price === undefined || qty === undefined) {
        throw new Error('QuestionGenerator: exact_payment requires price and qty params');
      }
      return price * qty;
    }
    case 'make_change_from_50': {
      if (price === undefined || qty === undefined) {
        throw new Error('QuestionGenerator: make_change_from_50 requires price and qty params');
      }
      if (typeof tier.paidAmount !== 'number') {
        throw new Error('QuestionGenerator: make_change_from_50 requires tier.paidAmount');
      }
      const change = tier.paidAmount - price * qty;
      if (change < 0) {
        throw new Error('QuestionGenerator: paidAmount must cover price * qty');
      }
      return change;
    }
    case 'count_to_choices': {
      if (count === undefined) {
        throw new Error('QuestionGenerator: count_to_choices requires count param');
      }
      return count;
    }
    default:
      throw new Error(`QuestionGenerator: unsupported mode "${String(tier.mode)}"`);
  }
}

/**
 * 题目生成器：根据 LearningNode v2 与 DifficultyTier 结合注入的 IRandom
 * 动态生成带参数题目、干扰项与兜底选项；相同 nodeId + tier + seed 输出完全一致。
 */
export class QuestionGenerator {
  private readonly nodes: Map<string, LearningNodeV2>;
  private readonly random: IRandom;

  constructor(nodes: LearningNodeSource, random: IRandom) {
    if (nodes instanceof Map) {
      this.nodes = indexNodes(nodes);
    } else if (Array.isArray(nodes)) {
      this.nodes = indexNodes(nodes as readonly LearningNodeV2[]);
    } else {
      this.nodes = indexNodes(nodes as Readonly<Record<string, LearningNodeV2>>);
    }
    if (this.nodes.size === 0) {
      throw new Error('QuestionGenerator: at least one LearningNode is required');
    }
    this.random = random;
  }

  hasNode(nodeId: string): boolean {
    return this.nodes.has(nodeId);
  }

  /** 获取题库节点；未知 nodeId 直接抛错。 */
  getNode(nodeId: string): LearningNodeV2 {
    const node = this.nodes.get(nodeId);
    if (!node) {
      throw new Error(`QuestionGenerator: unknown nodeId "${nodeId}"`);
    }
    return node;
  }

  buildNext(nodeId: string, tier: DifficultyTier): QuestionInstance {
    const node = this.getNode(nodeId);
    if (node.version !== 2) {
      throw new Error(`QuestionGenerator: node "${nodeId}" is not LearningNode v2`);
    }
    const tierConfig = node.tier[tier];
    if (!tierConfig) {
      throw new Error(`QuestionGenerator: node "${nodeId}" has no tier "${tier}"`);
    }

    const rawParams: Record<string, number> = {};
    if (tierConfig.paramRange) {
      for (const [name, range] of Object.entries(tierConfig.paramRange)) {
        rawParams[name] = sampleRange(range, this.random);
      }
    }

    const answer = tierConfig.mode !== undefined ? computeAnswer(tierConfig, rawParams) : undefined;

    const substitutionValues: Record<string, string | number> = { ...rawParams };
    if (typeof tierConfig.paidAmount === 'number') {
      substitutionValues.paidAmount = tierConfig.paidAmount;
    }
    if (answer !== undefined) substitutionValues.answer = answer;

    const promptText = substitutePlaceholders(tierConfig.promptText, substitutionValues);
    const acceptKeywords = node.acceptKeywords.map((keyword) =>
      substitutePlaceholders(keyword, substitutionValues),
    );

    const params: QuestionParams = { ...rawParams };
    if (typeof tierConfig.paidAmount === 'number') params.paidAmount = tierConfig.paidAmount;
    if (tierConfig.mode !== undefined) params.mode = tierConfig.mode;
    if (answer !== undefined) params.answer = answer;
    if (tierConfig.coins !== undefined) params.coins = [...tierConfig.coins];

    const choices = this.buildChoices(node, tierConfig, acceptKeywords, answer);

    return {
      nodeId: node.nodeId,
      promptText,
      promptVoiceKey: tierConfig.promptVoice,
      choices,
      acceptKeywords,
      fuzzyThreshold: node.fuzzyThreshold,
      attemptCount: 0,
      tier,
      uiComponent: node.uiComponent,
      params,
    };
  }

  private buildChoices(
    node: LearningNodeV2,
    tier: LearningNodeTierConfig,
    acceptKeywords: readonly string[],
    answer: number | undefined,
  ): string[] {
    if (node.uiComponent === 'drag_tray') {
      if (tier.mode === 'count_to_choices' && answer !== undefined) {
        return this.buildCountChoices(answer, tier.fallbackChoices);
      }
      // 硬币 / 积木拖拽题由 params.coins 与 params.answer 驱动，不使用文字选项。
      return [];
    }

    const sourceChoices = tier.choices ?? [];
    if (sourceChoices.length === 0) return [];

    const limit = Math.max(1, Math.min(tier.fallbackChoices, sourceChoices.length));
    const correctIndices: number[] = [];
    const distractorIndices: number[] = [];

    sourceChoices.forEach((choice, index) => {
      if (matchKeywords(choice, acceptKeywords, node.fuzzyThreshold).matched) {
        correctIndices.push(index);
      } else {
        distractorIndices.push(index);
      }
    });

    const selected = new Set<number>();
    for (const index of correctIndices) {
      if (selected.size < limit) selected.add(index);
    }
    for (const index of distractorIndices) {
      if (selected.size < limit) selected.add(index);
    }

    const choices = [...selected]
      .sort((left, right) => left - right)
      .map((index) => sourceChoices[index])
      .filter((choice): choice is string => choice !== undefined);

    return shuffleInPlace(choices, this.random);
  }

  private buildCountChoices(answer: number, fallbackChoices: number): string[] {
    const limit = Math.max(1, fallbackChoices);
    const candidates: number[] = [answer];
    let offset = 1;
    while (candidates.length < limit && offset <= 1000) {
      const lower = answer - offset;
      const upper = answer + offset;
      if (lower > 0 && !candidates.includes(lower) && candidates.length < limit) {
        candidates.push(lower);
      }
      if (upper > 0 && !candidates.includes(upper) && candidates.length < limit) {
        candidates.push(upper);
      }
      offset += 1;
    }
    const choices = candidates.map((value) => String(value));
    return shuffleInPlace(choices, this.random);
  }
}
