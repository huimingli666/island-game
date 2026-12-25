/**
 * 风格化海岛地形（替换原直角绿扁盒 SM_Island_Base）：
 * - 细分网格 + 平滑高度函数：中央台地 y=0，外圈缓坡入海并叠加低缓海岸起伏；
 * - 顶点色按海拔自动混合：暖沙滩 → 嫩草绿 → 浅岩色（含世界空间色彩扰动）；
 * - 保留 SM_Island_Base 节点名；物理由 CollisionBuilder 以三角网格碰撞体承接。
 */

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Mesh,
  Vector2,
} from 'three';
import { createGrassPbrTextures } from '../../render/materials/ProceduralPbrTextures';
import {
  TERRAIN_BOUNDS,
  terrainHeightAt,
  terrainNoise,
  terrainSampleAt,
} from '../terrainHeight';
import { createPlaceholderMaterial } from './PlaceholderHelpers';

// 76×68 ≈ 10.3k 三角形：在保持海岸/草丘平滑轮廓的前提下压低首屏与 E2E 渲染开销。
const SEGMENTS_X = 76;
const SEGMENTS_Z = 68;

const SAND_LIGHT = new Color(0xf4dba8);
const SAND_WARM = new Color(0xdcb47e);
const GRASS_LIGHT = new Color(0x4aa353);
const GRASS_RICH = new Color(0x368848);
const GRASS_DEEP = new Color(0x286f3e);
const ROCK_LIGHT = new Color(0xc7b99e);
const ROCK_COOL = new Color(0xa19582);

export function createTerrainPlaceholder(): Mesh<BufferGeometry, ReturnType<typeof createPlaceholderMaterial>> {
  const width = TERRAIN_BOUNDS.maxX - TERRAIN_BOUNDS.minX;
  const depth = TERRAIN_BOUNDS.maxZ - TERRAIN_BOUNDS.minZ;
  const vertexCount = (SEGMENTS_X + 1) * (SEGMENTS_Z + 1);
  const positions = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices = new Uint32Array(SEGMENTS_X * SEGMENTS_Z * 6);
  const color = new Color();
  const grassColor = new Color();
  const sandColor = new Color();
  const rockColor = new Color();

  let vertexIndex = 0;
  for (let iz = 0; iz <= SEGMENTS_Z; iz += 1) {
    const z = TERRAIN_BOUNDS.minZ + (iz / SEGMENTS_Z) * depth;
    for (let ix = 0; ix <= SEGMENTS_X; ix += 1) {
      const x = TERRAIN_BOUNDS.minX + (ix / SEGMENTS_X) * width;
      const y = terrainHeightAt(x, z);
      positions[vertexIndex * 3] = x;
      positions[vertexIndex * 3 + 1] = y;
      positions[vertexIndex * 3 + 2] = z;
      uvs[vertexIndex * 2] = x * 0.14;
      uvs[vertexIndex * 2 + 1] = z * 0.14;

      const sample = terrainSampleAt(x, z);
      const noiseA = terrainNoise(x * 0.9, z * 0.9);
      const noiseB = terrainNoise(x * 0.31 + 17.3, z * 0.31 - 5.7);
      const patch = terrainNoise(Math.floor(x / 5.5) * 3.1, Math.floor(z / 5.5) * 2.7);

      grassColor.lerpColors(GRASS_LIGHT, GRASS_RICH, Math.min(1, 0.25 + noiseA * 0.55 + patch * 0.25));
      if (sample.rockMix > 0.05) grassColor.lerp(GRASS_DEEP, sample.rockMix * 0.35);
      sandColor.lerpColors(SAND_LIGHT, SAND_WARM, noiseB * 0.7 + patch * 0.3);
      rockColor.lerpColors(ROCK_LIGHT, ROCK_COOL, noiseA * 0.65 + noiseB * 0.35);

      let weightSum = sample.grassMix + sample.sandMix + sample.rockMix;
      if (weightSum <= 0.0001) weightSum = 1;
      color.setRGB(0, 0, 0);
      color.r =
        (grassColor.r * sample.grassMix +
          sandColor.r * sample.sandMix +
          rockColor.r * sample.rockMix) /
        weightSum;
      color.g =
        (grassColor.g * sample.grassMix +
          sandColor.g * sample.sandMix +
          rockColor.g * sample.rockMix) /
        weightSum;
      color.b =
        (grassColor.b * sample.grassMix +
          sandColor.b * sample.sandMix +
          rockColor.b * sample.rockMix) /
        weightSum;
      // 轻微季节色扰动，避免大片单色。
      color.offsetHSL((noiseB - 0.5) * 0.018, (noiseA - 0.5) * 0.05, (patch - 0.5) * 0.035);
      colors[vertexIndex * 3] = color.r;
      colors[vertexIndex * 3 + 1] = color.g;
      colors[vertexIndex * 3 + 2] = color.b;
      vertexIndex += 1;
    }
  }

  let indexOffset = 0;
  for (let iz = 0; iz < SEGMENTS_Z; iz += 1) {
    for (let ix = 0; ix < SEGMENTS_X; ix += 1) {
      const a = iz * (SEGMENTS_X + 1) + ix;
      const b = a + 1;
      const c = a + (SEGMENTS_X + 1);
      const d = c + 1;
      // 逆时针（俯视）保证法线朝上。
      indices[indexOffset++] = a;
      indices[indexOffset++] = c;
      indices[indexOffset++] = b;
      indices[indexOffset++] = b;
      indices[indexOffset++] = c;
      indices[indexOffset++] = d;
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();

  const pbr = createGrassPbrTextures(256, 1, 1);
  const material = createPlaceholderMaterial({
    name: 'M_Island_Terrain',
    color: 0xffffff,
    vertexColors: true,
    map: pbr.map,
    normalMap: pbr.normalMap,
    normalScale: new Vector2(0.55, 0.55),
    roughness: 0.94,
    metalness: 0,
    rimStrength: 0.06,
  });

  const terrain = new Mesh(geometry, material);
  terrain.name = 'SM_Island_Base';
  terrain.castShadow = false;
  terrain.receiveShadow = true;
  return terrain;
}
