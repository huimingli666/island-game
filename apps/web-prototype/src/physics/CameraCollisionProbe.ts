import type { Vector3 } from 'three';
import RAPIER from '@dimforge/rapier3d-compat';

/** 相机弹簧臂使用的碰撞射线接口（便于测试注入与解耦）。 */
export interface CameraCollisionProbe {
  /** 返回 [0, maxDistance] 内的命中距离；无命中返回 null。 */
  castRay(origin: Vector3, direction: Vector3, maxDistance: number): number | null;
}

/**
 * Rapier 射线探针：复用同一个 Ray 对象，避免每帧 new Rapier 射线产生 GC 抖动。
 * 使用 solid=false，仅检测进入实体表面的命中；可直接排除角色自身碰撞体。
 */
export class RapierCameraProbe implements CameraCollisionProbe {
  private readonly ray: RAPIER.Ray;
  private readonly world: RAPIER.World;
  private readonly excludeCollider: RAPIER.Collider | null;

  constructor(world: RAPIER.World, excludeCollider: RAPIER.Collider | null = null) {
    this.ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    this.world = world;
    this.excludeCollider = excludeCollider;
  }

  castRay(origin: Vector3, direction: Vector3, maxDistance: number): number | null {
    if (!(maxDistance > 0)) return null;
    this.ray.origin.x = origin.x;
    this.ray.origin.y = origin.y;
    this.ray.origin.z = origin.z;
    this.ray.dir.x = direction.x;
    this.ray.dir.y = direction.y;
    this.ray.dir.z = direction.z;
    const hit = this.world.castRay(
      this.ray,
      maxDistance,
      false,
      undefined,
      undefined,
      this.excludeCollider ?? undefined,
    );
    return hit ? hit.timeOfImpact : null;
  }
}
