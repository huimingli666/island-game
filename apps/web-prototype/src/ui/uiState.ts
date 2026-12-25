/**
 * UI 共享状态（T13/T14 归属：星星计数、图鉴、档位、护眼时长、静音）。
 *
 * - 星星只增不减（零扣分、零红叉），由 ScannerEye / DragTray 命中奖励与玩法正向事件累加；
 * - 图鉴按 nodeId 去重，重复扫描不再重复发星；
 * - 状态为 Vue reactive，同时提供 subscribe() 给纯逻辑测试与非组件代码；
 * - toSaveData() / hydrateUiStore() 提供可加密存档的纯 JSON 快照（不直接接触 IndexedDB）。
 */

import { reactive } from 'vue';
import type { DifficultyTier, Subject } from '@island/core/types';
import {
  defaultEyeCareSetting,
  eyeCareSettingEquals,
  type EyeCareSetting,
} from './eyeCareSession';

export interface CodexEntry {
  nodeId: string;
  targetName: string;
  subject: Subject;
  /** 词条文字（来自 packages/content 题库 JSON 派生，不在 UI 硬编码）。 */
  word: string;
  /** 收录时使用的日记标签（来自节点 reward.diaryTag）。 */
  diaryTag?: string;
  /** 首次收录的逻辑时间（ms；由调用方传入，缺省 0 表示未记录时钟）。 */
  discoveredAt: number;
}

export interface UiStoreState {
  stars: number;
  codex: CodexEntry[];
  tier: DifficultyTier;
  eyeCare: EyeCareSetting;
  muted: boolean;
}

export interface UiSaveData {
  version: 1;
  stars: number;
  codex: CodexEntry[];
  tier: DifficultyTier;
  eyeCare: EyeCareSetting;
  muted: boolean;
}

export interface UiStoreOptions {
  stars?: number;
  codex?: readonly CodexEntry[];
  tier?: DifficultyTier;
  eyeCare?: EyeCareSetting;
  muted?: boolean;
}

export type UiStoreListener = (state: UiStoreState) => void;

export interface UiStore {
  readonly state: UiStoreState;
  readonly stars: number;
  addStars(amount: number, reason?: string): number;
  setStars(total: number): void;
  hasCodex(nodeId: string): boolean;
  getCodexEntry(nodeId: string): CodexEntry | undefined;
  /** 记录图鉴；返回 true 表示本次为新收录（调用方据此发星）。 */
  recordCodex(entry: Omit<CodexEntry, 'discoveredAt'> & { discoveredAt?: number }): boolean;
  setTier(tier: DifficultyTier): void;
  setEyeCare(setting: EyeCareSetting): void;
  setMuted(muted: boolean): void;
  toSaveData(): UiSaveData;
  hydrate(data: Partial<UiSaveData> | null | undefined): void;
  reset(): void;
  subscribe(listener: UiStoreListener): () => void;
  /** 最近一次加星原因（便于调试/测试，不参与存档）。 */
  readonly lastStarReason: string | null;
}

export const DIFFICULTY_TIER_OPTIONS: readonly { value: DifficultyTier; label: string; hint: string }[] = [
  { value: 'starter_6_7', label: '启蒙档', hint: '6–7 岁' },
  { value: 'advanced_8_10', label: '进阶档', hint: '8–10 岁' },
];

export function tierLabel(tier: DifficultyTier): string {
  return tier === 'advanced_8_10' ? '进阶档' : '启蒙档';
}

function normalizeStars(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function cloneEyeCare(setting: EyeCareSetting): EyeCareSetting {
  return setting.kind === 'demo'
    ? { kind: 'demo', totalMs: setting.totalMs, sunsetLeadMs: setting.sunsetLeadMs }
    : { kind: 'minutes', minutes: setting.minutes };
}

function normalizeCodexEntry(raw: Partial<CodexEntry>): CodexEntry | null {
  if (!raw || typeof raw.nodeId !== 'string' || raw.nodeId.length === 0) return null;
  if (typeof raw.word !== 'string') return null;
  const subject: Subject = raw.subject ?? 'english';
  const targetName = typeof raw.targetName === 'string' ? raw.targetName : '';
  const entry: CodexEntry = {
    nodeId: raw.nodeId,
    targetName,
    subject,
    word: raw.word,
    discoveredAt: typeof raw.discoveredAt === 'number' && Number.isFinite(raw.discoveredAt) ? raw.discoveredAt : 0,
  };
  if (typeof raw.diaryTag === 'string') entry.diaryTag = raw.diaryTag;
  return entry;
}

export function createUiStore(options: UiStoreOptions = {}): UiStore {
  const listeners = new Set<UiStoreListener>();
  let lastStarReason: string | null = null;

  const state = reactive<UiStoreState>({
    stars: normalizeStars(options.stars ?? 0),
    codex: (options.codex ?? [])
      .map((entry) => normalizeCodexEntry(entry))
      .filter((entry): entry is CodexEntry => entry !== null),
    tier: options.tier ?? 'starter_6_7',
    eyeCare: cloneEyeCare(options.eyeCare ?? defaultEyeCareSetting(20)),
    muted: options.muted ?? false,
  });

  const notify = (): void => {
    const snapshot: UiStoreState = {
      stars: state.stars,
      codex: state.codex.map((entry) => ({ ...entry })),
      tier: state.tier,
      eyeCare: cloneEyeCare(state.eyeCare),
      muted: state.muted,
    };
    for (const listener of [...listeners]) {
      try {
        listener(snapshot);
      } catch {
        // 监听器异常不能影响 UI 状态更新
      }
    }
  };

  const store: UiStore = {
    state,
    get stars() {
      return state.stars;
    },
    get lastStarReason() {
      return lastStarReason;
    },
    addStars(amount: number, reason?: string): number {
      const delta = normalizeStars(amount);
      if (delta <= 0) return state.stars;
      state.stars += delta;
      lastStarReason = reason ?? null;
      notify();
      return state.stars;
    },
    setStars(total: number): void {
      state.stars = normalizeStars(total);
      notify();
    },
    hasCodex(nodeId: string): boolean {
      return state.codex.some((entry) => entry.nodeId === nodeId);
    },
    getCodexEntry(nodeId: string): CodexEntry | undefined {
      const found = state.codex.find((entry) => entry.nodeId === nodeId);
      return found ? { ...found } : undefined;
    },
    recordCodex(entry): boolean {
      if (store.hasCodex(entry.nodeId)) return false;
      const normalized = normalizeCodexEntry(entry);
      if (!normalized) return false;
      state.codex.push(normalized);
      notify();
      return true;
    },
    setTier(tier: DifficultyTier): void {
      if (state.tier === tier) return;
      state.tier = tier;
      notify();
    },
    setEyeCare(setting: EyeCareSetting): void {
      if (eyeCareSettingEquals(state.eyeCare, setting)) return;
      state.eyeCare = cloneEyeCare(setting);
      notify();
    },
    setMuted(muted: boolean): void {
      const next = Boolean(muted);
      if (state.muted === next) return;
      state.muted = next;
      notify();
    },
    toSaveData(): UiSaveData {
      return {
        version: 1,
        stars: state.stars,
        codex: state.codex.map((entry) => ({ ...entry })),
        tier: state.tier,
        eyeCare: cloneEyeCare(state.eyeCare),
        muted: state.muted,
      };
    },
    hydrate(data): void {
      if (!data || typeof data !== 'object') return;
      if (typeof data.stars === 'number') state.stars = normalizeStars(data.stars);
      if (Array.isArray(data.codex)) {
        const seen = new Set<string>();
        const entries: CodexEntry[] = [];
        for (const raw of data.codex) {
          const normalized = normalizeCodexEntry(raw);
          if (!normalized || seen.has(normalized.nodeId)) continue;
          seen.add(normalized.nodeId);
          entries.push(normalized);
        }
        state.codex = entries;
      }
      if (data.tier === 'starter_6_7' || data.tier === 'advanced_8_10') state.tier = data.tier;
      if (data.eyeCare) {
        if (data.eyeCare.kind === 'minutes' && (data.eyeCare.minutes === 20 || data.eyeCare.minutes === 30)) {
          state.eyeCare = { kind: 'minutes', minutes: data.eyeCare.minutes };
        } else if (
          data.eyeCare.kind === 'demo' &&
          Number.isFinite(data.eyeCare.totalMs) &&
          Number.isFinite(data.eyeCare.sunsetLeadMs)
        ) {
          state.eyeCare = {
            kind: 'demo',
            totalMs: Math.max(1, data.eyeCare.totalMs),
            sunsetLeadMs: Math.max(0, data.eyeCare.sunsetLeadMs),
          };
        }
      }
      if (typeof data.muted === 'boolean') state.muted = data.muted;
      notify();
    },
    reset(): void {
      state.stars = 0;
      state.codex = [];
      state.tier = 'starter_6_7';
      state.eyeCare = defaultEyeCareSetting(20);
      state.muted = false;
      lastStarReason = null;
      notify();
    },
    subscribe(listener: UiStoreListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return store;
}

/** 任意来源（本地恢复 / 存档加载）的旧数据中提取 UI 状态快照，字段缺失时安全忽略。 */
export function extractUiSaveData(raw: unknown): Partial<UiSaveData> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const source = record.ui && typeof record.ui === 'object' && !Array.isArray(record.ui)
    ? (record.ui as Record<string, unknown>)
    : record;
  const result: Partial<UiSaveData> = {};
  if (typeof source.stars === 'number') result.stars = normalizeStars(source.stars);
  if (Array.isArray(source.codex)) {
    result.codex = source.codex
      .map((entry) => normalizeCodexEntry(entry as Partial<CodexEntry>))
      .filter((entry): entry is CodexEntry => entry !== null);
  }
  if (source.tier === 'starter_6_7' || source.tier === 'advanced_8_10') result.tier = source.tier;
  if (source.eyeCare && typeof source.eyeCare === 'object') {
    result.eyeCare = cloneEyeCare(source.eyeCare as EyeCareSetting);
  }
  if (typeof source.muted === 'boolean') result.muted = source.muted;
  return result;
}
