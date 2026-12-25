import { MathUtils, PerspectiveCamera, Vector3 } from 'three';
import type { CameraCollisionProbe } from '../physics/CameraCollisionProbe';
import { CAMERA_CONFIG, type CameraConfig } from './cameraConfig';

export interface FollowCameraTarget {
  position: Vector3;
  /** 角色朝向（rotation.y 约定，弧度）。 */
  facingYaw: number;
  moving: boolean;
}

export interface CameraLookInput {
  lookX: number;
  lookY: number;
}

export interface OrbitFollowCameraOptions {
  camera: PerspectiveCamera;
  config?: CameraConfig;
  probe?: CameraCollisionProbe | null;
  initialYaw?: number;
  initialPitchDeg?: number;
  initialDistanceM?: number;
  /** snapTo（开屏/传送/重置）时恢复的俯仰角，默认 18°；用于开屏明信片机位可配置。 */
  defaultPitchDeg?: number;
}

export interface OrbitFollowCameraState {
  yaw: number;
  pitch: number;
  distance: number;
  allowedDistance: number;
  autoReturning: boolean;
  fovDeg: number;
}

const DEFAULT_PITCH_DEG = 18;
const MAX_UPDATE_SEC = 0.1;
const PIVOT_MIN_RATE = 4;
const AUTO_RETURN_RATE_MULTIPLIER = 4;
const AUTO_RETURN_EPSILON = 0.002;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function normalizeAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

/**
 * 越肩弹簧臂跟随相机（T09）：
 * - 全部参数读取 camera.json（FOV、距离、肩偏移、俯仰范围、回正延迟/平滑时间）；
 * - 弹簧臂射线防穿墙：碰撞时立即钳制，解除后按临界阻尼弹簧柔和伸出；
 * - 连续移动 ≥1.5s 且无手动转视角后，柔和自动回正到角色背后；
 * - update 内全部复用预分配向量与探测射线，不产生每帧 GC。
 */
export class OrbitFollowCamera {
  readonly camera: PerspectiveCamera;
  readonly config: CameraConfig;
  readonly state: OrbitFollowCameraState;
  private readonly probe: CameraCollisionProbe | null;
  private readonly spring: CameraConfig['springArm'];
  private readonly resetPitch: number;
  private readonly pivot = new Vector3();
  private readonly desiredPivot = new Vector3();
  private readonly direction = new Vector3();
  private yaw: number;
  private pitch: number;
  private distance: number;
  private boomVelocity = 0;
  private allowedDistance: number;
  private manualLookIdleSec = Number.POSITIVE_INFINITY;
  private movingSec = 0;
  private autoReturning = false;
  private hasPivot = false;
  private fovDeg: number;

  constructor(options: OrbitFollowCameraOptions) {
    this.camera = options.camera;
    this.config = options.config ?? CAMERA_CONFIG;
    this.probe = options.probe ?? null;
    this.spring = this.config.springArm;
    const pitchMin = MathUtils.degToRad(this.spring.pitchMinDeg);
    const pitchMax = MathUtils.degToRad(this.spring.pitchMaxDeg);
    this.resetPitch = clamp(
      MathUtils.degToRad(options.defaultPitchDeg ?? DEFAULT_PITCH_DEG),
      pitchMin,
      pitchMax,
    );
    this.yaw = normalizeAngle(options.initialYaw ?? 0);
    this.pitch = clamp(
      MathUtils.degToRad(options.initialPitchDeg ?? options.defaultPitchDeg ?? DEFAULT_PITCH_DEG),
      pitchMin,
      pitchMax,
    );
    this.distance = clamp(
      options.initialDistanceM ?? this.spring.distanceM,
      this.spring.minDistanceM,
      this.spring.distanceM,
    );
    this.allowedDistance = this.distance;
    this.fovDeg = clamp(
      this.config.defaultFovDeg,
      this.config.fovMinDeg,
      this.config.fovMaxDeg,
    );
    this.camera.fov = this.fovDeg;
    this.camera.updateProjectionMatrix();
    this.state = {
      yaw: this.yaw,
      pitch: this.pitch,
      distance: this.distance,
      allowedDistance: this.allowedDistance,
      autoReturning: false,
      fovDeg: this.fovDeg,
    };
  }

  /** 立即对齐到角色背后（传送/重生后避免相机飞掠）。 */
  snapTo(target: Pick<FollowCameraTarget, 'position' | 'facingYaw'>): void {
    this.yaw = normalizeAngle(target.facingYaw + Math.PI);
    this.pitch = clamp(
      this.resetPitch,
      MathUtils.degToRad(this.spring.pitchMinDeg),
      MathUtils.degToRad(this.spring.pitchMaxDeg),
    );
    this.distance = this.spring.distanceM;
    this.allowedDistance = this.spring.distanceM;
    this.boomVelocity = 0;
    this.manualLookIdleSec = Number.POSITIVE_INFINITY;
    this.movingSec = 0;
    this.autoReturning = false;
    this.computeDesiredPivot(target);
    this.pivot.copy(this.desiredPivot);
    this.hasPivot = true;
    this.updateDirection();
    this.applyCameraTransform();
    this.syncState();
  }

  /**
   * 每帧（或固定步）更新相机；应在角色位移计算之后调用。
   * 传入的 look 为弧度增量（来自 InputManager 的 lookX/lookY）。
   */
  update(dt: number, target: FollowCameraTarget, look: CameraLookInput): void {
    const step = clamp(finiteOr(dt, 0), 0, MAX_UPDATE_SEC);
    if (step <= 0) return;
    const pitchMin = MathUtils.degToRad(this.spring.pitchMinDeg);
    const pitchMax = MathUtils.degToRad(this.spring.pitchMaxDeg);

    const lookX = finiteOr(look.lookX, 0);
    const lookY = finiteOr(look.lookY, 0);
    if (Math.abs(lookX) > 1e-5 || Math.abs(lookY) > 1e-5) {
      this.yaw = normalizeAngle(this.yaw - lookX);
      this.pitch = clamp(this.pitch + lookY, pitchMin, pitchMax);
      this.manualLookIdleSec = 0;
      this.autoReturning = false;
    } else {
      this.manualLookIdleSec = Math.min(
        this.manualLookIdleSec + step,
        Number.POSITIVE_INFINITY,
      );
    }

    this.computeDesiredPivot(target);
    if (!this.hasPivot) {
      this.pivot.copy(this.desiredPivot);
      this.hasPivot = true;
    } else {
      const followRate = Math.max(PIVOT_MIN_RATE, this.spring.stiffness);
      const alpha = 1 - Math.exp(-followRate * step);
      this.pivot.x += (this.desiredPivot.x - this.pivot.x) * alpha;
      this.pivot.y += (this.desiredPivot.y - this.pivot.y) * alpha;
      this.pivot.z += (this.desiredPivot.z - this.pivot.z) * alpha;
    }

    this.updateDirection();

    const desiredDistance = this.spring.distanceM;
    let allowed = desiredDistance;
    if (this.probe) {
      const maxRay = desiredDistance + this.spring.collisionRadiusM;
      const hit = this.probe.castRay(this.pivot, this.direction, maxRay);
      if (hit !== null) {
        allowed = Math.max(
          this.spring.minDistanceM,
          Math.min(desiredDistance, hit - this.spring.collisionRadiusM),
        );
      }
    }
    this.allowedDistance = allowed;
    const targetLength = Math.min(desiredDistance, allowed);
    // 临界阻尼弹簧（k=stiffness, c=damping），碰撞时立即钳制防止穿墙
    const accel =
      this.spring.stiffness * (targetLength - this.distance) -
      this.spring.damping * this.boomVelocity;
    this.boomVelocity += accel * step;
    this.distance += this.boomVelocity * step;
    if (this.distance > allowed) {
      this.distance = Math.max(this.spring.minDistanceM, allowed);
      if (this.boomVelocity > 0) this.boomVelocity = 0;
    }
    this.distance = clamp(this.distance, this.spring.minDistanceM, desiredDistance);

    // 连续移动 1.5s 无手动旋转 → 柔和回正至角色背后
    if (target.moving) {
      this.movingSec += step;
    } else {
      this.movingSec = 0;
      this.autoReturning = false;
    }
    if (
      target.moving &&
      this.movingSec >= this.config.returnToBackDelaySec &&
      this.manualLookIdleSec >= this.config.returnToBackDelaySec
    ) {
      const targetYaw = normalizeAngle(target.facingYaw + Math.PI);
      const delta = shortestAngleDelta(this.yaw, targetYaw);
      if (Math.abs(delta) > AUTO_RETURN_EPSILON) {
        const rate =
          AUTO_RETURN_RATE_MULTIPLIER / Math.max(0.05, this.config.returnToBackSmoothSec);
        const alpha = 1 - Math.exp(-rate * step);
        this.yaw = normalizeAngle(this.yaw + delta * alpha);
        this.autoReturning = true;
      } else {
        this.autoReturning = false;
      }
    }

    this.applyCameraTransform();
    this.syncState();
  }

  dispose(): void {
    this.hasPivot = false;
    this.boomVelocity = 0;
  }

  private computeDesiredPivot(target: Pick<FollowCameraTarget, 'position'>): void {
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);
    this.desiredPivot.set(
      target.position.x + rightX * this.spring.shoulderOffsetM,
      target.position.y + this.spring.targetHeightM,
      target.position.z + rightZ * this.spring.shoulderOffsetM,
    );
  }

  private updateDirection(): void {
    const cosPitch = Math.cos(this.pitch);
    this.direction.set(
      Math.sin(this.yaw) * cosPitch,
      Math.sin(this.pitch),
      Math.cos(this.yaw) * cosPitch,
    );
  }

  private applyCameraTransform(): void {
    this.camera.position.set(
      this.pivot.x + this.direction.x * this.distance,
      this.pivot.y + this.direction.y * this.distance,
      this.pivot.z + this.direction.z * this.distance,
    );
    this.camera.lookAt(this.pivot);
  }

  private syncState(): void {
    this.state.yaw = this.yaw;
    this.state.pitch = this.pitch;
    this.state.distance = this.distance;
    this.state.allowedDistance = this.allowedDistance;
    this.state.autoReturning = this.autoReturning;
    this.state.fovDeg = this.fovDeg;
  }
}
