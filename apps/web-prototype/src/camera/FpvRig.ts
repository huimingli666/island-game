/**
 * 统一防晕第一视角容器（T10）：
 * - 强制读取 fpv_rig.json：FOV 锁 [60,70]、roll 锁 ±8°、位置/旋转阻尼、加速度低通；
 * - 从场景接管固定前景参照物挂点（滑草：波比金属双手 + 木车把；过山车：安全压杆）；
 * - 支持 toggleThirdPerson() 在 fpv_rig.toggleThirdPersonTransitionSec 内平滑切到车外视角；
 * - 挂点原父节点与本地变换完整保存，第三人称 / 退出时原样归还，不破坏场景。
 * update 内全部复用预分配向量/四元数/Euler，无每帧分配。
 */

import {
  BoxGeometry,
  Euler,
  Group,
  MathUtils,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Material,
  type Object3D,
} from 'three';
import type { IEventBus } from '@island/core/ports';
import { GAMEPLAY_EVENTS, type FpvViewChangedEvent } from '../gameplay/gameEvents';
import { FPV_RIG_CONFIG, type FpvRigConfig } from './fpvRigConfig';

export interface FpvPoseInput {
  /** 锚点脚底/载具基准位置（世界坐标，不含眼高）。 */
  position: Vector3;
  /** 相机水平朝向（弧度）：forward = (-sin(yaw), 0, -cos(yaw))。 */
  yaw: number;
  /** 俯仰（弧度，正 = 抬头）。 */
  pitch: number;
  /** 横滚目标（弧度，正/负由镜头倾斜方向决定；内部严格钳制）。 */
  roll?: number;
  fovDeg?: number;
  forwardSpeed?: number;
}

export interface FpvActivateOptions {
  mountNames?: readonly string[];
  fovDeg?: number;
  firstPerson?: boolean;
}

export interface FpvRigState {
  active: boolean;
  firstPerson: boolean;
  fovDeg: number;
  rollDeg: number;
  pitchDeg: number;
  yawDeg: number;
  transitionProgress: number;
  mountNames: readonly string[];
  attachedMountNames: readonly string[];
  foregroundVisible: boolean;
}

export interface FpvRigOptions {
  camera: PerspectiveCamera;
  scene?: Object3D | null;
  config?: FpvRigConfig;
  eventBus?: IEventBus | null;
  rigId?: string;
  eyeHeightM?: number;
  maxPitchDeg?: number;
  thirdPersonDistanceM?: number;
  thirdPersonHeightM?: number;
  thirdPersonPitchDeg?: number;
}

interface MountRecord {
  mount: Object3D;
  parent: Object3D | null;
  position: Vector3;
  quaternion: Quaternion;
  scale: Vector3;
}

type MountDisplayKind = 'hands' | 'handlebar' | 'safetyBar' | 'default';

const DEFAULT_EYE_HEIGHT = 1.35;
const DEFAULT_MAX_PITCH_DEG = 65;
const DEFAULT_THIRD_PERSON_DISTANCE = 4.4;
const DEFAULT_THIRD_PERSON_HEIGHT_OFFSET = 2.0;
const DEFAULT_THIRD_PERSON_PITCH_DEG = 20;
const MAX_STEP_SEC = 0.05;
const FOV_SMOOTH_RATE = 5;
const ACCEL_PITCH_GAIN = 0.002;
const MAX_ACCEL_PITCH = 0.025;
const HAND_FALLBACK_COLOR = 0xdff6f2;
const UP = new Vector3(0, 1, 0);

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function normalizeAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function shortestDelta(from: number, to: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

function classifyMount(name: string): MountDisplayKind {
  if (/Hands/i.test(name)) return 'hands';
  if (/SafetyBar/i.test(name)) return 'safetyBar';
  if (/HandleBar/i.test(name)) return 'handlebar';
  return 'default';
}

export class FpvRig {
  readonly camera: PerspectiveCamera;
  readonly config: FpvRigConfig;
  readonly state: FpvRigState;
  private readonly scene: Object3D | null;
  private readonly eventBus: IEventBus | null;
  private readonly rigId: string;
  private readonly eyeHeightM: number;
  private readonly maxPitchRad: number;
  private readonly thirdPersonDistanceM: number;
  private readonly thirdPersonHeightM: number;
  private readonly thirdPersonPitchRad: number;
  private readonly foregroundRoot: Group = new Group();
  private readonly smoothedPosition = new Vector3();
  private readonly targetPosition = new Vector3();
  private readonly fpPosition = new Vector3();
  private readonly tpPosition = new Vector3();
  private readonly tpTarget = new Vector3();
  private readonly tpDirection = new Vector3();
  private readonly fpEuler = new Euler(0, 0, 0, 'YXZ');
  private readonly fpQuaternion = new Quaternion();
  private readonly tpQuaternion = new Quaternion();
  private readonly lookMatrix = new Matrix4();
  private readonly targetUp = new Vector3(0, 1, 0);
  private readonly mountRecords: MountRecord[] = [];
  private readonly attachedNames: string[] = [];
  private readonly ownedGeometries: BufferGeometry[] = [];
  private readonly ownedMaterials: Material[] = [];
  private mountNames: string[] = [];
  private fallbackHands: Group | null = null;
  private active = false;
  private firstPerson = true;
  private hasPose = false;
  private smoothedYaw = 0;
  private smoothedPitch = 0;
  private smoothedRoll = 0;
  private smoothedFov: number;
  private targetYaw = 0;
  private targetPitch = 0;
  private targetRoll = 0;
  private targetFov: number;
  private targetForwardSpeed = 0;
  private lastForwardSpeed = 0;
  private smoothedAcceleration = 0;
  private transitionProgress = 0;
  private disposed = false;

  constructor(options: FpvRigOptions) {
    this.camera = options.camera;
    this.scene = options.scene ?? null;
    this.config = options.config ?? FPV_RIG_CONFIG;
    this.eventBus = options.eventBus ?? null;
    this.rigId = options.rigId ?? 'fpv_rig';
    this.eyeHeightM = options.eyeHeightM ?? DEFAULT_EYE_HEIGHT;
    this.maxPitchRad = MathUtils.degToRad(options.maxPitchDeg ?? DEFAULT_MAX_PITCH_DEG);
    this.thirdPersonDistanceM = options.thirdPersonDistanceM ?? DEFAULT_THIRD_PERSON_DISTANCE;
    this.thirdPersonHeightM =
      options.thirdPersonHeightM ?? DEFAULT_THIRD_PERSON_HEIGHT_OFFSET;
    this.thirdPersonPitchRad = MathUtils.degToRad(
      options.thirdPersonPitchDeg ?? DEFAULT_THIRD_PERSON_PITCH_DEG,
    );
    this.targetFov = clamp(
      this.config.defaultFovDeg,
      this.config.fovMinDeg,
      this.config.fovMaxDeg,
    );
    this.smoothedFov = this.targetFov;
    this.foregroundRoot.name = 'SM_FpvForeground';
    this.camera.rotation.order = 'YXZ';
    this.state = {
      active: false,
      firstPerson: true,
      fovDeg: this.smoothedFov,
      rollDeg: 0,
      pitchDeg: 0,
      yawDeg: 0,
      transitionProgress: 0,
      mountNames: [],
      attachedMountNames: [],
      foregroundVisible: false,
    };
  }

  get isActive(): boolean {
    return this.active;
  }

  get isFirstPerson(): boolean {
    return this.firstPerson;
  }

  get foregroundGroup(): Group {
    return this.foregroundRoot;
  }

  /** 激活第一视角容器并接管前景挂点（默认第一人称）。 */
  activate(options: FpvActivateOptions = {}): void {
    if (this.disposed) return;
    if (this.active) {
      this.detachMounts();
    }
    this.active = true;
    this.hasPose = false;
    this.firstPerson = options.firstPerson ?? true;
    this.mountNames = options.mountNames ? [...options.mountNames] : [];
    const requestedFov = clamp(
      options.fovDeg ?? this.config.defaultFovDeg,
      this.config.fovMinDeg,
      this.config.fovMaxDeg,
    );
    this.targetFov = requestedFov;
    this.smoothedFov = requestedFov;
    this.camera.fov = requestedFov;
    this.camera.updateProjectionMatrix();
    this.lastForwardSpeed = 0;
    this.smoothedAcceleration = 0;
    this.transitionProgress = this.firstPerson ? 0 : 1;
    if (!this.foregroundRoot.parent) {
      this.camera.add(this.foregroundRoot);
    }
    this.foregroundRoot.visible = this.firstPerson;
    if (this.firstPerson) {
      this.attachMounts();
    }
    this.syncState();
    this.emitViewChanged();
  }

  deactivate(): void {
    if (!this.active) return;
    this.detachMounts();
    this.active = false;
    this.foregroundRoot.visible = false;
    if (this.foregroundRoot.parent) {
      this.foregroundRoot.parent.remove(this.foregroundRoot);
    }
    this.mountNames = [];
    this.syncState();
    this.emitViewChanged();
  }

  /** 一键切换第一/第三人称；过渡在 toggleThirdPersonTransitionSec 内平滑完成。 */
  toggleThirdPerson(): boolean {
    if (!this.active) return this.firstPerson;
    this.firstPerson = !this.firstPerson;
    if (this.firstPerson) {
      this.attachMounts();
    } else {
      this.detachMounts();
    }
    this.syncState();
    this.emitViewChanged();
    return this.firstPerson;
  }

  setPose(pose: FpvPoseInput): void {
    if (!Number.isFinite(pose.position.x) || !Number.isFinite(pose.position.y) || !Number.isFinite(pose.position.z)) {
      return;
    }
    this.targetPosition.copy(pose.position);
    this.targetYaw = normalizeAngle(finiteOr(pose.yaw, this.targetYaw));
    this.targetPitch = clamp(
      finiteOr(pose.pitch, this.targetPitch),
      -this.maxPitchRad,
      this.maxPitchRad,
    );
    const maxRollRad = MathUtils.degToRad(this.config.maxRollDeg);
    this.targetRoll = clamp(finiteOr(pose.roll ?? 0, 0), -maxRollRad, maxRollRad);
    this.targetFov = clamp(
      finiteOr(pose.fovDeg ?? this.config.defaultFovDeg, this.config.defaultFovDeg),
      this.config.fovMinDeg,
      this.config.fovMaxDeg,
    );
    this.targetForwardSpeed = finiteOr(pose.forwardSpeed ?? 0, 0);
    if (!this.hasPose) {
      this.hasPose = true;
      this.smoothedPosition.copy(this.targetPosition);
      this.smoothedYaw = this.targetYaw;
      this.smoothedPitch = this.targetPitch;
      this.smoothedRoll = this.targetRoll;
      this.lastForwardSpeed = this.targetForwardSpeed;
    }
  }

  /** 每帧更新相机位姿、阻尼、FOV/Roll 钳制与第三人称过渡。 */
  update(dt: number): void {
    if (!this.active || !this.hasPose) return;
    const step = clamp(finiteOr(dt, 0), 0, MAX_STEP_SEC);
    if (step <= 0) return;

    // 加速度低通
    const rawAccel = (this.targetForwardSpeed - this.lastForwardSpeed) / step;
    this.lastForwardSpeed = this.targetForwardSpeed;
    const accelAlpha = 1 - Math.exp(-Math.PI * 2 * this.config.accelerationLowPassHz * step);
    this.smoothedAcceleration += (rawAccel - this.smoothedAcceleration) * accelAlpha;

    // 位置低通
    const positionAlpha = 1 - Math.exp(-this.config.positionDamping * step);
    this.smoothedPosition.x += (this.targetPosition.x - this.smoothedPosition.x) * positionAlpha;
    this.smoothedPosition.y += (this.targetPosition.y - this.smoothedPosition.y) * positionAlpha;
    this.smoothedPosition.z += (this.targetPosition.z - this.smoothedPosition.z) * positionAlpha;

    // 旋转低通（yaw 走最短弧）
    const rotationAlpha = 1 - Math.exp(-this.config.rotationDamping * step);
    this.smoothedYaw = normalizeAngle(
      this.smoothedYaw + shortestDelta(this.smoothedYaw, this.targetYaw) * rotationAlpha,
    );
    this.smoothedPitch += (this.targetPitch - this.smoothedPitch) * rotationAlpha;
    this.smoothedRoll += (this.targetRoll - this.smoothedRoll) * rotationAlpha;
    const maxRollRad = MathUtils.degToRad(this.config.maxRollDeg);
    this.smoothedRoll = clamp(this.smoothedRoll, -maxRollRad, maxRollRad);
    this.smoothedPitch = clamp(this.smoothedPitch, -this.maxPitchRad, this.maxPitchRad);

    const fovAlpha = 1 - Math.exp(-FOV_SMOOTH_RATE * step);
    this.smoothedFov += (this.targetFov - this.smoothedFov) * fovAlpha;
    this.smoothedFov = clamp(
      this.smoothedFov,
      this.config.fovMinDeg,
      this.config.fovMaxDeg,
    );

    // 第三人称过渡进度
    const targetProgress = this.firstPerson ? 0 : 1;
    const transitionSpeed = step / this.config.toggleThirdPersonTransitionSec;
    if (this.transitionProgress < targetProgress) {
      this.transitionProgress = Math.min(targetProgress, this.transitionProgress + transitionSpeed);
    } else if (this.transitionProgress > targetProgress) {
      this.transitionProgress = Math.max(targetProgress, this.transitionProgress - transitionSpeed);
    }

    // 加速度低通 → 轻微俯仰补偿（防止速度突变；上限 ±1.4°）
    const accelPitch = clamp(
      this.smoothedAcceleration * ACCEL_PITCH_GAIN,
      -MAX_ACCEL_PITCH,
      MAX_ACCEL_PITCH,
    );
    const fpPitch = clamp(
      this.smoothedPitch + accelPitch,
      -this.maxPitchRad,
      this.maxPitchRad,
    );
    this.fpEuler.set(fpPitch, this.smoothedYaw, this.smoothedRoll, 'YXZ');
    this.fpQuaternion.setFromEuler(this.fpEuler);
    this.fpPosition.set(
      this.smoothedPosition.x,
      this.smoothedPosition.y + this.eyeHeightM,
      this.smoothedPosition.z,
    );

    const cp = Math.cos(this.thirdPersonPitchRad);
    this.tpDirection.set(
      Math.sin(this.smoothedYaw) * cp,
      Math.sin(this.thirdPersonPitchRad),
      Math.cos(this.smoothedYaw) * cp,
    );
    this.tpTarget.set(
      this.smoothedPosition.x,
      this.smoothedPosition.y + this.thirdPersonHeightM,
      this.smoothedPosition.z,
    );
    this.tpPosition.set(
      this.tpTarget.x + this.tpDirection.x * this.thirdPersonDistanceM,
      this.tpTarget.y + this.tpDirection.y * this.thirdPersonDistanceM,
      this.tpTarget.z + this.tpDirection.z * this.thirdPersonDistanceM,
    );
    this.lookMatrix.lookAt(this.tpPosition, this.tpTarget, UP);
    this.tpQuaternion.setFromRotationMatrix(this.lookMatrix);

    const eased =
      this.transitionProgress * this.transitionProgress * (3 - 2 * this.transitionProgress);
    this.camera.position.lerpVectors(this.fpPosition, this.tpPosition, eased);
    this.camera.quaternion.copy(this.fpQuaternion).slerp(this.tpQuaternion, eased);
    if (Math.abs(this.camera.fov - this.smoothedFov) > 1e-4) {
      this.camera.fov = this.smoothedFov;
      this.camera.updateProjectionMatrix();
    }
    this.foregroundRoot.visible = this.active && this.firstPerson;
    if (this.foregroundRoot.visible) {
      const sledPuppy = this.foregroundRoot.getObjectByName('SM_Sled_PuppyPassenger');
      if (sledPuppy) {
        const speedRatio = clamp(Math.abs(this.targetForwardSpeed) / 14, 0, 1);
        const t = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001;
        sledPuppy.position.y = -0.105 + Math.sin(t * (7 + speedRatio * 8)) * (0.006 + speedRatio * 0.010);
        sledPuppy.rotation.z = -this.smoothedRoll * 1.4;
        const tail = sledPuppy.getObjectByName('SK_GoldenPuppy_TailPivot');
        if (tail) {
          tail.rotation.y = Math.sin(t * (10 + speedRatio * 10)) * 0.45;
        }
      }
    }
    this.syncState();
  }

  dispose(): void {
    if (this.disposed) return;
    this.deactivate();
    this.foregroundRoot.removeFromParent();
    this.disposeFallbackHands();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.disposed = true;
  }

  private attachMounts(): void {
    if (this.mountRecords.length > 0) return;
    this.attachedNames.length = 0;
    if (this.scene) {
      for (const name of this.mountNames) {
        const mount = this.scene.getObjectByName(name);
        if (!mount || mount === this.camera || mount === this.foregroundRoot) continue;
        if (this.isAncestor(mount, this.camera)) continue;
        this.mountRecords.push({
          mount,
          parent: mount.parent,
          position: mount.position.clone(),
          quaternion: mount.quaternion.clone(),
          scale: mount.scale.clone(),
        });
        this.attachedNames.push(name);
        mount.removeFromParent();
        this.foregroundRoot.add(mount);
        this.applyMountDisplay(mount, name);
      }
    }
    for (const name of this.attachedNames) {
      if (classifyMount(name) === 'hands') {
        const mount = this.foregroundRoot.getObjectByName(name);
        if (mount && !this.hasRenderableMesh(mount)) {
          this.createFallbackHands();
        }
      }
    }
    this.foregroundRoot.visible = this.firstPerson;
  }

  private detachMounts(): void {
    for (const record of this.mountRecords) {
      record.mount.removeFromParent();
      if (record.parent) {
        record.parent.add(record.mount);
        record.mount.position.copy(record.position);
        record.mount.quaternion.copy(record.quaternion);
        record.mount.scale.copy(record.scale);
      }
    }
    this.mountRecords.length = 0;
    this.attachedNames.length = 0;
    this.disposeFallbackHands();
    this.foregroundRoot.visible = false;
  }

  private applyMountDisplay(mount: Object3D, name: string): void {
    const kind = classifyMount(name);
    if (kind === 'hands') {
      mount.position.set(0, -0.34, -0.58);
      mount.rotation.set(0, 0, 0);
      mount.scale.setScalar(0.9);
    } else if (kind === 'handlebar') {
      mount.position.set(0, -0.4, -0.68);
      mount.rotation.set(0.1, 0, 0);
      mount.scale.setScalar(0.9);
    } else if (kind === 'safetyBar') {
      mount.position.set(0, -0.38, -0.66);
      mount.rotation.set(0.08, 0, 0);
      mount.scale.setScalar(0.85);
    } else {
      mount.position.set(0, -0.36, -0.62);
      mount.rotation.set(0, 0, 0);
      mount.scale.setScalar(1);
    }
    mount.traverse((child) => {
      const mesh = child as Mesh;
      if (mesh.isMesh === true) {
        mesh.castShadow = false;
        mesh.receiveShadow = false;
      }
    });
  }

  private hasRenderableMesh(root: Object3D): boolean {
    let found = false;
    root.traverse((child) => {
      if ((child as Mesh).isMesh === true) found = true;
    });
    return found;
  }

  private createFallbackHands(): void {
    if (this.fallbackHands) return;
    const group = new Group();
    group.name = 'SM_FpvHands_Reference';
    const geometry = new BoxGeometry(0.13, 0.34, 0.12);
    const material = new MeshStandardMaterial({
      name: 'M_FpvHand_Placeholder',
      color: HAND_FALLBACK_COLOR,
      roughness: 0.62,
      metalness: 0.22,
    });
    this.ownedGeometries.push(geometry);
    this.ownedMaterials.push(material);
    const leftHand = new Mesh(geometry, material);
    leftHand.name = 'SM_FpvHand_L';
    leftHand.position.set(-0.44, -0.36, -0.62);
    leftHand.rotation.set(0.28, 0.28, -0.3);
    const rightHand = new Mesh(geometry, material);
    rightHand.name = 'SM_FpvHand_R';
    rightHand.position.set(0.44, -0.36, -0.62);
    rightHand.rotation.set(0.28, -0.28, 0.3);
    const leftForearm = new Mesh(geometry, material);
    leftForearm.name = 'SM_FpvForearm_L';
    leftForearm.position.set(-0.56, -0.55, -0.5);
    leftForearm.rotation.set(0.9, 0.3, -0.45);
    leftForearm.scale.set(1.1, 0.9, 1.1);
    const rightForearm = new Mesh(geometry, material);
    rightForearm.name = 'SM_FpvForearm_R';
    rightForearm.position.set(0.56, -0.55, -0.5);
    rightForearm.rotation.set(0.9, -0.3, 0.45);
    rightForearm.scale.set(1.1, 0.9, 1.1);
    group.add(leftHand, rightHand, leftForearm, rightForearm);
    this.foregroundRoot.add(group);
    this.fallbackHands = group;
  }

  private disposeFallbackHands(): void {
    if (this.fallbackHands) {
      this.fallbackHands.removeFromParent();
      this.fallbackHands = null;
    }
    for (const geometry of this.ownedGeometries) geometry.dispose();
    for (const material of this.ownedMaterials) material.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
  }

  private isAncestor(candidate: Object3D, node: Object3D): boolean {
    let current: Object3D | null = node;
    while (current) {
      if (current === candidate) return true;
      current = current.parent;
    }
    return false;
  }

  private emitViewChanged(): void {
    if (!this.eventBus) return;
    const payload: FpvViewChangedEvent = {
      rigId: this.rigId,
      firstPerson: this.active ? this.firstPerson : false,
      mount: this.attachedNames.join(',') || this.mountNames.join(','),
      fovDeg: this.smoothedFov,
      rollDeg: MathUtils.radToDeg(this.smoothedRoll),
    };
    this.eventBus.emit(GAMEPLAY_EVENTS.fpvViewChanged, payload);
  }

  private syncState(): void {
    this.state.active = this.active;
    this.state.firstPerson = this.firstPerson;
    this.state.fovDeg = clamp(
      this.camera.fov,
      this.config.fovMinDeg,
      this.config.fovMaxDeg,
    );
    this.state.rollDeg = MathUtils.radToDeg(this.smoothedRoll);
    this.state.pitchDeg = MathUtils.radToDeg(this.smoothedPitch);
    this.state.yawDeg = MathUtils.radToDeg(this.smoothedYaw);
    this.state.transitionProgress = this.transitionProgress;
    this.state.mountNames = this.mountNames;
    this.state.attachedMountNames = this.attachedNames;
    this.state.foregroundVisible = this.foregroundRoot.visible;
  }
}
