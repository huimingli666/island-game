/**
 * 海岛地形高度 / 地表采样（视觉与摆放共用，零 Three.js 依赖）：
 * - 中央可玩台地保持 y=0，确保小屋、街口、步道、站台、山坡与所有玩法坐标/碰撞稳定；
 * - 台地外圈为平滑下切入海的海岸裙边（沙灘），并叠加低缓海岸起伏；
 * - 台地内仅在安全草地区域叠加低缓小丘（避开道路/小屋/站台/步道/山坡）；
 * - groundHeightAt 额外包含 SM_EmeraldHill_Slope 半球表面，供草浪/树/围栏/旗帜贴地。
 */

export const TERRAIN_BOUNDS = {
  minX: -64,
  maxX: 64,
  minZ: -60,
  maxZ: 56,
} as const;

/** 台地（原 SM_Island_Base 顶面）范围：全部建筑与玩法区域都落在 y=0 台地上。 */
export const PLATEAU_BOUNDS = {
  minX: -42,
  maxX: 42,
  minZ: -40,
  maxZ: 34,
} as const;

export const EMERALD_HILL = {
  centerX: 18,
  centerZ: -18,
  radius: 13,
  heightScale: 0.72,
} as const;

export const WATER_LEVEL_Y = -0.25;

export interface TerrainSample {
  height: number;
  /** 距离台地边界的向外距离（台地内为 0）。 */
  outside: number;
  sandMix: number;
  grassMix: number;
  rockMix: number;
}

interface HillBump {
  x: number;
  z: number;
  amplitude: number;
  radius: number;
}

/** 台地内的低缓草丘（均避开道路、小屋、站台、步道与山坡）。 */
const HILLS: readonly HillBump[] = [
  // 开屏西南观景草丘：抬高越肩机位，让跨海波光/海滩/全岛层次落进画面
  { x: -28.5, z: -14.5, amplitude: 2.4, radius: 9 },
  { x: -36, z: 18, amplitude: 2.5, radius: 9 },
  { x: -36, z: -12, amplitude: 1.4, radius: 8 },
  { x: -18, z: 24, amplitude: 1.6, radius: 8 },
  { x: -4, z: 20, amplitude: 1.1, radius: 7 },
  { x: 8, z: 22, amplitude: 1.2, radius: 7 },
  { x: 24, z: 22, amplitude: 2.3, radius: 9 },
  { x: 36, z: 14, amplitude: 1.4, radius: 7 },
  { x: 36, z: -24, amplitude: 2.4, radius: 9 },
  { x: 8, z: -34, amplitude: 1.4, radius: 8 },
  { x: -26, z: -24, amplitude: 1.6, radius: 8 },
];

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** 矩形内部为 0，离开 margin 距离后平滑过渡到 1。 */
function rectMask(
  x: number,
  z: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  margin: number,
): number {
  const dx = Math.max(minX - x, 0, x - maxX);
  const dz = Math.max(minZ - z, 0, z - maxZ);
  return smoothstep(0, margin, Math.hypot(dx, dz));
}

function builtMaskAt(x: number, z: number): number {
  let mask = 1;
  // 东西主路 + 人行道 + 小屋→街口步道
  mask *= rectMask(x, z, -43, 43, -5.4, 5.6, 2.6);
  // 南北支路 + 人行道
  mask *= rectMask(x, z, -5.4, 5.4, -41, 35, 2.6);
  // 小屋、门廊、台阶与波比/小金毛出生点前景
  mask *= rectMask(x, z, -30, -16, 2, 14.5, 2.6);
  // 过山车站台
  mask *= rectMask(x, z, 21, 35, -11, -1, 2.6);
  // 翡翠山坡底部（坡体自身为半球几何）
  const hillDistance = Math.hypot(
    x - EMERALD_HILL.centerX,
    z - EMERALD_HILL.centerZ,
  );
  mask *= smoothstep(EMERALD_HILL.radius - 0.5, EMERALD_HILL.radius + 2.5, hillDistance);
  return mask;
}

/**
 * 圆角超椭圆（squircle）+ 低频海角扰动的“海岸因子”：
 * <1 位于台地草地区，=1 为海岸线，>1 为入海缓坡/沙滩。
 * 相比直角矩形，能消除海岛四角的“方盘”轮廓并保留全部玩法点位在 y=0 台地内。
 */
export function islandCoastFactor(x: number, z: number): number {
  const u = x / 44;
  const v = (z + 3) / 38;
  const radius = Math.pow(
    Math.pow(Math.abs(u), 4) + Math.pow(Math.abs(v), 4),
    0.25,
  );
  const angle = Math.atan2(v, u);
  const coastVar =
    1 +
    0.07 * Math.sin(angle * 3 + 0.6) +
    0.045 * Math.sin(angle * 5 - 1.1) +
    0.03 * Math.sin(angle * 7 + 2.2);
  return radius / coastVar;
}

/** 台地内低缓草丘的叠加高度（世界坐标，米）。 */
export function plateauHillsAt(x: number, z: number): number {
  let height = 0;
  for (const hill of HILLS) {
    const dx = x - hill.x;
    const dz = z - hill.z;
    const d2 = dx * dx + dz * dz;
    const r2 = hill.radius * hill.radius;
    if (d2 >= r2) continue;
    const falloff = 1 - d2 / r2;
    height += hill.amplitude * falloff * falloff;
  }
  return height * builtMaskAt(x, z);
}

/** 仅地形网格（不含半球山坡）的高度。 */
export function terrainHeightAt(x: number, z: number): number {
  const coast = islandCoastFactor(x, z);
  if (coast <= 1) {
    // 草丘在接近海岸线前平滑淡出，避免与海岸坡出现高度跳变。
    const fade = smoothstep(1.0, 0.78, coast);
    return Math.max(0, plateauHillsAt(x, z) * fade);
  }
  // 更宽的入海缓坡与沙滩带（约 8m 沙岸），避免“圆盘陡边”。
  const t = clamp01((coast - 1) / 0.58);
  const drop = Math.pow(smoothstep(0, 1, t), 1.1) * 1.85;
  const ripple =
    (Math.sin(x * 0.21 + z * 0.13) * 0.11 + Math.sin(z * 0.19 - x * 0.08) * 0.08) *
    smoothstep(0, 0.06, coast - 1);
  return -drop + ripple * t;
}

/** 翡翠山坡半球表面高度（不含地形底座）。 */
export function hillHeightAt(x: number, z: number): number {
  const dx = x - EMERALD_HILL.centerX;
  const dz = z - EMERALD_HILL.centerZ;
  const r = Math.hypot(dx, dz);
  if (r >= EMERALD_HILL.radius) return 0;
  const inside = EMERALD_HILL.radius * EMERALD_HILL.radius - r * r;
  return Math.max(0, Math.sqrt(Math.max(0, inside)) * EMERALD_HILL.heightScale);
}

/** 地表实际可见高度：地形 + 翡翠山坡半球。 */
export function groundHeightAt(x: number, z: number): number {
  return Math.max(terrainHeightAt(x, z), hillHeightAt(x, z));
}

/** 地形顶点色混合采样。 */
export function terrainSampleAt(x: number, z: number): TerrainSample {
  const height = terrainHeightAt(x, z);
  const outside = Math.max(0, islandCoastFactor(x, z) - 0.88) * 44;
  // 沙岸：外圈平坦处也保持暖沙色（先按离岸距离进入沙滩，再随海拔强化）。
  const coastSand = smoothstep(0, 0.55, outside);
  const heightSand = 1 - smoothstep(-0.32, 0.08, height);
  const sandMix = Math.max(coastSand, heightSand);
  const rockMix = smoothstep(1.75, 3.0, height);
  const grassMix = Math.max(0, 1 - sandMix - rockMix);
  return { height, outside, sandMix, grassMix, rockMix };
}

function distanceToSegment(
  x: number,
  z: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = x - ax;
  const wz = z - az;
  const lengthSq = vx * vx + vz * vz;
  const t = lengthSq > 0 ? clamp01((wx * vx + wz * vz) / lengthSq) : 0;
  return Math.hypot(x - (ax + vx * t), z - (az + vz * t));
}

/**
 * 草浪可生长区域：
 * - 台地内（不含沙滩裙边）的道路/人行道/步道、小屋、站台与滑草道走廊外均可生长；
 * - 翡翠山坡坡面（避开滑草道、滑草车与出发点标识）也铺草；
 * - 避开苹果摊、水坑与采集点，保证交互物清晰可点。
 */
export function isGrassAllowed(x: number, z: number): boolean {
  if (Math.abs(z) < 5.4) return false;
  if (Math.abs(x) < 5.4) return false;
  if (x > -30.2 && x < -15.8 && z > 1.8 && z < 14.8) return false;
  if (x > 20.8 && x < 35.2 && z > -11.2 && z < -0.8) return false;
  if (x > -23.2 && x < -2.8 && z > 3 && z < 5.8) return false;

  // 滑草道走廊与起点/终点设施
  if (distanceToSegment(x, z, 18.5, -20, 22.5, -6) < 2.6) return false;
  if (Math.hypot(x - 18.5, z + 20.2) < 2.6) return false;
  if (Math.hypot(x - 22.5, z + 5.5) < 3.4) return false;
  if (Math.hypot(x - 15.4, z + 20.6) < 1.8) return false;

  // 苹果摊、水坑、采集点保持清爽
  if (Math.hypot(x + 13.2, z - 6.05) < 1.2) return false;
  if (Math.hypot(x + 15.5, z - 4.3) < 1.6) return false;
  if (Math.hypot(x + 10.5, z - 5.2) < 1.45) return false;
  if (Math.hypot(x + 12.5, z - 4.3) < 0.9) return false;
  if (Math.hypot(x + 8.5, z - 4.2) < 0.9) return false;
  // 仅生长在海岸线以内的草地/草丘（沙滩留白）
  if (islandCoastFactor(x, z) > 0.9) return false;

  // 软优先区（高斯权重）+ 确定性噪声稀疏化：开屏前景、小屋/街口草地与山坡最密，
  // 其余草地自然稀疏过渡，避免矩形草块边缘。
  const spawnMeadow = Math.exp(-((x + 28) ** 2 + (z + 14) ** 2) / (2 * 15 * 15));
  const homeMeadow = Math.exp(-((x + 20) ** 2 + (z - 15) ** 2) / (2 * 17 * 17));
  const hillMeadow = Math.max(0, 1 - Math.hypot(x - 18, z + 19) / 30);
  const southRoadside =
    Math.exp(-((z + 8.0) ** 2) / (2 * 4.2 * 4.2)) *
    Math.exp(-((x + 2) ** 2) / (2 * 30 * 30));
  const priority = Math.max(
    spawnMeadow,
    homeMeadow * 0.96,
    hillMeadow,
    southRoadside * 0.8,
  );
  const acceptProbability = 0.2 + 0.8 * Math.min(1, priority);
  return terrainNoise(x * 1.31 + 3.1, z * 1.73 - 2.7) <= acceptProbability;
}

/** 供草叶/植被使用的稳定世界空间噪声（0..1）。 */
export function terrainNoise(x: number, z: number): number {
  const value = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return value - Math.floor(value);
}
