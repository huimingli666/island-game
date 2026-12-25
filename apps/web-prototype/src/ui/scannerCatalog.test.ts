import { describe, expect, it, vi } from 'vitest';
import { LearningService, SeededRandom } from '@island/core/learning';
import type { IEventBus, IClock } from '@island/core/ports';
import { DEFAULT_LEARNING_NODES } from './learningContent';
import {
  ScannerController,
  buildScannerCard,
  deriveScannerTargets,
  deriveScannerWord,
  findScannerTarget,
  SUBJECT_BADGE,
} from './scannerCatalog';
import { createUiStore } from './uiState';

const fakeClock: IClock = { nowMs: () => 1_700_000_000_000, todayIndex: () => 20_000 };

function createBus(): IEventBus & { events: Array<{ type: string; payload: unknown }> } {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const events: Array<{ type: string; payload: unknown }> = [];
  return {
    events,
    emit(type, payload) {
      events.push({ type, payload });
      for (const handler of listeners.get(type) ?? []) handler(payload);
    },
    on(type, handler) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(handler as (payload: unknown) => void);
      return () => set?.delete(handler as (payload: unknown) => void);
    },
  };
}

function setup(tier: 'starter_6_7' | 'advanced_8_10' = 'starter_6_7') {
  const bus = createBus();
  const learning = new LearningService({
    nodes: DEFAULT_LEARNING_NODES,
    random: new SeededRandom(42),
    clock: fakeClock,
    eventBus: bus,
  });
  const store = createUiStore();
  const targets = deriveScannerTargets(DEFAULT_LEARNING_NODES);
  const controller = new ScannerController({
    targets,
    learning,
    store,
    tier,
    nowMs: () => 12_345,
  });
  return { learning, store, targets, controller, bus };
}

describe('deriveScannerTargets (content JSON driven)', () => {
  it('groups SM_Market_Apple scanner nodes into hanzi / pinyin / english labels', () => {
    const targets = deriveScannerTargets(DEFAULT_LEARNING_NODES);
    const apple = findScannerTarget(targets, 'SM_Market_Apple');
    expect(apple).toBeDefined();
    expect(apple?.labels.map((label) => label.nodeId)).toEqual([
      'market_apple_hanzi_01',
      'market_apple_pinyin_01',
      'market_apple_english_01',
    ]);
    expect(apple?.labels.map((label) => label.subject)).toEqual(['hanzi', 'pinyin', 'english']);
    expect(apple?.labels.map((label) => label.word)).toEqual(['苹果', 'píng guǒ', 'apple']);

    const puppy = findScannerTarget(targets, 'SK_GoldenPuppy');
    expect(puppy?.labels).toHaveLength(1);
    expect(puppy?.labels[0]).toMatchObject({
      nodeId: 'home_puppy_english_01',
      subject: 'english',
      word: 'puppy',
      targetName: 'SK_GoldenPuppy',
    });
  });

  it('derives every word from node JSON (never hardcoded in the UI layer)', () => {
    const targets = deriveScannerTargets(DEFAULT_LEARNING_NODES);
    for (const target of targets) {
      for (const label of target.labels) {
        const node = Object.values(DEFAULT_LEARNING_NODES).find((item) => item.nodeId === label.nodeId);
        expect(node).toBeDefined();
        expect(node?.uiComponent).toBe('scanner');
        expect(label.targetName).toBe(node?.assets.target);
        const starterChoices = node?.tier.starter_6_7.choices ?? [];
        const advancedChoices = node?.tier.advanced_8_10.choices ?? [];
        const inJson =
          starterChoices.includes(label.word) ||
          advancedChoices.includes(label.word) ||
          (node?.acceptKeywords ?? []).includes(label.word);
        expect(inJson).toBe(true);
        expect(label.promptByTier.starter_6_7).toBe(node?.tier.starter_6_7.promptText);
        expect(label.promptVoiceByTier.starter_6_7).toBe(node?.tier.starter_6_7.promptVoice);
        expect(label.promptByTier.advanced_8_10).toBe(node?.tier.advanced_8_10.promptText);
        expect(label.reward).toEqual(node?.reward);
        expect(label.hintLadder).toEqual(node?.hintLadder);
      }
    }
    expect(deriveScannerWord(DEFAULT_LEARNING_NODES.market_apple_pinyin_01!)).toBe('píng guǒ');
    expect(SUBJECT_BADGE.hanzi).toBe('汉字');
  });

  it('excludes non-scanner nodes and builds a combined card per tier', () => {
    const targets = deriveScannerTargets(DEFAULT_LEARNING_NODES);
    expect(targets.some((target) => target.targetName === 'SM_Excavator_01')).toBe(false);
    expect(targets.map((target) => target.targetName)).toEqual(['SK_GoldenPuppy', 'SM_Market_Apple']);

    const apple = findScannerTarget(targets, 'SM_Market_Apple')!;
    const starterCard = buildScannerCard(apple, 'starter_6_7');
    expect(starterCard).toMatchObject({
      targetName: 'SM_Market_Apple',
      hanzi: '苹果',
      pinyin: 'píng guǒ',
      english: 'apple',
      tier: 'starter_6_7',
    });
    expect(starterCard.prompts.market_apple_english_01).toBe(
      DEFAULT_LEARNING_NODES.market_apple_english_01!.tier.starter_6_7.promptText,
    );
    const advancedCard = buildScannerCard(apple, 'advanced_8_10');
    expect(advancedCard.prompts.market_apple_english_01).toBe(
      DEFAULT_LEARNING_NODES.market_apple_english_01!.tier.advanced_8_10.promptText,
    );
  });
});

describe('ScannerController (codex + star rewards, zero pressure)', () => {
  it('opens known targets and safely returns null for unknown / empty targets', () => {
    const { controller, targets } = setup();
    const card = controller.open('SM_Market_Apple');
    expect(card?.hanzi).toBe('苹果');
    expect(controller.activeTarget).toBe('SM_Market_Apple');
    controller.close();
    expect(controller.getCard()).toBeNull();
    expect(controller.open('SM_Not_Exist')).toBeNull();
    expect(controller.activeTarget).toBeNull();
    expect(controller.open('')).toBeNull();
    expect(controller.open(null)).toBeNull();
    expect(controller.getCard()).toBeNull();
    expect(targets.length).toBe(2);
  });

  it('first scan discovers all labels once, records codex and rewards stars once', () => {
    const { controller, store } = setup();
    const card = controller.open('SM_Market_Apple')!;
    const feedbacks = controller.discoverActive();
    expect(feedbacks).toHaveLength(3);
    expect(feedbacks.every((feedback) => feedback.correct && feedback.isNew)).toBe(true);
    expect(feedbacks.map((feedback) => feedback.word)).toEqual([...card.labels.map((label) => label.word)]);
    expect(feedbacks.map((feedback) => feedback.starsAwarded)).toEqual([1, 1, 1]);
    expect(store.state.stars).toBe(3);
    expect(store.state.codex.map((entry) => entry.nodeId).sort()).toEqual([
      'market_apple_english_01',
      'market_apple_hanzi_01',
      'market_apple_pinyin_01',
    ]);
    expect(store.state.codex.map((entry) => entry.word).sort()).toEqual(
      ['apple', 'píng guǒ', '苹果'].sort(),
    );
    expect(store.state.codex.every((entry) => entry.discoveredAt === 12_345)).toBe(true);
    expect(store.state.codex.every((entry) => entry.targetName === 'SM_Market_Apple')).toBe(true);

    // 重复扫描：不再发星、不重复收录
    expect(controller.discoverActive()).toEqual([]);
    expect(store.state.stars).toBe(3);
    const again = controller.read('market_apple_english_01');
    expect(again).toMatchObject({ correct: true, isNew: false, starsAwarded: 0, reward: null });
    expect(store.state.stars).toBe(3);
    expect(store.state.codex).toHaveLength(3);
  });

  it('read / choice / demo all lead to codex + star, while wrong choices only give hints', () => {
    const { controller, store, learning } = setup();
    controller.open('SK_GoldenPuppy');
    const label = controller.getLabel('home_puppy_english_01')!;
    expect(label.word).toBe('puppy');

    // 兜底点选：第一次选错 → glow_target，不扣星、不收录、不出红叉
    const question = controller.getQuestion('home_puppy_english_01');
    const wrongIndex = question.choices.findIndex((choice) => choice !== 'puppy');
    expect(wrongIndex).toBeGreaterThanOrEqual(0);
    const wrong = controller.choose('home_puppy_english_01', wrongIndex)!;
    expect(wrong.correct).toBe(false);
    expect(wrong.hint).toBe('glow_target');
    expect(wrong.isNew).toBe(false);
    expect(wrong.starsAwarded).toBe(0);
    expect(controller.getAttempts('home_puppy_english_01')).toBe(1);
    expect(store.state.stars).toBe(0);
    expect(store.hasCodex('home_puppy_english_01')).toBe(false);

    // 第二次再错 → dog_fetch_demo
    const secondWrong = controller.choose('home_puppy_english_01', wrongIndex)!;
    expect(secondWrong.hint).toBe('dog_fetch_demo');
    expect(secondWrong.attemptCount).toBe(2);
    expect(store.state.stars).toBe(0);

    // 小金毛示范 → completeDemo + 收录 + 星星
    const completeSpy = vi.spyOn(learning, 'completeDemo');
    const demo = controller.demo('home_puppy_english_01')!;
    expect(completeSpy).toHaveBeenCalledWith('home_puppy_english_01');
    expect(demo).toMatchObject({ correct: true, isNew: true, starsAwarded: 1, usedDemo: true, hint: null });
    expect(store.hasCodex('home_puppy_english_01')).toBe(true);
    expect(store.state.stars).toBe(1);
    expect(controller.getAttempts('home_puppy_english_01')).toBe(0);

    // 再次示范不重复发星
    expect(controller.demo('home_puppy_english_01')).toMatchObject({ isNew: false, starsAwarded: 0 });
    expect(store.state.stars).toBe(1);
  });

  it('correct fallback choice after a miss records the codex and rewards stars', () => {
    const { controller, store } = setup();
    controller.open('SK_GoldenPuppy');
    const question = controller.getQuestion('home_puppy_english_01');
    const wrongIndex = question.choices.findIndex((choice) => choice !== 'puppy');
    const rightIndex = question.choices.findIndex((choice) => choice === 'puppy');
    controller.choose('home_puppy_english_01', wrongIndex);
    const correct = controller.choose('home_puppy_english_01', rightIndex)!;
    expect(correct).toMatchObject({ correct: true, isNew: true, starsAwarded: 1, hint: null });
    expect(store.hasCodex('home_puppy_english_01')).toBe(true);
    expect(store.state.stars).toBe(1);
    // 已收录后再答对不再加星
    expect(controller.read('home_puppy_english_01')).toMatchObject({ isNew: false, starsAwarded: 0 });
    expect(store.state.stars).toBe(1);
  });

  it('read() records the codex from the derived word for every subject', () => {
    const { controller, store } = setup();
    controller.open('SM_Market_Apple');
    for (const nodeId of ['market_apple_hanzi_01', 'market_apple_pinyin_01', 'market_apple_english_01']) {
      const feedback = controller.read(nodeId)!;
      expect(feedback.correct).toBe(true);
      expect(feedback.isNew).toBe(true);
    }
    expect(store.state.stars).toBe(3);
    const pinyin = store.getCodexEntry('market_apple_pinyin_01');
    expect(pinyin?.word).toBe('píng guǒ');
    expect(pinyin?.subject).toBe('pinyin');
    expect(pinyin?.diaryTag).toBe(DEFAULT_LEARNING_NODES.market_apple_pinyin_01!.reward.diaryTag);
    expect(controller.read('unknown_node')).toBeNull();
    expect(controller.demo('unknown_node')).toBeNull();
    expect(controller.choose('unknown_node', 0)).toBeNull();
  });

  it('switches tier and rebuilds questions from the advanced content', () => {
    const { controller, store } = setup();
    controller.open('SM_Market_Apple');
    const starterQuestion = controller.getQuestion('market_apple_english_01');
    expect(starterQuestion.choices).toHaveLength(2);
    controller.setTier('advanced_8_10');
    const advancedQuestion = controller.getQuestion('market_apple_english_01');
    expect(advancedQuestion.tier).toBe('advanced_8_10');
    expect(advancedQuestion.choices).toHaveLength(3);
    expect(controller.getCard()?.tier).toBe('advanced_8_10');
    controller.discoverActive();
    expect(store.state.stars).toBe(3);
  });
});
