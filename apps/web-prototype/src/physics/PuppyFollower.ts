import { Vector3, type Object3D } from 'three';
import type { CameraCollisionProbe } from './CameraCollisionProbe';

export interface PuppyFollowerOptions {
  object?: Object3D | null;
  /** 可选射线探针（应排除玩家碰撞体），用于把跟随点拉近到障碍物之前。 */
  probe?: CameraCollisionProbe | null;
  followDistance?: number;
  sideOffset?: number;
  stiffness?: number;
  damping?: number;
  turnRate?: number;
  headHeight?: number;
}

/**
 * 小金毛轻量弹簧跟随（无刚体）：
 * - 目标点为玩家侧后方；遇到障碍时用缓存的射线探针把目标点拉近；
 * - 阻尼弹簧积分，位置/速度/方向全部复用内部向量，无每帧分配。
 */
export class PuppyFollower {
  readonly position = new Vector3();
  readonly velocity = new Vector3();
  private readonly desired = new Vector3();
  private readonly right = new Vector3();
  private readonly direction = new Vector3();
  private readonly rayOrigin = new Vector3();
  private readonly object: Object3D | null;
  private probe: CameraCollisionProbe | null;
  private readonly followDistance: number;
  private readonly sideOffset: number;
  private readonly stiffness: number;
  private readonly damping: number;
  private readonly turnRate: number;
  private readonly headHeight: number;
  private yaw = 0;
  private initialized = false;

  constructor(options: PuppyFollowerOptions = {}) {
    this.object = options.object ?? null;
    this.probe = options.probe ?? null;
    this.followDistance = options.followDistance ?? 1.9;
    this.sideOffset = options.sideOffset ?? 1.1;
    this.stiffness = options.stiffness ?? 22;
    this.damping = options.damping ?? 9.4;
    this.turnRate = options.turnRate ?? 8;
    this.headHeight = options.headHeight ?? 0.6;
  }

  reset(x: number, y: number, z: number): void {
    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.initialized = true;
    if (this.object) {
      this.object.position.copy(this.position);
      this.object.rotation.y = this.yaw;
    }
  }

  update(dt: number, playerPosition: Vector3, playerForward: Vector3): void {
    const step = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), 0.05) : 0;
    if (step <= 0) return;
    if (!this.initialized) {
      this.reset(playerPosition.x, playerPosition.y, playerPosition.z);
    }
    const forwardX = playerForward.x;
    const forwardZ = playerForward.z;
    const forwardLength = Math.hypot(forwardX, forwardZ);
    const fx = forwardLength > 0.001 ? forwardX / forwardLength : 0;
    const fz = forwardLength > 0.001 ? forwardZ / forwardLength : -1;
    this.right.set(-fz, 0, fx);

    this.desired.set(
      playerPosition.x - fx * this.followDistance + this.right.x * this.sideOffset,
      playerPosition.y,
      playerPosition.z - fz * this.followDistance + this.right.z * this.sideOffset,
    );

    if (this.probe) {
      this.rayOrigin.set(playerPosition.x, playerPosition.y + this.headHeight, playerPosition.z);
      const dx = this.desired.x - this.rayOrigin.x;
      const dz = this.desired.z - this.rayOrigin.z;
      const horizontal = Math.hypot(dx, dz);
      if (horizontal > 0.001) {
        this.direction.set(dx / horizontal, 0, dz / horizontal);
        const maxDistance = this.followDistance + Math.abs(this.sideOffset) + 0.25;
        const hit = this.probe.castRay(this.rayOrigin, this.direction, maxDistance);
        if (hit !== null) {
          const allowed = Math.max(0.5, hit - 0.3);
          this.desired.x = playerPosition.x + this.direction.x * allowed;
          this.desired.z = playerPosition.z + this.direction.z * allowed;
        }
      }
    }

    const accelX = (this.desired.x - this.position.x) * this.stiffness - this.velocity.x * this.damping;
    const accelZ = (this.desired.z - this.position.z) * this.stiffness - this.velocity.z * this.damping;
    this.velocity.x += accelX * step;
    this.velocity.z += accelZ * step;
    this.position.x += this.velocity.x * step;
    this.position.z += this.velocity.z * step;
    // 高度用指数平滑贴地，避免坡面抖动
    const heightAlpha = 1 - Math.exp(-14 * step);
    this.position.y += (playerPosition.y - this.position.y) * heightAlpha;

    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    let targetYaw = this.yaw;
    if (speed > 0.25) {
      targetYaw = Math.atan2(this.velocity.x, this.velocity.z);
    } else {
      const toPlayerX = playerPosition.x - this.position.x;
      const toPlayerZ = playerPosition.z - this.position.z;
      if (Math.hypot(toPlayerX, toPlayerZ) > 0.4) {
        targetYaw = Math.atan2(toPlayerX, toPlayerZ);
      }
    }
    let delta = (targetYaw - this.yaw) % (Math.PI * 2);
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
    this.yaw += delta * (1 - Math.exp(-this.turnRate * step));
    this.yaw = Math.atan2(Math.sin(this.yaw), Math.cos(this.yaw));

    if (this.object) {
      this.object.position.copy(this.position);
      this.object.rotation.y = this.yaw;
    }
  }

  dispose(): void {
    this.probe = null;
  }
}
