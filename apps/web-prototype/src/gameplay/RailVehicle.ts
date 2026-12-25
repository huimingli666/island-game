/**
 * 海湾过山车原型（T11）：
 * - 读取 packages/content/config/track_coaster.json 的闭环点列与速度配置；
 * - CatmullRomCurve3 弧长等距采样（getPointAt / getTangentAt），速度按坡度公式
 *   v += (-g*sin(slope) - drag*v) * dt 更新并钳制 [minSpeed, maxSpeed]；
 * - 驱动程序化 TubeGeometry 轨道与场景中的 SM_CoasterCar 车厢（缺失时自建占位）；
 * - 上车进入 SuppressScope 并复用 FpvRig（前景挂点 SM_Coaster_SafetyBar），
 *   支持一键切第一/车外视角；到站前按制动减速度预判并平稳减速停靠、触发欢呼/星光事件；
 * - 支持多站停靠：中间站停留时长为 stationDwellSec，回到起始站后自动结束并传送玩家到站台。
 */

import {
  BoxGeometry,
  CatmullRomCurve3,
  Group,
  MathUtils,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Quaternion,
  TubeGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
  type Object3D,
} from 'three';
import trackJsonText from '../../../../packages/content/config/track_coaster.json?raw';
import type { IEventBus } from '@island/core/ports';
import { SuppressScope } from '@island/core/states';
import { FpvRig } from '../camera/FpvRig';
import { FPV_RIG_CONFIG } from '../camera/fpvRigConfig';
import { createToonPbrMaterial } from '../render/materials/ToonPbrMaterial';
import type { PlayerController } from '../physics/PlayerController';
import { GameEventBus } from './GameEventBus';
import {
  GAMEPLAY_EVENTS,
  type CoasterRideEndedEvent,
  type CoasterRideStartedEvent,
  type CoasterStationStopEvent,
  type CoasterViewChangedEvent,
} from './gameEvents';

export interface TrackCoasterConfig {
  version: number;
  closed: boolean;
  points: ReadonlyArray<readonly [number, number, number]>;
  maxSpeed: number;
  cruiseSpeed: number;
  minSpeed: number;
  gravityFactor: number;
  drag: number;
  brakeDecel: number;
  stationStopIndices: readonly number[];
  stationDwellSec: number;
}

export interface TrackCoasterParseContext {
  label?: string;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label}: root must be an object`);
  }
  return value as Record<string, unknown>;
}

function requireNumber(record: Record<string, unknown>, key: string, label: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label}: ${key} must be a finite number`);
  }
  return value;
}

/** 解析并校验 track_coaster.json（供 RailVehicle 与测试共用）。 */
export function parseTrackCoasterConfig(
  rawText: string,
  context: TrackCoasterParseContext = {},
): TrackCoasterConfig {
  const label = context.label ?? 'track_coaster.json';
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new Error(
      `${label}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const root = asRecord(parsed, label);
  const version = requireNumber(root, 'version', label);
  if (typeof root.closed !== 'boolean') {
    throw new Error(`${label}: closed must be a boolean`);
  }
  const closed = root.closed;
  if (!Array.isArray(root.points)) {
    throw new Error(`${label}: points must be an array`);
  }
  if (root.points.length < (closed ? 3 : 2)) {
    throw new Error(`${label}: points needs at least ${closed ? 3 : 2} entries`);
  }
  const points: Array<readonly [number, number, number]> = [];
  root.points.forEach((point, index) => {
    if (
      !Array.isArray(point) ||
      point.length !== 3 ||
      !point.every((component) => typeof component === 'number' && Number.isFinite(component))
    ) {
      throw new Error(`${label}: points[${index}] must be [x, y, z] finite numbers`);
    }
    points.push([point[0] as number, point[1] as number, point[2] as number]);
  });
  const maxSpeed = requireNumber(root, 'maxSpeed', label);
  const cruiseSpeed = requireNumber(root, 'cruiseSpeed', label);
  const minSpeed = requireNumber(root, 'minSpeed', label);
  const gravityFactor = requireNumber(root, 'gravityFactor', label);
  const drag = requireNumber(root, 'drag', label);
  const brakeDecel = requireNumber(root, 'brakeDecel', label);
  const stationDwellSec = requireNumber(root, 'stationDwellSec', label);
  if (!(maxSpeed > 0) || !(cruiseSpeed > 0) || !(minSpeed > 0)) {
    throw new Error(`${label}: speeds must be positive`);
  }
  if (minSpeed > cruiseSpeed || cruiseSpeed > maxSpeed) {
    throw new Error(`${label}: require minSpeed <= cruiseSpeed <= maxSpeed`);
  }
  if (!(gravityFactor > 0) || drag < 0 || !(brakeDecel > 0) || stationDwellSec < 0) {
    throw new Error(`${label}: invalid gravity / drag / brake / dwell parameters`);
  }
  if (!Array.isArray(root.stationStopIndices) || root.stationStopIndices.length === 0) {
    throw new Error(`${label}: stationStopIndices must be a non-empty array`);
  }
  const seen = new Set<number>();
  const stationStopIndices: number[] = [];
  for (const rawIndex of root.stationStopIndices) {
    if (
      typeof rawIndex !== 'number' ||
      !Number.isInteger(rawIndex) ||
      rawIndex < 0 ||
      rawIndex >= points.length
    ) {
      throw new Error(`${label}: stationStopIndices contains an out-of-range index`);
    }
    if (seen.has(rawIndex)) {
      throw new Error(`${label}: stationStopIndices contains duplicate index ${rawIndex}`);
    }
    seen.add(rawIndex);
    stationStopIndices.push(rawIndex);
  }
  return {
    version,
    closed,
    points,
    maxSpeed,
    cruiseSpeed,
    minSpeed,
    gravityFactor,
    drag,
    brakeDecel,
    stationStopIndices,
    stationDwellSec,
  };
}

export const TRACK_COASTER_JSON_TEXT = trackJsonText;
export const TRACK_COASTER_CONFIG: TrackCoasterConfig = parseTrackCoasterConfig(trackJsonText, {
  label: 'track_coaster.json',
});

export interface RailVehicleOptions {
  scene: Object3D;
  camera: PerspectiveCamera;
  fpvRig?: FpvRig;
  eventBus?: IEventBus;
  suppressScope?: SuppressScope;
  config?: TrackCoasterConfig;
  /** 可选现有车厢节点；缺省查找场景中的 SM_CoasterCar，不存在时自建占位。 */
  carObject?: Object3D | null;
  playerController?: PlayerController | null;
  hideObjectNames?: readonly string[];
  createTrackGeometry?: boolean;
  trackRadiusM?: number;
  carOffsetY?: number;
  /** FPV 座位偏移（车厢局部：向上/向前，米）；默认 0，保持既有测试/旧车厢行为。 */
  fpvSeatOffsetY?: number;
  fpvSeatOffsetForward?: number;
  boardRadiusM?: number;
  /** 上下车落点（站台）；默认取起始站点 x/z 偏移。 */
  exitPoint?: readonly [number, number, number];
  onExit?: (result: { exitedEarly: boolean; lapCount: number; stationIndex: number }) => void;
}

export interface RailInput {
  toggleViewPressed?: boolean;
  interactPressed?: boolean;
}

export type RailPhase = 'idle' | 'riding' | 'docking' | 'docked';

export interface RailVehicleState {
  phase: RailPhase;
  riding: boolean;
  speed: number;
  distanceM: number;
  progress: number;
  lapCount: number;
  stationIndex: number | null;
  fovDeg: number;
  firstPerson: boolean;
  suppressed: boolean;
  dwellSec: number;
}

interface StationStop {
  index: number;
  distance: number;
}

const GRAVITY = 9.81;
const DEFAULT_CAR_OFFSET_Y = 0.15;
const DEFAULT_TRACK_RADIUS = 0.11;
const DEFAULT_BOARD_RADIUS = 3.0;
const MAX_STEP_SEC = 0.05;
const STOP_EPSILON = 0.08;
const STOP_SPEED = 0.12;
const FOV_SPEED_SPAN = 5;
const TRACK_TUBULAR_SEGMENTS = 240;
const TRACK_RADIAL_SEGMENTS = 6;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function computePointU(
  curve: CatmullRomCurve3,
  pointIndex: number,
  pointCount: number,
  closed: boolean,
): number {
  const divisions = Math.max(240, pointCount * 24);
  const lengths = curve.getLengths(divisions);
  const total = lengths[divisions] ?? curve.getLength();
  const t = closed ? pointIndex / pointCount : pointIndex / Math.max(1, pointCount - 1);
  const sample = Math.round(t * divisions);
  const lengthAtPoint = lengths[sample] ?? 0;
  return total > 0 ? clamp(lengthAtPoint / total, 0, 1) : 0;
}

export class RailVehicle {
  readonly config: TrackCoasterConfig;
  readonly curve: CatmullRomCurve3;
  readonly lengthM: number;
  readonly fpvRig: FpvRig;
  readonly boardingPoint: Vector3;
  readonly state: RailVehicleState;
  private readonly scene: Object3D;
  private readonly eventBus: IEventBus;
  private readonly suppressScope: SuppressScope;
  private readonly ownsFpvRig: boolean;
  private readonly ownsSuppressScope: boolean;
  private readonly playerController: PlayerController | null;
  private readonly stops: StationStop[];
  private readonly startStopOrder: number;
  private readonly hideObjectNames: readonly string[];
  private readonly onExit: RailVehicleOptions['onExit'];
  private readonly hiddenObjects: Array<{ object: Object3D; wasVisible: boolean }> = [];
  private readonly carObject: Object3D;
  private readonly ownsCar: boolean;
  private readonly carOriginalPosition: Vector3;
  private readonly carOriginalQuaternion: Quaternion;
  private readonly ownedGeometries: BufferGeometry[] = [];
  private readonly ownedMaterials: Material[] = [];
  private readonly curvePoint = new Vector3();
  private readonly tangent = new Vector3();
  private readonly carPosition = new Vector3();
  private readonly fpvPosition = new Vector3();
  private readonly fpvSeatOffsetY: number;
  private readonly fpvSeatOffsetForward: number;
  private readonly trackMesh: Mesh | null = null;
  private readonly boardRadiusM: number;
  private readonly carOffsetY: number;
  private phase: RailPhase = 'idle';
  private speed = 0;
  private distance = 0;
  private lapCount = 0;
  private dwellSec = 0;
  private currentStopOrder: number;
  private nextStopOrder: number;
  private nextStopAbs = 0;
  private currentStationIndex: number | null;
  private suppressed = false;
  private disposed = false;

  constructor(options: RailVehicleOptions) {
    this.scene = options.scene;
    this.eventBus = options.eventBus ?? new GameEventBus();
    this.ownsFpvRig = !options.fpvRig;
    this.fpvRig =
      options.fpvRig ??
      new FpvRig({
        camera: options.camera,
        scene: options.scene,
        eventBus: this.eventBus,
        rigId: 'coaster',
      });
    this.ownsSuppressScope = !options.suppressScope;
    this.suppressScope = options.suppressScope ?? new SuppressScope();
    this.playerController = options.playerController ?? null;
    this.config = options.config ?? TRACK_COASTER_CONFIG;
    this.hideObjectNames = options.hideObjectNames ?? ['SK_Poppy'];
    this.onExit = options.onExit;
    this.boardRadiusM = options.boardRadiusM ?? DEFAULT_BOARD_RADIUS;
    this.carOffsetY = options.carOffsetY ?? DEFAULT_CAR_OFFSET_Y;
    this.fpvSeatOffsetY = options.fpvSeatOffsetY ?? 0;
    this.fpvSeatOffsetForward = options.fpvSeatOffsetForward ?? 0;

    this.curve = new CatmullRomCurve3(
      this.config.points.map((point) => new Vector3(point[0], point[1], point[2])),
      this.config.closed,
      'centripetal',
    );
    this.curve.arcLengthDivisions = 400;
    this.lengthM = this.curve.getLength();
    if (!(this.lengthM > 1)) {
      throw new Error('RailVehicle: track length must be > 1m');
    }

    const pointCount = this.config.points.length;
    const stops: StationStop[] = this.config.stationStopIndices.map((index) => ({
      index,
      distance:
        computePointU(this.curve, index, pointCount, this.config.closed) * this.lengthM,
    }));
    stops.sort((left, right) => left.distance - right.distance);
    this.stops = stops;
    this.startStopOrder = Math.max(
      0,
      stops.findIndex((stop) => stop.index === this.config.stationStopIndices[0]),
    );
    this.currentStopOrder = this.startStopOrder;
    this.nextStopOrder = this.startStopOrder;
    this.currentStationIndex = this.config.stationStopIndices[0] ?? null;
    const stationU = computePointU(
      this.curve,
      this.config.stationStopIndices[0] ?? 0,
      pointCount,
      this.config.closed,
    );
    this.curve.getPointAt(stationU, this.curvePoint);
    const exit = options.exitPoint;
    this.boardingPoint = new Vector3(
      exit ? exit[0] : this.curvePoint.x + 0.4,
      exit ? exit[1] : 0.7,
      exit ? exit[2] : this.curvePoint.z - 0.4,
    );
    this.distance = this.stopAt(this.startStopOrder).distance;

    // 可选程序化轨道管状几何体（单 DrawCall）
    let trackMesh: Mesh | null = null;
    if (options.createTrackGeometry !== false && !this.scene.getObjectByName('SM_Coaster_Track')) {
      const geometry = new TubeGeometry(
        this.curve,
        TRACK_TUBULAR_SEGMENTS,
        options.trackRadiusM ?? DEFAULT_TRACK_RADIUS,
        TRACK_RADIAL_SEGMENTS,
        this.config.closed,
      );
      const material = createToonPbrMaterial({
        name: 'M_Coaster_Track',
        color: 0x3f8fd8,
        roughness: 0.4,
        metalness: 0.42,
        rimStrength: 0.45,
        rimColor: 0xdff4ff,
      });
      trackMesh = new Mesh(geometry, material);
      trackMesh.name = 'SM_Coaster_Track';
      trackMesh.castShadow = false;
      trackMesh.receiveShadow = true;
      this.scene.add(trackMesh);
      this.ownedGeometries.push(geometry);
      this.ownedMaterials.push(material);
    }
    this.trackMesh = trackMesh;

    // 车厢：优先复用白盒/正式场景中的 SM_CoasterCar，缺失时程序化生成占位
    const requestedCar =
      options.carObject !== undefined
        ? options.carObject
        : this.scene.getObjectByName('SM_CoasterCar');
    this.carOriginalPosition = new Vector3();
    this.carOriginalQuaternion = new Quaternion();
    if (requestedCar) {
      this.carObject = requestedCar;
      this.ownsCar = false;
      this.carOriginalPosition.copy(requestedCar.position);
      this.carOriginalQuaternion.copy(requestedCar.quaternion);
    } else {
      this.carObject = this.createFallbackCar();
      this.ownsCar = true;
      this.carOriginalPosition.set(0, 0, 0);
      this.carOriginalQuaternion.identity();
    }

    this.state = {
      phase: 'idle',
      riding: false,
      speed: 0,
      distanceM: this.distance,
      progress: 0,
      lapCount: 0,
      stationIndex: this.currentStationIndex,
      fovDeg: FPV_RIG_CONFIG.defaultFovDeg,
      firstPerson: true,
      suppressed: false,
      dwellSec: 0,
    };
  }

  get isRiding(): boolean {
    return this.phase !== 'idle';
  }

  get trackObject(): Mesh | null {
    return this.trackMesh;
  }

  /** 玩家是否位于站台上下车交互范围（水平距离）。 */
  canBoard(playerPosition: Vector3): boolean {
    if (this.phase !== 'idle' || this.disposed) return false;
    const dx = playerPosition.x - this.boardingPoint.x;
    const dz = playerPosition.z - this.boardingPoint.z;
    return dx * dx + dz * dz <= this.boardRadiusM * this.boardRadiusM;
  }

  tryBoard(playerPosition: Vector3): boolean {
    if (!this.canBoard(playerPosition)) return false;
    this.start();
    return true;
  }

  /** 从当前起始站出发（站台交互成功 / 调试脚本调用）。 */
  start(): void {
    if (this.phase !== 'idle' || this.disposed) return;
    this.distance = this.stopAt(this.startStopOrder).distance;
    this.currentStopOrder = this.startStopOrder;
    this.nextStopOrder = (this.currentStopOrder + 1) % this.stops.length;
    this.nextStopAbs = this.stopAt(this.nextStopOrder).distance;
    if (this.nextStopAbs <= this.distance + 1e-6) {
      this.nextStopAbs += this.lengthM;
    }
    this.phase = 'riding';
    this.speed = this.config.cruiseSpeed;
    this.lapCount = 0;
    this.dwellSec = 0;
    this.currentStationIndex = this.stopAt(this.startStopOrder).index;
    this.suppressed = true;
    this.suppressScope.enter('coaster');
    this.hideForRide();
    this.fpvRig.activate({
      mountNames: [FPV_RIG_CONFIG.foregroundMounts.coasterSafetyBar],
      fovDeg: FPV_RIG_CONFIG.defaultFovDeg,
      firstPerson: true,
    });
    this.applyPose(0);
    const event: CoasterRideStartedEvent = {
      stationIndex: this.stopAt(this.startStopOrder).index,
      maxSpeed: this.config.maxSpeed,
      fovDeg: FPV_RIG_CONFIG.defaultFovDeg,
    };
    this.eventBus.emit(GAMEPLAY_EVENTS.coasterRideStarted, event);
    this.syncState();
  }

  /** 途中主动退出（例如点击“下车”或交互键）。 */
  exitRide(): void {
    if (this.phase === 'idle') return;
    this.finish(true);
  }

  /**
   * 每帧调用（建议在 EngineHost.onFixedUpdate 或 onFrame 中调用）；
   * input 直接传入 InputManager snapshot（结构兼容）。
   */
  update(dt: number, input: RailInput = {}): void {
    if (this.phase === 'idle' || this.disposed) return;
    const step = clamp(finiteOr(dt, 0), 0, MAX_STEP_SEC);
    if (step <= 0) return;

    if (input.toggleViewPressed === true) {
      const firstPerson = this.fpvRig.toggleThirdPerson();
      const viewEvent: CoasterViewChangedEvent = {
        firstPerson,
        fovDeg: this.fpvRig.state.fovDeg,
      };
      this.eventBus.emit(GAMEPLAY_EVENTS.coasterViewChanged, viewEvent);
    }
    if (input.interactPressed === true) {
      this.finish(true);
      return;
    }

    if (this.phase === 'riding') {
      const u = this.normalizedU();
      this.curve.getTangentAt(u, this.tangent);
      const slopeSin = this.tangent.y;
      const acceleration =
        -this.config.gravityFactor * GRAVITY * slopeSin - this.config.drag * this.speed;
      this.speed = clamp(
        this.speed + acceleration * step,
        this.config.minSpeed,
        this.config.maxSpeed,
      );
      const remaining = this.nextStopAbs - this.distance;
      const brakingDistance = (this.speed * this.speed) / (2 * this.config.brakeDecel);
      if (remaining <= brakingDistance + 0.25) {
        this.phase = 'docking';
      } else {
        this.distance += this.speed * step;
      }
    } else if (this.phase === 'docking') {
      const remaining = this.nextStopAbs - this.distance;
      if (remaining <= STOP_EPSILON || this.speed <= STOP_SPEED) {
        this.distance = this.nextStopAbs;
        this.speed = 0;
        this.arriveAtStation();
      } else {
        this.speed = Math.max(0, this.speed - this.config.brakeDecel * step);
        const move = Math.min(remaining, this.speed * step);
        this.distance += move;
        if (remaining - move <= STOP_EPSILON || this.speed <= STOP_SPEED) {
          this.distance = this.nextStopAbs;
          this.speed = 0;
          this.arriveAtStation();
        }
      }
    } else if (this.phase === 'docked') {
      this.speed = 0;
      this.dwellSec += step;
      if (this.dwellSec >= this.config.stationDwellSec) {
        const backAtStart = this.currentStopOrder === this.startStopOrder;
        if (backAtStart) {
          this.finish(false);
          return;
        }
        // 中间站停留结束：自动发车前往下一站
        this.nextStopOrder = (this.currentStopOrder + 1) % this.stops.length;
        this.nextStopAbs = this.stopAt(this.nextStopOrder).distance;
        if (this.nextStopAbs <= this.distance + 1e-6) {
          this.nextStopAbs += this.lengthM;
        }
        this.phase = 'riding';
        this.speed = this.config.cruiseSpeed;
        this.dwellSec = 0;
      }
    }

    this.applyPose(step);
    this.syncState();
  }

  dispose(): void {
    if (this.disposed) return;
    if (this.phase !== 'idle') {
      this.finish(true);
    }
    this.restoreHiddenObjects();
    for (const geometry of this.ownedGeometries) geometry.dispose();
    for (const material of this.ownedMaterials) material.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.trackMesh?.removeFromParent();
    if (this.ownsCar) {
      this.carObject.removeFromParent();
    } else {
      this.carObject.position.copy(this.carOriginalPosition);
      this.carObject.quaternion.copy(this.carOriginalQuaternion);
    }
    if (this.ownsFpvRig) this.fpvRig.dispose();
    if (this.suppressed) {
      this.suppressScope.exit('coaster');
      this.suppressed = false;
    }
    if (this.ownsSuppressScope) this.suppressScope.reset();
    this.disposed = true;
  }

  private normalizedU(): number {
    const wrapped = ((this.distance % this.lengthM) + this.lengthM) % this.lengthM;
    return wrapped / this.lengthM;
  }

  private applyPose(step: number): void {
    const u = this.normalizedU();
    this.curve.getPointAt(u, this.curvePoint);
    this.curve.getTangentAt(u, this.tangent);
    this.tangent.normalize();
    this.carPosition.set(
      this.curvePoint.x,
      this.curvePoint.y + this.carOffsetY,
      this.curvePoint.z,
    );
    this.carObject.position.copy(this.carPosition);
    const yaw = Math.atan2(this.tangent.x, this.tangent.z);
    this.carObject.rotation.set(
      -Math.asin(clamp(this.tangent.y, -1, 1)),
      yaw,
      0,
      'YXZ',
    );

    const speedRatio = clamp(
      (this.speed - this.config.minSpeed) /
        Math.max(0.001, this.config.maxSpeed - this.config.minSpeed),
      0,
      1,
    );
    const fovTarget = clamp(
      FPV_RIG_CONFIG.defaultFovDeg + speedRatio * FOV_SPEED_SPAN,
      FPV_RIG_CONFIG.fovMinDeg,
      FPV_RIG_CONFIG.fovMaxDeg,
    );
    this.fpvPosition.copy(this.carPosition);
    this.fpvPosition.y += this.fpvSeatOffsetY;
    this.fpvPosition.x += this.tangent.x * this.fpvSeatOffsetForward;
    this.fpvPosition.z += this.tangent.z * this.fpvSeatOffsetForward;
    this.fpvRig.setPose({
      position: this.fpvPosition,
      yaw: Math.atan2(-this.tangent.x, -this.tangent.z),
      pitch: Math.asin(clamp(this.tangent.y, -1, 1)),
      roll: 0,
      fovDeg: fovTarget,
      forwardSpeed: this.speed,
    });
    this.fpvRig.update(step);
    this.carObject.updateMatrixWorld();
  }

  private arriveAtStation(): void {
    this.currentStopOrder = this.nextStopOrder;
    this.currentStationIndex = this.stopAt(this.currentStopOrder).index;
    if (this.currentStopOrder === this.startStopOrder) {
      this.lapCount += 1;
    }
    this.dwellSec = 0;
    this.phase = 'docked';
    this.syncState();
    const event: CoasterStationStopEvent = {
      stationIndex: this.currentStationIndex,
      lapCount: this.lapCount,
      dwellSec: this.config.stationDwellSec,
      cheer: true,
    };
    this.eventBus.emit(GAMEPLAY_EVENTS.coasterStationStop, event);
  }

  private finish(exitedEarly: boolean): void {
    if (this.phase === 'idle') return;
    const stationIndex = this.currentStationIndex ?? this.stopAt(this.startStopOrder).index;
    const lapCount = this.lapCount;
    this.phase = 'idle';
    this.speed = 0;
    this.dwellSec = 0;
    this.fpvRig.deactivate();
    this.restoreHiddenObjects();
    if (this.suppressed) {
      this.suppressScope.exit('coaster');
      this.suppressed = false;
    }
    if (this.playerController) {
      this.playerController.teleport(
        this.boardingPoint.x,
        this.boardingPoint.y,
        this.boardingPoint.z,
      );
    }
    this.syncState();
    const event: CoasterRideEndedEvent = {
      stationIndex,
      lapCount,
      exitedEarly,
    };
    this.eventBus.emit(GAMEPLAY_EVENTS.coasterRideEnded, event);
    this.onExit?.({ exitedEarly, lapCount, stationIndex });
  }

  private hideForRide(): void {
    this.restoreHiddenObjects();
    for (const name of this.hideObjectNames) {
      const object = this.scene.getObjectByName(name);
      if (!object) continue;
      this.hiddenObjects.push({ object, wasVisible: object.visible });
      object.visible = false;
    }
  }

  private restoreHiddenObjects(): void {
    for (const record of this.hiddenObjects) {
      record.object.visible = record.wasVisible;
    }
    this.hiddenObjects.length = 0;
  }

  private createFallbackCar(): Object3D {
    const car = new Group();
    car.name = 'SM_CoasterCar_Rail';
    const bodyGeometry = new BoxGeometry(2.6, 0.8, 1.9);
    const bodyMaterial = new MeshStandardMaterial({
      name: 'M_CoasterCar_Rail',
      color: 0xe5484d,
      roughness: 0.45,
      metalness: 0.3,
    });
    const body = new Mesh(bodyGeometry, bodyMaterial);
    body.name = 'SM_CoasterCar_Rail_Body';
    body.position.set(0, 0.35, 0);
    car.add(body);
    this.ownedGeometries.push(bodyGeometry);
    this.ownedMaterials.push(bodyMaterial);
    const barGeometry = new BoxGeometry(1.7, 0.1, 0.12);
    const barMaterial = new MeshStandardMaterial({
      name: 'M_Coaster_SafetyBar',
      color: 0xd9dee6,
      roughness: 0.35,
      metalness: 0.7,
    });
    const barMesh = new Mesh(barGeometry, barMaterial);
    barMesh.name = 'SM_Coaster_SafetyBar_Bar';
    barMesh.position.set(0, 0, 0.1);
    const mount = new Group();
    mount.name = 'SM_Coaster_SafetyBar';
    mount.position.set(0, 0.95, -0.15);
    mount.add(barMesh);
    car.add(mount);
    this.ownedGeometries.push(barGeometry);
    this.ownedMaterials.push(barMaterial);
    this.scene.add(car);
    return car;
  }

  private stopAt(order: number): StationStop {
    const stop = this.stops[order];
    if (!stop) {
      throw new Error(`RailVehicle: invalid station stop order ${order}`);
    }
    return stop;
  }

  private syncState(): void {
    const wrapped = ((this.distance % this.lengthM) + this.lengthM) % this.lengthM;
    this.state.phase = this.phase;
    this.state.riding = this.phase !== 'idle';
    this.state.speed = this.speed;
    this.state.distanceM = this.distance;
    this.state.progress = wrapped / this.lengthM;
    this.state.lapCount = this.lapCount;
    this.state.stationIndex = this.currentStationIndex;
    this.state.fovDeg = this.fpvRig.state.fovDeg;
    this.state.firstPerson = this.fpvRig.state.firstPerson;
    this.state.suppressed = this.suppressed;
    this.state.dwellSec = this.dwellSec;
  }
}
