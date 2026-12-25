import RAPIER from '@dimforge/rapier3d-compat';
import {
  BoxGeometry,
  CylinderGeometry,
  Matrix4,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Mesh,
  type Object3D,
} from 'three';
import type { PhysicsWorld } from './PhysicsWorld';

export interface StaticCollisionOptions {
  /** 额外跳过的节点名称正则（在默认跳过规则之外追加）。 */
  skipNamePatterns?: readonly RegExp[];
  /** 需要用 trimesh 精确表达的节点名（默认：翡翠山坡半球与滑草道坡度体）。 */
  trimeshNames?: readonly string[];
  /**
   * 地形网格（默认：SM_Island_Base）。单独以 trimesh 承接并计入 terrainCount，
   * 不改变 hill/滑草道既有 trimeshCount 语义。
   */
  terrainNames?: readonly string[];
}

export interface StaticCollisionSummary {
  colliderCount: number;
  boxCount: number;
  cylinderCount: number;
  trimeshCount: number;
  /** 地形 trimesh 数量（SM_Island_Base 等）；与 trimeshCount 分开统计以保持既有断言稳定。 */
  terrainCount: number;
  skippedCount: number;
  staticBody: RAPIER.RigidBody;
  colliders: RAPIER.Collider[];
}

const DEFAULT_TRIMESH_NAMES: readonly string[] = ['SM_EmeraldHill_Slope'];
const DEFAULT_TERRAIN_NAMES: readonly string[] = ['SM_Island_Base'];

const DEFAULT_SKIP_PATTERNS: readonly RegExp[] = [
  /^SM_Sky/,
  /^SM_Clouds$/,
  /^SM_Water/,
  /^SM_GrassField$/,
  /^SM_GrassSlideTrack_Rail/, // 滑草道细护栏仅作视觉
  /_Outline$/,
  /^SM_Home_LampBulb$/,
  /^SM_Home_Roof/,
  /^SM_Home_Trim/,
  /^SM_Home_WindowFrame/,
  /^SM_Home_Door_Arch/,
  /^SM_Home_Door_Knob/,
  /^SM_Home_ChimneyCap/,
  /^SM_Home_ChimneySmoke/,
  /^SM_Home_PorchPostCap/,
  /^SM_Home_PorcRail/,
  /^SM_CoasterStation_RoofTrim/,
  /^SM_CoasterStation_Lamp/,
  /^SM_CoasterCar_Headlight/,
  /^SM_CoasterCar_Nose/,
  /^SM_CoasterCar_Tail/,
  /^SM_CoasterCar_Cowl/,
  /^SM_CoasterCar_SeatBack/,
  /^SM_TrafficLight_Lamp/,
  /^SM_ZebraStripe_/,
  /^SM_CoasterStation_StopMarker$/,
  /^SM_CoasterCar_Wheel/,
  /^SK_Poppy/,
  /^SK_GoldenPuppy/,
  /^SM_GrassSlide_Sign/,
  /^SM_Tree_/,
  /^SM_Fence_/,
  /^SM_Flag/,
];

function shouldSkip(
  name: string,
  skipPatterns: readonly RegExp[],
  trimeshNames: ReadonlySet<string>,
): boolean {
  if (trimeshNames.has(name)) return false;
  return skipPatterns.some((pattern) => pattern.test(name));
}

function geometryTriangleData(
  geometry: BufferGeometry,
  matrixWorld: Matrix4,
  scratch: Vector3,
): { vertices: Float32Array; indices: Uint32Array } | null {
  const position = geometry.getAttribute('position');
  if (!position || position.count === 0) return null;
  const vertices = new Float32Array(position.count * 3);
  for (let index = 0; index < position.count; index += 1) {
    scratch.fromBufferAttribute(position, index).applyMatrix4(matrixWorld);
    vertices[index * 3] = scratch.x;
    vertices[index * 3 + 1] = scratch.y;
    vertices[index * 3 + 2] = scratch.z;
  }
  const geometryIndex = geometry.getIndex();
  let indices: Uint32Array;
  if (geometryIndex) {
    indices = new Uint32Array(geometryIndex.count);
    for (let index = 0; index < geometryIndex.count; index += 1) {
      indices[index] = geometryIndex.getX(index);
    }
  } else {
    indices = new Uint32Array(position.count);
    for (let index = 0; index < position.count; index += 1) {
      indices[index] = index;
    }
  }
  return { vertices, indices };
}

/**
 * 从 IslandSliceScene（或任意 Three 场景）生成 Rapier 静态碰撞：
 * - BoxGeometry → 旋转盒体 collider；CylinderGeometry → 圆柱 collider；
 * - SM_EmeraldHill_Slope 等指定节点 → 世界坐标 trimesh collider（可贴坡行走）；
 * - 天空/云/水体/草浪/描边/角色/装饰灯泡等自动跳过。
 * 所有 collider 挂在同一个固定刚体上，避免大量刚体开销。
 */
export function buildStaticColliders(
  physics: PhysicsWorld,
  root: Object3D,
  options: StaticCollisionOptions = {},
): StaticCollisionSummary {
  const world = physics.raw;
  const staticBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const colliders: RAPIER.Collider[] = [];
  const skipPatterns = [...DEFAULT_SKIP_PATTERNS, ...(options.skipNamePatterns ?? [])];
  const trimeshNames = new Set(options.trimeshNames ?? DEFAULT_TRIMESH_NAMES);
  const terrainNames = new Set(options.terrainNames ?? DEFAULT_TERRAIN_NAMES);
  let boxCount = 0;
  let cylinderCount = 0;
  let trimeshCount = 0;
  let terrainCount = 0;
  let skippedCount = 0;

  const worldPosition = new Vector3();
  const worldQuaternion = new Quaternion();
  const worldScale = new Vector3();
  const vertexScratch = new Vector3();

  root.updateMatrixWorld(true);
  root.traverse((object) => {
    const mesh = object as Mesh;
    if (mesh.isMesh !== true) return;
    if ((mesh as unknown as { isInstancedMesh?: boolean }).isInstancedMesh === true) {
      skippedCount += 1;
      return;
    }
    const name = mesh.name || '';
    if (shouldSkip(name, skipPatterns, trimeshNames)) {
      skippedCount += 1;
      return;
    }
    mesh.matrixWorld.decompose(worldPosition, worldQuaternion, worldScale);

    if (terrainNames.has(name)) {
      const data = geometryTriangleData(mesh.geometry, mesh.matrixWorld, vertexScratch);
      if (!data) {
        skippedCount += 1;
        return;
      }
      const desc = RAPIER.ColliderDesc.trimesh(data.vertices, data.indices);
      const collider = world.createCollider(desc, staticBody);
      colliders.push(collider);
      terrainCount += 1;
      return;
    }

    if (trimeshNames.has(name)) {
      const data = geometryTriangleData(mesh.geometry, mesh.matrixWorld, vertexScratch);
      if (!data) {
        skippedCount += 1;
        return;
      }
      const desc = RAPIER.ColliderDesc.trimesh(data.vertices, data.indices);
      const collider = world.createCollider(desc, staticBody);
      colliders.push(collider);
      trimeshCount += 1;
      return;
    }

    const geometry = mesh.geometry;
    if (geometry.type === 'BoxGeometry') {
      const parameters = (geometry as BoxGeometry).parameters;
      const halfX = (parameters.width * Math.abs(worldScale.x)) / 2;
      const halfY = (parameters.height * Math.abs(worldScale.y)) / 2;
      const halfZ = (parameters.depth * Math.abs(worldScale.z)) / 2;
      if (halfX < 0.005 || halfY < 0.005 || halfZ < 0.005) {
        skippedCount += 1;
        return;
      }
      const desc = RAPIER.ColliderDesc.cuboid(halfX, halfY, halfZ)
        .setTranslation(worldPosition.x, worldPosition.y, worldPosition.z)
        .setRotation({
          x: worldQuaternion.x,
          y: worldQuaternion.y,
          z: worldQuaternion.z,
          w: worldQuaternion.w,
        });
      const collider = world.createCollider(desc, staticBody);
      colliders.push(collider);
      boxCount += 1;
      return;
    }

    if (geometry.type === 'CylinderGeometry') {
      const parameters = (geometry as CylinderGeometry).parameters;
      const radius =
        Math.max(parameters.radiusTop ?? 0, parameters.radiusBottom ?? 0) *
        Math.max(Math.abs(worldScale.x), Math.abs(worldScale.z));
      const halfHeight = ((parameters.height ?? 0) * Math.abs(worldScale.y)) / 2;
      if (radius < 0.01 || halfHeight < 0.01) {
        skippedCount += 1;
        return;
      }
      const desc = RAPIER.ColliderDesc.cylinder(halfHeight, radius)
        .setTranslation(worldPosition.x, worldPosition.y, worldPosition.z)
        .setRotation({
          x: worldQuaternion.x,
          y: worldQuaternion.y,
          z: worldQuaternion.z,
          w: worldQuaternion.w,
        });
      const collider = world.createCollider(desc, staticBody);
      colliders.push(collider);
      cylinderCount += 1;
      return;
    }

    // 其他几何（球体灯泡、圆锥屋顶、圆环围巾等）不参与角色碰撞
    skippedCount += 1;
  });

  return {
    colliderCount: colliders.length,
    boxCount,
    cylinderCount,
    trimeshCount,
    terrainCount,
    skippedCount,
    staticBody,
    colliders,
  };
}
