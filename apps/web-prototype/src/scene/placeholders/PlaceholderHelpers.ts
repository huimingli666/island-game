import {
  BoxGeometry,
  CapsuleGeometry,
  CylinderGeometry,
  DataTexture,
  LinearFilter,
  Mesh,
  RGBAFormat,
  SphereGeometry,
  type BufferGeometry,
  type ColorRepresentation,
  type Material,
  type Object3D,
} from 'three';
import {
  createToonPbrMaterial,
  type ToonPbrMaterial,
  type ToonPbrParams,
} from '../../render/materials/ToonPbrMaterial';

export type Vec3 = readonly [number, number, number];

export interface MeshShadowOptions {
  castShadow?: boolean;
  receiveShadow?: boolean;
}

/** 白盒占位通用 Toon-PBR 材质工厂（颜色/磨损由调用方传入）。 */
export function createPlaceholderMaterial(
  params: ToonPbrParams & { color: ColorRepresentation },
): ToonPbrMaterial {
  return createToonPbrMaterial({
    roughness: 0.82,
    metalness: 0.04,
    rimStrength: 0.32,
    shadowTint: 0x6f8fb8,
    // three 的直射光使用 π 归一化后数值较小（约 0.03~0.5），占位场景用更低阈值才能形成
    // 清晰的“受光面 / 冷青蓝阴影面”赛璐璐分界，并让阴影贴图真正改变明暗。
    rampEdge: 0.06,
    rampSmooth: 0.032,
    ...params,
  });
}

export function addMesh(
  parent: Object3D,
  name: string,
  geometry: BufferGeometry,
  material: Material,
  position: Vec3,
  rotation: Vec3 = [0, 0, 0],
  shadowOptions: MeshShadowOptions = {},
): Mesh {
  const mesh = new Mesh(geometry, material);
  mesh.name = name;
  mesh.position.set(position[0], position[1], position[2]);
  mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
  mesh.castShadow = shadowOptions.castShadow ?? true;
  mesh.receiveShadow = shadowOptions.receiveShadow ?? true;
  parent.add(mesh);
  return mesh;
}

export function addBox(
  parent: Object3D,
  name: string,
  size: Vec3,
  material: Material,
  position: Vec3,
  rotation: Vec3 = [0, 0, 0],
  shadowOptions: MeshShadowOptions = {},
): Mesh {
  return addMesh(
    parent,
    name,
    new BoxGeometry(size[0], size[1], size[2]),
    material,
    position,
    rotation,
    shadowOptions,
  );
}

export function addCylinder(
  parent: Object3D,
  name: string,
  radiusTop: number,
  radiusBottom: number,
  height: number,
  radialSegments: number,
  material: Material,
  position: Vec3,
  rotation: Vec3 = [0, 0, 0],
  shadowOptions: MeshShadowOptions = {},
): Mesh {
  return addMesh(
    parent,
    name,
    new CylinderGeometry(radiusTop, radiusBottom, height, radialSegments),
    material,
    position,
    rotation,
    shadowOptions,
  );
}

export function addSphere(
  parent: Object3D,
  name: string,
  radius: number,
  widthSegments: number,
  heightSegments: number,
  material: Material,
  position: Vec3,
  shadowOptions: MeshShadowOptions = {},
): Mesh {
  return addMesh(
    parent,
    name,
    new SphereGeometry(radius, widthSegments, heightSegments),
    material,
    position,
    [0, 0, 0],
    shadowOptions,
  );
}

/** 圆润胶囊体（角色四肢、圆角机身/树冠等风格化占位使用；不参与盒体碰撞）。 */
export function addCapsule(
  parent: Object3D,
  name: string,
  radius: number,
  length: number,
  material: Material,
  position: Vec3,
  rotation: Vec3 = [0, 0, 0],
  shadowOptions: MeshShadowOptions = {},
  radialSegments = 10,
  capSegments = 4,
): Mesh {
  return addMesh(
    parent,
    name,
    new CapsuleGeometry(radius, length, capSegments, radialSegments),
    material,
    position,
    rotation,
    shadowOptions,
  );
}

function hash2d(x: number, y: number, seed: number): number {
  const value = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return value - Math.floor(value);
}

/**
 * 程序化划痕遮罩（T_Poppy_ScratchMask 占位）：r 通道高亮处即战损划痕，
 * 供 Toon-PBR wearMask 混合底漆与粗糙度使用。
 */
export function createScratchMaskTexture(seed = 11, size = 64): DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const v = y / size;
      const grain = hash2d(x, y, seed) * 0.08;
      const diagonal = Math.sin((u * 3.1 + v * 2.3 + seed * 0.13) * Math.PI * 2);
      const scratch = diagonal > 0.94 ? 0.65 + hash2d(x, y, seed + 3) * 0.35 : 0;
      const chip = hash2d(x * 0.5, y * 0.5, seed + 9) > 0.985 ? 0.55 : 0;
      const value = Math.min(1, 0.04 + grain + scratch + chip);
      const offset = (y * size + x) * 4;
      const channel = Math.round(value * 255);
      data[offset] = channel;
      data[offset + 1] = channel;
      data[offset + 2] = channel;
      data[offset + 3] = 255;
    }
  }
  const texture = new DataTexture(data, size, size, RGBAFormat);
  texture.name = 'T_Poppy_ScratchMask';
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
