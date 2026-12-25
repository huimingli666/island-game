import RAPIER from '@dimforge/rapier3d-compat';
import { MathUtils, Vector3, type Object3D } from 'three';
import type { PhysicsWorld } from './PhysicsWorld';

export interface PlayerInputFrame {
  /** 相机右方向：-1..1。 */
  moveX: number;
  /** 相机前方向：+1 前进，-1 后退。 */
  moveY: number;
  jump: boolean;
  /** 相机水平朝向（弧度）；与 OrbitFollowCamera.yaw 同一约定。 */
  cameraYaw: number;
}

export interface PlayerControllerOptions {
  physics: PhysicsWorld;
  /** 角色可视根节点（白盒 SK_Poppy 或正式模型根）。 */
  object?: Object3D | null;
  /** 出生点（脚底中心，世界坐标）。 */
  spawn?: readonly [number, number, number];
  radius?: number;
  halfHeight?: number;
  moveSpeed?: number;
  groundAcceleration?: number;
  deceleration?: number;
  airControl?: number;
  jumpSpeed?: number;
  gravity?: number;
  stepHeight?: number;
  snapToGround?: number;
  maxSlopeDeg?: number;
  minSlideDeg?: number;
  turnRate?: number;
}

export interface PlayerStateSnapshot {
  position: Vector3;
  velocity: Vector3;
  grounded: boolean;
  moving: boolean;
  facingYaw: number;
  horizontalSpeed: number;
}

const DEFAULT_SPAWN: readonly [number, number, number] = [-6.5, 0.05, 5.6];
const DEFAULT_RADIUS = 0.3;
const DEFAULT_HALF_HEIGHT = 0.45;
const DEFAULT_MOVE_SPEED = 4.2;
const DEFAULT_GROUND_ACCEL = 18;
const DEFAULT_DECELERATION = 22;
const DEFAULT_AIR_CONTROL = 6;
const DEFAULT_JUMP_SPEED = 5.6;
const DEFAULT_GRAVITY = 18;
const DEFAULT_STEP_HEIGHT = 0.35;
const DEFAULT_SNAP_TO_GROUND = 0.3;
const DEFAULT_MAX_SLOPE_DEG = 48;
const DEFAULT_MIN_SLIDE_DEG = 34;
const DEFAULT_TURN_RATE = 12;
const MAX_STEP_SEC = 0.05;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

/**
 * 基于 Rapier KinematicCharacterController 的角色控制器：
 * - 相机相对移动、跳跃、自动贴坡/台阶、防卡角滑动（slideEnabled）；
 * - 内部缓存全部向量与 Rapier 目标，不在 update 中 new THREE.Vector3 / 射线；
 * - 调用方在 update(dt, input) 之后调用 PhysicsWorld.step() 推进固定步。
 */
export class PlayerController {
  readonly position = new Vector3();
  readonly velocity = new Vector3();
  readonly state: PlayerStateSnapshot;
  private readonly physics: PhysicsWorld;
  private readonly world: RAPIER.World;
  private readonly body: RAPIER.RigidBody;
  private readonly collider: RAPIER.Collider;
  private readonly controller: RAPIER.KinematicCharacterController;
  private readonly object: Object3D | null;
  private readonly radius: number;
  private readonly centerOffset: number;
  private readonly moveSpeed: number;
  private readonly groundAcceleration: number;
  private readonly deceleration: number;
  private readonly airControl: number;
  private readonly jumpSpeed: number;
  private readonly gravity: number;
  private readonly turnRate: number;
  private readonly desiredTranslation: { x: number; y: number; z: number };
  private readonly computedMovement: { x: number; y: number; z: number };
  private readonly nextTranslation: { x: number; y: number; z: number };
  private centerX: number;
  private centerY: number;
  private centerZ: number;
  private jumpHeld = false;
  private grounded = false;
  private moving = false;
  private facingYaw = 0;
  private horizontalSpeed = 0;
  private disposed = false;

  constructor(options: PlayerControllerOptions) {
    this.physics = options.physics;
    this.world = options.physics.raw;
    this.object = options.object ?? null;
    this.radius = options.radius ?? DEFAULT_RADIUS;
    const halfHeight = options.halfHeight ?? DEFAULT_HALF_HEIGHT;
    this.centerOffset = halfHeight + this.radius;
    this.moveSpeed = options.moveSpeed ?? DEFAULT_MOVE_SPEED;
    this.groundAcceleration = options.groundAcceleration ?? DEFAULT_GROUND_ACCEL;
    this.deceleration = options.deceleration ?? DEFAULT_DECELERATION;
    this.airControl = options.airControl ?? DEFAULT_AIR_CONTROL;
    this.jumpSpeed = options.jumpSpeed ?? DEFAULT_JUMP_SPEED;
    this.gravity = options.gravity ?? DEFAULT_GRAVITY;
    this.turnRate = options.turnRate ?? DEFAULT_TURN_RATE;
    if (!(this.radius > 0) || !(halfHeight >= 0)) {
      throw new RangeError('PlayerController: invalid capsule dimensions');
    }

    const spawn = options.spawn ?? DEFAULT_SPAWN;
    this.centerX = spawn[0];
    this.centerY = spawn[1] + this.centerOffset;
    this.centerZ = spawn[2];
    this.position.set(spawn[0], spawn[1], spawn[2]);

    this.body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
        this.centerX,
        this.centerY,
        this.centerZ,
      ),
    );
    this.collider = this.world.createCollider(
      RAPIER.ColliderDesc.capsule(halfHeight, this.radius).setFriction(0.2),
      this.body,
    );
    this.controller = this.world.createCharacterController(0.02);
    this.controller.setUp({ x: 0, y: 1, z: 0 });
    this.controller.enableAutostep(options.stepHeight ?? DEFAULT_STEP_HEIGHT, 0.2, false);
    this.controller.enableSnapToGround(options.snapToGround ?? DEFAULT_SNAP_TO_GROUND);
    this.controller.setSlideEnabled(true);
    this.controller.setMaxSlopeClimbAngle(
      MathUtils.degToRad(options.maxSlopeDeg ?? DEFAULT_MAX_SLOPE_DEG),
    );
    this.controller.setMinSlopeSlideAngle(
      MathUtils.degToRad(options.minSlideDeg ?? DEFAULT_MIN_SLIDE_DEG),
    );
    this.controller.setApplyImpulsesToDynamicBodies(false);

    this.desiredTranslation = { x: 0, y: 0, z: 0 };
    this.computedMovement = { x: 0, y: 0, z: 0 };
    this.nextTranslation = { x: this.centerX, y: this.centerY, z: this.centerZ };
    this.state = {
      position: this.position,
      velocity: this.velocity,
      grounded: false,
      moving: false,
      facingYaw: 0,
      horizontalSpeed: 0,
    };
    if (this.object) {
      this.object.position.copy(this.position);
    }
  }

  get colliderHandle(): RAPIER.Collider {
    return this.collider;
  }

  get bodyHandle(): RAPIER.RigidBody {
    return this.body;
  }

  get isGrounded(): boolean {
    return this.grounded;
  }

  get facing(): number {
    return this.facingYaw;
  }

  /** 计算本固定步角色位移；在 PhysicsWorld.step() 之前调用。 */
  update(dt: number, input: PlayerInputFrame): void {
    if (this.disposed) return;
    const step = clamp(finiteOr(dt, 0), 0, MAX_STEP_SEC);
    if (step <= 0) return;

    let moveX = clamp(finiteOr(input.moveX, 0), -1, 1);
    let moveY = clamp(finiteOr(input.moveY, 0), -1, 1);
    const inputLength = Math.hypot(moveX, moveY);
    if (inputLength > 1) {
      moveX /= inputLength;
      moveY /= inputLength;
    }
    const hasInput = inputLength > 0.001;
    const cameraYaw = finiteOr(input.cameraYaw, 0);
    const forwardX = -Math.sin(cameraYaw);
    const forwardZ = -Math.cos(cameraYaw);
    const rightX = Math.cos(cameraYaw);
    const rightZ = -Math.sin(cameraYaw);
    const targetVx = (forwardX * moveY + rightX * moveX) * this.moveSpeed;
    const targetVz = (forwardZ * moveY + rightZ * moveX) * this.moveSpeed;

    const rate = this.grounded
      ? hasInput
        ? this.groundAcceleration
        : this.deceleration
      : hasInput
        ? this.airControl
        : 0.5;
    const alpha = 1 - Math.exp(-rate * step);
    this.velocity.x += (targetVx - this.velocity.x) * alpha;
    this.velocity.z += (targetVz - this.velocity.z) * alpha;

    const jumpDown = Boolean(input.jump);
    if (jumpDown && !this.jumpHeld && this.grounded) {
      this.velocity.y = this.jumpSpeed;
      this.grounded = false;
    }
    this.jumpHeld = jumpDown;

    if (!this.grounded) {
      this.velocity.y -= this.gravity * step;
    } else if (this.velocity.y < 0) {
      this.velocity.y = 0;
    }
    // 贴地时不再额外施加向下位移：Rapier snapToGround 会随坡面/台阶自动吸附，
    // 避免“向下探测位移”与 snap 回弹交替导致角色缓慢沉入地面。
    const desiredY = this.grounded && this.velocity.y <= 0 ? 0 : this.velocity.y * step;
    this.desiredTranslation.x = this.velocity.x * step;
    this.desiredTranslation.y = desiredY;
    this.desiredTranslation.z = this.velocity.z * step;

    this.controller.computeColliderMovement(this.collider, this.desiredTranslation);
    const movement = this.controller.computedMovement(this.computedMovement);
    const wasGrounded = this.grounded;
    const grounded = this.controller.computedGrounded();
    this.grounded = grounded;
    if (grounded && this.velocity.y < 0) {
      this.velocity.y = 0;
    } else if (!grounded && this.velocity.y > 0 && movement.y < 0.0001) {
      // 顶到天花板 / 斜坡顶部，避免继续累积上升速度
      this.velocity.y = 0;
    }
    if (!grounded && wasGrounded && this.velocity.y <= 0) {
      // 走下台阶/悬崖：下一帧由重力接管
      this.velocity.y = 0;
    }

    this.centerX += movement.x;
    this.centerY += movement.y;
    this.centerZ += movement.z;
    this.position.set(this.centerX, this.centerY - this.centerOffset, this.centerZ);

    // 实际水平位移速度用于朝向与相机回正判断；期望速度仍保留到速度场中，
    // 使贴墙/台阶前沿时仍能保持足够的前进分量触发 Rapier 自动跨步。
    const actualSpeedX = movement.x / step;
    const actualSpeedZ = movement.z / step;
    this.horizontalSpeed = Math.hypot(actualSpeedX, actualSpeedZ);
    this.moving = this.horizontalSpeed > 0.15 && hasInput;

    if (this.horizontalSpeed > 0.2) {
      const targetHeading = Math.atan2(actualSpeedX, actualSpeedZ);
      const delta = shortestAngleDelta(this.facingYaw, targetHeading);
      this.facingYaw += delta * (1 - Math.exp(-this.turnRate * step));
      this.facingYaw = Math.atan2(Math.sin(this.facingYaw), Math.cos(this.facingYaw));
    }
    if (this.object) {
      this.object.position.copy(this.position);
      this.object.rotation.y = this.facingYaw;
    }

    this.nextTranslation.x = this.centerX;
    this.nextTranslation.y = this.centerY;
    this.nextTranslation.z = this.centerZ;
    this.body.setNextKinematicTranslation(this.nextTranslation);

    this.state.grounded = this.grounded;
    this.state.moving = this.moving;
    this.state.facingYaw = this.facingYaw;
    this.state.horizontalSpeed = this.horizontalSpeed;
  }

  teleport(x: number, y: number, z: number): void {
    if (![x, y, z].every(Number.isFinite)) {
      throw new RangeError('PlayerController.teleport: coordinates must be finite');
    }
    this.centerX = x;
    this.centerY = y + this.centerOffset;
    this.centerZ = z;
    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.grounded = false;
    this.moving = false;
    this.nextTranslation.x = x;
    this.nextTranslation.y = y + this.centerOffset;
    this.nextTranslation.z = z;
    this.body.setTranslation(
      { x: this.centerX, y: this.centerY, z: this.centerZ },
      true,
    );
    this.body.setNextKinematicTranslation(this.nextTranslation);
    if (this.object) {
      this.object.position.copy(this.position);
    }
    this.state.grounded = false;
    this.state.moving = false;
  }

  setFacing(yaw: number): void {
    this.facingYaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    if (this.object) this.object.rotation.y = this.facingYaw;
    this.state.facingYaw = this.facingYaw;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.world.removeCharacterController(this.controller);
    this.world.removeRigidBody(this.body);
    void this.physics;
  }
}
