/** 学龄档位（与 LearningNode v2 tier 字段键名完全一致）。 */
export type DifficultyTier = 'starter_6_7' | 'advanced_8_10';

/** 微交互 UI 组件类型。 */
export type UiComponentKind = 'scanner' | 'drag_tray' | 'voice_capsule';

/** 题库学科分类。 */
export type Subject = 'hanzi' | 'pinyin' | 'math' | 'english' | 'safety';

/** HintLadder 阶梯提示：第 1 次 target 发光，第 2 次小金毛示范。全程零红叉、零扣分。 */
export type HintAction = 'glow_target' | 'dog_fetch_demo';

/** 奖励配置：命中后发放星星 / 能量并写入日记标签。 */
export interface LearningNodeReward {
  star: number;
  energy: number;
  diaryTag: string;
}

/** 参数区间，对应 JSON 中的 [min, max]。 */
export type ParamRange = [number, number];

/** LearningNode v2 的档位配置（starter_6_7 / advanced_8_10）。 */
export interface LearningNodeTierConfig {
  /**
   * 题面文本，可包含 {param} 占位符（如 {price} / {qty} / {count} / {answer}），
   * 由 QuestionGenerator 按本档位采样参数替换；禁止在 TS 中硬编码文案。
   */
  promptText: string;
  /** 预录配音 cue ID。 */
  promptVoice: string;
  /** 兜底点选按钮数量（1..3）。 */
  fallbackChoices: number;
  /** 静态候选答案（scanner / voice_capsule 使用）；正确项由 acceptKeywords 判定。 */
  choices?: string[];
  /** 动态参数采样区间，键名即占位符名。 */
  paramRange?: Record<string, ParamRange>;
  /** 硬币 / 积木面额集合（drag_tray 使用）。 */
  coins?: number[];
  /** 出题 / 判定模式标识（如 exact_payment / make_change_from_50 / count_to_choices）。 */
  mode?: string;
  /** 找零类题目的实付金额（如 50）。 */
  paidAmount?: number;
}

/** LearningNode v2 assets：voice 为必填预录配音 cue；其他键可放扫描目标等资产 ID。 */
export interface LearningNodeAssets {
  voice: string;
  [key: string]: string;
}

/**
 * LearningNode v2（兼容 GDD V1.3 Schema 01 与 TDD V1.0 扩展字段）。
 * JSON 字段名与 C# 类型保持完全一致。
 */
export interface LearningNodeV2 {
  version: 2;
  nodeId: string;
  zone: string;
  subject: Subject;
  uiComponent: UiComponentKind;
  assets: LearningNodeAssets;
  acceptKeywords: string[];
  fuzzyThreshold: number;
  tier: Record<DifficultyTier, LearningNodeTierConfig>;
  hintLadder: HintAction[];
  reward: LearningNodeReward;
}

/**
 * 带参数题目实例（TDD V1.0 QuestionInstance 的 1:1 对照）。
 * tier / uiComponent / params 为 Phase A 供 Vue 叠加层直接消费的附加字段。
 */
export interface QuestionInstance {
  nodeId: string;
  promptText: string;
  promptVoiceKey: string;
  choices: string[];
  acceptKeywords: string[];
  fuzzyThreshold: number;
  attemptCount: number;
  tier: DifficultyTier;
  uiComponent: UiComponentKind;
  /** 本次动态采样的参数（含 {answer} 等派生值），供 drag_tray 渲染。 */
  params: Readonly<Record<string, number | string | readonly number[]>>;
}

/**
 * 作答载荷：三种微交互统一入口。
 * 判定优先级：selectedValues > text > choiceIndex。
 */
export interface AnswerPayload {
  /** 语音识别或扫描得到的文本。 */
  text?: string;
  /** 兜底点选选中的选项下标。 */
  choiceIndex?: number;
  /** drag_tray 拖入的硬币 / 积木面额列表。 */
  selectedValues?: readonly number[];
  /** 本题已思考时长（ms），用于 6 秒犹豫提示。 */
  elapsedMs?: number;
}

/** 判定结果：未命中只给阶梯提示，绝不扣分、不显示红叉。 */
export interface JudgeResult {
  correct: boolean;
  /** 命中的关键词；未命中或数学模式按数值判定时为 null。 */
  matchedKeyword: string | null;
  /** 0..1 的相似度；数值判定题目为 1 或 0。 */
  similarity: number;
  /** 未命中时返回下一阶梯提示（glow_target → dog_fetch_demo）；命中时为 null。 */
  hint: HintAction | null;
  /** 命中时发放的奖励；未命中为 null。 */
  reward: LearningNodeReward | null;
  /** 累计未命中次数（含本次），用于 HintLadder 与 SoftReviewQueue。 */
  missCount: number;
}

/** 学习服务契约（实现由 T03 的 packages/core/src/learning/ 提供）。 */
export interface ILearningService {
  buildNext(nodeId: string, tier: DifficultyTier): QuestionInstance;
  submitAnswer(q: QuestionInstance, input: AnswerPayload): JudgeResult;
  peekHint(q: QuestionInstance, missCount: number): HintAction;
}
