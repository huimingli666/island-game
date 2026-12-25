/**
 * T09–T12 玩法系统对外事件契约（供 T13/T14 UI、音频与特效层订阅）。
 * 所有事件均为正向、温和反馈；不包含惩罚、掉血或吓人音效语义。
 */
export const GAMEPLAY_EVENTS = {
  // T12 红绿灯
  trafficLightChanged: 'traffic.light.changed',
  trafficCrossingReward: 'traffic.crossing.reward',
  trafficGentleGuide: 'traffic.gentle.guide',
  // T12 小屋互动
  homeOutfitChanged: 'home.outfit.changed',
  homePuddleRainbow: 'home.puddle.rainbow',
  homeInteract: 'home.interact',
  // T12 四态采集
  gatherableStateChanged: 'gatherable.state.changed',
  itemCollected: 'item.collected',
  // T10 滑草
  grassSlideStarted: 'grassSlide.started',
  grassSlideEnded: 'grassSlide.ended',
  grassSlideBoostChanged: 'grassSlide.boost.changed',
  // T10/T11 第一视角容器
  fpvViewChanged: 'fpv.view.changed',
  // T11 过山车
  coasterRideStarted: 'coaster.ride.started',
  coasterRideEnded: 'coaster.ride.ended',
  coasterStationStop: 'coaster.station.stop',
  coasterViewChanged: 'coaster.view.changed',
} as const;

export type GameplayEventName = (typeof GAMEPLAY_EVENTS)[keyof typeof GAMEPLAY_EVENTS];

// ---------------- T10 ----------------
export interface FpvViewChangedEvent {
  rigId: string;
  firstPerson: boolean;
  mount: string;
  fovDeg: number;
  rollDeg: number;
}

export interface GrassSlideStartedEvent {
  fovDeg: number;
  maxSpeed: number;
  mountNames: readonly string[];
}

export interface GrassSlideEndedEvent {
  distanceM: number;
  peakSpeed: number;
  reason: 'stopped' | 'exited';
}

export interface GrassSlideBoostChangedEvent {
  active: boolean;
  source: 'bento' | 'none';
}

// ---------------- T11 ----------------
export interface CoasterRideStartedEvent {
  stationIndex: number;
  maxSpeed: number;
  fovDeg: number;
}

export interface CoasterRideEndedEvent {
  stationIndex: number;
  lapCount: number;
  exitedEarly: boolean;
}

export interface CoasterStationStopEvent {
  stationIndex: number;
  lapCount: number;
  dwellSec: number;
  cheer: boolean;
}

export interface CoasterViewChangedEvent {
  firstPerson: boolean;
  fovDeg: number;
}

// ---------------- T12 ----------------
export type TrafficLightColor = 'red' | 'yellow' | 'green';

export interface TrafficLightChangedEvent {
  color: TrafficLightColor;
  remainingSec: number;
  /** 是否允许行人过街（黄灯与绿灯过渡语义由系统定义，见 TrafficLightSystem）。 */
  crossingAllowed: boolean;
  message: string;
}

export interface TrafficCrossingRewardEvent {
  stars: number;
  sticker?: string;
  message: string;
  /** 通过方向：north / south（东西向主路两侧）。 */
  direction: 'north' | 'south';
}

export interface TrafficGentleGuideEvent {
  message: string;
  npc: 'traffic_guard_placeholder';
  whistle: boolean;
  /** 建议回到的路边方向（世界 z 的正负侧）。 */
  returnSide: 'north' | 'south';
  returnToZ: number;
}

export type HomeOutfit = 'sunny' | 'rainy';

export interface HomeOutfitChangedEvent {
  outfit: HomeOutfit;
  rainBoots: boolean;
  message: string;
}

export interface HomePuddleRainbowEvent {
  outfit: HomeOutfit;
  message: string;
  sparkle: boolean;
  rainbow: boolean;
}

export type HomeInteractKind = 'wardrobe' | 'meal' | 'rest';

export interface HomeInteractEvent {
  kind: HomeInteractKind;
  message: string;
  lifeDirective?: string;
}

export type GatherableState = 'Idle' | 'Digging' | 'Revealed' | 'Collected';

export interface GatherableStateChangedEvent {
  nodeId: string;
  state: GatherableState;
  previousState: GatherableState;
  itemType?: string;
  message: string;
}

export interface ItemCollectedEvent {
  nodeId: string;
  itemType: string;
  learningNodeId: string | null;
  count: number;
  stars: number;
}
