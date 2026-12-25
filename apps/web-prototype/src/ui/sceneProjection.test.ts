import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import {
  clampCardPosition,
  projectWorldToScreen,
  toVector3,
  type ProjectedPoint,
} from './sceneProjection';

function createCamera(): PerspectiveCamera {
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 200);
  camera.position.set(0, 2, 8);
  camera.lookAt(0, 2, 0);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return camera;
}

describe('projectWorldToScreen', () => {
  const viewport = { width: 1600, height: 900 };

  it('projects a point in front of the camera to the centre of the viewport', () => {
    const camera = createCamera();
    const projected = projectWorldToScreen([0, 2, 0], camera, viewport);
    expect(projected.inFront).toBe(true);
    expect(projected.onScreen).toBe(true);
    expect(projected.x).toBeCloseTo(800, 4);
    expect(projected.y).toBeCloseTo(450, 4);
    expect(projected.ndcX).toBeCloseTo(0, 6);
    expect(projected.ndcY).toBeCloseTo(0, 6);
    expect(projected.ndcZ).toBeGreaterThan(-1);
    expect(projected.ndcZ).toBeLessThan(1);
  });

  it('maps right/up world directions to right/up screen directions and scales with the viewport', () => {
    const camera = createCamera();
    const rightPoint = projectWorldToScreen([2, 2, 0], camera, viewport);
    expect(rightPoint.inFront).toBe(true);
    expect(rightPoint.x).toBeGreaterThan(800);
    expect(rightPoint.y).toBeCloseTo(450, 1);

    const upPoint = projectWorldToScreen([0, 5, 0], camera, viewport);
    expect(upPoint.inFront).toBe(true);
    expect(upPoint.y).toBeLessThan(450);

    const small = projectWorldToScreen([2, 2, 0], camera, { width: 800, height: 450 });
    expect(small.x).toBeCloseTo(rightPoint.x / 2, 4);
    expect(small.y).toBeCloseTo(rightPoint.y / 2, 4);
  });

  it('accepts Vector3 and {x,y,z} inputs consistently', () => {
    const camera = createCamera();
    const fromArray = projectWorldToScreen([1, 3, -1], camera, viewport);
    const fromObject = projectWorldToScreen({ x: 1, y: 3, z: -1 }, camera, viewport);
    const fromVector = projectWorldToScreen(new Vector3(1, 3, -1), camera, viewport);
    expect(fromObject.x).toBeCloseTo(fromArray.x, 6);
    expect(fromObject.y).toBeCloseTo(fromArray.y, 6);
    expect(fromVector.x).toBeCloseTo(fromArray.x, 6);
    expect(toVector3([1, 2, 3]).toArray()).toEqual([1, 2, 3]);
    expect(toVector3({ x: 1, y: 2, z: 3 }).toArray()).toEqual([1, 2, 3]);
  });

  it('flags points behind the camera as not inFront', () => {
    const camera = createCamera();
    const behind = projectWorldToScreen([0, 2, 20], camera, viewport);
    expect(behind.inFront).toBe(false);
    expect(behind.onScreen).toBe(false);
  });

  it('distinguishes inFront off-screen points from fully visible points', () => {
    const camera = createCamera();
    const farRight = projectWorldToScreen([80, 2, 0], camera, viewport);
    expect(farRight.inFront).toBe(true);
    expect(farRight.onScreen).toBe(false);
    expect(farRight.x).toBeGreaterThan(viewport.width);
  });

  it('clamps projected coordinates to the card bounds and flips below when near the top', () => {
    const viewport = { width: 1000, height: 600 };
    const makePoint = (x: number, y: number): ProjectedPoint => ({
      x,
      y,
      ndcX: 0,
      ndcY: 0,
      ndcZ: 0,
      inFront: true,
      onScreen: true,
    });
    const options = { halfWidth: 150, cardHeight: 200, offsetY: 18, padding: 12 };

    const center = clampCardPosition(makePoint(500, 350), viewport, options);
    expect(center.placement).toBe('above');
    expect(center.x).toBe(500);
    expect(center.y).toBe(350 - 18);
    expect(center.y - options.cardHeight).toBeGreaterThanOrEqual(options.padding);

    const leftEdge = clampCardPosition(makePoint(-200, 350), viewport, options);
    expect(leftEdge.x).toBe(162);
    const rightEdge = clampCardPosition(makePoint(5000, 350), viewport, options);
    expect(rightEdge.x).toBe(1000 - 12 - 150);

    // 目标太靠上 → 卡片改放下方，并保证底部不越界
    const top = clampCardPosition(makePoint(500, 80), viewport, options);
    expect(top.placement).toBe('below');
    expect(top.y).toBe(80 + 18);
    const tiny = clampCardPosition(makePoint(500, 5), { width: 1000, height: 240 }, options);
    expect(tiny.placement).toBe('below');
    expect(tiny.y + options.cardHeight).toBeLessThanOrEqual(240 - options.padding + 0.001);
  });
});
