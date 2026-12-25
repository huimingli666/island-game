import { describe, expect, it } from 'vitest';
import {
  levenshteinDistance,
  matchKeywords,
  normalizeText,
  similarity,
} from '../../src/learning/fuzzyMatch';

describe('fuzzyMatch', () => {
  it('normalizes trim / lowercase / collapsed whitespace', () => {
    expect(normalizeText('  Ready   GO  ')).toBe('ready go');
    expect(normalizeText('Thank\tYOU\n')).toBe('thank you');
    expect(normalizeText('')).toBe('');
  });

  it('computes code-point Levenshtein distance', () => {
    expect(levenshteinDistance('ready', 'redy')).toBe(1);
    expect(levenshteinDistance('abc', '')).toBe(3);
    expect(levenshteinDistance('', 'abc')).toBe(3);
    expect(levenshteinDistance('', '')).toBe(0);
    expect(levenshteinDistance('😀', '😃')).toBe(1);
    expect(levenshteinDistance('苹果', '香蕉')).toBe(2);
  });

  it('computes normalized similarity', () => {
    expect(similarity('ready', 'redy')).toBeCloseTo(0.8, 10);
    expect(similarity('  Ready ', 'READY')).toBe(1);
    expect(similarity('', '')).toBe(1);
    expect(similarity('', 'abc')).toBe(0);
    expect(similarity('苹', '苹果')).toBeCloseTo(0.5, 10);
    expect(similarity('thank you', 'thankyou')).toBeCloseTo(8 / 9, 10);
  });

  it('matches the highest-similarity keyword and prefers the earlier keyword on ties', () => {
    expect(matchKeywords('Ready', ['go', 'ready', 'takeoff'], 0.62)).toEqual({
      matched: true,
      matchedKeyword: 'ready',
      similarity: 1,
      bestIndex: 1,
    });

    const tie = matchKeywords('ad', ['ab', 'ac'], 0.5);
    expect(tie.matched).toBe(true);
    expect(tie.matchedKeyword).toBe('ab');
    expect(tie.bestIndex).toBe(0);
    expect(tie.similarity).toBeCloseTo(0.5, 10);
  });

  it('reports misses below threshold with actual best similarity', () => {
    const result = matchKeywords('ad', ['ab'], 0.6);
    expect(result.matched).toBe(false);
    expect(result.matchedKeyword).toBeNull();
    expect(result.similarity).toBeCloseTo(0.5, 10);
    expect(result.bestIndex).toBe(0);
  });

  it('handles empty keyword lists and empty text', () => {
    expect(matchKeywords('x', [], 0.5)).toEqual({
      matched: false,
      matchedKeyword: null,
      similarity: 0,
      bestIndex: -1,
    });
    const emptyText = matchKeywords('', ['apple'], 0.5);
    expect(emptyText.matched).toBe(false);
    expect(emptyText.similarity).toBe(0);
  });
});
