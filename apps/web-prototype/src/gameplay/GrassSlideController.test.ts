import { describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Vector3,
} from 'three';
import { FpvRig } from '../camera/FpvRig';
import { FPV_RIG_CONFIG } from '../camera/fpvRigConfig';
import { SuppressScope } from '@island/core/states';
import type { PlayerController } from '../physics/PlayerController';
import { GameEventBus } from './GameEventBus';
import {
  GAMEPLAY_EVENTS,
  type GrassSlideBoostChangedEvent,
  type GrassSlideEndedEvent,
  type GrassSlideStartedEvent,
} from './gameEvents';
import { GrassSlideController } from './GrassSlideController';

const DT = 1 / 60;
const ZERO_INPUT = { moveX: 0, toggleViewPressed: false, interactPressed: false };

function createSlideSetup() {
  const scene = new Group();
  const poppy = new Group();
  poppy.name = 'SK_Poppy';
  const hands = new Group();
  hands.name = 'SK_Poppy_HandsMount';
  poppy.add(hands);
  const sled = new Group();
  sled.name = 'SM_GrassSled';
  const handlebar = new Group();
  handlebar.name = 'SM_GrassSled_HandleBar';
  handlebar.add(new Mesh(new BoxGeometry(0.2, 0.2, 0.2), new MeshBasicMaterial()));
  sled.add(handlebar);
  scene.add(poppy, sled);
  const camera = new PerspectiveCamera(65, 16 / 9, 0.1, 1000);
  scene.add(camera);
  const eventBus = new GameEventBus();
  const suppressScope = new SuppressScope();
  const fpvRig = new FpvRig({ camera, scene, eventBus, rigId: 'grassSlide' });
  const teleport = vi.fn();
  const playerController = { teleport } as unknown as PlayerController;
  const controller = new GrassSlideController({
    scene,
    camera,
    fpvRig,
    eventBus,
    suppressScope,
    playerController,
  });
  return {
    scene,
    camera,
    eventBus,
    suppressScope,
    fpvRig,
    poppy,
    hands,
    sled,
    handlebar,
    controller,
    teleport,
  };
}

describe('GrassSlideController', () => {
  it('starts only near the hilltop point, enters SuppressScope and runs a full slide', () => {
    const setup = createSlideSetup();
    const started: GrassSlideStartedEvent[] = [];
    const ended: GrassSlideEndedEvent[] = [];
    setup.eventBus.on<GrassSlideStartedEvent>(GAMEPLAY_EVENTS.grassSlideStarted, (event) =>
      started.push(event),
    );
    setup.eventBus.on<GrassSlideEndedEvent>(GAMEPLAY_EVENTS.grassSlideEnded, (event) =>
      ended.push(event),
    );

    expect(setup.controller.canStart(new Vector3(0, 0, 0))).toBe(false);
    expect(setup.controller.tryStart(new Vector3(0, 0, 0))).toBe(false);
    expect(setup.suppressScope.isActive()).toBe(false);

    const onExit = vi.fn();
    // 重新建一个带 onExit 的控制器不可行（同一 setup），直接检查状态与 teleport 即可
    const nearStart = new Vector3(18.8, 9.4, -17.1);
    expect(setup.controller.canStart(nearStart)).toBe(true);
    expect(setup.controller.tryStart(nearStart)).toBe(true);
    expect(setup.controller.isSliding).toBe(true);
    expect(setup.suppressScope.isActive()).toBe(true);
    expect(setup.suppressScope.countOf('grassSlide')).toBe(1);
    expect(setup.fpvRig.isActive).toBe(true);
    expect(setup.fpvRig.isFirstPerson).toBe(true);
    expect(setup.poppy.visible).toBe(false);
    expect(setup.sled.visible).toBe(false);
    expect(setup.hands.parent).toBe(setup.fpvRig.foregroundGroup);
    expect(setup.handlebar.parent).toBe(setup.fpvRig.foregroundGroup);
    expect(started).toHaveLength(1);
    expect(started[0]?.mountNames).toEqual([
      FPV_RIG_CONFIG.foregroundMounts.grassSlideHands,
      FPV_RIG_CONFIG.foregroundMounts.grassSlideBar,
    ]);

    let sawBoostlessSpeed = 0;
    let maxRoll = 0;
    let minFov = 99;
    let maxFov = 0;
    for (let frame = 0; frame < 900 && setup.controller.isSliding; frame += 1) {
      setup.controller.update(DT, ZERO_INPUT);
      const state = setup.controller.state;
      minFov = Math.min(minFov, state.fovDeg);
      maxFov = Math.max(maxFov, state.fovDeg);
      maxRoll = Math.max(maxRoll, Math.abs(state.rollDeg));
      sawBoostlessSpeed = Math.max(sawBoostlessSpeed, state.speed);
      expect(state.fovDeg).toBeGreaterThanOrEqual(60);
      expect(state.fovDeg).toBeLessThanOrEqual(70);
      expect(Math.abs(state.rollDeg)).toBeLessThanOrEqual(8 + 1e-6);
    }
    expect(setup.controller.isSliding).toBe(false);
    expect(sawBoostlessSpeed).toBeGreaterThan(3);
    expect(sawBoostlessSpeed).toBeLessThanOrEqual(13.0001);
    expect(minFov).toBeGreaterThanOrEqual(60);
    expect(maxFov).toBeLessThanOrEqual(70);
    expect(maxFov).toBeGreaterThan(65); // 速度提升使 FOV 平滑增大但仍被锁在 70 内
    expect(maxRoll).toBeLessThanOrEqual(8);
    expect(setup.suppressScope.isActive()).toBe(false);
    expect(setup.suppressScope.countOf('grassSlide')).toBe(0);
    expect(setup.fpvRig.isActive).toBe(false);
    expect(setup.poppy.visible).toBe(true);
    expect(setup.sled.visible).toBe(true);
    expect(setup.hands.parent).toBe(setup.poppy);
    expect(setup.handlebar.parent).toBe(setup.sled);
    expect(setup.teleport).toHaveBeenCalledTimes(1);
    expect(setup.teleport).toHaveBeenCalledWith(26.8, 0.7, -6.9);
    expect(ended).toHaveLength(1);
    expect(ended[0]?.reason).toBe('stopped');
    expect(ended[0]?.distanceM).toBeGreaterThan(10);
    expect(ended[0]?.peakSpeed).toBeGreaterThan(3);
    expect(setup.camera.getObjectByName('SM_GrassSlide_FpvEffects')).toBeUndefined();
    setup.controller.dispose();
    onExit.mockClear();
  });

  it('supports steering roll clamp, view toggle, bento boost and early exit', () => {
    const setup = createSlideSetup();
    const boosted: GrassSlideBoostChangedEvent[] = [];
    const ended: GrassSlideEndedEvent[] = [];
    const viewEvents: unknown[] = [];
    setup.eventBus.on<GrassSlideBoostChangedEvent>(
      GAMEPLAY_EVENTS.grassSlideBoostChanged,
      (event) => boosted.push(event),
    );
    setup.eventBus.on<GrassSlideEndedEvent>(GAMEPLAY_EVENTS.grassSlideEnded, (event) =>
      ended.push(event),
    );
    setup.eventBus.on(GAMEPLAY_EVENTS.fpvViewChanged, (event) => viewEvents.push(event));

    setup.controller.start();
    setup.controller.setBentoBoost(true);
    expect(setup.controller.state.boostActive).toBe(true);
    expect(boosted).toHaveLength(1);
    expect(boosted[0]).toEqual({ active: true, source: 'bento' });

    let sawRainbow = false;
    let maxLateral = 0;
    for (let frame = 0; frame < 120; frame += 1) {
      setup.controller.update(DT, {
        moveX: 1,
        toggleViewPressed: false,
        interactPressed: false,
      });
      const state = setup.controller.state;
      expect(Math.abs(state.rollDeg)).toBeLessThanOrEqual(FPV_RIG_CONFIG.maxRollDeg + 1e-6);
      maxLateral = Math.max(maxLateral, Math.abs(state.lateralOffsetM));
      const trail = setup.camera.getObjectByName('SM_GrassSlide_RainbowTrail') as
        | { visible?: boolean }
        | undefined;
      if (trail?.visible) sawRainbow = true;
    }
    // 转向产生倾角与横向偏移，但被钳制在配置阈值与轨道宽度内
    expect(Math.abs(setup.controller.state.rollDeg)).toBeGreaterThan(2);
    expect(maxLateral).toBeGreaterThan(0.2);
    expect(maxLateral).toBeLessThanOrEqual(1.1501);
    expect(sawRainbow).toBe(true);
    expect(setup.controller.state.peakSpeed).toBeGreaterThan(0);
    expect(setup.controller.state.speed).toBeLessThanOrEqual(13 * 1.32 + 0.001);

    // 一键切第三人称：继续滑行、FpvRig 过渡到车外，前景挂点归还场景
    setup.controller.update(DT, {
      moveX: 0,
      toggleViewPressed: true,
      interactPressed: false,
    });
    expect(setup.controller.state.firstPerson).toBe(false);
    expect(setup.fpvRig.state.firstPerson).toBe(false);
    expect(setup.controller.state.sliding).toBe(true);
    expect(setup.suppressScope.isActive()).toBe(true);
    for (let frame = 0; frame < 30; frame += 1) {
      setup.controller.update(DT, ZERO_INPUT);
    }
    expect(setup.fpvRig.state.transitionProgress).toBe(1);
    expect(setup.fpvRig.state.foregroundVisible).toBe(false);
    expect(setup.handlebar.parent).toBe(setup.sled);
    expect(viewEvents.length).toBeGreaterThanOrEqual(2);

    // 途中主动退出：释放 SuppressScope、恢复角色、传送至坡脚、FpvRig 关闭
    setup.controller.update(DT, {
      moveX: 0,
      toggleViewPressed: false,
      interactPressed: true,
    });
    expect(setup.controller.isSliding).toBe(false);
    expect(setup.suppressScope.isActive()).toBe(false);
    expect(setup.fpvRig.isActive).toBe(false);
    expect(setup.poppy.visible).toBe(true);
    expect(setup.sled.visible).toBe(true);
    expect(setup.hands.parent).toBe(setup.poppy);
    expect(setup.handlebar.parent).toBe(setup.sled);
    expect(setup.teleport).toHaveBeenCalledTimes(1);
    expect(ended).toHaveLength(1);
    expect(ended[0]?.reason).toBe('exited');
    expect(setup.camera.getObjectByName('SM_GrassSlide_FpvEffects')).toBeUndefined();

    // 再次开始并调用 exitSlide() 也能干净退出；重复退出无副作用
    setup.controller.start();
    expect(setup.suppressScope.isActive()).toBe(true);
    setup.controller.exitSlide();
    setup.controller.exitSlide();
    expect(setup.controller.isSliding).toBe(false);
    expect(setup.suppressScope.isActive()).toBe(false);
    expect(ended).toHaveLength(2);

    setup.controller.setBentoBoost(false);
    expect(boosted).toHaveLength(2);
    setup.controller.dispose();
    setup.controller.dispose();
    setup.fpvRig.dispose();
  });

  it('cleans up an in-progress slide on dispose', () => {
    const setup = createSlideSetup();
    setup.controller.start();
    expect(setup.suppressScope.isActive()).toBe(true);
    setup.controller.dispose();
    expect(setup.controller.isSliding).toBe(false);
    expect(setup.suppressScope.isActive()).toBe(false);
    expect(setup.fpvRig.isActive).toBe(false);
    expect(setup.poppy.visible).toBe(true);
    expect(setup.sled.visible).toBe(true);
  });
});
