/**
 * 山坡滑草体验（T10）：
 * - 玩家抵达翡翠山坡顶滑草出发点后交互开始；期间进入 SuppressScope（静默生活/奇遇提醒），
 *   隐藏波比与滑草车占位，切换 FpvRig 固定前景（金属双手 + 木车把）；
 * - 沿 CatmullRomCurve3 等距弧长滑行：重力分量加速 + 阻力 + 速度上下限；左右转向带柔和小倾角；
 * - 底部自动减速停靠、释放 SuppressScope、恢复波比并把角色传送到站台旁；支持一键切第三人称、
 *   途中主动退出、吃便当后的可选择加速增益（彩虹尾迹占位粒子）与轻微速度线粒子；
 * - 每帧不创建新 Vector3 / 几何对象。
 */

import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  Group,
  LineBasicMaterial,
  LineSegments,
  MathUtils,
  Points,
  PointsMaterial,
  Vector3,
  type Object3D,
  type PerspectiveCamera,
} from 'three';
import type { IEventBus } from '@island/core/ports';
import { SuppressScope } from '@island/core/states';
import { FpvRig } from '../camera/FpvRig';
import { FPV_RIG_CONFIG } from '../camera/fpvRigConfig';
import type { PlayerController } from '../physics/PlayerController';
import { GameEventBus } from './GameEventBus';
import {
  GAMEPLAY_EVENTS,
  type GrassSlideBoostChangedEvent,
  type GrassSlideEndedEvent,
  type GrassSlideStartedEvent,
} from './gameEvents';

export interface GrassSlideInput {
  moveX: number;
  toggleViewPressed: boolean;
  interactPressed: boolean;
}

export interface GrassSlideControllerOptions {
  scene: Object3D;
  camera: PerspectiveCamera;
  fpvRig?: FpvRig;
  eventBus?: IEventBus;
  suppressScope?: SuppressScope;
  playerController?: PlayerController | null;
  /** 起点（山坡顶，玩家需走近该点才可交互）；默认与 T08 白盒山坡顶对齐。 */
  startPoint?: readonly [number, number, number];
  /** 滑草路径控制点（至少 2 个，沿坡向下）。 */
  pathPoints?: ReadonlyArray<readonly [number, number, number]>;
  /** 滑草结束后的角色落点（坡脚站台旁）。 */
  exitPoint?: readonly [number, number, number];
  interactRadiusM?: number;
  maxSpeed?: number;
  minSpeed?: number;
  gravity?: number;
  drag?: number;
  brakeDecel?: number;
  initialSpeed?: number;
  boostAccel?: number;
  boostFactor?: number;
  maxLateralM?: number;
  steerRateM?: number;
  /** 滑草期间需要隐藏的节点名（波比 + 滑草车占位）。 */
  hideObjectNames?: readonly string[];
  onExit?: (result: { reason: 'stopped' | 'exited'; distanceM: number; peakSpeed: number }) => void;
}

export type GrassSlidePhase = 'idle' | 'sliding' | 'stopping';

export interface GrassSlideState {
  phase: GrassSlidePhase;
  sliding: boolean;
  speed: number;
  progressM: number;
  lengthM: number;
  lateralOffsetM: number;
  peakSpeed: number;
  boostActive: boolean;
  fovDeg: number;
  rollDeg: number;
  firstPerson: boolean;
  suppressed: boolean;
}

const DEFAULT_START_POINT: readonly [number, number, number] = [18.6, 9.45, -17.3];
const DEFAULT_PATH_POINTS: ReadonlyArray<readonly [number, number, number]> = [
  [18.6, 9.45, -17.3],
  [20.0, 9.25, -15.6],
  [21.9, 8.45, -13.3],
  [23.8, 6.9, -11.0],
  [25.4, 4.5, -9.1],
  [26.7, 1.0, -7.55],
];
const DEFAULT_EXIT_POINT: readonly [number, number, number] = [26.8, 0.7, -6.9];
const DEFAULT_INTERACT_RADIUS = 2.7;
const DEFAULT_MAX_SPEED = 13;
const DEFAULT_MIN_SPEED = 0.7;
const DEFAULT_GRAVITY = 9.81;
const DEFAULT_DRAG = 0.35;
const DEFAULT_BRAKE_DECEL = 6;
const DEFAULT_INITIAL_SPEED = 1.6;
const DEFAULT_BOOST_ACCEL = 3.2;
const DEFAULT_BOOST_FACTOR = 1.32;
const DEFAULT_MAX_LATERAL = 1.15;
const DEFAULT_STEER_RATE = 4.8;
const DEFAULT_STOP_SPEED = 0.25;
const GRAVITY_FACTOR = 0.95;
const MAX_STEP_SEC = 0.05;
const MAX_ROLL_FRACTION = 0.8;
const FOV_SPEED_SPAN = 5;
const SPEED_LINE_COUNT = 26;
const RAINBOW_PARTICLE_COUNT = 36;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SlideEffects {
  group: Group;
  speedLines: LineSegments;
  speedLineMaterial: LineBasicMaterial;
  rainbow: Points;
  rainbowMaterial: PointsMaterial;
  dispose(): void;
}

function createSlideEffects(): SlideEffects {
  const group = new Group();
  group.name = 'SM_GrassSlide_FpvEffects';
  group.visible = false;

  const random = mulberry32(20250315);
  const linePositions = new Float32Array(SPEED_LINE_COUNT * 2 * 3);
  for (let index = 0; index < SPEED_LINE_COUNT; index += 1) {
    const angle = random() * Math.PI * 2;
    const edgeBand = 0.7 + random() * 0.55;
    const x = Math.cos(angle) * edgeBand * 1.25;
    const y = Math.sin(angle) * edgeBand * 0.72;
    const z = -1.5 - random() * 0.9;
    const length = 0.4 + random() * 0.45;
    const offset = index * 6;
    linePositions[offset] = x;
    linePositions[offset + 1] = y;
    linePositions[offset + 2] = z;
    linePositions[offset + 3] = x;
    linePositions[offset + 4] = y;
    linePositions[offset + 5] = z - length;
  }
  const speedLineGeometry = new BufferGeometry();
  speedLineGeometry.setAttribute('position', new BufferAttribute(linePositions, 3));
  const speedLineMaterial = new LineBasicMaterial({
    name: 'M_GrassSlide_SpeedLines',
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const speedLines = new LineSegments(speedLineGeometry, speedLineMaterial);
  speedLines.name = 'SM_GrassSlide_SpeedLines';
  speedLines.frustumCulled = false;
  speedLines.renderOrder = 900;
  speedLines.visible = false;

  const rainbowPositions = new Float32Array(RAINBOW_PARTICLE_COUNT * 3);
  const rainbowColors = new Float32Array(RAINBOW_PARTICLE_COUNT * 3);
  const color = new Color();
  for (let index = 0; index < RAINBOW_PARTICLE_COUNT; index += 1) {
    const offset = index * 3;
    const side = index % 2 === 0 ? -1 : 1;
    rainbowPositions[offset] = side * (0.24 + random() * 0.62);
    rainbowPositions[offset + 1] = -0.72 + random() * 0.42;
    rainbowPositions[offset + 2] = -0.55 - random() * 1.9;
    color.setHSL(index / RAINBOW_PARTICLE_COUNT, 0.88, 0.62);
    rainbowColors[offset] = color.r;
    rainbowColors[offset + 1] = color.g;
    rainbowColors[offset + 2] = color.b;
  }
  const rainbowGeometry = new BufferGeometry();
  rainbowGeometry.setAttribute('position', new BufferAttribute(rainbowPositions, 3));
  rainbowGeometry.setAttribute('color', new BufferAttribute(rainbowColors, 3));
  const rainbowMaterial = new PointsMaterial({
    name: 'M_GrassSlide_RainbowTrail',
    size: 0.07,
    vertexColors: true,
    transparent: true,
    opacity: 0,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const rainbow = new Points(rainbowGeometry, rainbowMaterial);
  rainbow.name = 'SM_GrassSlide_RainbowTrail';
  rainbow.frustumCulled = false;
  rainbow.renderOrder = 901;
  rainbow.visible = false;

  group.add(speedLines, rainbow);
  return {
    group,
    speedLines,
    speedLineMaterial,
    rainbow,
    rainbowMaterial,
    dispose(): void {
      speedLineGeometry.dispose();
      rainbowGeometry.dispose();
      speedLineMaterial.dispose();
      rainbowMaterial.dispose();
      group.removeFromParent();
    },
  };
}

export class GrassSlideController {
  readonly fpvRig: FpvRig;
  readonly state: GrassSlideState;
  private readonly scene: Object3D;
  private readonly camera: PerspectiveCamera;
  private readonly eventBus: IEventBus;
  private readonly suppressScope: SuppressScope;
  private readonly ownsFpvRig: boolean;
  private readonly ownsSuppressScope: boolean;
  private readonly playerController: PlayerController | null;
  private readonly curve: CatmullRomCurve3;
  private readonly lengthM: number;
  private readonly startPoint: Vector3;
  private readonly exitPoint: Vector3;
  private readonly interactRadiusM: number;
  private readonly maxSpeed: number;
  private readonly minSpeed: number;
  private readonly gravity: number;
  private readonly drag: number;
  private readonly brakeDecel: number;
  private readonly initialSpeed: number;
  private readonly boostAccel: number;
  private readonly boostFactor: number;
  private readonly maxLateralM: number;
  private readonly steerRateM: number;
  private readonly hideObjectNames: readonly string[];
  private readonly onExit: GrassSlideControllerOptions['onExit'];
  private readonly hiddenObjects: Array<{ object: Object3D; wasVisible: boolean }> = [];
  private readonly effects: SlideEffects;
  private readonly basePoint = new Vector3();
  private readonly tangent = new Vector3();
  private readonly right = new Vector3();
  private readonly posePosition = new Vector3();
  private phase: GrassSlidePhase = 'idle';
  private speed = 0;
  private progressM = 0;
  private lateralOffsetM = 0;
  private peakSpeed = 0;
  private boostActive = false;
  private suppressed = false;
  private disposed = false;

  constructor(options: GrassSlideControllerOptions) {
    this.scene = options.scene;
    this.camera = options.camera;
    this.eventBus = options.eventBus ?? new GameEventBus();
    this.ownsFpvRig = !options.fpvRig;
    this.fpvRig =
      options.fpvRig ??
      new FpvRig({
        camera: options.camera,
        scene: options.scene,
        eventBus: this.eventBus,
        rigId: 'grassSlide',
      });
    this.ownsSuppressScope = !options.suppressScope;
    this.suppressScope = options.suppressScope ?? new SuppressScope();
    this.playerController = options.playerController ?? null;
    const start = options.startPoint ?? DEFAULT_START_POINT;
    this.startPoint = new Vector3(start[0], start[1], start[2]);
    const exit = options.exitPoint ?? DEFAULT_EXIT_POINT;
    this.exitPoint = new Vector3(exit[0], exit[1], exit[2]);
    this.interactRadiusM = options.interactRadiusM ?? DEFAULT_INTERACT_RADIUS;
    this.maxSpeed = options.maxSpeed ?? DEFAULT_MAX_SPEED;
    this.minSpeed = options.minSpeed ?? DEFAULT_MIN_SPEED;
    this.gravity = options.gravity ?? DEFAULT_GRAVITY;
    this.drag = options.drag ?? DEFAULT_DRAG;
    this.brakeDecel = options.brakeDecel ?? DEFAULT_BRAKE_DECEL;
    this.initialSpeed = options.initialSpeed ?? DEFAULT_INITIAL_SPEED;
    this.boostAccel = options.boostAccel ?? DEFAULT_BOOST_ACCEL;
    this.boostFactor = options.boostFactor ?? DEFAULT_BOOST_FACTOR;
    this.maxLateralM = options.maxLateralM ?? DEFAULT_MAX_LATERAL;
    this.steerRateM = options.steerRateM ?? DEFAULT_STEER_RATE;
    this.hideObjectNames = options.hideObjectNames ?? ['SK_Poppy', 'SM_GrassSled'];
    this.onExit = options.onExit;

    const points = (options.pathPoints ?? DEFAULT_PATH_POINTS).map(
      (point) => new Vector3(point[0], point[1], point[2]),
    );
    if (points.length < 2) {
      throw new Error('GrassSlideController: pathPoints needs at least 2 points');
    }
    this.curve = new CatmullRomCurve3(points, false, 'centripetal');
    this.curve.arcLengthDivisions = 200;
    this.lengthM = this.curve.getLength();
    if (!(this.lengthM > 0.1)) {
      throw new Error('GrassSlideController: slide path length must be positive');
    }
    this.effects = createSlideEffects();
    this.state = {
      phase: 'idle',
      sliding: false,
      speed: 0,
      progressM: 0,
      lengthM: this.lengthM,
      lateralOffsetM: 0,
      peakSpeed: 0,
      boostActive: false,
      fovDeg: FPV_RIG_CONFIG.defaultFovDeg,
      rollDeg: 0,
      firstPerson: true,
      suppressed: false,
    };
  }

  get isSliding(): boolean {
    return this.phase !== 'idle';
  }

  /** 玩家是否处于山坡顶出发点交互范围。 */
  canStart(playerPosition: Vector3): boolean {
    if (this.phase !== 'idle' || this.disposed) return false;
    const dx = playerPosition.x - this.startPoint.x;
    const dy = playerPosition.y - this.startPoint.y;
    const dz = playerPosition.z - this.startPoint.z;
    return dx * dx + dy * dy + dz * dz <= this.interactRadiusM * this.interactRadiusM;
  }

  /** 尝试从玩家当前位置开始滑草；不在起点范围返回 false。 */
  tryStart(playerPosition: Vector3): boolean {
    if (!this.canStart(playerPosition)) return false;
    this.start();
    return true;
  }

  /** 强制开始滑草（调试 / 过场脚本使用）。 */
  start(): void {
    if (this.phase !== 'idle' || this.disposed) return;
    this.phase = 'sliding';
    this.speed = this.initialSpeed;
    this.progressM = 0;
    this.lateralOffsetM = 0;
    this.peakSpeed = this.speed;
    this.boostActive = false;
    this.suppressed = true;
    this.suppressScope.enter('grassSlide');
    this.hideForSlide();
    const mountNames = [
      FPV_RIG_CONFIG.foregroundMounts.grassSlideHands,
      FPV_RIG_CONFIG.foregroundMounts.grassSlideBar,
    ];
    this.fpvRig.activate({
      mountNames,
      fovDeg: FPV_RIG_CONFIG.defaultFovDeg,
      firstPerson: true,
    });
    this.camera.add(this.effects.group);
    this.effects.group.visible = true;
    this.effects.speedLines.visible = false;
    this.effects.rainbow.visible = false;
    this.applyPose(0);

    const started: GrassSlideStartedEvent = {
      fovDeg: FPV_RIG_CONFIG.defaultFovDeg,
      maxSpeed: this.maxSpeed,
      mountNames,
    };
    this.eventBus.emit(GAMEPLAY_EVENTS.grassSlideStarted, started);
    this.syncState();
  }

  /** 途中主动退出滑草（例如点击“退出滑草”或主交互键）。 */
  exitSlide(): void {
    if (this.phase === 'idle') return;
    this.finish('exited');
  }

  /** 吃便当后的可选加速增益接口；彩虹尾迹占位粒子随之显示。 */
  setBentoBoost(active: boolean): void {
    if (this.boostActive === active) return;
    this.boostActive = active;
    if (active) {
      this.speed = Math.min(this.maxSpeed * this.boostFactor, this.speed + 1.2);
    }
    this.syncState();
    const event: GrassSlideBoostChangedEvent = {
      active,
      source: active ? 'bento' : 'none',
    };
    this.eventBus.emit(GAMEPLAY_EVENTS.grassSlideBoostChanged, event);
  }

  /**
   * 每帧调用；input 直接传入 InputManager.update() 的 snapshot（结构兼容）。
   * 在 FpvRig 激活期间，本方法拥有相机的位姿更新。
   */
  update(dt: number, input: Partial<GrassSlideInput> = {}): void {
    if (this.phase === 'idle' || this.disposed) return;
    const step = clamp(finiteOr(dt, 0), 0, MAX_STEP_SEC);
    if (step <= 0) return;

    if (input.toggleViewPressed === true) {
      this.fpvRig.toggleThirdPerson();
    }
    if (input.interactPressed === true) {
      this.finish('exited');
      return;
    }

    const steer = clamp(finiteOr(input.moveX ?? 0, 0), -1, 1);
    const maxRollRad = MathUtils.degToRad(FPV_RIG_CONFIG.maxRollDeg);
    let rollTarget = 0;
    let fovTarget = FPV_RIG_CONFIG.defaultFovDeg;

    if (this.phase === 'sliding') {
      const u = clamp(this.progressM / this.lengthM, 0, 1);
      this.curve.getTangentAt(u, this.tangent);
      const slopeDown = clamp(-this.tangent.y, 0, 1);
      const maxSpeedNow = this.maxSpeed * (this.boostActive ? this.boostFactor : 1);
      const accel =
        this.gravity * slopeDown * GRAVITY_FACTOR -
        this.drag * this.speed +
        (this.boostActive ? this.boostAccel : 0);
      this.speed = clamp(this.speed + accel * step, this.minSpeed, maxSpeedNow);
      this.peakSpeed = Math.max(this.peakSpeed, this.speed);
      this.progressM += this.speed * step;

      const speedRatio = clamp(
        (this.speed - this.minSpeed) / Math.max(0.001, this.maxSpeed - this.minSpeed),
        0,
        1,
      );
      fovTarget = clamp(
        FPV_RIG_CONFIG.defaultFovDeg + speedRatio * FOV_SPEED_SPAN,
        FPV_RIG_CONFIG.fovMinDeg,
        FPV_RIG_CONFIG.fovMaxDeg,
      );
      const steerFactor = clamp(this.speed / 6, 0.45, 1.3);
      if (Math.abs(steer) > 0.05) {
        this.lateralOffsetM += steer * this.steerRateM * steerFactor * step;
        rollTarget = clamp(
          -steer * maxRollRad * MAX_ROLL_FRACTION,
          -maxRollRad,
          maxRollRad,
        );
      } else {
        this.lateralOffsetM *= Math.exp(-0.8 * step);
      }
      this.lateralOffsetM = clamp(
        this.lateralOffsetM,
        -this.maxLateralM,
        this.maxLateralM,
      );

      if (this.progressM >= this.lengthM) {
        this.progressM = this.lengthM;
        this.phase = 'stopping';
      }
    } else if (this.phase === 'stopping') {
      this.speed = Math.max(0, this.speed - this.brakeDecel * step);
      this.lateralOffsetM *= Math.exp(-6 * step);
      rollTarget = 0;
      fovTarget = FPV_RIG_CONFIG.defaultFovDeg;
      if (this.speed <= DEFAULT_STOP_SPEED) {
        this.speed = 0;
        this.applyPose(step, rollTarget, fovTarget);
        this.finish('stopped');
        return;
      }
    }

    this.applyPose(step, rollTarget, fovTarget);
    this.updateEffects(step);
    this.syncState();
  }

  dispose(): void {
    if (this.disposed) return;
    if (this.phase !== 'idle') {
      this.finish('exited');
    }
    this.restoreHiddenObjects();
    this.effects.dispose();
    if (this.ownsFpvRig) this.fpvRig.dispose();
    if (this.suppressed) {
      this.suppressScope.exit('grassSlide');
      this.suppressed = false;
    }
    if (this.ownsSuppressScope) {
      this.suppressScope.reset();
    }
    this.disposed = true;
  }

  private applyPose(step: number, rollTarget = 0, fovTarget = FPV_RIG_CONFIG.defaultFovDeg): void {
    const u = clamp(this.progressM / this.lengthM, 0, 1);
    this.curve.getPointAt(u, this.basePoint);
    this.curve.getTangentAt(u, this.tangent);
    this.tangent.normalize();
    this.right.set(-this.tangent.z, 0, this.tangent.x);
    if (this.right.lengthSq() < 1e-6) {
      this.right.set(1, 0, 0);
    } else {
      this.right.normalize();
    }
    this.posePosition.set(
      this.basePoint.x + this.right.x * this.lateralOffsetM,
      this.basePoint.y,
      this.basePoint.z + this.right.z * this.lateralOffsetM,
    );
    const yaw = Math.atan2(-this.tangent.x, -this.tangent.z);
    const pitch = Math.asin(clamp(this.tangent.y, -1, 1));
    this.fpvRig.setPose({
      position: this.posePosition,
      yaw,
      pitch,
      roll: rollTarget,
      fovDeg: fovTarget,
      forwardSpeed: this.speed,
    });
    this.fpvRig.update(step);
    this.syncState();
  }

  private finish(reason: 'stopped' | 'exited'): void {
    if (this.phase === 'idle') return;
    const distanceM = this.progressM;
    const peakSpeed = this.peakSpeed;
    this.phase = 'idle';
    this.speed = 0;
    this.effects.group.visible = false;
    this.effects.speedLines.visible = false;
    this.effects.rainbow.visible = false;
    this.effects.group.removeFromParent();
    this.fpvRig.deactivate();
    this.restoreHiddenObjects();
    if (this.suppressed) {
      this.suppressScope.exit('grassSlide');
      this.suppressed = false;
    }
    if (this.playerController) {
      this.playerController.teleport(this.exitPoint.x, this.exitPoint.y, this.exitPoint.z);
    }
    if (this.boostActive) {
      this.boostActive = false;
      const boostEvent: GrassSlideBoostChangedEvent = { active: false, source: 'none' };
      this.eventBus.emit(GAMEPLAY_EVENTS.grassSlideBoostChanged, boostEvent);
    }
    this.progressM = 0;
    this.lateralOffsetM = 0;
    this.syncState();
    const event: GrassSlideEndedEvent = { distanceM, peakSpeed, reason };
    this.eventBus.emit(GAMEPLAY_EVENTS.grassSlideEnded, event);
    this.onExit?.({ reason, distanceM, peakSpeed });
  }

  private hideForSlide(): void {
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

  private updateEffects(step: number): void {
    if (this.fpvRig.isFirstPerson) {
      const intensity = clamp((this.speed - 6) / 6, 0, 1);
      this.effects.speedLines.visible = intensity > 0.02;
      this.effects.speedLineMaterial.opacity = intensity * 0.5;
      this.effects.rainbow.visible = this.boostActive;
      this.effects.rainbowMaterial.opacity = this.boostActive ? 0.85 : 0;
      if (this.boostActive) {
        const positions = this.effects.rainbow.geometry.getAttribute('position') as BufferAttribute;
        const array = positions.array as Float32Array;
        const travel = this.speed * step * 0.55;
        for (let index = 0; index < RAINBOW_PARTICLE_COUNT; index += 1) {
          const zIndex = index * 3 + 2;
          const currentZ = array[zIndex] ?? 0;
          const nextZ = currentZ + travel;
          array[zIndex] = nextZ > -0.4 ? nextZ - 2.0 : nextZ;
        }
        positions.needsUpdate = true;
      }
    } else {
      this.effects.speedLines.visible = false;
      this.effects.rainbow.visible = false;
    }
  }

  private syncState(): void {
    this.state.phase = this.phase;
    this.state.sliding = this.phase !== 'idle';
    this.state.speed = this.speed;
    this.state.progressM = this.progressM;
    this.state.lengthM = this.lengthM;
    this.state.lateralOffsetM = this.lateralOffsetM;
    this.state.peakSpeed = this.peakSpeed;
    this.state.boostActive = this.boostActive;
    this.state.fovDeg = this.fpvRig.state.fovDeg;
    this.state.rollDeg = this.fpvRig.state.rollDeg;
    this.state.firstPerson = this.fpvRig.state.firstPerson;
    this.state.suppressed = this.suppressed;
  }
}
