import { describe, expect, it } from 'vitest';
import {
  DIFFICULTY_TIER_OPTIONS,
  createUiStore,
  extractUiSaveData,
  tierLabel,
  type UiStoreState,
} from './uiState';
import {
  buildDiaryFromStore,
  createDemoDiarySummary,
  createEmptyDiarySummary,
  createSafetyHabits,
  normalizeDiarySummary,
} from './diarySummary';
import { defaultEyeCareSetting, quickDemoEyeCareSetting } from './eyeCareSession';

describe('UiStore', () => {
  it('adds stars monotonically and ignores invalid / non-positive amounts', () => {
    const store = createUiStore();
    expect(store.state.stars).toBe(0);
    expect(store.addStars(2, 'scanner:apple')).toBe(2);
    expect(store.addStars(1)).toBe(3);
    expect(store.addStars(0)).toBe(3);
    expect(store.addStars(-5)).toBe(3);
    expect(store.addStars(Number.NaN)).toBe(3);
    expect(store.addStars(1.9)).toBe(4);
    expect(store.lastStarReason).toBeNull();
    store.addStars(1, 'hit');
    expect(store.lastStarReason).toBe('hit');
    store.setStars(-10);
    expect(store.state.stars).toBe(0);
    store.setStars(7);
    expect(store.state.stars).toBe(7);
  });

  it('records codex entries once per nodeId and notifies subscribers', () => {
    const store = createUiStore();
    const snapshots: UiStoreState[] = [];
    const unsubscribe = store.subscribe((snapshot) => snapshots.push(snapshot));
    const entry = {
      nodeId: 'market_apple_english_01',
      targetName: 'SM_Market_Apple',
      subject: 'english' as const,
      word: 'apple',
      diaryTag: '学会英语单词：apple',
    };
    expect(store.recordCodex(entry)).toBe(true);
    expect(store.recordCodex({ ...entry, word: 'changed' })).toBe(false);
    expect(store.hasCodex('market_apple_english_01')).toBe(true);
    expect(store.hasCodex('missing')).toBe(false);
    expect(store.getCodexEntry('market_apple_english_01')).toMatchObject({
      word: 'apple',
      targetName: 'SM_Market_Apple',
      subject: 'english',
      discoveredAt: 0,
    });
    expect(store.state.codex).toHaveLength(1);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.codex[0]?.word).toBe('apple');
    unsubscribe();
    store.recordCodex({ ...entry, nodeId: 'home_puppy_english_01' });
    expect(snapshots).toHaveLength(1);
    expect(store.state.codex).toHaveLength(2);
    // 非法条目被拒绝
    expect(store.recordCodex({ nodeId: '', targetName: '', subject: 'english', word: 'x' })).toBe(false);
  });

  it('manages tier, eye-care setting and mute with no-op guards', () => {
    const store = createUiStore();
    const events: UiStoreState[] = [];
    store.subscribe((state) => events.push(state));
    expect(store.state.tier).toBe('starter_6_7');
    store.setTier('starter_6_7');
    expect(events).toHaveLength(0);
    store.setTier('advanced_8_10');
    expect(store.state.tier).toBe('advanced_8_10');
    expect(events).toHaveLength(1);
    expect(DIFFICULTY_TIER_OPTIONS.map((option) => option.value)).toEqual([
      'starter_6_7',
      'advanced_8_10',
    ]);
    expect(tierLabel('advanced_8_10')).toBe('进阶档');
    expect(tierLabel('starter_6_7')).toBe('启蒙档');

    store.setEyeCare(defaultEyeCareSetting(20));
    expect(events).toHaveLength(1);
    store.setEyeCare(defaultEyeCareSetting(30));
    expect(store.state.eyeCare).toEqual({ kind: 'minutes', minutes: 30 });
    store.setEyeCare(quickDemoEyeCareSetting());
    expect(store.state.eyeCare).toEqual({ kind: 'demo', totalMs: 30_000, sunsetLeadMs: 12_000 });
    expect(events).toHaveLength(3);

    store.setMuted(true);
    expect(store.state.muted).toBe(true);
    store.setMuted(true);
    expect(events).toHaveLength(4);
    expect(store.lastStarReason).toBeNull();
  });

  it('serializes to plain save data and hydrates / resets / extracts safely', () => {
    const store = createUiStore();
    store.addStars(3, 'test');
    store.recordCodex({
      nodeId: 'market_apple_hanzi_01',
      targetName: 'SM_Market_Apple',
      subject: 'hanzi',
      word: '苹果',
      discoveredAt: 111,
    });
    store.setTier('advanced_8_10');
    store.setEyeCare(quickDemoEyeCareSetting());
    store.setMuted(true);
    const saveData = store.toSaveData();
    expect(saveData.version).toBe(1);
    expect(saveData.stars).toBe(3);
    expect(saveData.codex).toHaveLength(1);
    expect(saveData.tier).toBe('advanced_8_10');
    expect(saveData.eyeCare).toEqual({ kind: 'demo', totalMs: 30_000, sunsetLeadMs: 12_000 });
    expect(saveData.muted).toBe(true);

    const restored = createUiStore();
    restored.hydrate(saveData);
    expect(restored.state.stars).toBe(3);
    expect(restored.state.codex[0]).toMatchObject({ nodeId: 'market_apple_hanzi_01', word: '苹果' });
    expect(restored.state.tier).toBe('advanced_8_10');
    expect(restored.state.eyeCare).toEqual(saveData.eyeCare);
    expect(restored.state.muted).toBe(true);

    // 非法 / 旧数据安全处理
    restored.hydrate(null);
    restored.hydrate({
      stars: -5,
      codex: [
        { nodeId: 'x' },
        { nodeId: 'a', word: 'A', subject: 'english', targetName: 'T', discoveredAt: 1 },
        { nodeId: 'a', word: 'A2', subject: 'english', targetName: 'T', discoveredAt: 2 },
      ],
      tier: 'bogus',
      eyeCare: { kind: 'minutes', minutes: 99 },
    } as never);
    expect(restored.state.stars).toBe(0);
    expect(restored.state.tier).toBe('advanced_8_10');
    expect(restored.state.codex).toHaveLength(1);
    expect(restored.state.codex[0]?.nodeId).toBe('a');

    // 从整包存档提取 ui 字段
    expect(extractUiSaveData({ ui: { stars: 9, codex: [{ nodeId: 'n1', word: 'w', subject: 'english', targetName: 'T' }], tier: 'starter_6_7' } })).toMatchObject({
      stars: 9,
      tier: 'starter_6_7',
    });
    expect(extractUiSaveData({ stars: 4 })).toEqual({ stars: 4 });
    expect(extractUiSaveData('nope')).toBeNull();
    expect(extractUiSaveData(null)).toBeNull();

    restored.reset();
    expect(restored.state.stars).toBe(0);
    expect(restored.state.codex).toEqual([]);
    expect(restored.state.tier).toBe('starter_6_7');
    expect(restored.state.muted).toBe(false);
  });
});

describe('diary summary data', () => {
  it('creates an honest empty state without fabricated values', () => {
    const empty = createEmptyDiarySummary('12 月 24 日');
    expect(empty).toMatchObject({
      dateLabel: '12 月 24 日',
      newWordsCount: 0,
      newWords: [],
      starsEarned: 0,
      safetyHabits: [],
      source: 'empty',
      isDemo: false,
    });
    expect(normalizeDiarySummary(null)).toMatchObject({ source: 'empty', isDemo: false, newWordsCount: 0 });
    expect(normalizeDiarySummary({})).toMatchObject({ source: 'empty', newWordsCount: 0, starsEarned: 0 });
  });

  it('marks demo data explicitly and normalizes external session data', () => {
    const demo = createDemoDiarySummary();
    expect(demo.isDemo).toBe(true);
    expect(demo.source).toBe('demo');
    expect(demo.newWordsCount).toBeGreaterThan(0);
    expect(demo.safetyHabits.length).toBeGreaterThan(0);

    const normalized = normalizeDiarySummary({
      newWords: [
        { word: 'apple', subject: 'english', nodeId: 'market_apple_english_01' },
        { word: '苹果', subject: 'hanzi' },
        { bad: true } as never,
      ],
      starsEarned: 4.8,
      safetyHabits: [
        { id: 'traffic', label: '过马路先看红绿灯', done: true },
        { id: 'water', label: '靠近水边不越过浮标', done: false },
      ],
      screenshotRef: 'shot://today',
    });
    expect(normalized.isDemo).toBe(false);
    expect(normalized.source).toBe('session');
    expect(normalized.newWords).toHaveLength(2);
    expect(normalized.newWordsCount).toBe(2);
    expect(normalized.starsEarned).toBe(4);
    expect(normalized.safetyHabits).toHaveLength(2);
    expect(normalized.screenshotRef).toBe('shot://today');

    // 只有安全习惯也算有真实数据
    expect(normalizeDiarySummary({ safetyHabits: [{ id: 'traffic', label: '看红绿灯', done: true }] }).source).toBe('session');
    // 显式标注演示的数据保持 demo
    expect(normalizeDiarySummary({ isDemo: true, starsEarned: 2 }).isDemo).toBe(true);
    expect(createSafetyHabits([{ id: 'a', label: 'A', done: true }])).toEqual([{ id: 'a', label: 'A', done: true }]);
  });

  it('builds real session diary data from the UiStore only', () => {
    const store = createUiStore();
    expect(buildDiaryFromStore(store).source).toBe('empty');
    store.addStars(2, 'scanner');
    store.recordCodex({
      nodeId: 'market_apple_english_01',
      targetName: 'SM_Market_Apple',
      subject: 'english',
      word: 'apple',
      discoveredAt: 1,
    });
    const diary = buildDiaryFromStore(store, '今天');
    expect(diary).toMatchObject({
      dateLabel: '今天',
      newWordsCount: 1,
      starsEarned: 2,
      safetyHabits: [],
      source: 'session',
      isDemo: false,
    });
    expect(diary.newWords?.[0]).toEqual({
      word: 'apple',
      subject: 'english',
      nodeId: 'market_apple_english_01',
    });
  });
});
