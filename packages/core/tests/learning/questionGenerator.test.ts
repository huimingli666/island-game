import { describe, expect, it } from 'vitest';
import {
  QuestionGenerator,
  SeededRandom,
  substitutePlaceholders,
} from '../../src/learning/index';
import type {
  DifficultyTier,
  LearningNodeTierConfig,
  LearningNodeV2,
  QuestionInstance,
} from '../../src/types/learning';
import { loadAllContentNodes } from '../helpers/repoFiles';

function baseTier(overrides: Partial<LearningNodeTierConfig> = {}): LearningNodeTierConfig {
  return {
    promptText: '苹果 {price} 元一个，买 {qty} 个。',
    promptVoice: 'vo_test_s',
    fallbackChoices: 2,
    paramRange: { price: [1, 2], qty: [1, 2] },
    coins: [1, 2],
    mode: 'exact_payment',
    ...overrides,
  };
}

function makeNode(
  starter: Partial<LearningNodeTierConfig> = {},
  advanced: Partial<LearningNodeTierConfig> = {},
  overrides: Partial<LearningNodeV2> = {},
): LearningNodeV2 {
  return {
    version: 2,
    nodeId: 'test_node',
    zone: 'test_zone',
    subject: 'math',
    uiComponent: 'drag_tray',
    assets: { voice: 'vo_test' },
    acceptKeywords: ['{answer}'],
    fuzzyThreshold: 0.8,
    tier: {
      starter_6_7: baseTier(starter),
      advanced_8_10: baseTier({ promptVoice: 'vo_test_a', ...advanced }),
    },
    hintLadder: ['glow_target', 'dog_fetch_demo'],
    reward: { star: 1, energy: 5, diaryTag: '测试' },
    ...overrides,
  };
}

describe('QuestionGenerator', () => {
  it('generates deterministic questions for the same seed', async () => {
    const nodes = await loadAllContentNodes<LearningNodeV2>();
    const first = new QuestionGenerator(nodes, new SeededRandom(42));
    const second = new QuestionGenerator(nodes, new SeededRandom(42));
    const left = first.buildNext('market_buy_apple_01', 'starter_6_7');
    const right = second.buildNext('market_buy_apple_01', 'starter_6_7');
    expect(left).toEqual(right);
    expect(left.promptText).toContain(String(left.params.price));
    expect(left.acceptKeywords).toEqual([String(left.params.answer)]);
    expect(left.attemptCount).toBe(0);
    expect(left.fuzzyThreshold).toBe(0.85);
    expect(left.uiComponent).toBe('drag_tray');
  });

  it('samples exact_payment and make_change_from_50 params from content ranges', async () => {
    const nodes = await loadAllContentNodes<LearningNodeV2>();
    const generator = new QuestionGenerator(nodes, new SeededRandom(42));
    const starter = generator.buildNext('market_buy_apple_01', 'starter_6_7');
    expect(starter.params.mode).toBe('exact_payment');
    expect(starter.params.answer).toBe(
      Number(starter.params.price) * Number(starter.params.qty),
    );
    expect(starter.choices).toEqual([]);
    expect(starter.params.coins).toEqual([1, 2, 5]);

    const advanced = generator.buildNext('market_buy_apple_01', 'advanced_8_10');
    expect(advanced.params.mode).toBe('make_change_from_50');
    expect(advanced.params.paidAmount).toBe(50);
    expect(advanced.params.answer).toBe(
      50 - Number(advanced.params.price) * Number(advanced.params.qty),
    );
    expect(advanced.promptText).toContain('付 50 元');
    expect(advanced.tier).toBe('advanced_8_10');
    expect(advanced.promptVoiceKey).toBe('vo_m_market_buy_apple_a');
  });

  it('builds count choices with unique distractors including the answer', async () => {
    const nodes = await loadAllContentNodes<LearningNodeV2>();
    for (const seed of [7, 42, 99, 123]) {
      const generator = new QuestionGenerator(nodes, new SeededRandom(seed));
      const question = generator.buildNext('construction_excavator_count_01', 'starter_6_7');
      const answer = String(question.params.answer);
      expect(question.choices).toHaveLength(2);
      expect(new Set(question.choices).size).toBe(2);
      expect(question.choices).toContain(answer);
      expect(question.acceptKeywords).toEqual([answer]);
    }
    const advancedGenerator = new QuestionGenerator(nodes, new SeededRandom(99));
    const advanced = advancedGenerator.buildNext('construction_excavator_count_02', 'advanced_8_10');
    expect(advanced.choices).toHaveLength(3);
    expect(advanced.choices).toContain(String(advanced.params.answer));
  });

  it('shuffles static choices while preserving the correct option and fallback count', async () => {
    const nodes = await loadAllContentNodes<LearningNodeV2>();
    const generator = new QuestionGenerator(nodes, new SeededRandom(5));
    const starter = generator.buildNext('market_apple_pinyin_01', 'starter_6_7');
    expect(starter.choices).toHaveLength(2);
    expect(starter.choices).toContain('píng guǒ');
    const advanced = generator.buildNext('market_apple_pinyin_01', 'advanced_8_10');
    expect(advanced.choices).toHaveLength(3);
    expect(advanced.choices).toContain('píng guǒ');
    expect(advanced.promptVoiceKey).toBe('vo_py_market_apple_a');
  });

  it('accepts array, record and Map node sources and exposes lookup', async () => {
    const nodes = await loadAllContentNodes<LearningNodeV2>();
    const record = Object.fromEntries(nodes.map((node) => [node.nodeId, node]));
    const map = new Map(nodes.map((node) => [node.nodeId, node]));
    for (const source of [nodes, record, map]) {
      const generator = new QuestionGenerator(source, new SeededRandom(1));
      expect(generator.hasNode('tower_takeoff_en_01')).toBe(true);
      expect(generator.hasNode('missing')).toBe(false);
      expect(generator.getNode('tower_takeoff_en_01').nodeId).toBe('tower_takeoff_en_01');
      expect(() => generator.getNode('missing')).toThrow(/unknown nodeId/);
      expect(() => generator.buildNext('missing', 'starter_6_7')).toThrow(/unknown nodeId/);
    }
    expect(() => new QuestionGenerator([], new SeededRandom(1))).toThrow(/at least one/);
  });

  it('rejects invalid nodes, tiers and modes', () => {
    const random = new SeededRandom(1);
    const badVersion = makeNode({}, {}, { version: 1 as unknown as 2 });
    expect(() => new QuestionGenerator([badVersion], random).buildNext('test_node', 'starter_6_7')).toThrow(
      /not LearningNode v2/,
    );

    const missingTier = makeNode();
    delete (missingTier.tier as Partial<Record<DifficultyTier, LearningNodeTierConfig>>).advanced_8_10;
    expect(() =>
      new QuestionGenerator([missingTier], random).buildNext('test_node', 'advanced_8_10'),
    ).toThrow(/has no tier/);

    expect(() =>
      new QuestionGenerator(
        [makeNode({ paramRange: { price: [1, 1] }, mode: 'exact_payment' })],
        random,
      ).buildNext('test_node', 'starter_6_7'),
    ).toThrow(/requires price and qty/);

    expect(() =>
      new QuestionGenerator(
        [makeNode({ paramRange: { price: [1, 1], qty: [1, 1] }, mode: 'make_change_from_50' })],
        random,
      ).buildNext('test_node', 'starter_6_7'),
    ).toThrow(/requires tier.paidAmount/);

    expect(() =>
      new QuestionGenerator(
        [
          makeNode({
            paramRange: { price: [10, 10], qty: [10, 10] },
            mode: 'make_change_from_50',
            paidAmount: 50,
          }),
        ],
        random,
      ).buildNext('test_node', 'starter_6_7'),
    ).toThrow(/must cover/);

    expect(() =>
      new QuestionGenerator(
        [makeNode({ paramRange: { price: [1, 1] }, mode: 'count_to_choices' })],
        random,
      ).buildNext('test_node', 'starter_6_7'),
    ).toThrow(/requires count/);

    expect(() =>
      new QuestionGenerator([makeNode({ mode: 'unknown_mode' })], random).buildNext(
        'test_node',
        'starter_6_7',
      ),
    ).toThrow(/unsupported mode/);
  });

  it('supports non-integer ranges and validates param ranges', () => {
    const floatNode = makeNode({
      paramRange: { price: [1.5, 2.5], qty: [1, 1] },
      promptText: '价格 {price} 元',
    });
    const question = new QuestionGenerator([floatNode], new SeededRandom(3)).buildNext(
      'test_node',
      'starter_6_7',
    );
    expect(Number(question.params.price)).toBeGreaterThanOrEqual(1.5);
    expect(Number(question.params.price)).toBeLessThanOrEqual(2.5);
    expect(question.promptText).toContain(String(question.params.price));

    const invalidRangeNode = makeNode({ paramRange: { price: [5, 1], qty: [1, 1] } });
    expect(() =>
      new QuestionGenerator([invalidRangeNode], new SeededRandom(3)).buildNext(
        'test_node',
        'starter_6_7',
      ),
    ).toThrow(/invalid paramRange/);
  });

  it('builds static scanner questions without params and handles empty choices', () => {
    const scannerNode = makeNode(
      {},
      {},
      {
        subject: 'english',
        uiComponent: 'scanner',
        acceptKeywords: ['apple'],
        tier: {
          starter_6_7: {
            promptText: '找到苹果',
            promptVoice: 'vo_apple_s',
            fallbackChoices: 2,
            choices: ['apple', 'banana'],
          },
          advanced_8_10: {
            promptText: '找到苹果',
            promptVoice: 'vo_apple_a',
            fallbackChoices: 2,
            choices: [],
          },
        },
      },
    );
    const generator = new QuestionGenerator([scannerNode], new SeededRandom(11));
    const starter = generator.buildNext('test_node', 'starter_6_7');
    expect(starter.params).toEqual({});
    expect(starter.choices).toHaveLength(2);
    expect(starter.choices).toContain('apple');
    expect(generator.buildNext('test_node', 'advanced_8_10').choices).toEqual([]);
  });

  it('substitutes placeholders and throws when a placeholder is missing', () => {
    expect(substitutePlaceholders('买 {qty} 个，付 {price} 元', { qty: 2, price: 5 })).toBe(
      '买 2 个，付 5 元',
    );
    expect(substitutePlaceholders('没有占位符', {})).toBe('没有占位符');
    expect(() => substitutePlaceholders('缺 {missing}', {})).toThrow(/missing placeholder/);
  });

  it('produces the golden generated questions', async () => {
    const nodes = await loadAllContentNodes<LearningNodeV2>();
    const generator = new QuestionGenerator(nodes, new SeededRandom(5));
    const pinyin: QuestionInstance = generator.buildNext('market_apple_pinyin_01', 'advanced_8_10');
    expect(pinyin.choices).toHaveLength(3);
    expect(pinyin.promptVoiceKey).toBe('vo_py_market_apple_a');
  });
});
