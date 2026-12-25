/**
 * T16 Rapier 轮式载具物理层（零 Three.js / 零 DOM 依赖，可在 Node Vitest 与浏览器共用）。
 *
 * 组成：
 * - Rapier World + 静态测试地形碰撞体（由 terrain.ts 同一份数据生成）；
 * - RigidBody 底盘 + DynamicRayCastVehicleController 四轮射线悬挂；
 * - VehicleRecovery 纯逻辑状态机 → 自动扶正/泡泡救援的底盘位姿覆盖（物理步内平滑插值）；
 * - VehicleMetrics 实测步耗时/触地率/悬挂行程；
 * - 上一物理步/当前步位姿快照，供渲染层按 alpha 插值（降抖动）。
 *
 * 坐标约定：车头 +Z、上 +Y、右 +X；车轮 axle=(-1,0,0) 时 wheelForward = axle × direction = +Z。
 * 注意：Rapier 0.21 的 controller.indexForwardAxis getter 默认返回 0，且 setter 在 d.ts 中命名异常
 * （setIndexForwardAxis 不可调用），本实现不依赖该属性，前进方向完全由 axle/direction 决定（已实测）。
 */

import RAPIER from '@dimforge/rapier3d-compat';
import {
  VEHICLE_TUNING,
  computeRestCenterHeight,
  type StepRateHz,
} from './vehicleConfig';
import {
  VehicleMetrics,
  type MetricsSummary,
  type FrameJitterSummary,
} from './vehicleMetrics';
import {
  VehicleRecovery,
  easeInOutCubic,
  tiltDegFromUpY,
  type RecoveryEvent,
  type RecoveryPhase,
  type RecoverySnapshot,
  type SafePoint,
  type Vec3,
  type VehicleRecoveryOptions,
} from './vehicleRecovery';
import { TERRAIN, type TerrainSpec } from './terrain';

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface VehicleInput {
  /** -1（倒车）.. 1（前进）。 */
  throttle: number;
  /** -1（左）.. 1（右）。 */
  steer: number;
  handbrake: boolean;
}

export interface WheelTelemetry {
  inContact: boolean;
  suspensionLengthM: number;
  suspensionForceN: number;
  rotationRad: number;
  steeringRad: number;
  contactPoint: Vec3 | null;
}

export interface VehicleTelemetry {
  simTimeSec: number;
  stepSec: number;
  stepHz: number;
  stepMs: number;
  worldStepMs: number;
  phase: RecoveryPhase;
  recovery: RecoverySnapshot;
  position: Vec3;
  quaternion: Quat;
  up: Vec3;
  velocity: Vec3;
  speedMps: number;
  speedKmh: number;
  forwardSpeedMps: number;
  tiltDeg: number;
  pitchDeg: number;
  rollDeg: number;
  yawDeg: number;
  angularSpeed: number;
  wheels: WheelTelemetry[];
  contactCount: number;
  bubbleVisible: boolean;
  autoRightEnabled: boolean;
  rescueEnabled: boolean;
}

export interface VehiclePose {
  position: Vec3;
  quaternion: Quat;
}

export interface VehiclePhysicsOptions {
  stepHz?: StepRateHz | number;
  autoRightEnabled?: boolean;
  rescueEnabled?: boolean;
  recovery?: Partial<VehicleRecoveryOptions>;
  safePoints?: SafePoint[];
  terrain?: TerrainSpec;
}

const RAD_TO_DEG = 180 / Math.PI;
const now = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

let rapierInitPromise: Promise<void> | null = null;

/** 幂等的 Rapier WASM 初始化（与主线 PhysicsWorld 隔离，避免 Spike 依赖主线模块）。 */
export async function initRapierVehicle(): Promise<void> {
  if (!rapierInitPromise) {
    rapierInitPromise = RAPIER.init().catch((error: unknown) => {
      rapierInitPromise = null;
      throw error;
    });
  }
  await rapierInitPromise;
}

// ---------------------------------------------------------------------------
// 四元数/向量工具（不依赖 Three.js，便于物理层在 Node 中单测）
// ---------------------------------------------------------------------------

export function quatFromYaw(yaw: number): Quat {
  const half = yaw / 2;
  return { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
}

export function quatFromEulerX(angle: number): Quat {
  const half = angle / 2;
  return { x: Math.sin(half), y: 0, z: 0, w: Math.cos(half) };
}

export function quatFromEulerZ(angle: number): Quat {
  const half = angle / 2;
  return { x: 0, y: 0, z: Math.sin(half), w: Math.cos(half) };
}

export function quatMultiply(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

export function quatNormalize(q: Quat): Quat {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (!(len > 1e-12)) return { x: 0, y: 0, z: 0, w: 1 };
  return { x: q.x / len, y: q.y / len, z: q.z / len, w: q.w / len };
}

/** 用四元数旋转向量：v' = q * v * q⁻¹。 */
export function quatRotateVec(q: Quat, v: Vec3): Vec3 {
  const qx = q.x;
  const qy = q.y;
  const qz = q.z;
  const qw = q.w;
  const ix = qw * v.x + qy * v.z - qz * v.y;
  const iy = qw * v.y + qz * v.x - qx * v.z;
  const iz = qw * v.z + qx * v.y - qy * v.x;
  const iw = -qx * v.x - qy * v.y - qz * v.z;
  return {
    x: ix * qw + iw * -qx + iy * -qz - iz * -qy,
    y: iy * qw + iw * -qy + iz * -qx - ix * -qz,
    z: iz * qw + iw * -qz + ix * -qy - iy * -qx,
  };
}

export function quatSlerp(a: Quat, b: Quat, tRaw: number): Quat {
  const t = clamp(tRaw, 0, 1);
  let bx = b.x;
  let by = b.y;
  let bz = b.z;
  let bw = b.w;
  let cosHalf = a.x * bx + a.y * by + a.z * bz + a.w * bw;
  if (cosHalf < 0) {
    cosHalf = -cosHalf;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (cosHalf > 0.9995) {
    return quatNormalize({
      x: a.x + (bx - a.x) * t,
      y: a.y + (by - a.y) * t,
      z: a.z + (bz - a.z) * t,
      w: a.w + (bw - a.w) * t,
    });
  }
  const halfTheta = Math.acos(Math.min(1, Math.max(-1, cosHalf)));
  const sinHalf = Math.sqrt(1 - cosHalf * cosHalf);
  const wa = Math.sin((1 - t) * halfTheta) / sinHalf;
  const wb = Math.sin(t * halfTheta) / sinHalf;
  return quatNormalize({
    x: a.x * wa + bx * wb,
    y: a.y * wa + by * wb,
    z: a.z * wa + bz * wb,
    w: a.w * wa + bw * wb,
  });
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpVec(a: Vec3, b: Vec3, t: number): Vec3 {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) };
}

function clonePose(pose: VehiclePose): VehiclePose {
  return {
    position: { ...pose.position },
    quaternion: { ...pose.quaternion },
  };
}

interface AutoRightPlan {
  startPos: Vec3;
  startQuat: Quat;
  targetPos: Vec3;
  targetQuat: Quat;
  liftM: number;
}

interface RescuePlan {
  startPos: Vec3;
  startQuat: Quat;
  targetPos: Vec3;
  targetQuat: Quat;
  bounceM: number;
  safePointIndex: number;
}

interface RawState {
  position: Vec3;
  quaternion: Quat;
  velocity: Vec3;
  angularSpeed: number;
  speedMps: number;
  forwardSpeedMps: number;
  up: Vec3;
  tiltDeg: number;
  pitchDeg: number;
  rollDeg: number;
  yawDeg: number;
  wheels: WheelTelemetry[];
  contactCount: number;
}

/**
 * 物理层主类：`VehiclePhysics.create()` 异步初始化 WASM 后构造。
 * 每个固定步调用一次 `step()`；渲染层读取 `getInterpolatedPose(alpha)`。
 */
export class VehiclePhysics {
  readonly metrics = new VehicleMetrics();
  readonly terrain: TerrainSpec;
  private readonly safePoints: SafePoint[];
  private readonly recovery: VehicleRecovery;
  private readonly world: RAPIER.World;
  private readonly chassis: RAPIER.RigidBody;
  private readonly controller: RAPIER.DynamicRayCastVehicleController;
  private readonly restCenterHeight: number;
  private readonly tuning = VEHICLE_TUNING;

  private stepHz: number;
  private stepSec: number;
  private simTimeSec = 0;
  private disposed = false;

  private input: VehicleInput = { throttle: 0, steer: 0, handbrake: false };
  private steerAngle = 0;
  private lastStableYaw = 0;

  private autoRightPlan: AutoRightPlan | null = null;
  private rescuePlan: RescuePlan | null = null;

  private prevPose: VehiclePose;
  private currPose: VehiclePose;

  private eventLog: RecoveryEvent[] = [];
  private lastContactCount = 4;
  private bubbleVisible = false;
  private lastStepMs = 0;
  private lastWorldStepMs = 0;
  private lastRecoverySnap: RecoverySnapshot;

  static async create(options: VehiclePhysicsOptions = {}): Promise<VehiclePhysics> {
    await initRapierVehicle();
    return new VehiclePhysics(options);
  }

  private constructor(options: VehiclePhysicsOptions) {
    const terrain = options.terrain ?? TERRAIN;
    this.terrain = terrain;
    this.safePoints = options.safePoints ?? terrain.safePoints;
    this.stepHz = options.stepHz ?? 60;
    this.stepSec = 1 / this.stepHz;
    this.restCenterHeight = computeRestCenterHeight();

    this.recovery = new VehicleRecovery(this.safePoints, {
      ...this.tuning.recovery,
      ...options.recovery,
      autoRightEnabled: options.autoRightEnabled ?? true,
      rescueEnabled: options.rescueEnabled ?? true,
    });

    // ---- World ----
    const world = new RAPIER.World({ x: 0, y: this.tuning.gravity, z: 0 });
    world.timestep = this.stepSec;
    this.world = world;

    // ---- 静态地形碰撞体 ----
    for (const box of terrain.boxes) {
      if (!box.collider) continue;
      const desc = RAPIER.ColliderDesc.cuboid(
        box.halfExtents.x,
        box.halfExtents.y,
        box.halfExtents.z,
      )
        .setTranslation(box.center.x, box.center.y, box.center.z)
        .setFriction(box.kind === 'wall' ? 0.6 : 1.0)
        .setRestitution(0);
      if (box.rotationX !== 0) {
        desc.setRotation(quatFromEulerX(box.rotationX));
      }
      world.createCollider(desc);
    }
    for (const hump of terrain.humps) {
      if (!hump.collider) continue;
      // 圆柱默认轴向 Y，绕 Z 转 90° 后轴向沿 X
      const desc = RAPIER.ColliderDesc.cylinder(hump.halfLengthX, hump.radius)
        .setTranslation(hump.center.x, hump.center.y, hump.center.z)
        .setRotation(quatFromEulerZ(Math.PI / 2))
        .setFriction(1.0)
        .setRestitution(0);
      world.createCollider(desc);
    }

    // ---- 底盘刚体 ----
    const spawn = terrain.spawn;
    const spawnY = spawn.position.y + this.restCenterHeight + 0.02;
    this.lastStableYaw = spawn.yaw;
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawn.position.x, spawnY, spawn.position.z)
      .setRotation(quatFromYaw(spawn.yaw))
      .setLinearDamping(this.tuning.chassis.linearDamping)
      .setAngularDamping(this.tuning.chassis.angularDamping)
      .setCcdEnabled(this.tuning.chassis.ccdEnabled)
      .setCanSleep(false);
    this.chassis = world.createRigidBody(bodyDesc);
    const { halfExtents, mass, friction, restitution } = this.tuning.chassis;
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(halfExtents.x, halfExtents.y, halfExtents.z)
        .setMass(mass)
        .setFriction(friction)
        .setRestitution(restitution),
      this.chassis,
    );

    // ---- 四轮射线悬挂 ----
    const controller = world.createVehicleController(this.chassis);
    this.controller = controller;
    const w = this.tuning.wheels;
    const c = w.connection;
    const wheelPositions: [number, number, number][] = [
      [-c.x, c.y, c.zFront],
      [c.x, c.y, c.zFront],
      [-c.x, c.y, c.zRear],
      [c.x, c.y, c.zRear],
    ];
    for (const [x, y, z] of wheelPositions) {
      controller.addWheel(
        { x, y, z },
        { ...w.direction },
        { ...w.axle },
        w.suspensionRestLength,
        w.radius,
      );
    }
    for (let i = 0; i < controller.numWheels(); i += 1) {
      controller.setWheelSuspensionStiffness(i, w.suspensionStiffness);
      controller.setWheelSuspensionCompression(i, w.suspensionCompression);
      controller.setWheelSuspensionRelaxation(i, w.suspensionRelaxation);
      controller.setWheelMaxSuspensionTravel(i, w.maxSuspensionTravel);
      controller.setWheelMaxSuspensionForce(i, w.maxSuspensionForce);
      controller.setWheelFrictionSlip(i, w.frictionSlip);
      controller.setWheelSideFrictionStiffness(i, w.sideFrictionStiffness);
      controller.setWheelBrake(i, this.tuning.drive.idleBrake);
    }

    this.prevPose = { position: { x: spawn.position.x, y: spawnY, z: spawn.position.z }, quaternion: quatFromYaw(spawn.yaw) };
    this.currPose = clonePose(this.prevPose);
    this.lastRecoverySnap = this.recovery.peek();
  }

  // ---- 只读访问 ----

  getStepHz(): number {
    return this.stepHz;
  }

  getStepSec(): number {
    return this.stepSec;
  }

  getSimTimeSec(): number {
    return this.simTimeSec;
  }

  getSafePoints(): readonly SafePoint[] {
    return this.safePoints;
  }

  getRestCenterHeight(): number {
    return this.restCenterHeight;
  }

  isAutoRightEnabled(): boolean {
    return this.recovery.peek().autoRightEnabled;
  }

  isRescueEnabled(): boolean {
    return this.recovery.peek().rescueEnabled;
  }

  getEvents(): readonly RecoveryEvent[] {
    return this.eventLog;
  }

  clearEvents(): void {
    this.eventLog = [];
  }

  getRecoverySnapshot(): RecoverySnapshot {
    return this.lastRecoverySnap;
  }

  getMetricsSummary(): MetricsSummary {
    return this.metrics.summary();
  }

  getFrameJitterSummary(): FrameJitterSummary {
    return this.metrics.frameSummary();
  }

  getInterpolatedPose(alpha: number): VehiclePose {
    const t = clamp(alpha, 0, 1);
    return {
      position: lerpVec(this.prevPose.position, this.currPose.position, t),
      quaternion: quatSlerp(this.prevPose.quaternion, this.currPose.quaternion, t),
    };
  }

  getPose(): VehiclePose {
    return clonePose(this.currPose);
  }

  // ---- 控制 ----

  setInput(input: Partial<VehicleInput>): void {
    if (typeof input.throttle === 'number' && Number.isFinite(input.throttle)) {
      this.input.throttle = clamp(input.throttle, -1, 1);
    }
    if (typeof input.steer === 'number' && Number.isFinite(input.steer)) {
      this.input.steer = clamp(input.steer, -1, 1);
    }
    if (typeof input.handbrake === 'boolean') {
      this.input.handbrake = input.handbrake;
    }
  }

  setStepRateHz(hz: number): void {
    if (!(hz > 0) || !Number.isFinite(hz)) {
      throw new RangeError('VehiclePhysics.setStepRateHz: hz 必须为正数');
    }
    this.stepHz = hz;
    this.stepSec = 1 / hz;
    this.world.timestep = this.stepSec;
  }

  setAutoRightEnabled(enabled: boolean): void {
    this.recovery.setAutoRightEnabled(enabled);
  }

  setRescueEnabled(enabled: boolean): void {
    this.recovery.setRescueEnabled(enabled);
  }

  /** 重置到起点：清空计时/事件/指标、归零速度与转向、重置插值快照。 */
  reset(options: { clearMetrics?: boolean } = {}): void {
    this.ensureAlive();
    this.recovery.reset();
    this.eventLog = [];
    this.simTimeSec = 0;
    this.steerAngle = 0;
    this.input = { throttle: 0, steer: 0, handbrake: false };
    this.autoRightPlan = null;
    this.rescuePlan = null;
    this.bubbleVisible = false;
    const spawn = this.terrain.spawn;
    this.lastStableYaw = spawn.yaw;
    const pos: Vec3 = {
      x: spawn.position.x,
      y: spawn.position.y + this.restCenterHeight + 0.02,
      z: spawn.position.z,
    };
    this.chassis.setTranslation(pos, true);
    this.chassis.setRotation(quatFromYaw(spawn.yaw), true);
    this.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (let i = 0; i < this.controller.numWheels(); i += 1) {
      this.controller.setWheelEngineForce(i, 0);
      this.controller.setWheelBrake(i, this.tuning.drive.idleBrake);
      this.controller.setWheelSteering(i, 0);
    }
    this.currPose = this.readPose();
    this.prevPose = clonePose(this.currPose);
    this.lastContactCount = 4;
    this.lastRecoverySnap = this.recovery.peek();
    this.lastStepMs = 0;
    this.lastWorldStepMs = 0;
    if (options.clearMetrics !== false) this.metrics.reset();
  }

  /** 调试/演示：把车就地翻转 180° 并抬高 0.6m，用于触发自动扶正/泡泡救援。 */
  forceFlip(): void {
    this.ensureAlive();
    const pose = this.readPose();
    const fwd = quatRotateVec(pose.quaternion, { x: 0, y: 0, z: 1 });
    const yaw = Math.hypot(fwd.x, fwd.z) > 0.1 ? Math.atan2(fwd.x, fwd.z) : this.lastStableYaw;
    const flipped = quatMultiply(quatFromYaw(yaw), quatFromEulerZ(Math.PI));
    this.chassis.setRotation(flipped, true);
    this.chassis.setTranslation(
      { x: pose.position.x, y: pose.position.y + 0.6, z: pose.position.z },
      true,
    );
    this.setZeroVelocity();
    this.autoRightPlan = null;
    this.rescuePlan = null;
    this.currPose = this.readPose();
    this.prevPose = clonePose(this.currPose);
  }

  /** 调试/测试：把车传送到指定位置（groundY 为该点地面高度，yaw 为车头朝向）。 */
  placeAt(x: number, groundY: number, z: number, yaw = 0): void {
    this.ensureAlive();
    const pos: Vec3 = { x, y: groundY + this.restCenterHeight + 0.02, z };
    const q = quatFromYaw(yaw);
    this.lastStableYaw = yaw;
    this.chassis.setTranslation(pos, true);
    this.chassis.setRotation(q, true);
    this.setZeroVelocity();
    this.steerAngle = 0;
    this.input = { throttle: 0, steer: 0, handbrake: false };
    this.autoRightPlan = null;
    this.rescuePlan = null;
    this.currPose = this.readPose();
    this.prevPose = clonePose(this.currPose);
  }

  /** 调试：仅在内存中模拟侧翻（不改变脱离状态）。 */
  setPoseForTest(position: Vec3, quaternion: Quat): void {
    this.ensureAlive();
    this.chassis.setTranslation(position, true);
    this.chassis.setRotation(quaternion, true);
    this.setZeroVelocity();
    this.currPose = this.readPose();
    this.prevPose = clonePose(this.currPose);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.world.removeVehicleController(this.controller);
    this.world.free();
  }

  // ---- 固定步物理推进 ----

  step(): VehicleTelemetry {
    this.ensureAlive();
    const stepStart = now();
    const dt = this.stepSec;
    this.prevPose = clonePose(this.currPose);

    // 1. 步前遥测 → 恢复状态机
    const pre = this.readState();
    const snap = this.recovery.update({
      dt,
      tiltDeg: pre.tiltDeg,
      speed: pre.speedMps,
      angularSpeed: pre.angularSpeed,
      position: pre.position,
      driveIntent: this.computeDriveIntent(),
      outOfBounds: this.isOutOfBounds(pre.position),
    });
    this.lastRecoverySnap = snap;
    for (const ev of snap.events) {
      this.eventLog.push(ev);
    }
    if (this.eventLog.length > 300) this.eventLog.splice(0, this.eventLog.length - 300);

    // 2. 事件 → 计划捕获 / 完成收尾
    let finalize = false;
    for (const ev of snap.events) {
      if (ev.type === 'autoRightStarted') {
        this.beginAutoRight();
      } else if (ev.type === 'rescueStarted') {
        this.beginRescue(ev.safePointIndex);
      } else if (ev.type === 'autoRightFinished') {
        if (this.autoRightPlan) this.applyAutoRightPose(1);
        finalize = true;
      } else if (ev.type === 'rescueFinished') {
        if (this.rescuePlan) this.applyRescuePose(1);
        finalize = true;
      }
    }

    // 3. 位姿覆盖或正常驾驶
    const controlStart = now();
    let overriding = false;
    if (snap.phase === 'autoRighting' && this.autoRightPlan) {
      this.applyAutoRightPose(snap.autoRightProgress);
      overriding = true;
    } else if (snap.phase === 'bubbleRescuing' && this.rescuePlan) {
      this.applyRescuePose(snap.rescueProgress);
      overriding = true;
    } else if (finalize) {
      overriding = true;
      this.autoRightPlan = null;
      this.rescuePlan = null;
    } else {
      this.applyControlsAndVehicle(dt);
    }
    if (overriding) {
      this.setZeroVelocity();
    }
    const controlMs = now() - controlStart;

    // 4. 物理世界步进（计时）
    const worldStart = now();
    this.world.step();
    const worldStepMs = now() - worldStart;

    this.simTimeSec += dt;

    // 5. 步后状态与指标
    const post = this.readState();
    this.currPose = { position: { ...post.position }, quaternion: { ...post.quaternion } };
    this.lastContactCount = post.contactCount;
    const bubbleVisible = snap.phase === 'bubbleRescuing';
    this.bubbleVisible = bubbleVisible;
    const stepMs = now() - stepStart;
    this.lastStepMs = stepMs;
    this.lastWorldStepMs = worldStepMs;

    const wheelsInContact = post.wheels.map((wheel) => wheel.inContact);
    this.metrics.recordStep({
      stepMs,
      worldStepMs,
      controlMs,
      contactCount: post.contactCount,
      wheelsInContact,
      suspension: post.wheels.map((wheel) => wheel.suspensionLengthM),
      speedMps: post.speedMps,
      tiltDeg: post.tiltDeg,
    });

    return this.buildTelemetry(post, snap, bubbleVisible, stepMs, worldStepMs);
  }

  /** 读取当前遥测（不推进物理）。 */
  readTelemetry(): VehicleTelemetry {
    this.ensureAlive();
    const post = this.readState();
    return this.buildTelemetry(post, this.recovery.peek(), this.bubbleVisible, this.lastStepMs, this.lastWorldStepMs);
  }

  // ---- 内部实现 ----

  private ensureAlive(): void {
    if (this.disposed) throw new Error('VehiclePhysics 已 dispose');
  }

  private computeDriveIntent(): boolean {
    return Math.abs(this.input.throttle) > 0.05 && !this.input.handbrake;
  }

  private isOutOfBounds(position: Vec3): boolean {
    const b = this.tuning.bounds;
    return (
      position.y < b.killY ||
      Math.abs(position.x) > b.maxX ||
      position.z < b.minZ ||
      position.z > b.maxZ
    );
  }

  private currentMaxSteer(speed: number): number {
    const d = this.tuning.drive;
    const t = clamp(Math.abs(speed) / d.steerFalloffSpeedRef, 0, 1);
    return d.maxSteerRad * (1 - d.steerSpeedFalloff * t);
  }

  private applyControlsAndVehicle(dt: number): void {
    const d = this.tuning.drive;
    const w = this.tuning.wheels;
    const speed = this.forwardSpeedNow();

    // 转向平滑（指数趋近，与步长相关但每步恒定 dt）
    const steerTarget = -this.input.steer * this.currentMaxSteer(speed);
    const rate = Math.abs(this.input.steer) > 0.01 ? d.steerRate : d.steerReturnRate;
    this.steerAngle += (steerTarget - this.steerAngle) * (1 - Math.exp(-rate * dt));
    this.steerAngle = clamp(this.steerAngle, -d.maxSteerRad, d.maxSteerRad);

    // 动力/刹车
    let engine = 0;
    let brake = 0;
    if (this.input.handbrake) {
      brake = d.handbrakeForce;
    } else if (this.input.throttle > 0.01) {
      if (speed < -d.reverseEngageSpeed) {
        brake = d.brakeForce;
      } else {
        // 电子限速：接近 maxSpeedMps 时线性收油，极速平滑收敛
        const scale = clamp(1 - Math.max(0, speed) / d.maxSpeedMps, 0, 1);
        engine = this.input.throttle * d.engineForceMax * scale;
      }
    } else if (this.input.throttle < -0.01) {
      if (speed > d.reverseEngageSpeed) {
        brake = d.brakeForce;
      } else {
        const scale = clamp(1 - Math.max(0, -speed) / d.reverseMaxSpeedMps, 0, 1);
        engine = this.input.throttle * d.reverseForceMax * scale;
      }
    } else {
      brake = d.idleBrake;
    }

    for (let i = 0; i < 4; i += 1) {
      const bias = i < 2 ? w.driveBiasFront : w.driveBiasRear;
      this.controller.setWheelEngineForce(i, engine * bias);
      this.controller.setWheelBrake(i, brake);
      this.controller.setWheelSteering(i, i < 2 ? this.steerAngle : 0);
    }
    this.controller.updateVehicle(dt);

    // 滞空姿态辅助（仅四轮完全离地时；不作用于自动扶正/泡泡救援的位姿覆盖阶段）
    if (this.tuning.airAssist.enabled && this.lastContactCount === 0) {
      this.applyAirAssist(dt);
    }
  }

  /** 滞空 PD 姿态回正：力矩 = kP * (up × worldUp 轴 × 倾角) - kD * ω，以冲量形式施加一步。 */
  private applyAirAssist(dt: number): void {
    const assist = this.tuning.airAssist;
    const v = this.chassis.linvel();
    const horizontalSpeed = Math.hypot(v.x, v.z);
    if (horizontalSpeed < assist.minSpeedMps) return;
    const q = this.chassis.rotation();
    const up = quatRotateVec(q, { x: 0, y: 1, z: 0 });
    const angle = Math.acos(clamp(up.y, -1, 1));
    if (angle < 0.02) return;
    // up × worldUp = (-up.z, 0, up.x)：绕该轴正向力矩使 up 转向世界 up
    let axisX = -up.z;
    let axisZ = up.x;
    const axisLen = Math.hypot(axisX, axisZ);
    if (axisLen < 1e-3) {
      // 完全倒扣：绕水平前向轴翻转
      const fwd = quatRotateVec(q, { x: 0, y: 0, z: 1 });
      const fwdLen = Math.hypot(fwd.x, fwd.z);
      if (fwdLen > 0.1) {
        axisX = fwd.x / fwdLen;
        axisZ = fwd.z / fwdLen;
      } else {
        axisX = 0;
        axisZ = 1;
      }
    } else {
      axisX /= axisLen;
      axisZ /= axisLen;
    }
    const ang = this.chassis.angvel();
    const torqueX = axisX * assist.torquePerRad * angle - ang.x * assist.angularDamping;
    const torqueY = -ang.y * assist.angularDamping * assist.yawDampingScale;
    const torqueZ = axisZ * assist.torquePerRad * angle - ang.z * assist.angularDamping;
    this.chassis.applyTorqueImpulse(
      { x: torqueX * dt, y: torqueY * dt, z: torqueZ * dt },
      true,
    );
  }

  private forwardSpeedNow(): number {
    const v = this.chassis.linvel();
    const q = this.chassis.rotation();
    const fwd = quatRotateVec(q, { x: 0, y: 0, z: 1 });
    const len = Math.hypot(fwd.x, fwd.z);
    if (!(len > 1e-6)) return 0;
    return (v.x * fwd.x + v.z * fwd.z) / len;
  }

  private setZeroVelocity(): void {
    this.chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  private setBodyPose(position: Vec3, quaternion: Quat): void {
    this.chassis.setTranslation(position, true);
    this.chassis.setRotation(quaternion, true);
  }

  /** 从当前位置正下方射线求地面高度（排除底盘自身）。 */
  private groundHeightBelow(x: number, z: number, fromY: number): number {
    const ray = new RAPIER.Ray({ x, y: fromY, z }, { x: 0, y: -1, z: 0 });
    const hit = this.world.castRay(
      ray,
      80,
      true,
      undefined,
      undefined,
      undefined,
      this.chassis,
    );
    if (hit) {
      return fromY - hit.timeOfImpact;
    }
    return this.terrain.spawn.position.y;
  }

  private computeUprightYaw(quat: Quat): number {
    const fwd = quatRotateVec(quat, { x: 0, y: 0, z: 1 });
    const horizontal = Math.hypot(fwd.x, fwd.z);
    if (horizontal < 0.2) {
      // 车头几乎竖直（nose-stand / 倒栽）时用最近一次稳定朝向，避免朝向跳变
      return this.lastStableYaw;
    }
    return Math.atan2(fwd.x, fwd.z);
  }

  private beginAutoRight(): void {
    const pose = this.readPose();
    const yaw = this.computeUprightYaw(pose.quaternion);
    const groundY = this.groundHeightBelow(
      pose.position.x,
      pose.position.z,
      pose.position.y + 4,
    );
    this.autoRightPlan = {
      startPos: pose.position,
      startQuat: pose.quaternion,
      targetPos: {
        x: pose.position.x,
        y: groundY + this.restCenterHeight + 0.02,
        z: pose.position.z,
      },
      targetQuat: quatFromYaw(yaw),
      liftM: this.tuning.recovery.autoRightLiftM,
    };
  }

  private applyAutoRightPose(progress: number): void {
    const plan = this.autoRightPlan;
    if (!plan) return;
    const t = easeInOutCubic(progress);
    const pos = lerpVec(plan.startPos, plan.targetPos, t);
    pos.y += plan.liftM * Math.sin(Math.PI * t);
    const quat = quatSlerp(plan.startQuat, plan.targetQuat, t);
    this.setBodyPose(pos, quat);
    this.setZeroVelocity();
  }

  private beginRescue(safePointIndex: number): void {
    const pose = this.readPose();
    const point = safePointIndex >= 0 ? this.safePoints[safePointIndex] : undefined;
    let targetPos: Vec3;
    let targetQuat: Quat;
    if (point) {
      targetPos = {
        x: point.position.x,
        y: point.position.y + this.restCenterHeight + 0.02,
        z: point.position.z,
      };
      targetQuat = quatFromYaw(point.yaw);
    } else {
      const groundY = this.groundHeightBelow(pose.position.x, pose.position.z, pose.position.y + 4);
      targetPos = {
        x: pose.position.x,
        y: groundY + this.restCenterHeight + 0.02,
        z: pose.position.z,
      };
      targetQuat = quatFromYaw(this.computeUprightYaw(pose.quaternion));
    }
    this.rescuePlan = {
      startPos: pose.position,
      startQuat: pose.quaternion,
      targetPos,
      targetQuat,
      bounceM: this.tuning.recovery.rescueBounceHeightM,
      safePointIndex,
    };
  }

  private applyRescuePose(progress: number): void {
    const plan = this.rescuePlan;
    if (!plan) return;
    const t = easeInOutCubic(progress);
    const pos = lerpVec(plan.startPos, plan.targetPos, t);
    pos.y += plan.bounceM * Math.sin(Math.PI * t);
    const quat = quatSlerp(plan.startQuat, plan.targetQuat, t);
    this.setBodyPose(pos, quat);
    this.setZeroVelocity();
  }

  private readPose(): VehiclePose {
    const t = this.chassis.translation();
    const r = this.chassis.rotation();
    return {
      position: { x: t.x, y: t.y, z: t.z },
      quaternion: { x: r.x, y: r.y, z: r.z, w: r.w },
    };
  }

  private readState(): RawState {
    const pose = this.readPose();
    const v = this.chassis.linvel();
    const ang = this.chassis.angvel();
    const q = pose.quaternion;
    const up = quatRotateVec(q, { x: 0, y: 1, z: 0 });
    const fwd = quatRotateVec(q, { x: 0, y: 0, z: 1 });
    const right = quatRotateVec(q, { x: 1, y: 0, z: 0 });
    const tiltDeg = tiltDegFromUpY(up.y);
    // 仅在车身较正时更新稳定朝向记忆，供倒栽/竖直时扶正参考
    if (tiltDeg < 45) {
      const horizontal = Math.hypot(fwd.x, fwd.z);
      if (horizontal > 0.2) this.lastStableYaw = Math.atan2(fwd.x, fwd.z);
    }
    const horizontalFwdLen = Math.hypot(fwd.x, fwd.z);
    const forwardSpeedMps =
      horizontalFwdLen > 1e-6
        ? (v.x * fwd.x + v.z * fwd.z) / horizontalFwdLen
        : 0;
    const speedMps = Math.hypot(v.x, v.z);
    const angularSpeed = Math.hypot(ang.x, ang.y, ang.z);
    const pitchDeg = Math.asin(clamp(fwd.y, -1, 1)) * RAD_TO_DEG;
    const rollDeg = Math.atan2(right.y, up.y) * RAD_TO_DEG;
    const yawDeg = Math.atan2(fwd.x, fwd.z) * RAD_TO_DEG;

    const w = this.tuning.wheels;
    const wheels: WheelTelemetry[] = [];
    let contactCount = 0;
    const wheelCount = this.controller.numWheels();
    for (let i = 0; i < 4; i += 1) {
      if (i >= wheelCount) {
        wheels.push({
          inContact: false,
          suspensionLengthM: w.suspensionRestLength,
          suspensionForceN: 0,
          rotationRad: 0,
          steeringRad: 0,
          contactPoint: null,
        });
        continue;
      }
      const inContact = this.controller.wheelIsInContact(i);
      if (inContact) contactCount += 1;
      const suspensionLengthM =
        this.controller.wheelSuspensionLength(i) ?? w.suspensionRestLength;
      const suspensionForceN = this.controller.wheelSuspensionForce(i) ?? 0;
      const rotationRad = this.controller.wheelRotation(i) ?? 0;
      const steeringRad = this.controller.wheelSteering(i) ?? 0;
      let contactPoint: Vec3 | null = null;
      if (inContact) {
        const cp = this.controller.wheelContactPoint(i, { x: 0, y: 0, z: 0 });
        if (cp) contactPoint = { x: cp.x, y: cp.y, z: cp.z };
      }
      wheels.push({
        inContact,
        suspensionLengthM,
        suspensionForceN,
        rotationRad,
        steeringRad,
        contactPoint,
      });
    }

    return {
      position: pose.position,
      quaternion: pose.quaternion,
      velocity: { x: v.x, y: v.y, z: v.z },
      angularSpeed,
      speedMps,
      forwardSpeedMps,
      up,
      tiltDeg,
      pitchDeg,
      rollDeg,
      yawDeg,
      wheels,
      contactCount,
    };
  }

  private buildTelemetry(
    state: RawState,
    snap: RecoverySnapshot,
    bubbleVisible: boolean,
    stepMs: number,
    worldStepMs: number,
  ): VehicleTelemetry {
    return {
      simTimeSec: this.simTimeSec,
      stepSec: this.stepSec,
      stepHz: this.stepHz,
      stepMs,
      worldStepMs,
      phase: snap.phase,
      recovery: snap,
      position: state.position,
      quaternion: state.quaternion,
      up: state.up,
      velocity: state.velocity,
      speedMps: state.speedMps,
      speedKmh: state.speedMps * 3.6,
      forwardSpeedMps: state.forwardSpeedMps,
      tiltDeg: state.tiltDeg,
      pitchDeg: state.pitchDeg,
      rollDeg: state.rollDeg,
      yawDeg: state.yawDeg,
      angularSpeed: state.angularSpeed,
      wheels: state.wheels,
      contactCount: state.contactCount,
      bubbleVisible,
      autoRightEnabled: snap.autoRightEnabled,
      rescueEnabled: snap.rescueEnabled,
    };
  }
}
