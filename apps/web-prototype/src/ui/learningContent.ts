/**
 * 题库内容装载（T13）：通过 Vite `?raw` 读取 packages/content/nodes/*.json。
 * UI 层所有词条 / 题面 / 选项文案都来自这里（或调用方注入的 LearningService），
 * 严禁在组件里硬编码词条文案。
 */

import type { IClock, IEventBus, IRandom } from '@island/core/ports';
import { LearningService, SeededRandom } from '@island/core/learning';
import type {
  DifficultyTier,
  LearningNodeV2,
  UiComponentKind,
} from '@island/core/types';

import marketBuyAppleRaw from '../../../../packages/content/nodes/market_buy_apple_01.json?raw';
import marketBuyPencilRaw from '../../../../packages/content/nodes/market_buy_pencil_01.json?raw';
import marketAppleEnglishRaw from '../../../../packages/content/nodes/market_apple_english_01.json?raw';
import marketAppleHanziRaw from '../../../../packages/content/nodes/market_apple_hanzi_01.json?raw';
import marketApplePinyinRaw from '../../../../packages/content/nodes/market_apple_pinyin_01.json?raw';
import homePuppyEnglishRaw from '../../../../packages/content/nodes/home_puppy_english_01.json?raw';
import constructionExcavator01Raw from '../../../../packages/content/nodes/construction_excavator_count_01.json?raw';
import constructionExcavator02Raw from '../../../../packages/content/nodes/construction_excavator_count_02.json?raw';
import towerTakeoffRaw from '../../../../packages/content/nodes/tower_takeoff_en_01.json?raw';
import towerThanksRaw from '../../../../packages/content/nodes/tower_thanks_en_01.json?raw';

/** 所有题库节点原始 JSON 文本（打包时内联，无额外网络请求）。 */
export const LEARNING_NODE_RAW_TEXTS: readonly string[] = [
  marketBuyAppleRaw,
  marketBuyPencilRaw,
  marketAppleEnglishRaw,
  marketAppleHanziRaw,
  marketApplePinyinRaw,
  homePuppyEnglishRaw,
  constructionExcavator01Raw,
  constructionExcavator02Raw,
  towerTakeoffRaw,
  towerThanksRaw,
];

export type LearningNodeRecord = Readonly<Record<string, LearningNodeV2>>;

const VALID_TIERS: readonly DifficultyTier[] = ['starter_6_7', 'advanced_8_10'];
const VALID_UI_COMPONENTS: readonly UiComponentKind[] = ['scanner', 'drag_tray', 'voice_capsule'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 最小结构校验：确保节点是 LearningNode v2 且具备两个档位与奖励配置。 */
export function parseLearningNode(raw: unknown): LearningNodeV2 {
  if (!isRecord(raw)) throw new Error('LearningNode JSON 必须为对象');
  if (raw.version !== 2) throw new Error(`LearningNode ${String(raw.nodeId)}: version 必须为 2`);
  if (typeof raw.nodeId !== 'string' || raw.nodeId.length === 0) {
    throw new Error('LearningNode nodeId 缺失');
  }
  if (typeof raw.subject !== 'string') throw new Error(`LearningNode ${raw.nodeId}: subject 缺失`);
  if (!VALID_UI_COMPONENTS.includes(raw.uiComponent as UiComponentKind)) {
    throw new Error(`LearningNode ${raw.nodeId}: 未知 uiComponent ${String(raw.uiComponent)}`);
  }
  if (!isRecord(raw.assets) || typeof raw.assets.voice !== 'string') {
    throw new Error(`LearningNode ${raw.nodeId}: assets.voice 缺失`);
  }
  if (!Array.isArray(raw.acceptKeywords)) {
    throw new Error(`LearningNode ${raw.nodeId}: acceptKeywords 缺失`);
  }
  if (!isRecord(raw.tier)) throw new Error(`LearningNode ${raw.nodeId}: tier 缺失`);
  const tier = raw.tier as Record<string, unknown>;
  for (const name of VALID_TIERS) {
    const config = tier[name];
    if (!isRecord(config) || typeof config.promptText !== 'string' || typeof config.promptVoice !== 'string') {
      throw new Error(`LearningNode ${raw.nodeId}: tier.${name} 不完整`);
    }
  }
  if (!isRecord(raw.reward) || typeof raw.reward.star !== 'number') {
    throw new Error(`LearningNode ${raw.nodeId}: reward 缺失`);
  }
  if (!Array.isArray(raw.hintLadder)) {
    throw new Error(`LearningNode ${raw.nodeId}: hintLadder 缺失`);
  }
  return raw as unknown as LearningNodeV2;
}

export function parseLearningNodes(rawTexts: readonly string[]): LearningNodeRecord {
  const nodes: Record<string, LearningNodeV2> = {};
  for (const text of rawTexts) {
    const parsed = parseLearningNode(JSON.parse(text) as unknown);
    nodes[parsed.nodeId] = parsed;
  }
  return nodes;
}

/** 默认题库（10 个节点，全部来自 packages/content/nodes/*.json）。 */
export const DEFAULT_LEARNING_NODES: LearningNodeRecord = parseLearningNodes(LEARNING_NODE_RAW_TEXTS);

export const SCANNER_NODE_IDS: readonly string[] = Object.values(DEFAULT_LEARNING_NODES)
  .filter((node) => node.uiComponent === 'scanner')
  .map((node) => node.nodeId);

export const DRAG_TRAY_NODE_IDS: readonly string[] = Object.values(DEFAULT_LEARNING_NODES)
  .filter((node) => node.uiComponent === 'drag_tray')
  .map((node) => node.nodeId);

export const DEFAULT_DRAG_TRAY_NODE_ID = 'market_buy_apple_01';
export const DEFAULT_TIER: DifficultyTier = 'starter_6_7';

/** 系统时钟（仅 UI 应用层使用；packages/core 逻辑仍由注入端口驱动）。 */
export function createSystemClock(): IClock {
  return {
    nowMs: () => Date.now(),
    todayIndex: () => Math.floor((Date.now() + 8 * 60 * 60 * 1000) / (24 * 60 * 60 * 1000)),
  };
}

export interface DefaultLearningServiceOptions {
  random?: IRandom;
  clock?: IClock;
  eventBus?: IEventBus;
  nodes?: LearningNodeRecord;
  seed?: number;
}

/** 用默认题库创建 LearningService 的便捷工厂（主控可自行创建并注入，效果相同）。 */
export function createDefaultLearningService(options: DefaultLearningServiceOptions = {}): LearningService {
  return new LearningService({
    nodes: options.nodes ?? DEFAULT_LEARNING_NODES,
    random: options.random ?? new SeededRandom(options.seed ?? 20241224),
    clock: options.clock ?? createSystemClock(),
    ...(options.eventBus ? { eventBus: options.eventBus } : {}),
  });
}

/** 将 LearningNodeRecord 转为数组（按 nodeId 排序，稳定顺序）。 */
export function listLearningNodes(nodes: LearningNodeRecord = DEFAULT_LEARNING_NODES): LearningNodeV2[] {
  return Object.values(nodes).sort((left, right) => left.nodeId.localeCompare(right.nodeId));
}
