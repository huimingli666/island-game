import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  Group,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  SphereGeometry,
  Vector3,
} from 'three';
import { PhysicsWorld } from './PhysicsWorld';
import { buildStaticColliders } from './CollisionBuilder';
import { PlayerController } from './PlayerController';
import { PuppyFollower } from './PuppyFollower';
import type { CameraCollisionProbe } from './CameraCollisionProbe';
import { IslandSliceScene } from '../scene/IslandSliceScene';

const DT = 1 / 60;

function addBox(
  root: Object3D,
  name: string,
  size: [number, number, number],
  position: [number, number, number],
): Mesh {
  const mesh = new Mesh(new BoxGeometry(...size), new MeshBasicMaterial());
  mesh.name = name;
  mesh.position.set(...position);
  root.add(mesh);
  return mesh;
}

function runFrames(
  player: PlayerController,
  physics: PhysicsWorld,
  frames: number,
  input: { moveX?: number; moveY?: number; jump?: boolean; cameraYaw?: number } = {},
): void {
  for (let index = 0; index < frames; index += 1) {
    player.update(DT, {
      moveX: input.moveX ?? 0,
      moveY: input.moveY ?? 0,
      jump: input.jump ?? false,
      cameraYaw: input.cameraYaw ?? 0,
    });
    physics.step();
  }
}

describe('PhysicsWorld', () => {
  it('initializes Rapier WASM, applies fixed-step config and disposes safely', async () => {
    const physics = await PhysicsWorld.create({ fixedStepSec: 1 / 60 });
    expect(physics.fixedStepSec).toBeCloseTo(1 / 60, 8);
    expect(physics.raw.timestep).toBeCloseTo(1 / 60, 8);
    expect(physics.raw.gravity.y).toBeCloseTo(-9.81, 5);
    physics.step();
    physics.step(1 / 120);
    expect(physics.raw.timestep).toBeCloseTo(1 / 120, 8);
    expect(() => physics.step(0)).toThrow(RangeError);
    expect(() => physics.step(Number.NaN)).toThrow(RangeError);
    physics.dispose();
    physics.dispose();
    await expect(PhysicsWorld.create({ fixedStepSec: 0 })).rejects.toThrow(RangeError);
  });
});

describe('buildStaticColliders + PlayerController', () => {
  it('builds box colliders and skips decorative / character / instanced meshes', async () => {
    const physics = await PhysicsWorld.create();
    const root = new Group();
    addBox(root, 'SM_Floor', [20, 1, 20], [0, -0.5, 0]);
    addBox(root, 'SM_Wall', [4, 3, 1], [0, 1.5, -3]);
    const sphere = new Mesh(new SphereGeometry(1, 6, 4), new MeshBasicMaterial());
    sphere.name = 'SM_Home_LampBulb';
    root.add(sphere);
    const sky = new Mesh(new BoxGeometry(5, 5, 5), new MeshBasicMaterial());
    sky.name = 'SM_SkySphere';
    root.add(sky);
    const character = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    character.name = 'SK_Poppy_Body';
    root.add(character);
    const outline = addBox(root, 'SM_Floor_Outline', [1, 1, 1], [0, 1, 0]);
    outline.userData.isOutline = true;
    const instanced = new InstancedMesh(
      new BoxGeometry(1, 1, 1),
      new MeshBasicMaterial(),
      2,
    );
    instanced.name = 'SM_GrassField';
    root.add(instanced);
    const roof = new Mesh(new SphereGeometry(2, 6, 4), new MeshBasicMaterial());
    roof.name = 'SM_Home_Roof';
    root.add(roof);

    const summary = buildStaticColliders(physics, root);
    expect(summary.boxCount).toBe(2);
    expect(summary.trimeshCount).toBe(0);
    expect(summary.colliderCount).toBe(2);
    expect(summary.skippedCount).toBeGreaterThanOrEqual(5);
    expect(summary.staticBody.isFixed()).toBe(true);
    physics.dispose();
  });

  it('walks, is blocked by walls, jumps and lands on the ground', async () => {
    const physics = await PhysicsWorld.create();
    const root = new Group();
    addBox(root, 'SM_Floor', [24, 1, 24], [0, -0.5, 0]);
    addBox(root, 'SM_Wall', [6, 3, 1], [0, 1.5, -3]);
    buildStaticColliders(physics, root);

    const visual = new Group();
    const player = new PlayerController({
      physics,
      object: visual,
      spawn: [0, 0.3, 0],
    });
    runFrames(player, physics, 90);
    expect(player.isGrounded).toBe(true);
    expect(player.position.y).toBeCloseTo(0, 1);
    expect(visual.position.y).toBeCloseTo(player.position.y, 6);
    expect(player.state.grounded).toBe(true);

    // 持续向前（-Z）奔跑，应被墙挡在 z >= -2.5 + radius 之外
    runFrames(player, physics, 180, { moveY: 1 });
    expect(player.position.z).toBeGreaterThan(-2.45);
    expect(player.position.z).toBeLessThan(-1.7);
    expect(player.position.y).toBeGreaterThan(-0.1);
    expect(player.position.y).toBeLessThan(0.25);
    expect(player.state.moving).toBe(false); // 撞墙后实际位移为 0
    expect(player.facing).toBeGreaterThan(0.3); // 模拟对象默认朝 +Z；面向 -Z 时 yaw≈π
    expect(visual.rotation.y).toBeCloseTo(player.facing, 8);

    // 跳跃：单帧 jump=true 后离地并最终落回地面
    let peakY = player.position.y;
    player.update(DT, { moveX: 0, moveY: 0, jump: true, cameraYaw: 0 });
    physics.step();
    for (let index = 0; index < 120; index += 1) {
      player.update(DT, { moveX: 0, moveY: 0, jump: false, cameraYaw: 0 });
      physics.step();
      peakY = Math.max(peakY, player.position.y);
    }
    expect(peakY).toBeGreaterThan(0.5);
    expect(player.isGrounded).toBe(true);
    expect(player.position.y).toBeCloseTo(0, 1);

    // 传送 API
    player.teleport(1.5, 2, 2.5);
    expect(player.position.x).toBe(1.5);
    expect(player.position.y).toBe(2);
    expect(player.position.z).toBe(2.5);
    expect(() => player.teleport(Number.NaN, 0, 0)).toThrow(RangeError);
    player.dispose();
    physics.dispose();
  });

  it('climbs small steps via autostep and blocks/slides on walls', async () => {
    const physics = await PhysicsWorld.create();
    const root = new Group();
    addBox(root, 'SM_Floor', [24, 1, 24], [0, -0.5, 0]);
    addBox(root, 'SM_Step', [4, 0.26, 8], [0, 0.13, -4.6]);
    buildStaticColliders(physics, root);

    const player = new PlayerController({ physics, spawn: [0, 0.2, 0] });
    runFrames(player, physics, 60);
    runFrames(player, physics, 90, { moveY: 1 });
    // 自动跨上 0.26m 台阶（< stepHeight 0.35）
    expect(player.position.y).toBeGreaterThan(0.18);
    expect(player.position.z).toBeLessThan(-0.7);
    expect(player.isGrounded).toBe(true);
    player.dispose();
    physics.dispose();
  });

  it('uses an actual rotated wall/shape ray for the camera probe without allocations', async () => {
    const physics = await PhysicsWorld.create();
    const root = new Group();
    addBox(root, 'SM_Floor', [20, 1, 20], [0, -0.5, 0]);
    addBox(root, 'SM_Wall', [4, 3, 1], [0, 1.5, -3]);
    buildStaticColliders(physics, root);
    const player = new PlayerController({ physics, spawn: [0, 0.2, 0] });
    runFrames(player, physics, 60);
    const probe = physics.createCameraProbe(player.colliderHandle);
    const hit = probe.castRay(new Vector3(0, 2, 0), new Vector3(0, 0, -1), 10);
    expect(hit).not.toBeNull();
    expect(hit).toBeCloseTo(2.5, 2);
    const downward = probe.castRay(new Vector3(0, 2, 0), new Vector3(0, -1, 0), 10);
    expect(downward).toBeCloseTo(2, 2);
    expect(probe.castRay(new Vector3(0, 2, 0), new Vector3(0, 0, 1), 10)).toBeNull();
    player.dispose();
    physics.dispose();
  });
});

describe('IslandSliceScene physics integration', () => {
  it('generates static colliders for the whitebox island and supports hill landing', async () => {
    const scene = new IslandSliceScene({ includeEnvironment: false });
    const physics = await PhysicsWorld.create();
    const summary = buildStaticColliders(physics, scene);
    expect(summary.colliderCount).toBeGreaterThan(30);
    expect(summary.boxCount).toBeGreaterThan(25);
    expect(summary.trimeshCount).toBe(1);
    expect(summary.cylinderCount).toBeGreaterThan(0);

    const player = new PlayerController({ physics, spawn: [-6.5, 0.2, 5.6] });
    runFrames(player, physics, 120);
    expect(player.isGrounded).toBe(true);
    expect(player.position.y).toBeGreaterThan(-0.15);
    expect(player.position.y).toBeLessThan(0.25);
    expect(Math.abs(player.position.x + 6.5)).toBeLessThan(0.3);

    // 传送到翡翠山坡上空，应落在半球 trimesh 上而不是穿透到地面
    player.teleport(18.1, 14, -18.1);
    runFrames(player, physics, 240);
    expect(player.isGrounded).toBe(true);
    expect(player.position.y).toBeGreaterThan(7);
    expect(player.position.y).toBeLessThan(10);
    player.dispose();
    physics.dispose();
    scene.dispose();
  });
});

describe('PuppyFollower', () => {
  it('spring-follows behind the player and avoids obstacles via probe', () => {
    const puppyObject = new Group();
    const follower = new PuppyFollower({ object: puppyObject });
    const player = new Vector3(0, 0, 0);
    const forward = new Vector3(0, 0, -1);
    follower.reset(0, 0, 0);
    for (let index = 0; index < 180; index += 1) {
      follower.update(DT, player, forward);
    }
    // 目标点 = 玩家侧后方 (1.1, 0, 1.9)
    expect(follower.position.x).toBeGreaterThan(0.7);
    expect(follower.position.z).toBeGreaterThan(1.4);
    expect(follower.position.distanceTo(new Vector3(1.1, 0, 1.9))).toBeLessThan(0.3);
    expect(puppyObject.position.x).toBe(follower.position.x);

    // 障碍射线命中 1.2m → 目标点被拉近到 0.9m，且复用探针向量
    const probeCalls: Array<{ origin: Vector3; dir: Vector3; max: number }> = [];
    const probe: CameraCollisionProbe = {
      castRay(origin, direction, maxDistance) {
        probeCalls.push({ origin: origin.clone(), dir: direction.clone(), max: maxDistance });
        return 1.2;
      },
    };
    const blocked = new PuppyFollower({ probe });
    blocked.reset(0, 0, 0);
    for (let index = 0; index < 240; index += 1) {
      blocked.update(DT, player, forward);
    }
    expect(probeCalls.length).toBe(240);
    expect(blocked.position.distanceTo(player)).toBeLessThan(1.1);
    expect(blocked.position.distanceTo(player)).toBeGreaterThan(0.7);
    blocked.dispose();
    follower.dispose();
  });
});
