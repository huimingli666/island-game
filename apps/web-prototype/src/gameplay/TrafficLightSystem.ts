/**
 * 红绿灯等待反馈（T12）：
 * - 周期红 → 绿 → 黄 → 红，并同步红绿灯灯泡自发光强度与斑马线两端信号灯条；
 * - 绿灯踏入斑马线并走到对面 → 小星星 + 鼓励事件（零惩罚）；
 * - 红灯（或黄灯）踏入斑马线 → 由交警占位 NPC 温和引导退回路边等待，无碰撞/掉血/吓人音效；
 * - 若在绿灯时已进入斑马线、中途灯色变化，不追溯处罚，抵达对面仍给予奖励。
 */

import {
  BoxGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  type Vector3,
} from 'three';
import type { IEventBus } from '@island/core/ports';
import { GameEventBus } from './GameEventBus';
import {
  GAMEPLAY_EVENTS,
  type TrafficCrossingRewardEvent,
  type TrafficGentleGuideEvent,
  type TrafficLightChangedEvent,
  type TrafficLightColor,
} from './gameEvents';

export interface TrafficLightZone {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface TrafficLightLampNames {
  red: string;
  yellow: string;
  green: string;
}

export interface TrafficLightSystemOptions {
  eventBus?: IEventBus;
  scene?: Object3D | null;
  redSec?: number;
  greenSec?: number;
  yellowSec?: number;
  initialColor?: TrafficLightColor;
  /** 默认对应 T08 斑马线（x≈8.5，横跨 z∈[-2.5,2.5]）的穿越区域。 */
  zone?: TrafficLightZone;
  northReturnZ?: number;
  southReturnZ?: number;
  starsPerCrossing?: number;
  sticker?: string;
  /** 同步 T08 红绿灯占位灯泡的自发光强度。 */
  lampNames?: TrafficLightLampNames;
  /** 在斑马线两端生成随灯色同步的信号灯条（SM_ 命名）。 */
  createZebraIndicators?: boolean;
}

export interface TrafficLightState {
  color: TrafficLightColor;
  remainingSec: number;
  crossingAllowed: boolean;
  onCrossing: boolean;
  crossingStartSide: 'north' | 'south' | null;
  pendingReward: 'north' | 'south' | null;
  rewardCount: number;
  guideCount: number;
}

const DEFAULT_RED_SEC = 8;
const DEFAULT_GREEN_SEC = 8;
const DEFAULT_YELLOW_SEC = 2;
const DEFAULT_ZONE: TrafficLightZone = { minX: 7.0, maxX: 10.0, minZ: -2.7, maxZ: 2.7 };
const DEFAULT_LAMP_NAMES: TrafficLightLampNames = {
  red: 'SM_TrafficLight_LampRed',
  yellow: 'SM_TrafficLight_LampYellow',
  green: 'SM_TrafficLight_LampGreen',
};
const ZEBRA_SIGNAL_X = 8.5;
const ZEBRA_SIGNAL_Z = 2.75;
const ZEBRA_SIGNAL_Y = 0.17;
const MAX_STEP_SEC = 0.1;
const ACTIVE_EMISSIVE = 1.4;
const INACTIVE_EMISSIVE = 0.08;

const COLOR_VALUES: Record<TrafficLightColor, number> = {
  red: 0xff4d4f,
  yellow: 0xffcc4d,
  green: 0x4be07a,
};

function nextColor(color: TrafficLightColor): TrafficLightColor {
  if (color === 'red') return 'green';
  if (color === 'green') return 'yellow';
  return 'red';
}

function finitePositive(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!(value > 0) || !Number.isFinite(value)) {
    throw new RangeError(`TrafficLightSystem: ${name} must be a positive finite number`);
  }
  return value;
}

export class TrafficLightSystem {
  readonly state: TrafficLightState;
  private readonly eventBus: IEventBus;
  private readonly scene: Object3D | null;
  private readonly redSec: number;
  private readonly greenSec: number;
  private readonly yellowSec: number;
  private readonly zone: TrafficLightZone;
  private readonly northReturnZ: number;
  private readonly southReturnZ: number;
  private readonly starsPerCrossing: number;
  private readonly sticker: string;
  private readonly lampMeshes: Partial<Record<TrafficLightColor, Mesh>> = {};
  private readonly lampBaseIntensity = new Map<Mesh, number>();
  private readonly indicatorGroup: Group | null = null;
  private readonly indicatorMeshes: Mesh[] = [];
  private readonly indicatorGeometry: BoxGeometry | null = null;
  private readonly indicatorMaterials: MeshBasicMaterial[] = [];
  private color: TrafficLightColor;
  private remainingSec: number;
  private insideZone = false;
  private crossingStartSide: 'north' | 'south' | null = null;
  private pendingReward: 'north' | 'south' | null = null;
  private rewardCount = 0;
  private guideCount = 0;
  private disposed = false;

  constructor(options: TrafficLightSystemOptions = {}) {
    this.eventBus = options.eventBus ?? new GameEventBus();
    this.scene = options.scene ?? null;
    this.redSec = finitePositive(options.redSec, DEFAULT_RED_SEC, 'redSec');
    this.greenSec = finitePositive(options.greenSec, DEFAULT_GREEN_SEC, 'greenSec');
    this.yellowSec = finitePositive(options.yellowSec, DEFAULT_YELLOW_SEC, 'yellowSec');
    this.color = options.initialColor ?? 'red';
    this.remainingSec = this.durationFor(this.color);
    const zone = options.zone ?? DEFAULT_ZONE;
    if (!(zone.minX < zone.maxX) || !(zone.minZ < zone.maxZ)) {
      throw new RangeError('TrafficLightSystem: invalid crossing zone');
    }
    this.zone = { ...zone };
    this.northReturnZ = options.northReturnZ ?? 3.9;
    this.southReturnZ = options.southReturnZ ?? -3.9;
    this.starsPerCrossing = options.starsPerCrossing ?? 1;
    this.sticker = options.sticker ?? '绿灯小卫士';

    const lampNames = options.lampNames ?? DEFAULT_LAMP_NAMES;
    if (this.scene) {
      for (const color of ['red', 'yellow', 'green'] as const) {
        const mesh = this.scene.getObjectByName(lampNames[color]) as Mesh | undefined;
        if (mesh && (mesh as Mesh).isMesh === true) {
          this.lampMeshes[color] = mesh;
          const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
          if (material instanceof MeshStandardMaterial) {
            this.lampBaseIntensity.set(mesh, material.emissiveIntensity);
          }
        }
      }
      if (options.createZebraIndicators !== false) {
        const group = new Group();
        group.name = 'SM_ZebraCrossing_Lights';
        const geometry = new BoxGeometry(0.62, 0.06, 0.16);
        const northMaterial = new MeshBasicMaterial({
          name: 'M_ZebraSignal_North',
          color: COLOR_VALUES[this.color],
          toneMapped: false,
        });
        const southMaterial = new MeshBasicMaterial({
          name: 'M_ZebraSignal_South',
          color: COLOR_VALUES[this.color],
          toneMapped: false,
        });
        const north = new Mesh(geometry, northMaterial);
        north.name = 'SM_ZebraSignal_North';
        north.position.set(ZEBRA_SIGNAL_X, ZEBRA_SIGNAL_Y, ZEBRA_SIGNAL_Z);
        const south = new Mesh(geometry, southMaterial);
        south.name = 'SM_ZebraSignal_South';
        south.position.set(ZEBRA_SIGNAL_X, ZEBRA_SIGNAL_Y, -ZEBRA_SIGNAL_Z);
        north.castShadow = false;
        south.castShadow = false;
        north.receiveShadow = false;
        south.receiveShadow = false;
        group.add(north, south);
        this.scene.add(group);
        this.indicatorGroup = group;
        this.indicatorMeshes.push(north, south);
        this.indicatorGeometry = geometry;
        this.indicatorMaterials.push(northMaterial, southMaterial);
      }
    }
    this.state = {
      color: this.color,
      remainingSec: this.remainingSec,
      crossingAllowed: this.color === 'green',
      onCrossing: false,
      crossingStartSide: null,
      pendingReward: null,
      rewardCount: 0,
      guideCount: 0,
    };
    this.applyVisuals(true);
    this.syncState();
  }

  get isCrossingAllowed(): boolean {
    return this.color === 'green';
  }

  get currentColor(): TrafficLightColor {
    return this.color;
  }

  /** 调试 / 测试：直接切换灯色并同步视觉与事件。 */
  setColor(color: TrafficLightColor, remainingSec?: number, emit = true): void {
    if (this.disposed) return;
    this.color = color;
    this.remainingSec =
      remainingSec !== undefined && Number.isFinite(remainingSec) && remainingSec > 0
        ? remainingSec
        : this.durationFor(color);
    this.applyVisuals(true);
    this.syncState();
    if (emit) this.emitLightChanged();
  }

  /**
   * 每帧更新：推进灯色周期，并根据玩家位置处理斑马线进入 / 通过 / 温和引导。
   * playerPosition 缺省时仅更新灯色与视觉，不处理行人逻辑。
   */
  update(dt: number, playerPosition?: Vector3): void {
    if (this.disposed) return;
    const step = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), MAX_STEP_SEC) : 0;
    if (step > 0) {
      this.advanceLight(step);
    }
    if (playerPosition) {
      this.handlePedestrian(playerPosition);
    }
    this.syncState();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [mesh, intensity] of this.lampBaseIntensity) {
      const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      if (material instanceof MeshStandardMaterial) {
        material.emissiveIntensity = intensity;
      }
    }
    this.lampBaseIntensity.clear();
    this.indicatorGroup?.removeFromParent();
    this.indicatorGeometry?.dispose();
    for (const material of this.indicatorMaterials) material.dispose();
    this.indicatorMaterials.length = 0;
    this.indicatorMeshes.length = 0;
  }

  private durationFor(color: TrafficLightColor): number {
    if (color === 'red') return this.redSec;
    if (color === 'green') return this.greenSec;
    return this.yellowSec;
  }

  private advanceLight(step: number): void {
    this.remainingSec -= step;
    let changed = false;
    let guard = 0;
    while (this.remainingSec <= 0 && guard < 8) {
      this.color = nextColor(this.color);
      this.remainingSec += this.durationFor(this.color);
      changed = true;
      guard += 1;
    }
    if (changed) {
      this.applyVisuals(true);
      this.emitLightChanged();
    }
  }

  private handlePedestrian(position: Vector3): void {
    const x = position.x;
    const z = position.z;
    const inside =
      x >= this.zone.minX &&
      x <= this.zone.maxX &&
      z >= this.zone.minZ &&
      z <= this.zone.maxZ;

    if (!this.insideZone && inside) {
      const side: 'north' | 'south' = z >= 0 ? 'north' : 'south';
      this.crossingStartSide = side;
      if (this.color === 'green') {
        this.pendingReward = side;
      } else {
        this.pendingReward = null;
        this.guideCount += 1;
        const red = this.color === 'red';
        const event: TrafficGentleGuideEvent = {
          message: red
            ? '现在是红灯，交警叔叔吹哨提醒：请先退回路边等一等，绿灯再走更安全。'
            : '黄灯亮了，请稍微等一等，等绿灯再通过斑马线。',
          npc: 'traffic_guard_placeholder',
          whistle: red,
          returnSide: side,
          returnToZ: side === 'north' ? this.northReturnZ : this.southReturnZ,
        };
        this.eventBus.emit(GAMEPLAY_EVENTS.trafficGentleGuide, event);
      }
    } else if (this.insideZone && !inside) {
      const exitSide: 'north' | 'south' = z >= 0 ? 'north' : 'south';
      if (this.pendingReward && exitSide !== this.pendingReward) {
        this.rewardCount += 1;
        const direction = this.pendingReward;
        const event: TrafficCrossingRewardEvent = {
          stars: this.starsPerCrossing,
          sticker: this.sticker,
          message: '绿灯通过斑马线，真棒！交警叔叔向你敬礼。',
          direction,
        };
        this.eventBus.emit(GAMEPLAY_EVENTS.trafficCrossingReward, event);
      }
      this.pendingReward = null;
      this.crossingStartSide = null;
    }
    this.insideZone = inside;
  }

  private emitLightChanged(): void {
    const message =
      this.color === 'red'
        ? '红灯：请在路边等待'
        : this.color === 'green'
          ? '绿灯：可以安全通过斑马线'
          : '黄灯：请等一等';
    const event: TrafficLightChangedEvent = {
      color: this.color,
      remainingSec: this.remainingSec,
      crossingAllowed: this.color === 'green',
      message,
    };
    this.eventBus.emit(GAMEPLAY_EVENTS.trafficLightChanged, event);
  }

  private applyVisuals(updateLamps: boolean): void {
    for (const color of ['red', 'yellow', 'green'] as const) {
      const mesh = this.lampMeshes[color];
      if (!mesh) continue;
      const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      if (material instanceof MeshStandardMaterial) {
        if (updateLamps) {
          const active = color === this.color;
          material.emissiveIntensity = active
            ? Math.max(ACTIVE_EMISSIVE, this.lampBaseIntensity.get(mesh) ?? 0)
            : INACTIVE_EMISSIVE;
          material.needsUpdate = true;
        }
      }
    }
    for (const mesh of this.indicatorMeshes) {
      const material = mesh.material;
      if (material instanceof MeshBasicMaterial) {
        material.color.setHex(COLOR_VALUES[this.color]);
      }
    }
  }

  private syncState(): void {
    this.state.color = this.color;
    this.state.remainingSec = Math.max(0, this.remainingSec);
    this.state.crossingAllowed = this.color === 'green';
    this.state.onCrossing = this.insideZone;
    this.state.crossingStartSide = this.crossingStartSide;
    this.state.pendingReward = this.pendingReward;
    this.state.rewardCount = this.rewardCount;
    this.state.guideCount = this.guideCount;
  }
}
