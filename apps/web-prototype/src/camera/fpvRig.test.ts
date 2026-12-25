import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Vector3,
} from 'three';
import {
  FPV_RIG_CONFIG,
  FPV_RIG_JSON_TEXT,
  parseFpvRigConfig,
} from './fpvRigConfig';
import { FpvRig } from './FpvRig';
import { GameEventBus } from '../gameplay/GameEventBus';
import { GAMEPLAY_EVENTS, type FpvViewChangedEvent } from '../gameplay/gameEvents';

function createMountScene() {
  const scene = new Group();
  const poppy = new Group();
  poppy.name = 'SK_Poppy';
  const hands = new Group();
  hands.name = 'SK_Poppy_HandsMount';
  hands.position.set(1, 2, 3);
  poppy.add(hands);
  const sled = new Group();
  sled.name = 'SM_GrassSled';
  sled.position.set(18.5, 7.65, -20.2);
  const handlebar = new Group();
  handlebar.name = 'SM_GrassSled_HandleBar';
  handlebar.position.set(0, 0.95, 0.85);
  handlebar.rotation.y = 0.3;
  handlebar.add(new Mesh(new BoxGeometry(0.2, 0.2, 0.2), new MeshBasicMaterial()));
  sled.add(handlebar);
  scene.add(poppy, sled);
  return { scene, poppy, hands, sled, handlebar };
}

function createRig(eventBus = new GameEventBus()) {
  const scene = createMountScene();
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  scene.scene.add(camera);
  const rig = new FpvRig({ camera, scene: scene.scene, eventBus, rigId: 'test_rig' });
  return { ...scene, camera, rig, eventBus };
}

const DT = 1 / 60;

describe('fpv_rig.json config', () => {
  it('parses required FOV / roll / mount thresholds', () => {
    expect(FPV_RIG_CONFIG.fovMinDeg).toBe(60);
    expect(FPV_RIG_CONFIG.fovMaxDeg).toBe(70);
    expect(FPV_RIG_CONFIG.defaultFovDeg).toBe(65);
    expect(FPV_RIG_CONFIG.maxRollDeg).toBe(8);
    expect(FPV_RIG_CONFIG.positionDamping).toBe(8);
    expect(FPV_RIG_CONFIG.rotationDamping).toBe(7);
    expect(FPV_RIG_CONFIG.accelerationLowPassHz).toBe(4.5);
    expect(FPV_RIG_CONFIG.toggleThirdPersonTransitionSec).toBe(0.35);
    expect(FPV_RIG_CONFIG.foregroundMounts).toEqual({
      grassSlideHands: 'SK_Poppy_HandsMount',
      grassSlideBar: 'SM_GrassSled_HandleBar',
      coasterSafetyBar: 'SM_Coaster_SafetyBar',
    });
  });

  it('rejects malformed configs', () => {
    const raw = JSON.parse(FPV_RIG_JSON_TEXT) as Record<string, unknown>;
    expect(() => parseFpvRigConfig('{oops')).toThrow(/invalid JSON/);
    expect(() => parseFpvRigConfig('null')).toThrow(/root must be an object/);
    expect(() => parseFpvRigConfig(JSON.stringify({ ...raw, fovMinDeg: '60' }))).toThrow(
      /fovMinDeg/,
    );
    expect(() =>
      parseFpvRigConfig(JSON.stringify({ ...raw, fovMinDeg: 70, fovMaxDeg: 60 })),
    ).toThrow(/invalid fov range/);
    expect(() => parseFpvRigConfig(JSON.stringify({ ...raw, defaultFovDeg: 80 }))).toThrow(
      /defaultFovDeg/,
    );
    expect(() => parseFpvRigConfig(JSON.stringify({ ...raw, maxRollDeg: 0 }))).toThrow(
      /maxRollDeg/,
    );
    expect(() =>
      parseFpvRigConfig(JSON.stringify({ ...raw, positionDamping: 0 })),
    ).toThrow(/must be positive/);
    expect(() =>
      parseFpvRigConfig(
        JSON.stringify({
          ...raw,
          foregroundMounts: { ...(raw.foregroundMounts as Record<string, unknown>), grassSlideBar: '' },
        }),
      ),
    ).toThrow(/grassSlideBar/);
  });
});

describe('FpvRig', () => {
  it('activates with fixed foreground mounts, clamps FOV/roll and damps pose', () => {
    const { camera, rig, hands, handlebar, poppy, sled, eventBus } = createRig();
    const events: FpvViewChangedEvent[] = [];
    eventBus.on<FpvViewChangedEvent>(GAMEPLAY_EVENTS.fpvViewChanged, (payload) =>
      events.push(payload),
    );
    rig.activate({
      mountNames: ['SK_Poppy_HandsMount', 'SM_GrassSled_HandleBar'],
      fovDeg: 65,
    });
    expect(rig.isActive).toBe(true);
    expect(rig.isFirstPerson).toBe(true);
    expect(rig.foregroundGroup.parent).toBe(camera);
    expect(hands.parent).toBe(rig.foregroundGroup);
    expect(handlebar.parent).toBe(rig.foregroundGroup);
    expect(rig.state.attachedMountNames).toEqual([
      'SK_Poppy_HandsMount',
      'SM_GrassSled_HandleBar',
    ]);
    // 空手部挂点生成前景手部占位（SM_ 前缀），避免第一人称无前景参照
    const handsReference = rig.foregroundGroup.getObjectByName('SM_FpvHands_Reference');
    expect(handsReference).toBeDefined();
    handsReference?.traverse((child) => {
      const mesh = child as Mesh;
      if (mesh.isMesh) expect(mesh.name).toMatch(/^SM_/);
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.rigId).toBe('test_rig');
    expect(events[0]?.firstPerson).toBe(true);

    // 初始姿态直接对齐；随后的大幅移动受低通阻尼影响
    rig.setPose({ position: new Vector3(0, 0, 0), yaw: 0, pitch: 0, roll: 0, fovDeg: 65 });
    rig.update(DT);
    expect(camera.position.x).toBeCloseTo(0, 4);
    const firstPoseX = camera.position.x;
    rig.setPose({ position: new Vector3(10, 0, 0), yaw: 0, pitch: 0, roll: 0, fovDeg: 65 });
    rig.update(DT);
    expect(camera.position.x).toBeGreaterThan(firstPoseX);
    expect(camera.position.x).toBeLessThan(2);

    // 极端 roll / FOV / pitch 输入全部被钳制
    rig.setPose({
      position: new Vector3(10, 0, 0),
      yaw: 0,
      pitch: 5,
      roll: 1.5,
      fovDeg: 200,
      forwardSpeed: 30,
    });
    let maxAbsRoll = 0;
    for (let index = 0; index < 180; index += 1) {
      rig.update(DT);
      expect(rig.state.fovDeg).toBeGreaterThanOrEqual(FPV_RIG_CONFIG.fovMinDeg);
      expect(rig.state.fovDeg).toBeLessThanOrEqual(FPV_RIG_CONFIG.fovMaxDeg);
      expect(camera.fov).toBeGreaterThanOrEqual(60);
      expect(camera.fov).toBeLessThanOrEqual(70);
      expect(Math.abs(rig.state.rollDeg)).toBeLessThanOrEqual(FPV_RIG_CONFIG.maxRollDeg + 1e-6);
      maxAbsRoll = Math.max(maxAbsRoll, Math.abs(rig.state.rollDeg));
    }
    expect(maxAbsRoll).toBeGreaterThan(6);
    expect(Math.abs(rig.state.pitchDeg)).toBeLessThanOrEqual(65.001);
    expect(camera.position.x).toBeCloseTo(10, 2);

    rig.setPose({
      position: new Vector3(0, 0, 0),
      yaw: 0,
      pitch: 0,
      roll: 0,
      fovDeg: 10,
    });
    for (let index = 0; index < 120; index += 1) rig.update(DT);
    expect(rig.state.fovDeg).toBeCloseTo(60, 2);
    rig.setPose({
      position: new Vector3(0, 0, 0),
      yaw: 0,
      pitch: 0,
      roll: 0,
      fovDeg: 90,
    });
    for (let index = 0; index < 120; index += 1) rig.update(DT);
    expect(rig.state.fovDeg).toBeCloseTo(70, 2);

    // 退出时挂点原样归还
    rig.deactivate();
    expect(rig.isActive).toBe(false);
    expect(hands.parent).toBe(poppy);
    expect(handlebar.parent).toBe(sled);
    expect(hands.position.toArray()).toEqual([1, 2, 3]);
    expect(handlebar.position.toArray()).toEqual([0, 0.95, 0.85]);
    expect(rig.foregroundGroup.parent).toBeNull();
    expect(rig.foregroundGroup.getObjectByName('SM_FpvHands_Reference')).toBeUndefined();
    expect(events.length).toBeGreaterThanOrEqual(2);
  });

  it('toggles third person smoothly, restores mounts, and returns to first person', () => {
    const { camera, rig, hands, handlebar, poppy, sled } = createRig();
    rig.activate({
      mountNames: ['SK_Poppy_HandsMount', 'SM_GrassSled_HandleBar'],
    });
    rig.setPose({ position: new Vector3(0, 0, 0), yaw: 0, pitch: 0, roll: 0, fovDeg: 65 });
    rig.update(DT);
    const fpPosition = camera.position.clone();

    rig.toggleThirdPerson();
    expect(rig.state.firstPerson).toBe(false);
    expect(rig.state.foregroundVisible).toBe(false);
    expect(hands.parent).toBe(poppy);
    expect(handlebar.parent).toBe(sled);

    // 过渡中途：进度应在 (0,1) 之间且相机位置在 FP 与 TP 之间
    for (let index = 0; index < 10; index += 1) rig.update(DT);
    expect(rig.state.transitionProgress).toBeGreaterThan(0.4);
    expect(rig.state.transitionProgress).toBeLessThan(0.7);
    expect(camera.position.distanceTo(fpPosition)).toBeGreaterThan(1);

    for (let index = 0; index < 20; index += 1) rig.update(DT);
    expect(rig.state.transitionProgress).toBe(1);
    expect(rig.state.firstPerson).toBe(false);
    expect(camera.position.z).toBeGreaterThan(3.5); // 车外视角位于角色后上方
    expect(camera.position.y).toBeGreaterThan(2);
    expect(rig.state.rollDeg).toBe(0);

    // 切回第一人称
    rig.toggleThirdPerson();
    expect(rig.state.firstPerson).toBe(true);
    expect(rig.state.foregroundVisible).toBe(true);
    expect(hands.parent).toBe(rig.foregroundGroup);
    expect(handlebar.parent).toBe(rig.foregroundGroup);
    for (let index = 0; index < 30; index += 1) rig.update(DT);
    expect(rig.state.transitionProgress).toBe(0);
    expect(camera.position.distanceTo(fpPosition)).toBeLessThan(0.2);
    rig.dispose();
  });

  it('skips missing mounts and cleans up on dispose', () => {
    const { camera, rig, handlebar, scene } = createRig();
    rig.activate({ mountNames: ['SM_Does_Not_Exist', 'SM_GrassSled_HandleBar'] });
    expect(rig.state.attachedMountNames).toEqual(['SM_GrassSled_HandleBar']);
    expect(handlebar.parent).toBe(rig.foregroundGroup);
    const rig2 = new FpvRig({ camera, scene });
    rig2.activate();
    rig2.setPose({ position: new Vector3(0, 0, 0), yaw: 0, pitch: 0 });
    rig2.update(DT);
    rig2.dispose();
    expect(rig2.isActive).toBe(false);
    expect(rig2.foregroundGroup.parent).toBeNull();
    rig.dispose();
    expect(handlebar.parent).not.toBe(rig.foregroundGroup);
  });
});
