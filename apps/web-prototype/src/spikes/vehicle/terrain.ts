/**
 * T16 简化测试地形（纯数据，无 Three.js / Rapier 依赖）。
 * 同一份数据同时生成 Three.js 白盒网格与 Rapier 静态碰撞体，保证“看到的 = 撞到的”。
 *
 * 沿 +Z 方向布局：
 *   起点(z=0) → 减速带(z≈5.5/7.4) → 上坡(10→22, 0→2.0m) → 坡顶平台(22→30, 含 3 个凸起)
 *   → 跳台(30→34.6, 2.0→3.15m) → 落地区(z≈38~50) → 平地至 z=90
 * 侧区 (x≈16, z=13) 有一面 3.2m 高“卡死测试墙”，用于验证 4s 卡死救援。
 */

import type { SafePoint, Vec3 } from './vehicleRecovery';

export type TerrainKind = 'ground' | 'ramp' | 'plateau' | 'jump' | 'wall' | 'pad';

export interface TerrainBox {
  id: string;
  kind: TerrainKind;
  center: Vec3;
  halfExtents: Vec3;
  /** 绕 X 轴旋转（弧度），坡道为负值（+Z 方向抬升）。 */
  rotationX: number;
  color: number;
  collider: boolean;
}

export interface TerrainHump {
  id: string;
  kind: 'hump';
  center: Vec3;
  radius: number;
  /** 圆柱轴向长度的一半（轴向沿 X）。 */
  halfLengthX: number;
  color: number;
  collider: boolean;
}

export interface TerrainSpec {
  boxes: TerrainBox[];
  humps: TerrainHump[];
  safePoints: SafePoint[];
  spawn: SafePoint;
  killY: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface RampOptions {
  id: string;
  kind: 'ramp' | 'jump';
  x?: number;
  z0: number;
  y0: number;
  z1: number;
  y1: number;
  width: number;
  thickness: number;
  color: number;
}

/** 生成一条 +Z 方向抬升的坡道盒体：上表面精确经过 (z0,y0)→(z1,y1)。 */
export function makeRamp(options: RampOptions): TerrainBox {
  const { x = 0, z0, y0, z1, y1, width, thickness, color, id, kind } = options;
  const dz = z1 - z0;
  const dy = y1 - y0;
  const length = Math.hypot(dz, dy);
  const angle = Math.atan2(dy, dz);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // 上表面中点（世界）与上表面法线 (0, cos, -sin)
  const topMidY = (y0 + y1) / 2;
  const topMidZ = (z0 + z1) / 2;
  const center: Vec3 = {
    x,
    y: topMidY - cos * (thickness / 2),
    z: topMidZ + sin * (thickness / 2),
  };
  return {
    id,
    kind,
    center,
    halfExtents: { x: width / 2, y: thickness / 2, z: length / 2 },
    rotationX: -angle,
    color,
    collider: true,
  };
}

const PLATEAU_TOP_Y = 2.0;

function flatBox(
  id: string,
  kind: TerrainKind,
  center: Vec3,
  halfExtents: Vec3,
  color: number,
  collider: boolean,
): TerrainBox {
  return { id, kind, center, halfExtents, rotationX: 0, color, collider };
}

const SAFE_POINTS: SafePoint[] = [
  { id: 'sp0', label: '起点', position: { x: 0, y: 0, z: 0 }, yaw: 0 },
  { id: 'sp1', label: '坡顶平台', position: { x: 0, y: PLATEAU_TOP_Y, z: 28.4 }, yaw: 0 },
  { id: 'sp2', label: '跳台落地区', position: { x: 0, y: 0, z: 45 }, yaw: 0 },
  { id: 'sp3', label: '卡死测试墙前', position: { x: 16, y: 0, z: 7 }, yaw: 0 },
];

export const TERRAIN: TerrainSpec = {
  boxes: [
    // 大地面（顶面 y=0）：x∈[-60,60], z∈[-50,90]
    flatBox('ground', 'ground', { x: 0, y: -0.5, z: 20 }, { x: 60, y: 0.5, z: 70 }, 0xa9d98b, true),
    // 上坡：z 9.8 → 22，y -0.06 → 2.0（低端略埋入地面消除接缝），坡度约 9.8°
    makeRamp({
      id: 'ramp-up',
      kind: 'ramp',
      z0: 9.8,
      y0: -0.06,
      z1: 22,
      y1: PLATEAU_TOP_Y,
      width: 9,
      thickness: 0.5,
      color: 0xf0c987,
    }),
    // 坡顶平台：z 22 → 30，顶面 y=2.0
    flatBox('plateau', 'plateau', { x: 0, y: PLATEAU_TOP_Y - 0.7, z: 26 }, { x: 4.5, y: 0.7, z: 4 }, 0xf3d9a4, true),
    // 跳台：z 29.8 → 34.6，y 1.94 → 3.15，坡度约 14.2°
    makeRamp({
      id: 'jump-ramp',
      kind: 'jump',
      z0: 29.8,
      y0: 1.94,
      z1: 34.6,
      y1: 3.15,
      width: 7,
      thickness: 0.45,
      color: 0xf0a06a,
    }),
    // 侧区卡死测试墙：x∈[13,19], y∈[0,3.2], z∈[12.8,13.6]
    flatBox('stuck-wall', 'wall', { x: 16, y: 1.6, z: 13.2 }, { x: 3, y: 1.6, z: 0.4 }, 0xe98d7c, true),
    // 装饰性地面标记（无碰撞，仅视觉分区）
    flatBox('track-start', 'pad', { x: 0, y: 0.006, z: 2.6 }, { x: 4.2, y: 0.006, z: 3.4 }, 0xf7ecd6, false),
    flatBox('track-landing', 'pad', { x: 0, y: 0.006, z: 46 }, { x: 4.5, y: 0.006, z: 6 }, 0xf7ecd6, false),
    flatBox('track-side', 'pad', { x: 16, y: 0.006, z: 7.4 }, { x: 3.2, y: 0.006, z: 5.4 }, 0xf7ecd6, false),
  ],
  humps: [
    // 起点直道减速带（圆柱轴沿 X，上半露出地面，平滑滚动）
    { id: 'speed-hump-1', kind: 'hump', center: { x: 0, y: 0.01, z: 5.5 }, radius: 0.16, halfLengthX: 4.2, color: 0xf2b56b, collider: true },
    { id: 'speed-hump-2', kind: 'hump', center: { x: 0, y: 0.01, z: 7.4 }, radius: 0.14, halfLengthX: 4.2, color: 0xf2b56b, collider: true },
    // 坡顶凸起（悬挂压缩/回弹观察点）
    { id: 'plateau-hump-1', kind: 'hump', center: { x: 0, y: PLATEAU_TOP_Y + 0.01, z: 24.1 }, radius: 0.16, halfLengthX: 4.2, color: 0xe6b878, collider: true },
    { id: 'plateau-hump-2', kind: 'hump', center: { x: 0, y: PLATEAU_TOP_Y + 0.01, z: 25.3 }, radius: 0.12, halfLengthX: 4.2, color: 0xe6b878, collider: true },
    { id: 'plateau-hump-3', kind: 'hump', center: { x: 0, y: PLATEAU_TOP_Y + 0.01, z: 26.5 }, radius: 0.16, halfLengthX: 4.2, color: 0xe6b878, collider: true },
  ],
  safePoints: SAFE_POINTS,
  spawn: SAFE_POINTS[0]!,
  killY: -6,
  maxX: 58,
  minZ: -48,
  maxZ: 88,
};

/** 供场景层使用的地面高度查询（解析式）：起点/侧区=0，平台=2.0；其余非安全点位置按 0 处理。 */
export function safePointIndexById(id: string): number {
  return SAFE_POINTS.findIndex((point) => point.id === id);
}
