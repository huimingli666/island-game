/**
 * 占位细节几何合并工具：
 * 把同一材质的小零件（球/胶囊/环/盒）烘焙进单个 BufferGeometry，显著减少 DrawCall，
 * 同时保留关键节点（身体/头/屋顶等）为独立 Mesh 以便描边、挂点与物理碰撞。
 */

import {
  BufferAttribute,
  BufferGeometry,
  Euler,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
  type Material,
  type Object3D,
} from 'three';
import type { MeshShadowOptions, Vec3 } from './PlaceholderHelpers';

export interface MergePart {
  geometry: BufferGeometry;
  position?: Vec3;
  rotation?: Vec3;
  scale?: Vec3;
  matrix?: Matrix4;
}

export function part(
  geometry: BufferGeometry,
  position: Vec3 = [0, 0, 0],
  rotation: Vec3 = [0, 0, 0],
  scale: Vec3 = [1, 1, 1],
): MergePart {
  return { geometry, position, rotation, scale };
}

/** 合并若干零件（支持位置/欧拉旋转/缩放），返回非索引 BufferGeometry。 */
export function mergeParts(parts: readonly MergePart[]): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const matrix = new Matrix4();
  const quaternion = new Quaternion();
  const euler = new Euler();
  const position = new Vector3();
  const scale = new Vector3();

  for (const entry of parts) {
    let geometry = entry.geometry.index ? entry.geometry.toNonIndexed() : entry.geometry.clone();
    if (entry.matrix) {
      matrix.copy(entry.matrix);
    } else {
      euler.set(
        entry.rotation?.[0] ?? 0,
        entry.rotation?.[1] ?? 0,
        entry.rotation?.[2] ?? 0,
      );
      quaternion.setFromEuler(euler);
      const p = entry.position ?? [0, 0, 0];
      const s = entry.scale ?? [1, 1, 1];
      position.set(p[0], p[1], p[2]);
      scale.set(s[0], s[1], s[2]);
      matrix.compose(position, quaternion, scale);
    }
    geometry.applyMatrix4(matrix);
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    const pos = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const uv = geometry.getAttribute('uv');
    for (let i = 0; i < pos.count; i += 1) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      if (uv) uvs.push(uv.getX(i), uv.getY(i));
      else uvs.push(0, 0);
    }
    geometry.dispose();
    if (entry.geometry.index) entry.geometry.dispose();
    geometry = geometry as BufferGeometry;
  }

  const merged = new BufferGeometry();
  merged.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  merged.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  merged.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  merged.computeBoundingSphere();
  merged.computeBoundingBox();
  return merged;
}

export function addMergedMesh(
  parent: Object3D,
  name: string,
  material: Material,
  parts: readonly MergePart[],
  shadowOptions: MeshShadowOptions = {},
): Mesh {
  const mesh = new Mesh(mergeParts(parts), material);
  mesh.name = name;
  mesh.castShadow = shadowOptions.castShadow ?? true;
  mesh.receiveShadow = shadowOptions.receiveShadow ?? true;
  parent.add(mesh);
  return mesh;
}

