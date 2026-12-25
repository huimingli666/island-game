/**
 * T15 语音 Spike 关键词表。
 *
 * 关键词与 `packages/content/nodes/` 中 `voice_capsule` / 英语节点呼应：
 * - `tower_takeoff_en_01`（voice_capsule）：ready / go / takeoff
 * - `tower_thanks_en_01`（voice_capsule）：thank you / thanks / thank
 * - `market_apple_english_01`（英语单词节点）：apple / apples
 *
 * 注意：这里只做关键词清单与展示，不代表真实模型已经可用。
 */
export type KeywordId = 'ready' | 'go' | 'apple' | 'takeoff' | 'thanks';

export interface VoiceKeyword {
  readonly id: KeywordId;
  readonly label: string;
  readonly zh: string;
  readonly aliases: readonly string[];
  readonly contentNodes: readonly string[];
}

export const VOICE_KEYWORDS: readonly VoiceKeyword[] = [
  {
    id: 'ready',
    label: 'ready',
    zh: '准备好了',
    aliases: ['ready'],
    contentNodes: ['tower_takeoff_en_01'],
  },
  {
    id: 'go',
    label: 'go',
    zh: '出发',
    aliases: ['go'],
    contentNodes: ['tower_takeoff_en_01'],
  },
  {
    id: 'apple',
    label: 'apple',
    zh: '苹果',
    aliases: ['apple', 'apples'],
    contentNodes: ['market_apple_english_01'],
  },
  {
    id: 'takeoff',
    label: 'takeoff',
    zh: '起飞',
    aliases: ['takeoff', 'take off'],
    contentNodes: ['tower_takeoff_en_01'],
  },
  {
    id: 'thanks',
    label: 'thanks',
    zh: '谢谢',
    aliases: ['thanks', 'thank you', 'thank'],
    contentNodes: ['tower_thanks_en_01'],
  },
];

const KEYWORD_IDS: readonly KeywordId[] = ['ready', 'go', 'apple', 'takeoff', 'thanks'];

export function isKeywordId(value: unknown): value is KeywordId {
  return typeof value === 'string' && (KEYWORD_IDS as readonly string[]).includes(value);
}

export function getKeyword(id: KeywordId): VoiceKeyword {
  const found = VOICE_KEYWORDS.find((keyword) => keyword.id === id);
  if (!found) {
    throw new Error(`未知的语音关键词：${id}`);
  }
  return found;
}
