/**
 * 无缝程序化 PBR 贴图生成器（纯 DataTexture，零 DOM / Canvas 依赖）：
 * - 兼容 Node / Vitest 单元测试环境；
 * - 为白盒/兜底地表、道路、屋瓦提供细腻质感与法线凹凸，消除纯色塑料感；
 * - 为角色与建筑提供柔和脚底接触阴影圆斑。
 */

import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace,
} from 'three';

export interface PbrTexturePair {
  map: DataTexture;
  normalMap: DataTexture;
  dispose(): void;
}

/** 周期性确定性哈希（保证 tile 边界无缝平铺）。 */
function periodicHash(ix: number, iy: number, period: number, seed: number): number {
  const px = ((ix % period) + period) % period;
  const py = ((iy % period) + period) % period;
  let h = (px * 374761393 + py * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function periodicValueNoise(
  u: number,
  v: number,
  freq: number,
  seed: number,
): number {
  const x = u * freq;
  const y = v * freq;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const n00 = periodicHash(ix, iy, freq, seed);
  const n10 = periodicHash(ix + 1, iy, freq, seed);
  const n01 = periodicHash(ix, iy + 1, freq, seed);
  const n11 = periodicHash(ix + 1, iy + 1, freq, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function periodicFbm(u: number, v: number, baseFreq: number, seed: number): number {
  const a = periodicValueNoise(u, v, baseFreq, seed);
  const b = periodicValueNoise(u, v, baseFreq * 2, seed + 17);
  const c = periodicValueNoise(u, v, baseFreq * 4, seed + 43);
  return a * 0.56 + b * 0.29 + c * 0.15;
}

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

function configureTileTexture(
  texture: DataTexture,
  isColor: boolean,
  repeatX = 1,
  repeatY = 1,
): DataTexture {
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(repeatX, repeatY);
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = true;
  texture.colorSpace = isColor ? SRGBColorSpace : NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function buildNormalFromHeight(
  height: Float32Array,
  size: number,
  strength: number,
  name: string,
): DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x += 1) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (height[y * size + xp]! - height[y * size + xm]!) * strength;
      const dy = (height[yp * size + x]! - height[ym * size + x]!) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      const offset = (y * size + x) * 4;
      data[offset] = clampByte((nx * invLen * 0.5 + 0.5) * 255);
      data[offset + 1] = clampByte((ny * invLen * 0.5 + 0.5) * 255);
      data[offset + 2] = clampByte((nz * invLen * 0.5 + 0.5) * 255);
      data[offset + 3] = 255;
    }
  }
  const tex = new DataTexture(data, size, size, RGBAFormat);
  tex.name = name;
  return tex;
}

/** 细密手绘感草皮 Albedo + Normal 无缝贴图（绝不发灰发白）。 */
export function createGrassPbrTextures(size = 256, repeatX = 1, repeatY = 1): PbrTexturePair {
  const albedoData = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const broad = periodicFbm(u, v, 4, 101);
      const fine = periodicValueNoise(u, v, 24, 211);
      const tuft = periodicValueNoise(u, v, 48, 307);
      const h = broad * 0.45 + fine * 0.35 + tuft * 0.2;
      height[y * size + x] = h;

      // 保持中性偏亮且有丰富绿阶扰动，供顶点色乘法混合（兼顾草地与沙滩）。
      const shade = 0.78 + h * 0.3;
      const warm = (broad - 0.5) * 18;
      const offset = (y * size + x) * 4;
      albedoData[offset] = clampByte((206 + warm) * shade);
      albedoData[offset + 1] = clampByte((218 + warm * 0.4) * shade);
      albedoData[offset + 2] = clampByte((192 - warm * 0.3) * shade);
      albedoData[offset + 3] = 255;
    }
  }

  const map = new DataTexture(albedoData, size, size, RGBAFormat);
  map.name = 'T_Procedural_Grass_Albedo';
  configureTileTexture(map, true, repeatX, repeatY);

  const normalMap = buildNormalFromHeight(height, size, 2.2, 'T_Procedural_Grass_Normal');
  configureTileTexture(normalMap, false, repeatX, repeatY);

  return {
    map,
    normalMap,
    dispose() {
      map.dispose();
      normalMap.dispose();
    },
  };
}

/** 温暖海岸石板/细砂沥青道路 Albedo + Normal 无缝贴图（告别蓝胶带）。 */
export function createRoadPbrTextures(size = 256, repeatX = 1, repeatY = 1): PbrTexturePair {
  const albedoData = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const broad = periodicFbm(u, v, 6, 409);
      const grain = periodicValueNoise(u, v, 32, 521);
      const pebble = periodicValueNoise(u, v, 64, 613);
      const h = broad * 0.45 + grain * 0.35 + pebble * 0.2;
      height[y * size + x] = h;

      const base = 178 + (broad - 0.5) * 28 + (grain - 0.5) * 20 + (pebble - 0.5) * 14;
      const offset = (y * size + x) * 4;
      albedoData[offset] = clampByte(base * 1.03);
      albedoData[offset + 1] = clampByte(base * 1.0);
      albedoData[offset + 2] = clampByte(base * 0.96);
      albedoData[offset + 3] = 255;
    }
  }

  const map = new DataTexture(albedoData, size, size, RGBAFormat);
  map.name = 'T_Procedural_Road_Albedo';
  configureTileTexture(map, true, repeatX, repeatY);

  const normalMap = buildNormalFromHeight(height, size, 1.8, 'T_Procedural_Road_Normal');
  configureTileTexture(normalMap, false, repeatX, repeatY);

  return {
    map,
    normalMap,
    dispose() {
      map.dispose();
      normalMap.dispose();
    },
  };
}

/** 柔和暖陶瓦屋顶 Albedo + Normal 无缝贴图。 */
export function createRoofPbrTextures(size = 256, repeatX = 2, repeatY = 2): PbrTexturePair {
  const albedoData = new Uint8Array(size * size * 4);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    const row = Math.floor(v * 8);
    const rowFrac = (v * 8) - row;
    const ridgeV = Math.sin(rowFrac * Math.PI);
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const tileU = (u * 8 + (row % 2) * 0.5) % 1;
      const arch = Math.sin(tileU * Math.PI);
      const noise = periodicFbm(u, v, 8, 709);
      const h = arch * 0.6 + ridgeV * 0.25 + noise * 0.15;
      height[y * size + x] = h;

      const shade = 0.78 + h * 0.28;
      const offset = (y * size + x) * 4;
      albedoData[offset] = clampByte(242 * shade);
      albedoData[offset + 1] = clampByte(218 * shade);
      albedoData[offset + 2] = clampByte(206 * shade);
      albedoData[offset + 3] = 255;
    }
  }

  const map = new DataTexture(albedoData, size, size, RGBAFormat);
  map.name = 'T_Procedural_Roof_Albedo';
  configureTileTexture(map, true, repeatX, repeatY);

  const normalMap = buildNormalFromHeight(height, size, 3.0, 'T_Procedural_Roof_Normal');
  configureTileTexture(normalMap, false, repeatX, repeatY);

  return {
    map,
    normalMap,
    dispose() {
      map.dispose();
      normalMap.dispose();
    },
  };
}

/** 64×64 径向平滑衰减的暗青蓝接触阴影圆斑（消除角色与建筑漂浮感）。 */
export function createContactShadowTexture(size = 64): DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const dy = (y / (size - 1)) * 2 - 1;
    for (let x = 0; x < size; x += 1) {
      const dx = (x / (size - 1)) * 2 - 1;
      const dist = Math.hypot(dx, dy);
      const t = Math.max(0, 1 - dist);
      const alpha = Math.pow(t, 2.2) * 0.56;
      const offset = (y * size + x) * 4;
      // 冷青蓝阴影底色（通透不死黑）
      data[offset] = 22;
      data[offset + 1] = 48;
      data[offset + 2] = 74;
      data[offset + 3] = clampByte(alpha * 255);
    }
  }
  const tex = new DataTexture(data, size, size, RGBAFormat);
  tex.name = 'T_Contact_Shadow';
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.colorSpace = SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}
