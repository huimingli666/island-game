/**
 * UI 与音频模块统一出口（T13 / T14）。
 * 主控推荐：
 *   import { GameUiRoot, createUiStore, DEFAULT_LEARNING_NODES, createDefaultLearningService } from './ui';
 *   import { AudioManager } from './audio';
 *   import { SunsetController } from './render/SunsetController';
 */

export { default as GameUiRoot } from './GameUiRoot.vue';
export { default as HudOverlay } from './HudOverlay.vue';
export { default as TouchControls, type TouchMoveVector } from './TouchControls.vue';
export {
  default as ScannerEyeOverlay,
  type ScanTargetPosition,
} from './ScannerEyeOverlay.vue';
export { default as HeroMoodHint } from './HeroMoodHint.vue';
export { default as DragTrayModal } from './DragTrayModal.vue';
export { default as ParentalGateModal } from './ParentalGateModal.vue';
export { default as DiarySummaryModal } from './DiarySummaryModal.vue';

// 内容装载
export {
  DEFAULT_DRAG_TRAY_NODE_ID,
  DEFAULT_LEARNING_NODES,
  DEFAULT_TIER,
  DRAG_TRAY_NODE_IDS,
  LEARNING_NODE_RAW_TEXTS,
  SCANNER_NODE_IDS,
  createDefaultLearningService,
  createSystemClock,
  listLearningNodes,
  parseLearningNode,
  parseLearningNodes,
  type DefaultLearningServiceOptions,
  type LearningNodeRecord,
} from './learningContent';

// 共享状态
export {
  DIFFICULTY_TIER_OPTIONS,
  createUiStore,
  extractUiSaveData,
  tierLabel,
  type CodexEntry,
  type UiSaveData,
  type UiStore,
  type UiStoreListener,
  type UiStoreOptions,
  type UiStoreState,
} from './uiState';

// ScannerEye 纯逻辑
export {
  SUBJECT_BADGE,
  ScannerController,
  buildScannerCard,
  deriveScannerTargets,
  deriveScannerWord,
  findScannerTarget,
  type ScannerCardInfo,
  type ScannerControllerDeps,
  type ScannerFeedback,
  type ScannerLabel,
  type ScannerLearning,
  type ScannerTarget,
} from './scannerCatalog';
export {
  clampCardPosition,
  projectWorldToScreen,
  toVector3,
  type CardPlacement,
  type ClampOptions,
  type ProjectedPoint,
  type Vec3Like,
  type ViewportSize,
  type WorldPositionInput,
} from './sceneProjection';

// DragTray 纯逻辑
export {
  DEFAULT_HESITATION_THRESHOLD_MS,
  DRAG_TRAY_HESITATION_THRESHOLD_MS,
  DragTrayController,
  describeDragTrayQuestion,
  resolveCoinDenominations,
  resolveTargetAmount,
  suggestCoinCombination,
  type DragTrayCompletePayload,
  type DragTrayControllerDeps,
  type DragTrayHintLevel,
  type DragTrayLastAction,
  type DragTrayLearning,
  type DragTrayOutcome,
  type DragTrayPhase,
  type DragTrayRewardEvent,
  type DragTraySnapshot,
  type DragTraySubmitResult,
  type TrayCoin,
} from './dragTray';

// 家长门纯逻辑
export {
  DEFAULT_GATE_LOCK_MS,
  DEFAULT_GATE_MAX_ATTEMPTS,
  ParentalGate,
  formatGateLockSeconds,
  type ParentalGateChallenge,
  type ParentalGateOptions,
  type ParentalGateStatus,
  type ParentalGateSubmitResult,
} from './parentalGate';

// 护眼计时
export {
  EYE_CARE_DEMO_SUNSET_LEAD_MS,
  EYE_CARE_DEMO_TOTAL_MS,
  EYE_CARE_MINUTE_OPTIONS,
  EYE_CARE_SUNSET_LEAD_MS,
  EyeCareSession,
  defaultEyeCareSetting,
  describeEyeCareSetting,
  eyeCareSettingEquals,
  formatCountdownSeconds,
  quickDemoEyeCareSetting,
  resolveEyeCareSchedule,
  type EyeCareClock,
  type EyeCareMinutes,
  type EyeCarePhase,
  type EyeCareSchedule,
  type EyeCareSessionOptions,
  type EyeCareSetting,
  type EyeCareSnapshot,
  type EyeCareTimer,
} from './eyeCareSession';

// 日记数据
export {
  buildDiaryFromStore,
  createDemoDiarySummary,
  createEmptyDiarySummary,
  createSafetyHabits,
  normalizeDiarySummary,
  type DiarySafetyHabit,
  type DiarySummaryData,
  type DiaryWordItem,
} from './diarySummary';

// 存档端口
export type { SavePort } from './savePort';
