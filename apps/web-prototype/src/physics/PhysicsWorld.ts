import RAPIER from '@dimforge/rapier3d-compat';
import {
  RapierCameraProbe,
  type CameraCollisionProbe,
} from './CameraCollisionProbe';

export interface PhysicsWorldOptions {
  gravity?: { x: number; y: number; z: number };
  /** 固定物理步长（秒），默认 1/60。 */
  fixedStepSec?: number;
}

let rapierInitPromise: Promise<void> | null = null;

/** 幂等的 Rapier WASM 初始化（@dimforge/rapier3d-compat 内联 WASM 为 base64）。 */
export async function initRapier(): Promise<void> {
  if (!rapierInitPromise) {
    rapierInitPromise = RAPIER.init().catch((error: unknown) => {
      rapierInitPromise = null;
      throw error;
    });
  }
  await rapierInitPromise;
}

/**
 * Rapier 物理世界封装：
 * - 异步工厂 PhysicsWorld.create() 完成 WASM 初始化；
 * - 固定步长 1/60s（可由 EngineHost.onFixedUpdate 调用 step() 驱动）；
 * - 提供可注入相机的射线探针（复用 Ray 对象，无每帧分配）。
 */
export class PhysicsWorld {
  readonly fixedStepSec: number;
  private readonly world: RAPIER.World;
  private disposed = false;

  static async create(options: PhysicsWorldOptions = {}): Promise<PhysicsWorld> {
    await initRapier();
    return new PhysicsWorld(options);
  }

  private constructor(options: PhysicsWorldOptions) {
    const gravity = options.gravity ?? { x: 0, y: -9.81, z: 0 };
    this.fixedStepSec = options.fixedStepSec ?? 1 / 60;
    if (!(this.fixedStepSec > 0) || !Number.isFinite(this.fixedStepSec)) {
      throw new RangeError('PhysicsWorld: fixedStepSec must be a positive finite number');
    }
    this.world = new RAPIER.World(gravity);
    this.world.timestep = this.fixedStepSec;
  }

  get raw(): RAPIER.World {
    return this.world;
  }

  get rapier(): typeof RAPIER {
    return RAPIER;
  }

  /** 推进一个物理步；EngineHost 固定步循环应使用固定步长调用。 */
  step(dt: number = this.fixedStepSec): void {
    if (this.disposed) return;
    if (!(dt > 0) || !Number.isFinite(dt)) {
      throw new RangeError('PhysicsWorld.step: dt must be a positive finite number');
    }
    this.world.timestep = dt;
    this.world.step();
  }

  createCameraProbe(excludeCollider: RAPIER.Collider | null = null): CameraCollisionProbe {
    return new RapierCameraProbe(this.world, excludeCollider);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.world.free();
  }
}
