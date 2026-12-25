/**
 * 3D → 2D 屏幕投影（T13 纯逻辑，依赖 three 的数学类，不依赖 DOM）：
 * 把世界坐标投到 CSS 像素坐标，供 ScannerEye 标签卡定位。
 * 处理相机在目标后方（infront = false）、视锥外（onScreen = false）与卡片越界钳制。
 */

import { Vector3, type Camera } from 'three';

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export type WorldPositionInput = readonly [number, number, number] | Vec3Like;

export interface ViewportSize {
  width: number;
  height: number;
}

export interface ProjectedPoint {
  /** CSS 像素坐标（左上角原点），已裁剪到视口附近（可能略超出屏幕，用 clampCardPosition 收敛）。 */
  x: number;
  y: number;
  /** 归一化设备坐标。 */
  ndcX: number;
  ndcY: number;
  ndcZ: number;
  /** 目标在相机前方且位于近/远裁剪面之间。 */
  inFront: boolean;
  /** 目标在相机可见视锥内（inFront 且 ndc 在 [-1,1]）。 */
  onScreen: boolean;
}

const scratch = new Vector3();

export function toVector3(position: WorldPositionInput): Vector3 {
  if (Array.isArray(position)) {
    const [x, y, z] = position as readonly [number, number, number];
    return new Vector3(x, y, z);
  }
  const vec = position as Vec3Like;
  return new Vector3(vec.x, vec.y, vec.z);
}

/**
 * 世界坐标 → 屏幕像素。camera 需已更新 matrixWorld；本函数会调用 camera.updateMatrixWorld()。
 * 返回 inFront=false 时 x/y 仍然给出投影值，但调用方不应显示标签卡。
 */
export function projectWorldToScreen(
  world: WorldPositionInput,
  camera: Camera,
  viewport: ViewportSize,
): ProjectedPoint {
  const width = Math.max(1, Math.round(viewport.width));
  const height = Math.max(1, Math.round(viewport.height));
  const point =
    world instanceof Vector3
      ? scratch.copy(world)
      : Array.isArray(world)
        ? scratch.set(world[0], world[1], world[2])
        : scratch.set((world as Vec3Like).x, (world as Vec3Like).y, (world as Vec3Like).z);

  camera.updateMatrixWorld();
  point.project(camera);

  const ndcX = point.x;
  const ndcY = point.y;
  const ndcZ = point.z;
  const finite = Number.isFinite(ndcX) && Number.isFinite(ndcY) && Number.isFinite(ndcZ);
  const inFront = finite && ndcZ >= -1 && ndcZ <= 1;
  const onScreen = inFront && Math.abs(ndcX) <= 1 && Math.abs(ndcY) <= 1;

  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (1 - (ndcY * 0.5 + 0.5)) * height,
    ndcX,
    ndcY,
    ndcZ,
    inFront,
    onScreen,
  };
}

export interface ClampOptions {
  /** 卡片半宽（像素），用于左右钳制。 */
  halfWidth: number;
  /** 卡片相对锚点的垂直偏移（像素，正数向下）。 */
  offsetY?: number;
  /** 卡片高度（像素），用于上下钳制。 */
  cardHeight: number;
  /** 距离屏幕边缘的最小留白。 */
  padding?: number;
}

export interface CardPlacement {
  x: number;
  y: number;
  /** above：卡片悬在目标上方；below：目标太靠上时放到下方。 */
  placement: 'above' | 'below';
}

/**
 * 把投影点转换为不越界的卡片锚点：
 * - 默认卡片在目标上方（CSS translate(-50%, -100%) 配合 anchorY = targetY - offset）；
 * - 目标离屏幕顶部太近时改放下方（below）。
 */
export function clampCardPosition(point: ProjectedPoint, viewport: ViewportSize, options: ClampOptions): CardPlacement {
  const width = Math.max(1, viewport.width);
  const height = Math.max(1, viewport.height);
  const padding = options.padding ?? 12;
  const offsetY = options.offsetY ?? 18;
  const halfWidth = Math.max(0, options.halfWidth);
  const minX = Math.min(width / 2, padding + halfWidth);
  const maxX = Math.max(width / 2, width - padding - halfWidth);
  const x = Math.min(maxX, Math.max(minX, point.x));

  const spaceAbove = point.y - offsetY;
  const needsBelow = spaceAbove < options.cardHeight + padding;
  if (needsBelow) {
    const maxY = Math.max(padding, height - padding - options.cardHeight);
    const y = Math.min(maxY, Math.max(padding, point.y + offsetY));
    return { x, y, placement: 'below' };
  }
  const minY = options.cardHeight + padding;
  const maxY = Math.max(minY, height - padding);
  const y = Math.min(maxY, Math.max(minY, point.y - offsetY));
  return { x, y, placement: 'above' };
}
