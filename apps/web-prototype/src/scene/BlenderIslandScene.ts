/**
 * R06 · Blender 整景驱动主场景（Three.js 真资产加载器 + Rapier COL_Terrain 物理）。
 *
 * - 异步加载 R02 海岸海岛 + R03 地标/植被 + R04 主角/载具 + R05 真实 HDRI/贴图；
 * - 关键优化：把 Blender 导出的多部件多材质网格按材质颜色烘焙为顶点色并合并成 matte / metal /
 *   gloss / emissive 四类桶（Poppy/Puppy/Buggy 各从 100+ 子节点降到 ≤5 DrawCall；静态世界合并≤6 DC）；
 * - 真实 `COL_Terrain`（13k tris）提取为 Rapier trimesh 静态碰撞体（不再使用旧白盒方块）；
 * - InstancedMesh 合批 `SM_CoastalTree`（2 DC）与 `SM_GrassClump`（真实草丛簇，1 DC）+ 中景低面草浪；
 * - 真实 `StylizedWater`（shore_height.png 贴岸水深/白浪，4600m 海面无缝延展）、太阳 2048 阴影（只让
 *   Poppy/Puppy/Buggy/Cottage 投影，守住 ≤120 DC / ≤250k Tris 红线）；
 * - 保留旧 `IslandSliceScene.ts` 供历史单测回退；本文件不引用任何旧程序化白盒模型。
 */

import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  DirectionalLight,
  DoubleSide,
  Group,
  HemisphereLight,
  IcosahedronGeometry,
  InstancedMesh,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
  TextureLoader,
  Vector3,
  type Material,
  type WebGLRenderer,
} from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import { createSkyEnvironment, type SkyEnvironment } from '../render/environment/EnvironmentMap';
import { GrassField } from '../render/environment/GrassField';
import { SkyDome } from '../render/environment/SkyDome';
import { StylizedWater } from '../render/environment/StylizedWater';
import type { QualityState } from '../render/QualityManager';

export interface BlenderIslandAnchors {
  coordinate_system?: string;
  water_y?: number;
  spawn_poppy: [number, number, number];
  spawn_poppy_yaw: number;
  spawn_puppy: [number, number, number];
  spawn_puppy_yaw: number;
  buggy_park: [number, number, number];
  buggy_yaw: number;
  cottage_pos: [number, number, number];
  cottage_yaw: number;
  traffic_crossing: [number, number, number];
  traffic_yaw: number;
  slide_start: [number, number, number];
  slide_path_points: Array<[number, number, number]>;
  coaster_station: [number, number, number];
  coaster_curve_points: Array<[number, number, number]>;
  viaduct_pos: [number, number, number];
  viaduct_start: [number, number, number];
  viaduct_end: [number, number, number];
  train_curve_points: Array<[number, number, number]>;
  lighthouse_pos: [number, number, number];
  lighthouse_yaw: number;
  gather_points: Array<{
    id?: string;
    kind?: string;
    label?: string;
    position: [number, number, number];
  }>;
  tree_scatter_points: Array<{
    position: [number, number, number];
    scale?: number;
    yaw?: number;
  }>;
  shore_bounds: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    minY: number;
    maxY: number;
  };
  shore_height?: {
    url?: string;
    width?: number;
    height?: number;
    minX?: number;
    maxX?: number;
    minZ?: number;
    maxZ?: number;
    minY?: number;
    maxY?: number;
  };
  terrain_textures?: {
    albedo?: string;
    normal?: string;
    roughness?: string;
  };
  camera_hero?: {
    position: [number, number, number];
    target: [number, number, number];
    fov?: number;
    far?: number;
  };
  path_points?: Array<[number, number, number]>;
  path_branch_points?: Array<[number, number, number]>;
  [key: string]: unknown;
}

export interface BlenderIslandStats {
  triangles: number;
  drawCalls: number;
  grassInstances: number;
  meshCount: number;
  lightCount: number;
}

interface GltfSet {
  coastal_island: GLTF;
  SM_Viaduct: GLTF;
  SM_SteamTrain: GLTF;
  SM_Lighthouse: GLTF;
  SM_Cottage: GLTF;
  SM_CoasterTrack: GLTF;
  SM_TrafficLight: GLTF;
  SM_StreetCrossing: GLTF;
  SM_CollectibleApple: GLTF;
  SM_CoastalTree: GLTF;
  SM_GrassClump: GLTF;
  SK_Poppy: GLTF;
  SK_GoldenPuppy: GLTF;
  SM_Buggy: GLTF;
  SM_FpvMounts: GLTF;
}

type BucketName = 'matte' | 'metal' | 'gloss' | 'emissive';
type Buckets = Record<BucketName, Piece[]>;

interface Piece {
  position: Float32Array;
  normal: Float32Array;
  color: Float32Array;
}

const BUCKET_NAMES: readonly BucketName[] = ['matte', 'metal', 'gloss', 'emissive'];
const MODEL_BASE = 'assets/models/';
const TEXTURE_BASE = 'assets/textures/';
const SHADOW_MAP_SIZE = 2048;
const SHADOW_EXTENT = 54;
const SUN_DIRECTION = new Vector3(0.55, 0.72, 0.42).normalize();
const SUN_TARGET = new Vector3(-10, 8, 18);
const SUN_DISTANCE = 82;
const MAX_TREES = 12;
const GRASS_CLUMP_MAX = 170;
const GRASS_BLADE_MAX = 1550;

function emptyBuckets(): Buckets {
  return { matte: [], metal: [], gloss: [], emissive: [] };
}

function yawQuaternion(yaw: number): Quaternion {
  return new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw);
}

function yawMatrix(position: readonly [number, number, number], yaw: number, scale = 1): Matrix4 {
  const q = yawQuaternion(yaw);
  return new Matrix4().compose(
    new Vector3(position[0], position[1], position[2]),
    q,
    new Vector3(scale, scale, scale),
  );
}

function srgbHex(hex: number): [number, number, number] {
  const color = new Color(hex);
  return [color.r, color.g, color.b];
}

function materialEmissiveLuminance(material: Material): number {
  const standard = material as MeshStandardMaterial;
  const emissive = standard.emissive as Color | undefined;
  if (!emissive) return 0;
  return emissive.r * 0.3 + emissive.g * 0.6 + emissive.b * 0.1;
}

function classifyMaterial(material: Material): BucketName {
  const name = material.name ?? '';
  const standard = material as MeshStandardMaterial;
  const emissiveLum = materialEmissiveLuminance(material);
  const emissiveIntensity = standard.emissiveIntensity ?? 0;
  if (
    (emissiveLum > 0.08 && emissiveIntensity > 0.15) ||
    (/Warm|Glow|Lantern|Lamp|LED|Core|Window|Neon|TailLight|Headlight/i.test(name) &&
      emissiveIntensity > 0.05)
  ) {
    return 'emissive';
  }
  if (
    (standard.metalness ?? 0) > 0.5 ||
    /Metal|Chrome|Brass|Iron|Steel|Copper|Rail|Bolt|Spoke|Hub|Rim|Anchor|Chain|Pipe/i.test(name)
  ) {
    return 'metal';
  }
  if (
    (standard.roughness ?? 1) < 0.34 ||
    /Glass|Goggle|Lens|Eye|Nose|Tongue|Bulb|Crystal|Amber|Hi|Window/i.test(name)
  ) {
    return 'gloss';
  }
  return 'matte';
}

function materialColor(material: Material, bucket: BucketName): [number, number, number] {
  const standard = material as MeshStandardMaterial;
  const base = standard.color ?? new Color(0xffffff);
  if (bucket === 'emissive') {
    const emissive = standard.emissive as Color | undefined;
    const emissiveLum = materialEmissiveLuminance(material);
    const intensity = Math.min(4, Math.max(1, standard.emissiveIntensity ?? 1));
    if (emissive && emissiveLum > 0.02) {
      return [
        Math.min(4, emissive.r * intensity),
        Math.min(4, emissive.g * intensity),
        Math.min(4, emissive.b * intensity),
      ];
    }
    return [
      Math.min(4, base.r * 1.7),
      Math.min(4, base.g * 1.7),
      Math.min(4, base.b * 1.7),
    ];
  }
  return [base.r, base.g, base.b];
}

/** 将一个 Mesh 的几何烘焙成「position/normal/color」三属性片段（局部/世界矩阵由调用方给）。 */
function pieceFromMesh(
  mesh: Mesh,
  matrix: Matrix4,
  bucketOverride?: BucketName,
  tint?: [number, number, number],
): { piece: Piece; bucket: BucketName } | null {
  const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  if (!material) return null;
  if (!mesh.geometry || !mesh.geometry.getAttribute('position')) return null;
  const bucket = bucketOverride ?? classifyMaterial(material);
  const source = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
  source.applyMatrix4(matrix);
  if (!source.getAttribute('normal')) source.computeVertexNormals();
  const positionAttr = source.getAttribute('position');
  const normalAttr = source.getAttribute('normal');
  const colorAttr = source.getAttribute('color');
  const count = positionAttr.count;
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const color = new Float32Array(count * 3);
  const baseColor = materialColor(material, bucket);
  const r = baseColor[0] * (tint?.[0] ?? 1);
  const g = baseColor[1] * (tint?.[1] ?? 1);
  const b = baseColor[2] * (tint?.[2] ?? 1);
  for (let i = 0; i < count; i += 1) {
    const o = i * 3;
    position[o] = positionAttr.getX(i);
    position[o + 1] = positionAttr.getY(i);
    position[o + 2] = positionAttr.getZ(i);
    normal[o] = normalAttr.getX(i);
    normal[o + 1] = normalAttr.getY(i);
    normal[o + 2] = normalAttr.getZ(i);
    if (colorAttr) {
      color[o] = r * colorAttr.getX(i);
      color[o + 1] = g * colorAttr.getY(i);
      color[o + 2] = b * colorAttr.getZ(i);
    } else {
      color[o] = r;
      color[o + 1] = g;
      color[o + 2] = b;
    }
  }
  source.dispose();
  return { piece: { position, normal, color }, bucket };
}

function addMeshToBuckets(
  buckets: Buckets,
  mesh: Mesh,
  matrix: Matrix4,
  bucketOverride?: BucketName,
  tint?: [number, number, number],
): void {
  const result = pieceFromMesh(mesh, matrix, bucketOverride, tint);
  if (result) buckets[result.bucket].push(result.piece);
}

function hasPbrTexture(material: Material): boolean {
  const std = material as MeshStandardMaterial;
  return Boolean(std.map || std.normalMap || std.roughnessMap);
}

function cloneTexturedMesh(
  mesh: Mesh,
  matrix: Matrix4,
  options: { castShadow?: boolean; receiveShadow?: boolean; doubleSide?: boolean } = {},
): Mesh {
  const geo = mesh.geometry.clone();
  geo.applyMatrix4(matrix);
  const srcMat = Array.isArray(mesh.material) ? mesh.material[0]! : mesh.material;
  const mat = srcMat.clone() as MeshStandardMaterial;
  if (mat.map) {
    mat.map.colorSpace = SRGBColorSpace;
    mat.map.anisotropy = 4;
    mat.map.needsUpdate = true;
  }
  if (mat.normalMap) mat.normalMap.anisotropy = 4;
  if (mat.roughnessMap) mat.roughnessMap.anisotropy = 4;
  if (typeof mat.envMapIntensity === 'number') {
    mat.envMapIntensity = Math.max(mat.envMapIntensity, 0.92);
  }
  mat.dithering = true;
  if (options.doubleSide) mat.side = DoubleSide;
  const cloned = new Mesh(geo, mat);
  cloned.name = mesh.name || 'SM_TexturedPart';
  cloned.castShadow = options.castShadow ?? false;
  cloned.receiveShadow = options.receiveShadow ?? true;
  cloned.frustumCulled = true;
  return cloned;
}

/**
 * 按材质合并带真实贴图（map/normalMap/roughnessMap）的克隆网格。
 * 外部补丁最初逐节点保留贴图（Poppy/Buggy 178/214 个部件中几十个带磨损贴图），
 * 会把 DC 从 ~50 拉到 132–244，超出 120 红线；这里按材质名分组后用 BufferGeometryUtils
 * 合并成每材质 1 个 Mesh（保留 UV 与贴图），既保留烤漆磨损细节又压回预算。
 */
function mergeTexturedMeshes(
  meshes: Mesh[],
  options: { castShadow?: boolean; receiveShadow?: boolean } = {},
): Mesh[] {
  if (meshes.length === 0) return [];
  const groups = new Map<string, Mesh[]>();
  for (const mesh of meshes) {
    const material = mesh.material as MeshStandardMaterial;
    const key = `${material.name || 'M_Tex'}::${material.map?.uuid ?? ''}::${material.normalMap?.uuid ?? ''}::${material.roughnessMap?.uuid ?? ''}`;
    const list = groups.get(key);
    if (list) list.push(mesh);
    else groups.set(key, [mesh]);
  }
  const output: Mesh[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      const single = group[0]!;
      single.castShadow = options.castShadow ?? single.castShadow;
      single.receiveShadow = options.receiveShadow ?? single.receiveShadow;
      output.push(single);
      continue;
    }
    const geometries: BufferGeometry[] = [];
    for (const mesh of group) {
      const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
      geometry.morphAttributes = {};
      geometry.clearGroups();
      geometries.push(geometry);
    }
    // 只保留所有部件共有的属性（position/normal/uv/color），避免 mergeGeometries 因属性不一致失败。
    const candidateAttributes = ['position', 'normal', 'uv', 'color'];
    const common = candidateAttributes.filter((name) =>
      geometries.every((geometry) => Boolean(geometry.getAttribute(name))),
    );
    for (const geometry of geometries) {
      for (const name of Object.keys(geometry.attributes)) {
        if (!common.includes(name)) geometry.deleteAttribute(name);
      }
    }
    const mergedGeometry = common.includes('position') ? mergeGeometries(geometries, false) : null;
    const first = group[0]!;
    const material = first.material as MeshStandardMaterial;
    if (!mergedGeometry) {
      for (const geometry of geometries) geometry.dispose();
      for (const mesh of group) output.push(mesh);
      continue;
    }
    for (const mesh of group) {
      mesh.geometry.dispose();
      if (mesh !== first) (mesh.material as MeshStandardMaterial).dispose();
    }
    for (const geometry of geometries) {
      if (geometry !== mergedGeometry) geometry.dispose();
    }
    const merged = new Mesh(mergedGeometry, material);
    merged.name = `${material.name || 'M_Tex'}_Merged`;
    merged.castShadow = options.castShadow ?? first.castShadow;
    merged.receiveShadow = options.receiveShadow ?? first.receiveShadow;
    merged.frustumCulled = true;
    output.push(merged);
  }
  return output;
}

function addSubtreeToBuckets(
  root: Object3D,
  anchorMatrix: Matrix4 | null,
  buckets: Buckets,
  filter?: (mesh: Mesh) => boolean,
  tint?: [number, number, number],
  texturedOut?: Mesh[],
  texturedOptions?: { castShadow?: boolean; receiveShadow?: boolean; doubleSide?: boolean },
): void {
  root.updateMatrixWorld(true);
  root.traverse((object) => {
    const mesh = object as Mesh;
    if (mesh.isMesh !== true) return;
    if (filter && !filter(mesh)) return;
    const matrix = anchorMatrix
      ? anchorMatrix.clone().multiply(mesh.matrixWorld)
      : mesh.matrixWorld.clone();
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (texturedOut && mat && hasPbrTexture(mat)) {
      texturedOut.push(cloneTexturedMesh(mesh, matrix, texturedOptions));
      return;
    }
    addMeshToBuckets(buckets, mesh, matrix, undefined, tint);
  });
}

function mergePieces(pieces: Piece[]): BufferGeometry | null {
  if (pieces.length === 0) return null;
  let vertexCount = 0;
  for (const piece of pieces) vertexCount += piece.position.length / 3;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 3);
  let offset = 0;
  for (const piece of pieces) {
    positions.set(piece.position, offset);
    normals.set(piece.normal, offset);
    colors.set(piece.color, offset);
    offset += piece.position.length;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(normals, 3));
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function pointToSegmentDistance(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lengthSq = dx * dx + dz * dz;
  if (lengthSq <= 1e-8) return Math.hypot(px - ax, pz - az);
  let t = ((px - ax) * dx + (pz - az) * dz) / lengthSq;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

function createProceduralWoodTexture(): DataTexture {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const v = y / size;
      // 柔和木纹纤维 + 细微年轮扰动 + 轻微旧化暗纹
      const grain =
        Math.sin((v * 26 + Math.sin(u * 6.283 * 2 + v * 5) * 0.75) * 3.14159) * 0.5 + 0.5;
      const fine =
        Math.sin((v * 92 + u * 11) * 3.14159) * 0.5 + 0.5;
      const plankSeam = (y % 64 < 2 || y % 64 > 62) ? 0.62 : 1.0;
      const wear = 0.86 + 0.14 * Math.sin(u * 18.8 + v * 9.4);
      const shade = (0.76 + grain * 0.18 + fine * 0.06) * plankSeam * wear;
      const idx = (y * size + x) * 4;
      data[idx] = Math.min(255, Math.round(168 * shade));
      data[idx + 1] = Math.min(255, Math.round(124 * shade));
      data[idx + 2] = Math.min(255, Math.round(82 * shade));
      data[idx + 3] = 255;
    }
  }
  const tex = new DataTexture(data, size, size, RGBAFormat);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createProceduralWornMetalTexture(): DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const streak = Math.sin(x * 0.35 + Math.sin(y * 0.9) * 1.4) * 0.5 + 0.5;
      const speck = Math.sin(x * 1.7 + y * 2.3) * Math.cos(x * 0.8 - y * 1.5);
      const val = Math.max(0.32, Math.min(0.85, 0.48 + streak * 0.22 + speck * 0.12));
      const c = Math.round(val * 255);
      const idx = (y * size + x) * 4;
      data[idx] = c;
      data[idx + 1] = c;
      data[idx + 2] = c;
      data[idx + 3] = 255;
    }
  }
  const tex = new DataTexture(data, size, size, RGBAFormat);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

export class BlenderIslandScene extends Group {
  readonly anchors: BlenderIslandAnchors;
  readonly sunLight: DirectionalLight;
  readonly hemiLight: HemisphereLight;
  readonly water: StylizedWater;
  readonly grass: GrassField | null;
  readonly fallbackSky: SkyDome | null;

  private readonly anchorsUrl: string;
  private loadedFlag = false;
  private bucketMaterials: Record<BucketName, Material> | null = null;
  private terrainMesh: Mesh | null = null;
  private terrainMaterial: MeshStandardMaterial | null = null;
  private terrainTextures: Texture[] = [];
  private shoreTexture: Texture | null = null;
  private grassClumps: GrassField | null = null;
  private grassBlade: GrassField | null = null;
  private grassSlope: GrassField | null = null;
  private fallbackSkyMesh: SkyDome | null = null;
  private fallbackEnvironment: SkyEnvironment | null = null;
  private fallbackSkyTexture: Texture | null = null;
  private shoreMap: {
    data: Float32Array;
    width: number;
    height: number;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    minY: number;
    maxY: number;
  } | null = null;
  private pathSegments: Array<{ ax: number; az: number; bx: number; bz: number; half: number }> = [];
  private exclusionCircles: Array<{ x: number; z: number; radius: number }> = [];
  private colliderData: { vertices: Float32Array; indices: Uint32Array } | null = null;
  private terrainBody: RAPIER.RigidBody | null = null;
  private physicsWorld: PhysicsWorld | null = null;
  private readonly scratchMatrix = new Matrix4();

  constructor(anchorsUrl = 'assets/island_anchors.json') {
    super();
    this.name = 'BlenderIsland';
    this.anchorsUrl = anchorsUrl;
    this.anchors = {} as BlenderIslandAnchors;
    // 先占位，load() 完成前不读取；App 在 await load 后才使用。
    this.sunLight = new DirectionalLight(0xffebd0, 3.0);
    this.hemiLight = new HemisphereLight(0xbbe0ff, 0x7c8e63, 0.12);
    this.water = new StylizedWater({
      width: 4600,
      depth: 4600,
      shallowColor: 0x4cd6cb,
      midColor: 0x1680c8,
      deepColor: 0x0f4c7a,
      horizonColor: 0xd8ecff,
      sunColor: 0xfff0d2,
      sunDirection: [SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z],
      maxDepthM: 16,
      shoreWidthM: 6.2,
    });
    this.water.name = 'SM_Water_Surface';
    this.grass = null;
    this.fallbackSky = null;
  }

  // ---------------------------------------------------------------- 加载
  async load(onProgress?: (progress: number) => void): Promise<void> {
    if (this.loadedFlag) return;
    onProgress?.(0.02);
    const anchorsResponse = await fetch(this.anchorsUrl);
    if (!anchorsResponse.ok) {
      throw new Error(`BlenderIslandScene: anchors ${this.anchorsUrl} HTTP ${anchorsResponse.status}`);
    }
    const anchorsRaw = (await anchorsResponse.json()) as BlenderIslandAnchors;
    Object.assign(this.anchors, anchorsRaw);
    onProgress?.(0.08);

    this.buildFilterData();
    await this.decodeShoreMap();
    onProgress?.(0.16);

    const loader = new GLTFLoader();
    const names = [
      'coastal_island',
      'SM_Viaduct',
      'SM_SteamTrain',
      'SM_Lighthouse',
      'SM_Cottage',
      'SM_CoasterTrack',
      'SM_TrafficLight',
      'SM_StreetCrossing',
      'SM_CollectibleApple',
      'SM_CoastalTree',
      'SM_GrassClump',
      'SK_Poppy',
      'SK_GoldenPuppy',
      'SM_Buggy',
      'SM_FpvMounts',
    ] as const;
    const results = await Promise.all(
      names.map(async (name) => {
        const gltf = await loader.loadAsync(`${MODEL_BASE}${name}.glb`);
        return [name, gltf] as const;
      }),
    );
    onProgress?.(0.72);
    const gltfs = Object.fromEntries(results) as unknown as GltfSet;
    const textureLoader = new TextureLoader();
    const terrainTextures = this.anchors.terrain_textures ?? {};
    const [
      albedo,
      normal,
      roughness,
      shoreTexture,
      cliffRockTex,
      cliffRockNormal,
      viaductStoneAlbedo,
      viaductStoneNormal,
      viaductStoneRough,
    ] = await Promise.all([
      textureLoader.loadAsync(
        terrainTextures.albedo ? `assets/${terrainTextures.albedo.replace(/^assets\//, '')}` : `${TEXTURE_BASE}terrain_baked_albedo.jpg`,
      ),
      textureLoader.loadAsync(
        terrainTextures.normal ? `assets/${terrainTextures.normal.replace(/^assets\//, '')}` : `${TEXTURE_BASE}terrain_baked_normal.jpg`,
      ),
      textureLoader.loadAsync(
        terrainTextures.roughness ? `assets/${terrainTextures.roughness.replace(/^assets\//, '')}` : `${TEXTURE_BASE}terrain_baked_rough.jpg`,
      ),
      textureLoader.loadAsync(this.anchors.shore_height?.url ?? `${TEXTURE_BASE}shore_height.png`),
      textureLoader.loadAsync(`${TEXTURE_BASE}cliff_rock_albedo.jpg`).catch(() => null),
      textureLoader.loadAsync(`${TEXTURE_BASE}cliff_rock_normal.jpg`).catch(() => null),
      textureLoader.loadAsync(`${TEXTURE_BASE}viaduct_stone_albedo.jpg`).catch(() => null),
      textureLoader.loadAsync(`${TEXTURE_BASE}viaduct_stone_normal.jpg`).catch(() => null),
      textureLoader.loadAsync(`${TEXTURE_BASE}viaduct_stone_rough.jpg`).catch(() => null),
    ]);
    albedo.flipY = false;
    albedo.colorSpace = SRGBColorSpace;
    albedo.wrapS = ClampToEdgeWrapping;
    albedo.wrapT = ClampToEdgeWrapping;
    albedo.anisotropy = 4;
    normal.flipY = false;
    normal.wrapS = ClampToEdgeWrapping;
    normal.wrapT = ClampToEdgeWrapping;
    normal.anisotropy = 4;
    roughness.flipY = false;
    roughness.wrapS = ClampToEdgeWrapping;
    roughness.wrapT = ClampToEdgeWrapping;
    roughness.anisotropy = 4;
    const extraTex: Texture[] = [];
    for (const [tex, isSrgb] of [
      [cliffRockTex, true],
      [cliffRockNormal, false],
      [viaductStoneAlbedo, true],
      [viaductStoneNormal, false],
      [viaductStoneRough, false],
    ] as const) {
      if (tex) {
        if (isSrgb) tex.colorSpace = SRGBColorSpace;
        tex.wrapS = RepeatWrapping;
        tex.wrapT = RepeatWrapping;
        tex.anisotropy = 4;
        extraTex.push(tex);
      }
    }
    this.terrainTextures = [albedo, normal, roughness, ...extraTex];
    shoreTexture.wrapS = ClampToEdgeWrapping;
    shoreTexture.wrapT = ClampToEdgeWrapping;
    shoreTexture.minFilter = LinearFilter;
    shoreTexture.magFilter = LinearFilter;
    this.shoreTexture = shoreTexture;
    onProgress?.(0.82);

    this.createBucketMaterials();
    this.buildTerrain(gltfs.coastal_island, albedo, normal, roughness, cliffRockTex);
    this.buildWater(shoreTexture);
    this.buildStaticWorld(gltfs, {
      albedo: viaductStoneAlbedo,
      normal: viaductStoneNormal,
      rough: viaductStoneRough,
    });
    this.buildCoastalRocks(cliffRockTex, cliffRockNormal);
    this.buildTrees(gltfs.SM_CoastalTree);
    this.buildGrass(gltfs.SM_GrassClump);
    this.buildHeroes(gltfs);
    this.buildFpvMounts(gltfs.SM_FpvMounts);
    this.buildLights();
    this.addAnchorObjects();
    onProgress?.(1);
    this.loadedFlag = true;
  }

  private buildFilterData(): void {
    const addPolyline = (points: Array<[number, number, number]> | undefined, half: number): void => {
      if (!points || points.length < 2) return;
      for (let i = 0; i < points.length - 1; i += 1) {
        const a = points[i]!;
        const b = points[i + 1]!;
        this.pathSegments.push({ ax: a[0], az: a[2], bx: b[0], bz: b[2], half });
      }
    };
    addPolyline(this.anchors.path_points, 2.0);
    addPolyline(this.anchors.path_branch_points, 1.7);
    addPolyline(this.anchors.slide_path_points, 1.5);
    addPolyline(this.anchors.coaster_curve_points, 2.1);
    const exclusions: Array<{ x: number; z: number; radius: number }> = [];
    if (this.anchors.cottage_pos) {
      exclusions.push({ x: this.anchors.cottage_pos[0], z: this.anchors.cottage_pos[2], radius: 7.4 });
    }
    if (this.anchors.traffic_crossing) {
      exclusions.push({ x: this.anchors.traffic_crossing[0], z: this.anchors.traffic_crossing[2], radius: 5.0 });
    }
    if (this.anchors.lighthouse_pos) {
      exclusions.push({ x: this.anchors.lighthouse_pos[0], z: this.anchors.lighthouse_pos[2], radius: 5.0 });
    }
    if (this.anchors.buggy_park) {
      exclusions.push({ x: this.anchors.buggy_park[0], z: this.anchors.buggy_park[2], radius: 2.0 });
    }
    this.exclusionCircles = exclusions;
  }

  private async decodeShoreMap(): Promise<void> {
    if (typeof document === 'undefined' || typeof Image === 'undefined') return;
    try {
      const url = this.anchors.shore_height?.url ?? `${TEXTURE_BASE}shore_height.png`;
      const image = new Image();
      image.decoding = 'async';
      image.src = url;
      await image.decode();
      const width = this.anchors.shore_height?.width ?? image.naturalWidth ?? 512;
      const height = this.anchors.shore_height?.height ?? image.naturalHeight ?? 512;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return;
      context.drawImage(image, 0, 0, width, height);
      const pixels = context.getImageData(0, 0, width, height).data;
      const data = new Float32Array(width * height);
      for (let i = 0; i < width * height; i += 1) data[i] = pixels[i * 4] ?? 0;
      const bounds = this.anchors.shore_bounds;
      const shore = this.anchors.shore_height;
      this.shoreMap = {
        data,
        width,
        height,
        minX: shore?.minX ?? bounds.minX,
        maxX: shore?.maxX ?? bounds.maxX,
        minZ: shore?.minZ ?? bounds.minZ,
        maxZ: shore?.maxZ ?? bounds.maxZ,
        minY: shore?.minY ?? bounds.minY,
        maxY: shore?.maxY ?? bounds.maxY,
      };
    } catch (error) {
      console.warn('[island] shore_height decode fallback', error);
    }
  }

  /** 地表高度（由 shore_height.png 解码；row0=minZ、col0=minX，y=-6+v/255*32）。 */
  heightAt(x: number, z: number): number {
    const map = this.shoreMap;
    if (!map) return 0;
    const fx = Math.min(1, Math.max(0, (x - map.minX) / Math.max(1e-5, map.maxX - map.minX))) * (map.width - 1);
    const fz = Math.min(1, Math.max(0, (z - map.minZ) / Math.max(1e-5, map.maxZ - map.minZ))) * (map.height - 1);
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const x1 = Math.min(map.width - 1, x0 + 1);
    const z1 = Math.min(map.height - 1, z0 + 1);
    const tx = fx - x0;
    const tz = fz - z0;
    const at = (cx: number, cz: number): number => map.data[cz * map.width + cx] ?? 0;
    const v0 = at(x0, z0) * (1 - tx) + at(x1, z0) * tx;
    const v1 = at(x0, z1) * (1 - tx) + at(x1, z1) * tx;
    const value = v0 * (1 - tz) + v1 * tz;
    return map.minY + (value / 255) * (map.maxY - map.minY);
  }

  /** 草簇可生长过滤：不进水/沙滩低处、不进土路/分支/滑草道/过山车环线/建筑与街道。 */
  isGrassAllowed(x: number, z: number): boolean {
    if (this.heightAt(x, z) < 0.75) return false;
    for (const circle of this.exclusionCircles) {
      const dx = x - circle.x;
      const dz = z - circle.z;
      if (dx * dx + dz * dz < circle.radius * circle.radius) return false;
    }
    for (const segment of this.pathSegments) {
      if (
        pointToSegmentDistance(x, z, segment.ax, segment.az, segment.bx, segment.bz) <
        segment.half
      ) {
        return false;
      }
    }
    return true;
  }

  // ---------------------------------------------------------------- 材质与桶
  private createBucketMaterials(): void {
    if (this.bucketMaterials) return;
    this.bucketMaterials = {
      matte: new MeshStandardMaterial({
        name: 'M_Runtime_Matte',
        vertexColors: true,
        roughness: 0.78,
        metalness: 0.04,
        envMapIntensity: 0.95,
        side: DoubleSide,
        dithering: true,
      }),
      metal: new MeshStandardMaterial({
        name: 'M_Runtime_Metal',
        vertexColors: true,
        roughness: 0.32,
        metalness: 0.86,
        envMapIntensity: 1.15,
        dithering: true,
      }),
      gloss: new MeshStandardMaterial({
        name: 'M_Runtime_Gloss',
        vertexColors: true,
        roughness: 0.2,
        metalness: 0.22,
        envMapIntensity: 1.0,
        dithering: true,
      }),
      emissive: new MeshBasicMaterial({
        name: 'M_Runtime_Emissive',
        vertexColors: true,
        toneMapped: false,
        fog: false,
      }),
    };
  }

  private bucketsToGroup(
    name: string,
    buckets: Buckets,
    options: { castShadow: boolean; receiveShadow: boolean },
  ): Group {
    if (!this.bucketMaterials) this.createBucketMaterials();
    const group = new Group();
    group.name = name;
    for (const bucket of BUCKET_NAMES) {
      const geometry = mergePieces(buckets[bucket]);
      if (!geometry) continue;
      const mesh = new Mesh(geometry, this.bucketMaterials![bucket]);
      mesh.name = `${name}_${bucket}`;
      mesh.castShadow = options.castShadow && bucket !== 'emissive';
      mesh.receiveShadow = options.receiveShadow;
      mesh.frustumCulled = true;
      group.add(mesh);
    }
    return group;
  }

  // ---------------------------------------------------------------- 地形/水/草
  private buildTerrain(
    gltf: GLTF,
    albedo: Texture,
    normal: Texture,
    roughness: Texture,
    cliffRockTex: Texture | null = null,
  ): void {
    gltf.scene.updateMatrixWorld(true);
    let terrainMesh: Mesh | null = null;
    let colliderMesh: Mesh | null = null;
    gltf.scene.traverse((object) => {
      const mesh = object as Mesh;
      if (mesh.isMesh !== true) return;
      let node: Object3D | null = mesh;
      while (node) {
        if (node.name === 'SM_Island_Coastal' && !terrainMesh) terrainMesh = mesh;
        if (node.name === 'COL_Terrain' && !colliderMesh) colliderMesh = mesh;
        node = node.parent;
      }
    });
    if (!terrainMesh) {
      gltf.scene.traverse((object) => {
        const mesh = object as Mesh;
        if (mesh.isMesh && mesh.name.startsWith('SM_Island_Coastal')) terrainMesh = mesh;
      });
    }
    if (terrainMesh) {
      const mesh = terrainMesh as Mesh;
      mesh.removeFromParent();
      mesh.position.set(0, 0, 0);
      mesh.rotation.set(0, 0, 0);
      mesh.scale.set(1, 1, 1);
      mesh.updateMatrix();
      const material = new MeshStandardMaterial({
        name: 'M_Terrain_Baked',
        map: albedo,
        normalMap: normal,
        roughnessMap: roughness,
        roughness: 0.92,
        metalness: 0.0,
        envMapIntensity: 0.85,
        dithering: true,
      });
      material.normalScale.set(1.45, 1.45);
      // P0：取消整岛偏绿染色，还原真实土路、沙滩与岩石本色
      material.color.setRGB(1.0, 1.0, 1.0);
      if (cliffRockTex) {
        material.onBeforeCompile = (shader) => {
          shader.uniforms.uCliffRockMap = { value: cliffRockTex };
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>\nvarying vec3 vWorldPosCliff;\nvarying vec3 vWorldNormCliff;`)
            .replace(
              '#include <worldpos_vertex>',
              `#include <worldpos_vertex>
               vWorldPosCliff = (modelMatrix * vec4(transformed, 1.0)).xyz;
               vWorldNormCliff = normalize(mat3(modelMatrix) * objectNormal);`,
            );
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>\nuniform sampler2D uCliffRockMap;\nvarying vec3 vWorldPosCliff;\nvarying vec3 vWorldNormCliff;`)
            .replace(
              '#include <map_fragment>',
              `#include <map_fragment>
               vec3 blendW = pow(abs(vWorldNormCliff), vec3(4.0));
               blendW /= max(blendW.x + blendW.y + blendW.z, 0.0001);
               vec3 triRock = texture2D(uCliffRockMap, vWorldPosCliff.zy * 0.14).rgb * blendW.x
                            + texture2D(uCliffRockMap, vWorldPosCliff.xz * 0.14).rgb * blendW.y
                            + texture2D(uCliffRockMap, vWorldPosCliff.xy * 0.14).rgb * blendW.z;
               float cliffMask = smoothstep(0.90, 0.62, vWorldNormCliff.y) * smoothstep(-0.5, 1.2, vWorldPosCliff.y);
               diffuseColor.rgb = mix(diffuseColor.rgb, triRock * vec3(1.18, 1.15, 1.10) + vec3(0.04, 0.05, 0.06), cliffMask * 0.88);`,
            );
        };
      }
      mesh.material = material;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      mesh.name = 'SM_Island_Coastal';
      this.terrainMesh = mesh;
      this.terrainMaterial = material;
      this.add(mesh);
    } else {
      console.warn('[island] SM_Island_Coastal mesh missing in coastal_island.glb');
    }

    if (colliderMesh) {
      const mesh = colliderMesh as Mesh;
      mesh.updateWorldMatrix(true, false);
      const geometry = mesh.geometry;
      const position = geometry.getAttribute('position');
      const index = geometry.getIndex();
      if (position) {
        const matrix = mesh.matrixWorld;
        const vertices = new Float32Array(position.count * 3);
        const v = new Vector3();
        for (let i = 0; i < position.count; i += 1) {
          v.fromBufferAttribute(position, i).applyMatrix4(matrix);
          vertices[i * 3] = v.x;
          vertices[i * 3 + 1] = v.y;
          vertices[i * 3 + 2] = v.z;
        }
        const indices = index
          ? new Uint32Array(index.count)
          : new Uint32Array(position.count);
        if (index) {
          for (let i = 0; i < index.count; i += 1) indices[i] = index.getX(i);
        } else {
          for (let i = 0; i < position.count; i += 1) indices[i] = i;
        }
        this.colliderData = { vertices, indices };
      }
    } else {
      console.warn('[island] COL_Terrain mesh missing in coastal_island.glb');
    }
  }

  private buildWater(shoreTexture: Texture): void {
    this.water.position.set(0, 0, 0);
    this.water.setShoreHeightMap(shoreTexture, this.anchors.shore_bounds, {
      waterLevel: 0,
      row0MinZ: true,
    });
    this.water.setResolution(1280, 720);
    this.water.setCameraClip(0.1, 2600);
    this.add(this.water);
  }

  private buildTrees(gltf: GLTF): void {
    gltf.scene.updateMatrixWorld(true);
    const materials = new Map<string, { geometry: BufferGeometry; material: Material }>();
    gltf.scene.traverse((object) => {
      const mesh = object as Mesh;
      if (mesh.isMesh !== true) return;
      const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      if (!material) return;
      const key = /Leaf|Cluster|leaf/i.test(material.name ?? '')
        ? 'leaf'
        : /Bark/i.test(material.name ?? '')
          ? 'bark'
          : 'other';
      if (materials.has(key)) return;
      const geometry = mesh.geometry.clone();
      geometry.applyMatrix4(mesh.matrixWorld);
      const clonedMaterial = material.clone();
      if (key === 'leaf') {
        const leafStd = clonedMaterial as MeshStandardMaterial;
        leafStd.side = DoubleSide;
        leafStd.alphaTest = 0.38;
        leafStd.transparent = false;
        leafStd.depthWrite = true;
        leafStd.roughness = 0.78;
        leafStd.envMapIntensity = 1.15;
        leafStd.emissive = new Color(0x284d1e);
        leafStd.emissiveIntensity = 0.16;
        if (leafStd.map) {
          const map = leafStd.map as Texture;
          map.colorSpace = SRGBColorSpace;
          map.needsUpdate = true;
        }
        leafStd.onBeforeCompile = (shader) => {
          shader.uniforms.uLeafSunDir = { value: SUN_DIRECTION };
          shader.uniforms.uLeafSssColor = { value: new Color(0xc8df56) };
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>\nvarying vec3 vLeafWorldPos;`)
            .replace(
              '#include <worldpos_vertex>',
              `#include <worldpos_vertex>
               vLeafWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;`,
            );
          shader.fragmentShader = shader.fragmentShader
            .replace(
              '#include <common>',
              `#include <common>\nuniform vec3 uLeafSunDir;\nuniform vec3 uLeafSssColor;\nvarying vec3 vLeafWorldPos;`,
            )
            .replace(
              '#include <dithering_fragment>',
              `vec3 lViewDir = normalize(cameraPosition - vLeafWorldPos);
               float lBack = pow(max(dot(-lViewDir, normalize(uLeafSunDir)), 0.0), 2.5);
               float lWrap = clamp(dot(normal, normalize(uLeafSunDir)) * 0.5 + 0.5, 0.0, 1.0);
               gl_FragColor.rgb += uLeafSssColor * (lBack * 0.34 + lWrap * 0.09);
               #include <dithering_fragment>`,
            );
        };
      }
      materials.set(key, { geometry, material: clonedMaterial });
    });
    // 锚点树中只保留开屏可见且不遮挡石桥/灯塔视线走廊的：右侧坡地 6 棵 + 远景灯塔侧 2 棵；
    // 再按 anchors 的地表高度在左侧草坡/中景补 4 棵同款 Blender 树，形成概念图的坡地林带。
    // 本地预算适配：升级补丁的 28 棵树使 Tris 达 284k–290k（超 250k 红线），
    // 这里精选 10 个避开开屏视线走廊的锚点（右侧坡地/灯塔岬 9 + 左侧坡缘 1）+ 4 棵左侧/中景补树 = 14 棵，
    // 保留升级后的茂密林带观感，同时把整景 Tris 压回 250k 内。
    const anchorSelection = [11, 12, 13, 14, 15, 16, 17, 19]
      .map((index) => this.anchors.tree_scatter_points[index])
      .filter((point): point is BlenderIslandAnchors['tree_scatter_points'][number] => Boolean(point));
    const curated: BlenderIslandAnchors['tree_scatter_points'] = [];
    const curatedPositions: Array<[number, number, number]> = [
      [-47, 4, 1.08],
      [-42, 0.5, 1.02],
      [-43, 8, 0.98],
      [3, 4.5, 1.05],
    ];
    for (const [cx, cz, cs] of curatedPositions) {
      const cy = this.heightAt(cx, cz);
      if (cy > 1.2) {
        curated.push({ position: [cx, cy, cz], scale: cs, yaw: (cx * 0.31 + cz * 0.17) % Math.PI });
      }
    }
    const selected = [...anchorSelection, ...curated].slice(0, MAX_TREES);
    void MAX_TREES;
    const matrix = new Matrix4();
    const position = new Vector3();
    const quaternion = new Quaternion();
    const scale = new Vector3();
    for (const [key, entry] of materials) {
      if (key === 'other') continue;
      const instanced = new InstancedMesh(entry.geometry, entry.material, selected.length);
      instanced.name = key === 'leaf' ? 'SM_CoastalTrees_Leaves' : 'SM_CoastalTrees_Bark';
      instanced.castShadow = false;
      instanced.receiveShadow = true;
      instanced.frustumCulled = false;
      selected.forEach((tree, index) => {
        const [x, y, z] = tree.position;
        position.set(x, y + 0.01, z);
        quaternion.setFromAxisAngle(new Vector3(0, 1, 0), tree.yaw ?? 0);
        const s = tree.scale ?? 1;
        scale.set(s, s, s);
        matrix.compose(position, quaternion, scale);
        instanced.setMatrixAt(index, matrix);
      });
      instanced.instanceMatrix.needsUpdate = true;
      instanced.computeBoundingSphere();
      this.add(instanced);
    }
  }

  private buildGrass(gltf: GLTF): void {
    gltf.scene.updateMatrixWorld(true);
    const pieces: Piece[] = [];
    gltf.scene.traverse((object) => {
      const mesh = object as Mesh;
      if (mesh.isMesh !== true) return;
      const result = pieceFromMesh(mesh, mesh.matrixWorld.clone(), 'matte');
      if (result) pieces.push(result.piece);
    });
    const clumpGeometry = mergePieces(pieces);
    if (clumpGeometry) {
      const clumps = new GrassField({
        clumpGeometry,
        clumpMaxHeightM: 0.85,
        maxInstances: GRASS_CLUMP_MAX,
        densityScale: 0.7,
        areaMinX: -56,
        areaMaxX: -22,
        areaMinZ: 14,
        areaMaxZ: 40,
        randomSeed: 20261225,
        heightAt: (x, z) => this.heightAt(x, z),
        isAllowed: (x, z) => this.isGrassAllowed(x, z),
        sunDirection: [SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z],
        sunColor: 0xfff2d6,
        sunIntensity: 1.05,
        skyColor: 0xc2e4ff,
        groundColor: 0x527d46,
        windStrength: 0.18,
        windSpeed: 1.5,
      });
      clumps.name = 'SM_GrassClumps';
      clumps.position.set(0, 0.008, 0);
      this.grassClumps = clumps;
      this.add(clumps);
    }
    const blades = new GrassField({
      maxInstances: GRASS_BLADE_MAX,
      densityScale: 0.85,
      areaMinX: -56,
      areaMaxX: -20,
      areaMinZ: 10,
      areaMaxZ: 44,
      randomSeed: 20261224,
      bladeStyle: 'curvedTuft',
      bladeWidth: 0.088,
      bladeHeight: 0.30,
      windStrength: 0.10,
      windSpeed: 1.55,
      baseColor: 0x4d7430,
      tipColor: 0x9ab84c,
      sunDirection: [SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z],
      sunColor: 0xffebd0,
      heightAt: (x, z) => this.heightAt(x, z),
      isAllowed: (x, z) => this.isGrassAllowed(x, z),
    });
    blades.name = 'SM_GrassField';
    blades.position.set(0, 0.004, 0);
    this.grassBlade = blades;
    this.add(blades);
    // 滑草山坡草甸：覆盖滑道走廊（x -78..-32, z -25..15），
    // 抬头即见起伏草坡与车把前景，不让 FPV 画面只剩一张平面绿贴图。
    const slope = new GrassField({
      maxInstances: 1450,
      densityScale: 0.85,
      areaMinX: -78,
      areaMaxX: -40,
      areaMinZ: -24,
      areaMaxZ: 12,
      randomSeed: 20261226,
      bladeStyle: 'curvedTuft',
      bladeWidth: 0.092,
      bladeHeight: 0.28,
      windStrength: 0.11,
      windSpeed: 1.5,
      baseColor: 0x4d7430,
      tipColor: 0x9ab84c,
      sunDirection: [SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z],
      sunColor: 0xffebd0,
      heightAt: (x, z) => this.heightAt(x, z),
      isAllowed: (x, z) => this.isGrassAllowed(x, z),
      // 滑草起点位于滑道走廊边缘；关闭椭圆衰减，避免 FPV 近景草坡被过滤成光面。
      organicEdge: false,
    });
    slope.name = 'SM_GrassSlope';
    slope.position.set(0, 0.004, 0);
    this.grassSlope = slope;
    this.add(slope);
  }

  // ---------------------------------------------------------------- 静态世界 / 地标
  private buildStaticWorld(
    gltfs: GltfSet,
    viaductStone?: { albedo: Texture | null; normal: Texture | null; rough: Texture | null },
  ): void {
    const staticBuckets = emptyBuckets();
    const staticTextured: Mesh[] = [];
    const identity = new Matrix4();
    // P1 精修：将 2K 石砖 Albedo/Normal/Roughness 注入石桥石材材质，自动走合并贴图桶（仅 +1 DC）
    if (viaductStone && (viaductStone.albedo || viaductStone.normal || viaductStone.rough)) {
      gltfs.SM_Viaduct.scene.traverse((obj) => {
        const mesh = obj as Mesh;
        if (mesh.isMesh !== true) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (!m || !/M_Stone/i.test(m.name ?? '')) continue;
          const std = m as MeshStandardMaterial;
          if (viaductStone.albedo) {
            std.map = viaductStone.albedo;
            std.color.setHex(0xede6d8);
          }
          if (viaductStone.normal) {
            std.normalMap = viaductStone.normal;
            std.normalScale.set(1.35, 1.35);
          }
          if (viaductStone.rough) {
            std.roughnessMap = viaductStone.rough;
            std.roughness = 0.92;
          }
          std.needsUpdate = true;
        }
      });
    }
    // 石桥（保留真实砖石 PBR 贴图，同时开启双面兜底防止旧 GLB 拱圈反面穿帮）
    addSubtreeToBuckets(
      gltfs.SM_Viaduct.scene,
      yawMatrix(this.anchors.viaduct_pos, 0),
      staticBuckets,
      undefined,
      undefined,
      staticTextured,
      { castShadow: false, receiveShadow: true, doubleSide: true },
    );
    // 灯塔（保留真实 PBR 贴图）
    addSubtreeToBuckets(
      gltfs.SM_Lighthouse.scene,
      yawMatrix(this.anchors.lighthouse_pos, this.anchors.lighthouse_yaw),
      staticBuckets,
      undefined,
      undefined,
      staticTextured,
      { castShadow: false, receiveShadow: true },
    );
    // 短街口（自然嵌进土路；不出现十字直路）
    const tc = this.anchors.traffic_crossing;
    addSubtreeToBuckets(
      gltfs.SM_StreetCrossing.scene,
      yawMatrix([tc[0], tc[1] - 0.1, tc[2]], this.anchors.traffic_yaw),
      staticBuckets,
      undefined,
      [0.34, 0.35, 0.39],
    );
    // 苹果：只保留独立的 SM_Market_Apple（放在路边 apple 采集点，供扫描/集市胶囊识别），
    // 其余 apple 采集点用额外交互标记即可，避免多个 1k 苹果占用静态三角预算。
    // 过山车：9 段模块沿锚点闭环实例化（真实双轨+落地支架）
    const coaster = this.anchors.coaster_curve_points;
    let coasterTrackRoot: Object3D | null = null;
    gltfs.SM_CoasterTrack.scene.traverse((object) => {
      if (object.name === 'SM_CoasterTrack' && !object.parent?.name?.includes('SM_CoasterCar')) {
        coasterTrackRoot = object;
      }
    });
    const coasterSource = coasterTrackRoot ?? gltfs.SM_CoasterTrack.scene;
    for (let i = 0; i < coaster.length - 1; i += 1) {
      const p0 = coaster[i]!;
      const p1 = coaster[i + 1]!;
      const dx = p1[0] - p0[0];
      const dy = p1[1] - p0[1];
      const dz = p1[2] - p0[2];
      const length = Math.hypot(dx, dy, dz);
      if (length < 0.05) continue;
      const dir = new Vector3(dx, dy, dz).normalize();
      const quaternion = new Quaternion().setFromUnitVectors(new Vector3(1, 0, 0), dir);
      const scaleX = Math.min(1.15, Math.max(0.55, length / 10));
      const midY = (p0[1] + p1[1]) * 0.5;
      const anchorMatrix = new Matrix4().compose(
        new Vector3((p0[0] + p1[0]) * 0.5, midY, (p0[2] + p1[2]) * 0.5),
        quaternion,
        new Vector3(scaleX, 1, 1),
      );
      const moduleObject = coasterSource;
      const moduleMatrix = anchorMatrix.clone().multiply(identity);
      // 以模块子树为源：先烘模块局部几何，再乘锚点变换。
      const moduleBuckets = emptyBuckets();
      addSubtreeToBuckets(moduleObject, null, moduleBuckets, (mesh) => {
        let node: Object3D | null = mesh;
        while (node) {
          if (node.name === 'SM_CoasterCar') return false;
          node = node.parent;
        }
        return true;
      });
      for (const bucket of BUCKET_NAMES) {
        for (const piece of moduleBuckets[bucket]) {
          const geometry = mergePieces([piece]);
          if (!geometry) continue;
          geometry.applyMatrix4(moduleMatrix);
          const position = geometry.getAttribute('position');
          const normal = geometry.getAttribute('normal');
          const color = geometry.getAttribute('color');
          if (!position || !normal || !color) continue;
          const p = new Float32Array(position.count * 3);
          const n = new Float32Array(normal.count * 3);
          const c = new Float32Array(color.count * 3);
          for (let k = 0; k < position.count; k += 1) {
            p[k * 3] = position.getX(k);
            p[k * 3 + 1] = position.getY(k);
            p[k * 3 + 2] = position.getZ(k);
            n[k * 3] = normal.getX(k);
            n[k * 3 + 1] = normal.getY(k);
            n[k * 3 + 2] = normal.getZ(k);
            c[k * 3] = color.getX(k);
            c[k * 3 + 1] = color.getY(k);
            c[k * 3 + 2] = color.getZ(k);
          }
          staticBuckets[bucket].push({ position: p, normal: n, color: c });
          geometry.dispose();
        }
      }
    }
    const staticGroup = this.bucketsToGroup('SM_LandmarksStatic', staticBuckets, {
      castShadow: false,
      receiveShadow: true,
    });
    for (const texturedMesh of mergeTexturedMeshes(staticTextured, { castShadow: false, receiveShadow: true })) {
      staticGroup.add(texturedMesh);
    }
    this.add(staticGroup);

    // 小屋：单独成组（保留真实屋瓦/木墙 PBR 贴图）
    const cottageBuckets = emptyBuckets();
    const cottageTextured: Mesh[] = [];
    addSubtreeToBuckets(
      gltfs.SM_Cottage.scene,
      null,
      cottageBuckets,
      undefined,
      undefined,
      cottageTextured,
      { castShadow: true, receiveShadow: true },
    );
    const cottage = this.bucketsToGroup('SM_Cottage', cottageBuckets, {
      castShadow: true,
      receiveShadow: true,
    });
    for (const texturedMesh of mergeTexturedMeshes(cottageTextured, { castShadow: true, receiveShadow: true })) {
      cottage.add(texturedMesh);
    }
    cottage.position.set(
      this.anchors.cottage_pos[0],
      this.anchors.cottage_pos[1],
      this.anchors.cottage_pos[2],
    );
    cottage.rotation.y = this.anchors.cottage_yaw;
    this.add(cottage);

    // 蒸汽火车：可移动 root + Mount_Smoke 挂点
    const trainBuckets = emptyBuckets();
    addSubtreeToBuckets(gltfs.SM_SteamTrain.scene, null, trainBuckets);
    const train = this.bucketsToGroup('SM_SteamTrain', trainBuckets, {
      castShadow: false,
      receiveShadow: false,
    });
    train.position.set(8, 12.42, -42);
    const smokeMount = new Object3D();
    smokeMount.name = 'Mount_Smoke';
    smokeMount.position.set(5.35, 4.1, 0);
    train.add(smokeMount);
    this.add(train);

    // 过山车车厢：轮底重定位到本地 0、车头 +X → +Z（供 RailVehicle 驱动）
    this.buildCoasterCar(gltfs.SM_CoasterTrack);
    this.buildTrafficLight(gltfs.SM_TrafficLight);
    this.buildMarketApple(gltfs.SM_CollectibleApple);
  }

  private buildCoasterCar(gltf: GLTF): void {
    gltf.scene.updateMatrixWorld(true);
    let carRoot: Object3D | null = null;
    gltf.scene.traverse((object) => {
      if (object.name === 'SM_CoasterCar') carRoot = object;
    });
    if (!carRoot) return;
    const rootMatrix = (carRoot as Object3D).matrixWorld.clone();
    const inverseRoot = rootMatrix.clone().invert();
    // 先 y-3.25 把轮底降到 0，再绕 Y -90° 把车头 +X 转到 +Z。
    const pre = new Matrix4()
      .makeRotationY(-Math.PI / 2)
      .multiply(new Matrix4().makeTranslation(0, -3.25, 0));
    const buckets = emptyBuckets();
    const car = carRoot as Object3D;
    car.traverse((object) => {
      const mesh = object as Mesh;
      if (mesh.isMesh !== true) return;
      const local = inverseRoot.clone().multiply(mesh.matrixWorld);
      const matrix = pre.clone().multiply(local);
      addMeshToBuckets(buckets, mesh, matrix);
    });
    const group = this.bucketsToGroup('SM_CoasterCar', buckets, {
      castShadow: false,
      receiveShadow: true,
    });
    const station = this.anchors.coaster_station;
    group.position.set(station[0], station[1] + 3.2, station[2]);
    this.add(group);
  }

  private buildTrafficLight(gltf: GLTF): void {
    gltf.scene.updateMatrixWorld(true);
    const buckets = emptyBuckets();
    const sections: Array<'matte' | 'metal' | 'gloss' | 'emissive'> = ['matte'];
    const lampNodes: Array<{ name: string; geometry: BufferGeometry; color: number }> = [];
    let sampleBodyFound = false;
    gltf.scene.traverse((object) => {
      const mesh = object as Mesh;
      if (mesh.isMesh !== true) return;
      const node = mesh;
      let matchName = '';
      let cursor: Object3D | null = node;
      while (cursor) {
        if (cursor.name.includes('Lamp')) matchName = cursor.name;
        cursor = cursor.parent;
      }
      if (!sampleBodyFound && !matchName) sampleBodyFound = true;
      if (matchName) {
        const source = mesh.geometry.index
          ? mesh.geometry.toNonIndexed()
          : mesh.geometry.clone();
        source.applyMatrix4(mesh.matrixWorld);
        const color =
          matchName.includes('Red')
            ? 0xff4a3d
            : matchName.includes('Yellow')
              ? 0xffc93c
              : 0x3fe071;
        lampNodes.push({ name: matchName, geometry: source, color });
      } else {
        addMeshToBuckets(buckets, mesh, mesh.matrixWorld.clone());
      }
    });
    void sections;
    const root = this.bucketsToGroup('SM_TrafficLight', buckets, {
      castShadow: false,
      receiveShadow: true,
    });
    const tc = this.anchors.traffic_crossing;
    const lightX = tc[0] - 1.1;
    const lightZ = tc[2] + 3.5;
    const lightY = this.heightAt(lightX, lightZ);
    root.position.set(lightX, Number.isFinite(lightY) && lightY > 0 ? lightY : tc[1], lightZ);
    root.rotation.y = -0.95;
    const seen = new Set<string>();
    for (const lamp of lampNodes) {
      const lampName = lamp.name.includes('SM_TrafficLight_Lamp')
        ? lamp.name
        : lamp.name.includes('Red')
          ? 'SM_TrafficLight_LampRed'
          : lamp.name.includes('Yellow')
            ? 'SM_TrafficLight_LampYellow'
            : 'SM_TrafficLight_LampGreen';
      if (seen.has(lampName)) continue;
      seen.add(lampName);
      const color = new Color(lamp.color);
      const material = new MeshStandardMaterial({
        name: lampName.includes('Red')
          ? 'M_LampRed'
          : lampName.includes('Yellow')
            ? 'M_LampYellow'
            : 'M_LampGreen',
        color,
        emissive: color,
        emissiveIntensity: 1.6,
        roughness: 0.22,
        metalness: 0.1,
      });
      const mesh = new Mesh(lamp.geometry, material);
      mesh.name = lampName;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      root.add(mesh);
    }
    this.add(root);
  }

  private buildMarketApple(gltf: GLTF): void {
    const applePoint =
      this.anchors.gather_points.find((point) => point.kind === 'apple') ?? null;
    if (!applePoint) return;
    const buckets = emptyBuckets();
    addSubtreeToBuckets(gltf.scene, null, buckets);
    const root = this.bucketsToGroup('SM_Market_Apple', buckets, {
      castShadow: false,
      receiveShadow: true,
    });
    root.position.set(
      applePoint.position[0],
      applePoint.position[1] + 0.02,
      applePoint.position[2],
    );
    root.rotation.y = 0.7;
    root.scale.setScalar(1.55);
    this.add(root);
  }

  // ---------------------------------------------------------------- P1 精修：3D 海崖岩石 / 礁石 / 路边碎石 InstancedMesh（+1 DC）
  private buildCoastalRocks(rockAlbedo: Texture | null, rockNormal: Texture | null): void {
    const base = new IcosahedronGeometry(1, 1);
    const geo = base.index ? base.toNonIndexed() : base.clone();
    base.dispose();
    const pos = geo.getAttribute('position');
    const uvs = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i += 1) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      // 确定性棱角岩石置换（自然裂面 + 略扁平底座）
      const ridge =
        1.0 +
        0.22 * Math.sin(vx * 3.1 + vy * 2.4) +
        0.16 * Math.cos(vz * 3.7 - vx * 2.1) +
        0.11 * Math.sin(vy * 4.9 + vz * 2.9);
      const rx = vx * ridge;
      const ry = vy * ridge * (vy < 0 ? 0.65 : 0.88);
      const rz = vz * ridge;
      pos.setXYZ(i, rx, ry, rz);
      uvs[i * 2] = (rx + rz) * 0.55 + 0.5;
      uvs[i * 2 + 1] = ry * 0.65 + 0.5;
    }
    geo.setAttribute('uv', new BufferAttribute(uvs, 2));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();

    const mat = new MeshStandardMaterial({
      name: 'M_CoastalRock_Instanced',
      color: rockAlbedo ? 0xe4ddd2 : 0x8f8a82,
      map: rockAlbedo ?? null,
      normalMap: rockNormal ?? null,
      roughness: 0.90,
      metalness: 0.02,
      envMapIntensity: 0.95,
      dithering: true,
    });
    if (rockNormal) mat.normalScale.set(1.4, 1.4);

    // 3 类布景：海崖巨岩（桥东西两端破平滑斜坡）+ 海湾礁石群 + 前景路肩碎石
    const placements: Array<{ x: number; z: number; sx: number; sy: number; sz: number; yaw: number; yOff?: number }> = [
      // 桥东灯塔下方海崖（彻底打破背光平滑黑斜坡）
      { x: 46.5, z: -38.5, sx: 4.2, sy: 3.4, sz: 3.6, yaw: 0.4, yOff: -0.6 },
      { x: 48.2, z: -44.0, sx: 4.8, sy: 4.0, sz: 4.0, yaw: 1.3, yOff: -0.8 },
      { x: 45.8, z: -33.0, sx: 3.6, sy: 2.8, sz: 3.2, yaw: 2.1, yOff: -0.5 },
      { x: 50.5, z: -49.5, sx: 4.4, sy: 3.5, sz: 3.8, yaw: 0.9, yOff: -0.6 },
      { x: 53.0, z: -34.5, sx: 3.2, sy: 2.4, sz: 2.8, yaw: 1.7, yOff: -0.4 },
      { x: 47.0, z: -29.5, sx: 2.8, sy: 2.0, sz: 2.5, yaw: 2.8, yOff: -0.4 },
      // 桥西海崖与左侧山坡露岩
      { x: -7.5, z: -38.0, sx: 4.4, sy: 3.6, sz: 3.8, yaw: 0.7, yOff: -0.7 },
      { x: -9.0, z: -45.5, sx: 4.6, sy: 3.8, sz: 3.6, yaw: 2.2, yOff: -0.8 },
      { x: -6.8, z: -32.0, sx: 3.4, sy: 2.6, sz: 3.0, yaw: 1.4, yOff: -0.5 },
      { x: -12.5, z: -35.0, sx: 3.8, sy: 2.8, sz: 3.2, yaw: 0.2, yOff: -0.4 },
      { x: -24.0, z: -28.0, sx: 3.5, sy: 2.2, sz: 2.9, yaw: 1.9, yOff: -0.4 },
      { x: -38.0, z: -34.0, sx: 4.0, sy: 2.6, sz: 3.2, yaw: 2.6, yOff: -0.5 },
      { x: -56.0, z: -18.0, sx: 3.6, sy: 2.3, sz: 3.0, yaw: 0.8, yOff: -0.4 },
      { x: -64.0, z: -8.0, sx: 3.2, sy: 2.0, sz: 2.6, yaw: 1.5, yOff: -0.3 },
      // 海湾浅滩礁石群（贴合水线 y≈0）
      { x: 2.0, z: -28.5, sx: 2.4, sy: 1.4, sz: 2.0, yaw: 0.5, yOff: -0.2 },
      { x: 6.5, z: -29.5, sx: 1.8, sy: 1.1, sz: 1.5, yaw: 1.8, yOff: -0.2 },
      { x: 16.0, z: -28.2, sx: 2.2, sy: 1.2, sz: 1.8, yaw: 2.4, yOff: -0.2 },
      { x: 28.5, z: -29.0, sx: 2.6, sy: 1.5, sz: 2.1, yaw: 0.9, yOff: -0.2 },
      { x: 38.0, z: -29.2, sx: 2.1, sy: 1.3, sz: 1.9, yaw: 1.2, yOff: -0.2 },
      { x: 43.0, z: -31.5, sx: 2.5, sy: 1.6, sz: 2.2, yaw: 2.9, yOff: -0.3 },
      // 前景土路路肩与草坡碎石（还原文档图 1/2 路边散石）
      { x: -46.2, z: 32.5, sx: 0.95, sy: 0.55, sz: 0.80, yaw: 0.3, yOff: -0.15 },
      { x: -45.0, z: 26.2, sx: 0.72, sy: 0.42, sz: 0.65, yaw: 1.6, yOff: -0.12 },
      { x: -40.5, z: 24.8, sx: 0.58, sy: 0.34, sz: 0.52, yaw: 2.4, yOff: -0.10 },
      { x: -33.2, z: 31.4, sx: 0.85, sy: 0.48, sz: 0.72, yaw: 0.9, yOff: -0.14 },
      { x: -31.8, z: 23.5, sx: 0.68, sy: 0.38, sz: 0.60, yaw: 2.1, yOff: -0.10 },
      { x: -48.5, z: 18.0, sx: 1.25, sy: 0.72, sz: 1.05, yaw: 1.1, yOff: -0.20 },
      { x: -53.0, z: 12.5, sx: 1.10, sy: 0.62, sz: 0.90, yaw: 2.7, yOff: -0.18 },
      { x: -26.5, z: 16.0, sx: 1.05, sy: 0.58, sz: 0.88, yaw: 0.6, yOff: -0.16 },
      { x: -18.0, z: 8.5, sx: 1.35, sy: 0.75, sz: 1.10, yaw: 1.9, yOff: -0.20 },
      { x: -62.0, z: 2.0, sx: 1.45, sy: 0.85, sz: 1.20, yaw: 0.4, yOff: -0.22 },
      { x: -54.5, z: -4.5, sx: 1.20, sy: 0.68, sz: 0.95, yaw: 2.3, yOff: -0.18 },
      { x: -44.0, z: -12.0, sx: 1.30, sy: 0.74, sz: 1.05, yaw: 1.5, yOff: -0.20 },
    ];

    const instanced = new InstancedMesh(geo, mat, placements.length);
    instanced.name = 'SM_CoastalRocks_Instanced';
    instanced.castShadow = false;
    instanced.receiveShadow = true;
    instanced.frustumCulled = false;

    const matrix = new Matrix4();
    const posV = new Vector3();
    const quat = new Quaternion();
    const scaleV = new Vector3();
    const up = new Vector3(0, 1, 0);

    placements.forEach((p, idx) => {
      const y = this.heightAt(p.x, p.z) + (p.yOff ?? 0);
      posV.set(p.x, y, p.z);
      quat.setFromAxisAngle(up, p.yaw);
      scaleV.set(p.sx, p.sy, p.sz);
      matrix.compose(posV, quat, scaleV);
      instanced.setMatrixAt(idx, matrix);
    });
    instanced.instanceMatrix.needsUpdate = true;
    instanced.computeBoundingSphere();
    this.add(instanced);
  }

  // ---------------------------------------------------------------- R07 FPV 前景挂件
  private buildFpvMounts(gltf: GLTF): void {
    gltf.scene.updateMatrixWorld(true);
    const woodTex = createProceduralWoodTexture();
    const metalRoughTex = createProceduralWornMetalTexture();
    this.terrainTextures.push(woodTex, metalRoughTex);

    const bakeMount = (name: string): Group | null => {
      const source = gltf.scene.getObjectByName(name);
      if (!source) return null;
      const buckets = emptyBuckets();
      const texturedParts: Mesh[] = [];
      // 保留根的 Blender→glTF Y-up 变换（不要用逆根矩阵抵消），得到的几何即为 Three 相机空间
      // (X 右 / Y 上 / Z 朝相机)。
      const adjust =
        name === 'SM_GrassSled_HandleBar'
          ? new Matrix4().makeTranslation(0, 0.08, -0.06).multiply(new Matrix4().makeScale(0.92, 0.92, 0.92))
          : null;
      source.traverse((object) => {
        const mesh = object as Mesh;
        if (mesh.isMesh !== true) return;
        const local = mesh.matrixWorld.clone();
        if (adjust) local.premultiply(adjust);
        const srcMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        const matName = srcMat?.name ?? '';
        // P1 精修：木板甲板与做旧金属弯把保留程序化木纹/拉丝金属 PBR 质感
        if (name === 'SM_GrassSled_HandleBar' && /M_SledWood|M_SledIron/i.test(matName)) {
          const isWood = /M_SledWood/i.test(matName);
          const cloned = cloneTexturedMesh(mesh, local, { castShadow: false, receiveShadow: false });
          const std = cloned.material as MeshStandardMaterial;
          if (isWood) {
            std.map = woodTex;
            std.bumpMap = woodTex;
            std.bumpScale = 0.014;
            std.roughness = 0.88;
            std.metalness = 0.0;
            std.color.setHex(/Dark/i.test(matName) ? 0xc8aa8c : 0xebdcc8);
          } else {
            std.roughnessMap = metalRoughTex;
            std.bumpMap = metalRoughTex;
            std.bumpScale = 0.008;
            std.roughness = 0.56;
            std.metalness = 0.78;
            std.color.setHex(0x88929b);
          }
          std.needsUpdate = true;
          texturedParts.push(cloned);
          return;
        }
        addMeshToBuckets(buckets, mesh, local);
      });
      const group = this.bucketsToGroup(name, buckets, { castShadow: false, receiveShadow: false });
      for (const part of mergeTexturedMeshes(texturedParts, { castShadow: false, receiveShadow: false })) {
        group.add(part);
      }
      return group;
    };
    const handlebar = bakeMount('SM_GrassSled_HandleBar');
    if (handlebar) {
      // P1 精修：小金毛贴紧木板甲板、侧身微向右前方露出红领巾与侧脸（不再背对镜头）
      const puppyHero = this.getObjectByName('SK_GoldenPuppy');
      if (puppyHero) {
        const sledPuppy = puppyHero.clone(true);
        sledPuppy.name = 'SM_Sled_PuppyPassenger';
        sledPuppy.position.set(0.04, -0.105, -0.40);
        sledPuppy.rotation.set(0, Math.PI * 0.36, 0);
        sledPuppy.scale.setScalar(0.54);
        handlebar.add(sledPuppy);
      }
      // 平时藏在海底以防世界可见；滑草时 FpvRig 将其挂到相机前景。
      handlebar.position.set(this.anchors.slide_start[0], -60, this.anchors.slide_start[2]);
      this.add(handlebar);
    }
    const safetyBar = bakeMount('SM_Coaster_SafetyBar');
    const car = this.getObjectByName('SM_CoasterCar');
    if (safetyBar && car) {
      safetyBar.position.set(0, 1.0, 0.35);
      car.add(safetyBar);
    }
  }

  // ---------------------------------------------------------------- 主角 / 载具
  private buildHeroes(gltfs: GltfSet): void {
    const make = (
      name: string,
      gltf: GLTF,
      position: [number, number, number],
      yaw: number,
      mounts: Array<{ name: string; position: [number, number, number] }>,
      castShadow: boolean,
    ): Group => {
      const buckets = emptyBuckets();
      const heroTextured: Mesh[] = [];
      addSubtreeToBuckets(
        gltf.scene,
        null,
        buckets,
        undefined,
        undefined,
        heroTextured,
        { castShadow, receiveShadow: true },
      );
      const group = this.bucketsToGroup(name, buckets, { castShadow, receiveShadow: true });
      for (const texturedMesh of mergeTexturedMeshes(heroTextured, { castShadow, receiveShadow: true })) {
        group.add(texturedMesh);
      }
      group.position.set(position[0], position[1], position[2]);
      group.rotation.y = yaw;
      for (const mount of mounts) {
        const empty = new Object3D();
        empty.name = mount.name;
        empty.position.set(mount.position[0], mount.position[1], mount.position[2]);
        group.add(empty);
      }
      this.add(group);
      return group;
    };
    // 手部前景由 SM_GrassSled_HandleBar 模型自带手套（不再保留空 HandsMount 触发 FpvRig 方块 fallback）。
    make('SK_Poppy', gltfs.SK_Poppy, this.anchors.spawn_poppy, this.anchors.spawn_poppy_yaw, [], true);
    make(
      'SK_GoldenPuppy',
      gltfs.SK_GoldenPuppy,
      this.anchors.spawn_puppy,
      this.anchors.spawn_puppy_yaw,
      [
        { name: 'SK_GoldenPuppy_MouthMount', position: [0, 0.48, 0.34] },
        { name: 'SK_GoldenPuppy_TailPivot', position: [0, 0.43, -0.265] },
      ],
      true,
    );
    make(
      'SM_Buggy',
      gltfs.SM_Buggy,
      this.anchors.buggy_park,
      this.anchors.buggy_yaw,
      [{ name: 'SM_Buggy_HeadlightMount', position: [0, 0.772, 1.455] }],
      true,
    );
  }

  // ---------------------------------------------------------------- 灯光 / 锚点
  private buildLights(): void {
    const sun = this.sunLight;
    sun.name = 'SM_Light_Sun';
    sun.color.setHex(0xffebd0);
    sun.intensity = 3.0;
    sun.position.copy(SUN_TARGET).addScaledVector(SUN_DIRECTION, SUN_DISTANCE);
    sun.target.position.copy(SUN_TARGET);
    sun.castShadow = true;
    sun.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    sun.shadow.camera.left = -SHADOW_EXTENT;
    sun.shadow.camera.right = SHADOW_EXTENT;
    sun.shadow.camera.top = SHADOW_EXTENT;
    sun.shadow.camera.bottom = -SHADOW_EXTENT;
    sun.shadow.camera.near = 5;
    sun.shadow.camera.far = SUN_DISTANCE + 74;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.05;
    sun.shadow.camera.updateProjectionMatrix();
    this.add(sun);
    this.add(sun.target);
    const hemi = this.hemiLight;
    hemi.name = 'SM_Light_Hemisphere';
    hemi.color.setHex(0xbce3ff);
    hemi.groundColor.setHex(0x5e7d52);
    hemi.intensity = 0.1;
    this.add(hemi);
  }

  private addAnchorObjects(): void {
    const makeAnchor = (
      name: string,
      position: readonly [number, number, number],
    ): Object3D => {
      const empty = new Object3D();
      empty.name = name;
      empty.position.set(position[0], position[1], position[2]);
      this.add(empty);
      return empty;
    };
    makeAnchor('SM_Viaduct', this.anchors.viaduct_pos);
    makeAnchor('SM_Lighthouse', this.anchors.lighthouse_pos);
    makeAnchor('SM_StreetCrossing', this.anchors.traffic_crossing);
    makeAnchor('SM_CoasterTrack', this.anchors.coaster_station);
  }

  // ---------------------------------------------------------------- 运行时 API
  update(elapsedSeconds: number, _deltaSeconds = 0.016): void {
    this.water.update(elapsedSeconds);
    this.grassClumps?.update(elapsedSeconds);
    this.grassBlade?.update(elapsedSeconds);
    this.grassSlope?.update(elapsedSeconds);
    this.fallbackSkyMesh?.update(elapsedSeconds);
  }

  applyQuality(state: QualityState): void {
    this.grassClumps?.setDensityScale(state.grassDensityScale);
    this.grassBlade?.setDensityScale(state.grassDensityScale);
    this.grassSlope?.setDensityScale(state.grassDensityScale);
    this.sunLight.castShadow = state.shadowsEnabled;
    if (state.shadowsEnabled) {
      this.sunLight.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    }
    this.sunLight.shadow.camera.far = SUN_DISTANCE + state.shadowDistanceM + 50;
    this.sunLight.shadow.camera.updateProjectionMatrix();
  }

  /** HDRI 加载失败时的安全回退：程序 SkyDome + PMREM；返回环境贴图。 */
  enableFallbackSky(renderer: WebGLRenderer): Texture | null {
    if (this.fallbackSkyTexture) return this.fallbackSkyTexture;
    try {
      const sky = new SkyDome({
        radius: 1100,
        cloudCount: 14,
        topColor: 0x1f78e8,
        midColor: 0x64b5f6,
        horizonColor: 0xcdeaff,
        bottomColor: 0x99d0f0,
        sunColor: 0xfff2cf,
        sunDirection: [SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z],
      });
      this.add(sky);
      this.fallbackSkyMesh = sky;
      const environment = createSkyEnvironment(renderer, {
        topColor: 0x1f78e8,
        midColor: 0x64b5f6,
        horizonColor: 0xcdeaff,
        bottomColor: 0x8fca86,
        sunColor: 0xfff2cf,
        sunDirection: [SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z],
      });
      this.fallbackEnvironment = environment;
      this.fallbackSkyTexture = environment.texture;
      return environment.texture;
    } catch (error) {
      console.warn('[island] fallback sky failed', error);
      return null;
    }
  }

  /** 提取到的 COL_Terrain 三角网格数据（世界坐标）。 */
  getColliderData(): { vertices: Float32Array; indices: Uint32Array } | null {
    return this.colliderData;
  }

  /** 为 Rapier 创建真实 COL_Terrain trimesh 静态碰撞体；返回 body/collider 便于释放。 */
  buildTerrainCollider(physics: PhysicsWorld): { body: RAPIER.RigidBody; collider: RAPIER.Collider } | null {
    if (!this.colliderData) return null;
    if (this.terrainBody) {
      try {
        physics.raw.removeRigidBody(this.terrainBody);
      } catch {
        // ignore
      }
      this.terrainBody = null;
    }
    const world = physics.raw;
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const desc = RAPIER.ColliderDesc.trimesh(this.colliderData.vertices, this.colliderData.indices)
      .setFriction(0.9)
      .setRestitution(0.0);
    const collider = world.createCollider(desc, body);
    this.terrainBody = body;
    this.physicsWorld = physics;
    return { body, collider };
  }

  getStats(): BlenderIslandStats {
    let triangles = 0;
    let drawCalls = 0;
    let meshCount = 0;
    let lightCount = 0;
    let grassInstances = 0;
    this.traverse((object) => {
      const light = object as { isLight?: boolean };
      if (light.isLight) {
        lightCount += 1;
        return;
      }
      const mesh = object as Mesh;
      if (mesh.isMesh !== true) return;
      meshCount += 1;
      if (!mesh.visible) return;
      drawCalls += 1;
      const geometry = mesh.geometry;
      const position = geometry.getAttribute('position');
      const index = geometry.getIndex();
      const vertexOrIndexCount = index ? index.count : position ? position.count : 0;
      const meshTriangles = Math.floor(vertexOrIndexCount / 3);
      const instanced = mesh as InstancedMesh;
      if (instanced.isInstancedMesh === true) {
        triangles += meshTriangles * instanced.count;
        if (mesh === this.grassClumps || mesh === this.grassBlade || mesh === this.grassSlope) grassInstances += instanced.count;
      } else {
        triangles += meshTriangles;
      }
    });
    return { triangles, drawCalls, grassInstances, meshCount, lightCount };
  }

  dispose(): void {
    if (this.terrainBody && this.physicsWorld) {
      try {
        this.physicsWorld.raw.removeRigidBody(this.terrainBody);
      } catch {
        // ignore
      }
      this.terrainBody = null;
    }
    this.grassClumps?.dispose();
    this.grassBlade?.dispose();
    this.grassSlope?.dispose();
    this.water.dispose();
    this.fallbackSkyMesh?.dispose();
    this.fallbackEnvironment?.dispose();
    this.fallbackEnvironment = null;
    this.fallbackSkyTexture = null;
    const geometries = new Set<BufferGeometry>();
    const materials = new Set<Material>();
    const textures = new Set<Texture>();
    this.traverse((object) => {
      const mesh = object as Mesh;
      if (mesh.isMesh !== true) return;
      geometries.add(mesh.geometry);
      const materialList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materialList) {
        if (!material) continue;
        materials.add(material);
        for (const value of Object.values(material)) {
          const texture = value as Texture | null;
          if (texture && typeof texture === 'object' && texture.isTexture === true) textures.add(texture);
        }
      }
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    for (const texture of textures) texture.dispose();
    for (const texture of this.terrainTextures) texture.dispose();
    this.shoreTexture?.dispose();
    if (this.bucketMaterials) {
      for (const material of Object.values(this.bucketMaterials)) material.dispose();
      this.bucketMaterials = null;
    }
    this.terrainMesh = null;
    this.terrainMaterial = null;
    this.clear();
  }
}

export default BlenderIslandScene;
