/**
 * T16 载具独立阻尼跟随相机（纯数学，零 Three.js 依赖，可在 Node 中按固定渲染步长验证）。
 *
 * 参考 camera-systems 技能：
 * - 用 1 - exp(-rate * dt) 指数平滑，禁止“每帧 lerp(..., 0.1)”式帧率相关写法；
 * - yaw 取最短角度差平滑，位置/注视点分别平滑；
 * - 只跟随物理层插值后的位姿（先物理后渲染），不在相机上挂载子节点；
 * - 与主线 src/camera/OrbitFollowCamera 完全独立，不修改/不复用其代码。
 */

import type { Quat, VehiclePose } from './vehiclePhysics';
import type { Vec3 } from './vehicleRecovery';
import { VEHICLE_TUNING } from './vehicleConfig';

export interface CameraRigConfig {
  offsetBackM: number;
  offsetHeightM: number;
  lookAheadM: number;
  lookHeightM: number;
  yawFollowRate: number;
  positionFollowRate: number;
  lookFollowRate: number;
  minHeightAboveGroundM: number;
}

export interface CameraRigState {
  yaw: number;
  position: Vec3;
  look: Vec3;
  initialized: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

/** 由四元数提取车头水平 yaw；车身接近竖直（水平分量过小）时返回 null。 */
export function yawFromQuat(q: Quat): number | null {
  const fx = 2 * (q.x * q.z + q.w * q.y);
  const fz = 1 - 2 * (q.x * q.x + q.y * q.y);
  const len = Math.hypot(fx, fz);
  if (len < 0.25) return null;
  return Math.atan2(fx, fz);
}

export class FollowCameraRig {
  private readonly config: CameraRigConfig;
  private readonly state: CameraRigState = {
    yaw: 0,
    position: { x: 0, y: 5, z: -9 },
    look: { x: 0, y: 1, z: 0 },
    initialized: false,
  };
  private readonly desiredPos: Vec3 = { x: 0, y: 5, z: -9 };
  private readonly desiredLook: Vec3 = { x: 0, y: 1, z: 0 };

  constructor(config: CameraRigConfig = VEHICLE_TUNING.camera) {
    this.config = { ...config };
  }

  getState(): Readonly<CameraRigState> {
    return this.state;
  }

  /** 立即对齐到车后（初始化/重置/传送/强制翻车时避免相机飞掠）。 */
  snap(carPos: Vec3, quat: Quat): void {
    const yaw = yawFromQuat(quat);
    if (yaw !== null) this.state.yaw = yaw;
    this.computeDesired(carPos, this.state.yaw);
    this.state.position.x = this.desiredPos.x;
    this.state.position.y = Math.max(this.desiredPos.y, this.config.minHeightAboveGroundM);
    this.state.position.z = this.desiredPos.z;
    this.state.look.x = this.desiredLook.x;
    this.state.look.y = this.desiredLook.y;
    this.state.look.z = this.desiredLook.z;
    this.state.initialized = true;
  }

  /**
   * 按渲染帧间隔 dt 推进相机阻尼；返回当前状态引用（勿修改）。
   * dt 夹取到 [0, 0.1]，指数平滑保证不同帧率下收敛速度一致。
   */
  update(carPos: Vec3, quat: Quat, dtRaw: number): Readonly<CameraRigState> {
    if (!this.state.initialized) {
      this.snap(carPos, quat);
      return this.state;
    }
    const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0, 0, 0.1);
    if (dt > 0) {
      const yaw = yawFromQuat(quat);
      if (yaw !== null) {
        const delta = shortestAngleDelta(this.state.yaw, yaw);
        this.state.yaw += delta * (1 - Math.exp(-this.config.yawFollowRate * dt));
      }
      this.computeDesired(carPos, this.state.yaw);
      const posAlpha = 1 - Math.exp(-this.config.positionFollowRate * dt);
      const lookAlpha = 1 - Math.exp(-this.config.lookFollowRate * dt);
      this.state.position.x += (this.desiredPos.x - this.state.position.x) * posAlpha;
      this.state.position.y += (this.desiredPos.y - this.state.position.y) * posAlpha;
      this.state.position.z += (this.desiredPos.z - this.state.position.z) * posAlpha;
      this.state.look.x += (this.desiredLook.x - this.state.look.x) * lookAlpha;
      this.state.look.y += (this.desiredLook.y - this.state.look.y) * lookAlpha;
      this.state.look.z += (this.desiredLook.z - this.state.look.z) * lookAlpha;
      if (this.state.position.y < this.config.minHeightAboveGroundM) {
        this.state.position.y = this.config.minHeightAboveGroundM;
      }
    }
    return this.state;
  }

  snapToPose(pose: VehiclePose): void {
    this.snap(pose.position, pose.quaternion);
  }

  updateWithPose(pose: VehiclePose, dt: number): Readonly<CameraRigState> {
    return this.update(pose.position, pose.quaternion, dt);
  }

  private computeDesired(carPos: Vec3, yaw: number): void {
    const cfg = this.config;
    const sin = Math.sin(yaw);
    const cos = Math.cos(yaw);
    this.desiredPos.x = carPos.x - sin * cfg.offsetBackM;
    this.desiredPos.y = carPos.y + cfg.offsetHeightM;
    this.desiredPos.z = carPos.z - cos * cfg.offsetBackM;
    this.desiredLook.x = carPos.x + sin * cfg.lookAheadM;
    this.desiredLook.y = carPos.y + cfg.lookHeightM;
    this.desiredLook.z = carPos.z + cos * cfg.lookAheadM;
  }
}
