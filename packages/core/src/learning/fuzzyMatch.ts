/**
 * 关键词模糊匹配辅助函数（跨语言 1:1 契约，见 tests/golden/README.md）：
 * 1. 归一化：trim → 小写 → 连续空白折叠为单个空格（不做去音调 / 去空格 / 繁简转换）；
 * 2. 相似度：按 Unicode 码点计算 Levenshtein 编辑距离后归一化；
 * 3. 关键词命中：取相似度最高的词（同分取 acceptKeywords 中靠前者），
 *    最高相似度 >= fuzzyThreshold 即命中。
 *
 * 本模块为零依赖纯 TypeScript，不触碰 DOM / Node / Three.js。
 */

const SIMILARITY_EPSILON = 1e-9;

export interface KeywordMatchResult {
  /** 是否达到 fuzzyThreshold。 */
  matched: boolean;
  /** 命中的关键词（未命中为 null）。 */
  matchedKeyword: string | null;
  /** 0..1 的最高相似度（未命中时也返回实际最高值，便于调试/跨语言断言）。 */
  similarity: number;
  /** 最高相似度关键词在 acceptKeywords 中的下标（空列表为 -1）。 */
  bestIndex: number;
}

/** 文本归一化：trim → 小写 → 连续空白折叠为单个空格。 */
export function normalizeText(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

function toCodePoints(normalized: string): string[] {
  return Array.from(normalized);
}

function levenshteinOnCodePoints(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0) return right.length;
  if (right.length === 0) return left.length;

  let previous = new Array<number>(right.length + 1);
  let current = new Array<number>(right.length + 1);
  for (let j = 0; j <= right.length; j += 1) previous[j] = j;

  for (let i = 1; i <= left.length; i += 1) {
    current[0] = i;
    const leftChar = left[i - 1];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = leftChar === right[j - 1] ? 0 : 1;
      const deletion = (previous[j] ?? 0) + 1;
      const insertion = (current[j - 1] ?? 0) + 1;
      const substitution = (previous[j - 1] ?? 0) + cost;
      current[j] = Math.min(deletion, insertion, substitution);
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  return previous[right.length] ?? 0;
}

/** 归一化后按 Unicode 码点计算 Levenshtein 编辑距离。 */
export function levenshteinDistance(a: string, b: string): number {
  return levenshteinOnCodePoints(toCodePoints(normalizeText(a)), toCodePoints(normalizeText(b)));
}

/**
 * 归一化相似度：`1 - distance(a, b) / max(len(a), len(b))`。
 * 两边均为空串时为 1；仅一边为空串时为 0。
 */
export function similarity(a: string, b: string): number {
  const left = toCodePoints(normalizeText(a));
  const right = toCodePoints(normalizeText(b));
  if (left.length === 0 && right.length === 0) return 1;
  if (left.length === 0 || right.length === 0) return 0;
  const maxLength = Math.max(left.length, right.length);
  const distance = levenshteinOnCodePoints(left, right);
  const score = 1 - distance / maxLength;
  return score < 0 ? 0 : score > 1 ? 1 : score;
}

/** 对 acceptKeywords 逐词匹配，返回最高相似度与命中结果。 */
export function matchKeywords(
  text: string,
  acceptKeywords: readonly string[],
  fuzzyThreshold: number,
): KeywordMatchResult {
  let bestIndex = -1;
  let bestSimilarity = -1;

  for (let index = 0; index < acceptKeywords.length; index += 1) {
    const keyword = acceptKeywords[index];
    if (keyword === undefined) continue;
    const score = similarity(text, keyword);
    if (bestIndex === -1 || score > bestSimilarity + SIMILARITY_EPSILON) {
      bestIndex = index;
      bestSimilarity = score;
    }
  }

  if (bestIndex === -1) {
    return { matched: false, matchedKeyword: null, similarity: 0, bestIndex: -1 };
  }

  const matched = bestSimilarity + SIMILARITY_EPSILON >= fuzzyThreshold;
  const keyword = acceptKeywords[bestIndex];
  return {
    matched,
    matchedKeyword: matched && keyword !== undefined ? keyword : null,
    similarity: bestSimilarity < 0 ? 0 : bestSimilarity > 1 ? 1 : bestSimilarity,
    bestIndex,
  };
}
