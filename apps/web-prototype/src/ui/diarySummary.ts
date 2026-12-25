/**
 * 《今日海岛探险日记》数据模型（T14）：
 * - 数据由主控 / 会话传入（DiaryService + UiStore + 安全习惯状态），本模块只做规范化与空态 / 演示态构造；
 * - 没有真实数据时返回空态，绝不伪造当天学习数或星星；
 * - 演示数据必须显式携带 isDemo: true，由 DiarySummaryModal 明确标注“演示数据”。
 */

import type { Subject } from '@island/core/types';
import type { UiStore } from './uiState';

export interface DiaryWordItem {
  word: string;
  subject: Subject;
  nodeId?: string;
}

export interface DiarySafetyHabit {
  id: string;
  label: string;
  done: boolean;
}

export interface DiarySummaryData {
  /** 日期文案，如 "12 月 24 日"；缺省时由组件显示 "今天"。 */
  dateLabel?: string;
  /** 当日新学词数（汉字 / 拼音 / 英文去重后的数量）。 */
  newWordsCount: number;
  /** 当日新学词列表（可选，用于展示词条小卡片）。 */
  newWords?: DiaryWordItem[];
  /** 当日获得的星星数。 */
  starsEarned: number;
  /** 当日安全习惯清单（由 SafetyStateMachine / 玩法事件汇总）。 */
  safetyHabits: DiarySafetyHabit[];
  /** 实景截图引用（可选，仅本地缓存引用）。 */
  screenshotRef?: string;
  /** 数据来源：session=本次会话真实数据；demo=演示数据；empty=无数据空态。 */
  source: 'session' | 'demo' | 'empty';
  /** 演示数据必须为 true，UI 会明确标注。 */
  isDemo?: boolean;
}

/** 空态：没有任何真实数据时不显示伪造数字。 */
export function createEmptyDiarySummary(dateLabel?: string): DiarySummaryData {
  return {
    ...(dateLabel ? { dateLabel } : {}),
    newWordsCount: 0,
    newWords: [],
    starsEarned: 0,
    safetyHabits: [],
    source: 'empty',
    isDemo: false,
  };
}

/** 演示数据：仅用于护眼收尾 / 家长门预览，强制标识 isDemo。 */
export function createDemoDiarySummary(overrides: Partial<DiarySummaryData> = {}): DiarySummaryData {
  const newWords: DiaryWordItem[] = overrides.newWords ?? [
    { word: '苹果', subject: 'hanzi' },
    { word: 'píng guǒ', subject: 'pinyin' },
    { word: 'apple', subject: 'english' },
  ];
  return {
    ...overrides,
    dateLabel: overrides.dateLabel ?? '今天',
    newWordsCount: overrides.newWordsCount ?? newWords.length,
    newWords,
    starsEarned: overrides.starsEarned ?? 5,
    safetyHabits: overrides.safetyHabits ?? [
      { id: 'traffic', label: '过马路先看红绿灯', done: true },
      { id: 'water', label: '靠近水边不越过浮标', done: true },
    ],
    source: 'demo',
    isDemo: true,
  };
}

/** 规范化外部传入的数据：非法字段回退为 0 / 空数组，不编造数值。 */
export function normalizeDiarySummary(
  input: Partial<DiarySummaryData> | null | undefined,
): DiarySummaryData {
  if (!input || typeof input !== 'object') return createEmptyDiarySummary();
  const newWords: DiaryWordItem[] = Array.isArray(input.newWords)
    ? input.newWords
        .filter(
          (item): item is DiaryWordItem =>
            !!item &&
            typeof item === 'object' &&
            typeof (item as DiaryWordItem).word === 'string' &&
            typeof (item as DiaryWordItem).subject === 'string',
        )
        .map((item) => ({
          word: item.word,
          subject: item.subject,
          ...(item.nodeId ? { nodeId: item.nodeId } : {}),
        }))
    : [];
  const rawCount = input.newWordsCount;
  const count =
    typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount > 0
      ? Math.floor(rawCount)
      : newWords.length;
  const rawStars = input.starsEarned;
  const stars = typeof rawStars === 'number' && Number.isFinite(rawStars) && rawStars > 0 ? Math.floor(rawStars) : 0;
  const safetyHabits: DiarySafetyHabit[] = Array.isArray(input.safetyHabits)
    ? input.safetyHabits
        .filter(
          (item): item is DiarySafetyHabit =>
            !!item &&
            typeof item === 'object' &&
            typeof (item as DiarySafetyHabit).id === 'string' &&
            typeof (item as DiarySafetyHabit).label === 'string',
        )
        .map((item) => ({ id: item.id, label: item.label, done: Boolean(item.done) }))
    : [];
  const isDemo = input.isDemo === true || input.source === 'demo';
  const hasAnyData = count > 0 || stars > 0 || safetyHabits.some((habit) => habit.done);
  const source: DiarySummaryData['source'] = isDemo ? 'demo' : hasAnyData ? 'session' : 'empty';

  const result: DiarySummaryData = {
    newWordsCount: count,
    newWords,
    starsEarned: stars,
    safetyHabits,
    source,
    isDemo,
  };
  if (typeof input.dateLabel === 'string' && input.dateLabel.trim() !== '') {
    result.dateLabel = input.dateLabel.trim();
  }
  if (typeof input.screenshotRef === 'string' && input.screenshotRef.trim() !== '') {
    result.screenshotRef = input.screenshotRef.trim();
  }
  return result;
}

/**
 * 用本次会话的 UiStore 构造真实日记数据（不包含未提供的安全习惯，绝不伪造）。
 * 仅用于主控尚未注入 DiaryService 时的安全兜底；主控可传入更完整的 DiarySummaryData。
 */
export function buildDiaryFromStore(store: UiStore, dateLabel?: string): DiarySummaryData {
  const codex = store.state.codex;
  const newWords: DiaryWordItem[] = codex.map((entry) => ({
    word: entry.word,
    subject: entry.subject,
    nodeId: entry.nodeId,
  }));
  const data: DiarySummaryData = {
    ...(dateLabel ? { dateLabel } : {}),
    newWordsCount: newWords.length,
    newWords,
    starsEarned: store.state.stars,
    safetyHabits: [],
    source: newWords.length > 0 || store.state.stars > 0 ? 'session' : 'empty',
    isDemo: false,
  };
  return data;
}

/** 供主控构造安全习惯清单的便捷函数（例如来自 SafetyStateMachine / 红绿灯 / 火源事件）。 */
export function createSafetyHabits(
  entries: readonly { id: string; label: string; done: boolean }[],
): DiarySafetyHabit[] {
  return entries.map((entry) => ({ id: entry.id, label: entry.label, done: Boolean(entry.done) }));
}
