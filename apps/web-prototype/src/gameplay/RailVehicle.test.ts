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
import { SuppressScope } from '@island/core/states';
import type { PlayerController } from '../physics/PlayerController';
import { GameEventBus } from './GameEventBus';
import {
  GAMEPLAY_EVENTS,
  type CoasterRideEndedEvent,
  type CoasterRideStartedEvent,
  type CoasterStationStopEvent,
  type CoasterViewChangedEvent,
} from './gameEvents';
import {
  RailVehicle,
  TRACK_COASTER_CONFIG,
  TRACK_COASTER_JSON_TEXT,
  parseTrackCoasterConfig,
  type TrackCoasterConfig,
} from './RailVehicle';

const DT = 1 / 30;

function createTestConfig(overrides: Partial<TrackCoasterConfig> = {}): TrackCoasterConfig {
  return {
    version: 1,
    closed: true,
    points: [
      [28, 6, -6],
      [36, 4, -14],
      [30, 2, -22],
      [16, 1.5, -18],
      [10, 2, -10],
      [18, 3, -4],
    ],
    maxSpeed: 9,
    cruiseSpeed: 3,
    minSpeed: 1,
    gravityFactor: 1,
    drag: 0.05,
    brakeDecel: 8,
    stationStopIndices: [0],
    stationDwellSec: 0.12,
    ...overrides,
  };
}

function createRailSetup(config: TrackCoasterConfig = createTestConfig()) {
  const scene = new Group();
  const poppy = new Group();
  poppy.name = 'SK_Poppy';
  scene.add(poppy);
  const car = new Group();
  car.name = 'SM_CoasterCar';
  car.position.set(28, 0.95, -6.2);
  const body = new Mesh(new BoxGeometry(2.8, 0.8, 1.8), new MeshBasicMaterial());
  body.name = 'SM_CoasterCar_Body';
  body.position.y = 0.35;
  car.add(body);
  const safety = new Group();
  safety.name = 'SM_Coaster_SafetyBar';
  safety.position.set(0, 0.95, -0.15);
  const bar = new Mesh(new BoxGeometry(1.8, 0.1, 0.12), new MeshBasicMaterial());
  bar.name = 'SM_Coaster_SafetyBar_Bar';
  safety.add(bar);
  car.add(safety);
  scene.add(car);
  const camera = new PerspectiveCamera(65, 16 / 9, 0.1, 2000);
  scene.add(camera);
  const eventBus = new GameEventBus();
  const suppressScope = new SuppressScope();
  const fpvRig = new FpvRig({ camera, scene, eventBus, rigId: 'coaster' });
  const teleport = vi.fn();
  const playerController = { teleport } as unknown as PlayerController;
  const vehicle = new RailVehicle({
    scene,
    camera,
    fpvRig,
    eventBus,
    suppressScope,
    playerController,
    config,
  });
  return {
    scene,
    poppy,
    car,
    safety,
    camera,
    eventBus,
    suppressScope,
    fpvRig,
    vehicle,
    teleport,
  };
}

describe('track_coaster.json', () => {
  it('parses the shared closed-loop track configuration', () => {
    expect(TRACK_COASTER_CONFIG.version).toBe(1);
    expect(TRACK_COASTER_CONFIG.closed).toBe(true);
    expect(TRACK_COASTER_CONFIG.points.length).toBeGreaterThanOrEqual(8);
    expect(TRACK_COASTER_CONFIG.points[0]).toEqual([28, 1.3, -6]);
    expect(TRACK_COASTER_CONFIG.maxSpeed).toBe(15);
    expect(TRACK_COASTER_CONFIG.cruiseSpeed).toBe(5);
    expect(TRACK_COASTER_CONFIG.minSpeed).toBe(2);
    expect(TRACK_COASTER_CONFIG.gravityFactor).toBe(1);
    expect(TRACK_COASTER_CONFIG.stationStopIndices).toEqual([0]);
    expect(TRACK_COASTER_CONFIG.stationDwellSec).toBe(2.5);
  });

  it('rejects malformed track configs', () => {
    const raw = JSON.parse(TRACK_COASTER_JSON_TEXT) as Record<string, unknown>;
    expect(() => parseTrackCoasterConfig('{bad')).toThrow(/invalid JSON/);
    expect(() => parseTrackCoasterConfig('[]')).toThrow(/root must be an object/);
    expect(() => parseTrackCoasterConfig(JSON.stringify({ ...raw, closed: 'yes' }))).toThrow(
      /closed must be a boolean/,
    );
    expect(() =>
      parseTrackCoasterConfig(JSON.stringify({ ...raw, points: [[0, 0, 0]] })),
    ).toThrow(/points needs at least 3/);
    expect(() =>
      parseTrackCoasterConfig(JSON.stringify({ ...raw, points: [[0, 0, 'x'], [1, 0, 0], [2, 0, 0]] })),
    ).toThrow(/points\[0\]/);
    expect(() => parseTrackCoasterConfig(JSON.stringify({ ...raw, maxSpeed: 2, cruiseSpeed: 5 }))).toThrow(
      /minSpeed <= cruiseSpeed <= maxSpeed/,
    );
    expect(() => parseTrackCoasterConfig(JSON.stringify({ ...raw, brakeDecel: 0 }))).toThrow(
      /invalid gravity/,
    );
    expect(() => parseTrackCoasterConfig(JSON.stringify({ ...raw, stationDwellSec: -1 }))).toThrow(
      /invalid gravity/,
    );
    expect(() =>
      parseTrackCoasterConfig(JSON.stringify({ ...raw, stationStopIndices: [] })),
    ).toThrow(/stationStopIndices must be a non-empty array/);
    expect(() =>
      parseTrackCoasterConfig(JSON.stringify({ ...raw, stationStopIndices: [99] })),
    ).toThrow(/out-of-range/);
    expect(() =>
      parseTrackCoasterConfig(JSON.stringify({ ...raw, stationStopIndices: [0, 0] })),
    ).toThrow(/duplicate/);
  });
});

describe('RailVehicle', () => {
  it('runs a full closed-loop ride, slows for the station, stops accurately and cleans up', () => {
    const setup = createRailSetup();
    const started: CoasterRideStartedEvent[] = [];
    const stops: CoasterStationStopEvent[] = [];
    const ended: CoasterRideEndedEvent[] = [];
    const views: CoasterViewChangedEvent[] = [];
    setup.eventBus.on<CoasterRideStartedEvent>(GAMEPLAY_EVENTS.coasterRideStarted, (event) =>
      started.push(event),
    );
    setup.eventBus.on<CoasterStationStopEvent>(GAMEPLAY_EVENTS.coasterStationStop, (event) =>
      stops.push(event),
    );
    setup.eventBus.on<CoasterRideEndedEvent>(GAMEPLAY_EVENTS.coasterRideEnded, (event) =>
      ended.push(event),
    );
    setup.eventBus.on<CoasterViewChangedEvent>(GAMEPLAY_EVENTS.coasterViewChanged, (event) =>
      views.push(event),
    );

    expect(setup.vehicle.lengthM).toBeGreaterThan(10);
    const track = setup.scene.getObjectByName('SM_Coaster_Track') as Mesh | undefined;
    expect(track?.isMesh).toBe(true);
    expect(track?.geometry.getAttribute('position').count).toBeGreaterThan(0);
    expect(setup.scene.getObjectByName('SM_Coaster_Track')).toBe(setup.vehicle.trackObject);

    expect(setup.vehicle.canBoard(new Vector3(0, 0, 0))).toBe(false);
    expect(setup.vehicle.tryBoard(new Vector3(0, 0, 0))).toBe(false);
    expect(setup.vehicle.isRiding).toBe(false);

    const playerOnPlatform = new Vector3(28.4, 0.7, -5.5);
    expect(setup.vehicle.canBoard(playerOnPlatform)).toBe(true);
    expect(setup.vehicle.tryBoard(playerOnPlatform)).toBe(true);
    expect(setup.vehicle.isRiding).toBe(true);
    expect(setup.suppressScope.isActive()).toBe(true);
    expect(setup.suppressScope.countOf('coaster')).toBe(1);
    expect(setup.fpvRig.isActive).toBe(true);
    expect(setup.fpvRig.isFirstPerson).toBe(true);
    expect(setup.poppy.visible).toBe(false);
    expect(setup.safety.parent).toBe(setup.fpvRig.foregroundGroup);
    expect(started).toHaveLength(1);
    expect(started[0]?.maxSpeed).toBe(9);
    expect(started[0]?.stationIndex).toBe(0);

    let minSpeedSeen = Number.POSITIVE_INFINITY;
    let maxSpeedSeen = 0;
    let minFov = 99;
    let maxFov = 0;
    let sawDocking = false;
    let sawDocked = false;
    let maxCarY = -Infinity;
    let frames = 0;
    for (; frames < 4000 && setup.vehicle.isRiding; frames += 1) {
      setup.vehicle.update(DT, {});
      const state = setup.vehicle.state;
      if (state.phase === 'riding') {
        expect(state.speed).toBeGreaterThanOrEqual(1 - 1e-6);
        expect(state.speed).toBeLessThanOrEqual(9 + 1e-6);
      }
      if (state.phase === 'docking') {
        sawDocking = true;
        expect(state.speed).toBeLessThanOrEqual(9 + 1e-6);
      }
      if (state.phase === 'docked') sawDocked = true;
      minSpeedSeen = Math.min(minSpeedSeen, state.speed);
      maxSpeedSeen = Math.max(maxSpeedSeen, state.speed);
      minFov = Math.min(minFov, state.fovDeg);
      maxFov = Math.max(maxFov, state.fovDeg);
      expect(state.fovDeg).toBeGreaterThanOrEqual(60);
      expect(state.fovDeg).toBeLessThanOrEqual(70);
      expect(Math.abs(setup.fpvRig.state.rollDeg)).toBeLessThanOrEqual(8 + 1e-6);
      maxCarY = Math.max(maxCarY, setup.car.position.y);
      if (setup.vehicle.isRiding) {
        expect(setup.safety.parent).toBe(setup.fpvRig.foregroundGroup);
      }
    }
    expect(frames).toBeLessThan(4000);
    expect(setup.vehicle.isRiding).toBe(false);
    expect(sawDocking).toBe(true);
    expect(sawDocked).toBe(true);
    expect(minSpeedSeen).toBeLessThanOrEqual(2);
    // 下坡加速：最大速度明显高于起始巡航速度，但不超过 maxSpeed
    expect(maxSpeedSeen).toBeGreaterThan(3.5);
    expect(maxSpeedSeen).toBeLessThanOrEqual(9 + 1e-6);
    expect(minFov).toBeGreaterThanOrEqual(60);
    expect(maxFov).toBeLessThanOrEqual(70);
    expect(maxCarY).toBeGreaterThan(1);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toEqual({
      stationIndex: 0,
      lapCount: 1,
      dwellSec: 0.12,
      cheer: true,
    });
    expect(ended).toHaveLength(1);
    expect(ended[0]).toEqual({ stationIndex: 0, lapCount: 1, exitedEarly: false });
    expect(setup.suppressScope.isActive()).toBe(false);
    expect(setup.suppressScope.countOf('coaster')).toBe(0);
    expect(setup.fpvRig.isActive).toBe(false);
    expect(setup.poppy.visible).toBe(true);
    expect(setup.safety.parent).toBe(setup.car);
    expect(setup.teleport).toHaveBeenCalledTimes(1);
    expect(setup.teleport).toHaveBeenCalledWith(28.4, 0.7, -6.4);
    // 到站精准停靠在 0 号站点（28, 6, -6）+ 车厢偏移 0.15
    expect(setup.car.position.x).toBeCloseTo(28, 1);
    expect(setup.car.position.z).toBeCloseTo(-6, 1);
    expect(setup.car.position.y).toBeCloseTo(6.15, 1);
    expect(views).toHaveLength(0);

    setup.vehicle.dispose();
    expect(setup.scene.getObjectByName('SM_Coaster_Track')).toBeUndefined();
    // 复用现有车厢时 dispose 还原其原始变换
    expect(setup.car.position.x).toBeCloseTo(28, 6);
    expect(setup.car.position.y).toBeCloseTo(0.95, 6);
    expect(setup.car.position.z).toBeCloseTo(-6.2, 6);
    setup.fpvRig.dispose();
  });

  it('toggles view mid-ride, keeps sliding, and allows early exit without penalties', () => {
    const setup = createRailSetup();
    const views: CoasterViewChangedEvent[] = [];
    const ended: CoasterRideEndedEvent[] = [];
    setup.eventBus.on<CoasterViewChangedEvent>(GAMEPLAY_EVENTS.coasterViewChanged, (event) =>
      views.push(event),
    );
    setup.eventBus.on<CoasterRideEndedEvent>(GAMEPLAY_EVENTS.coasterRideEnded, (event) =>
      ended.push(event),
    );
    setup.vehicle.start();
    for (let frame = 0; frame < 30; frame += 1) setup.vehicle.update(DT, {});
    expect(setup.vehicle.state.phase).toBe('riding');

    setup.vehicle.update(DT, { toggleViewPressed: true });
    expect(setup.vehicle.state.firstPerson).toBe(false);
    expect(setup.fpvRig.state.firstPerson).toBe(false);
    expect(setup.vehicle.state.phase).not.toBe('idle');
    expect(setup.suppressScope.isActive()).toBe(true);
    // 切到第三人称后安全压杆归还车厢，仍随车厢移动
    expect(setup.safety.parent).toBe(setup.car);
    for (let frame = 0; frame < 30; frame += 1) setup.vehicle.update(DT, {});
    expect(setup.fpvRig.state.transitionProgress).toBe(1);
    expect(setup.fpvRig.state.foregroundVisible).toBe(false);
    expect(views).toHaveLength(1);
    expect(views[0]?.firstPerson).toBe(false);

    // 切回第一人称
    setup.vehicle.update(DT, { toggleViewPressed: true });
    expect(setup.vehicle.state.firstPerson).toBe(true);
    expect(setup.safety.parent).toBe(setup.fpvRig.foregroundGroup);
    expect(views).toHaveLength(2);
    expect(views[1]?.firstPerson).toBe(true);

    // 途中主动退出：无惩罚、无 stationStop，直接结束
    setup.vehicle.update(DT, { interactPressed: true });
    expect(setup.vehicle.isRiding).toBe(false);
    expect(setup.suppressScope.isActive()).toBe(false);
    expect(setup.fpvRig.isActive).toBe(false);
    expect(setup.poppy.visible).toBe(true);
    expect(setup.safety.parent).toBe(setup.car);
    expect(ended).toHaveLength(1);
    expect(ended[0]?.exitedEarly).toBe(true);
    expect(endExitCount(setup.teleport)).toBe(1);

    // 可再次上车并主动 exitRide()
    expect(setup.vehicle.tryBoard(new Vector3(28.4, 0.7, -6.2))).toBe(true);
    setup.vehicle.update(DT, {});
    setup.vehicle.exitRide();
    setup.vehicle.exitRide();
    expect(setup.vehicle.isRiding).toBe(false);
    expect(ended).toHaveLength(2);
    setup.vehicle.dispose();
    setup.fpvRig.dispose();
  });

  it('stops at intermediate station stops, resumes and completes the full lap', () => {
    const setup = createRailSetup(
      createTestConfig({ stationStopIndices: [0, 2], stationDwellSec: 0.08 }),
    );
    const stops: CoasterStationStopEvent[] = [];
    const ended: CoasterRideEndedEvent[] = [];
    setup.eventBus.on<CoasterStationStopEvent>(GAMEPLAY_EVENTS.coasterStationStop, (event) =>
      stops.push(event),
    );
    setup.eventBus.on<CoasterRideEndedEvent>(GAMEPLAY_EVENTS.coasterRideEnded, (event) =>
      ended.push(event),
    );
    setup.vehicle.start();
    let frames = 0;
    for (; frames < 6000 && setup.vehicle.isRiding; frames += 1) {
      setup.vehicle.update(DT, {});
    }
    expect(frames).toBeLessThan(6000);
    // 先到中间站（index 2，lap 0），再到起点站（index 0，lap 1）结束
    expect(stops.map((stop) => stop.stationIndex)).toEqual([2, 0]);
    expect(stops.map((stop) => stop.lapCount)).toEqual([0, 1]);
    expect(stops.every((stop) => stop.cheer)).toBe(true);
    expect(ended).toHaveLength(1);
    expect(ended[0]).toEqual({ stationIndex: 0, lapCount: 1, exitedEarly: false });
    expect(setup.vehicle.state.stationIndex).toBe(0);
    setup.vehicle.dispose();
    setup.fpvRig.dispose();
  });

  it('creates and disposes a fallback car when the scene has none', () => {
    const scene = new Group();
    const poppy = new Group();
    poppy.name = 'SK_Poppy';
    scene.add(poppy);
    const camera = new PerspectiveCamera(65, 16 / 9, 0.1, 2000);
    scene.add(camera);
    const eventBus = new GameEventBus();
    const vehicle = new RailVehicle({
      scene,
      camera,
      eventBus,
      config: createTestConfig(),
      createTrackGeometry: false,
      hideObjectNames: ['SK_Poppy'],
      suppressScope: new SuppressScope(),
    });
    expect(vehicle.trackObject).toBeNull();
    const fallbackCar = scene.getObjectByName('SM_CoasterCar_Rail');
    expect(fallbackCar).toBeDefined();
    const fallbackSafety = scene.getObjectByName('SM_Coaster_SafetyBar');
    expect(fallbackSafety).toBeDefined();
    expect(vehicle.tryBoard(new Vector3(28.4, 0.7, -6.2))).toBe(true);
    expect(fallbackSafety?.parent).toBe(vehicle.fpvRig.foregroundGroup);
    for (let frame = 0; frame < 20; frame += 1) vehicle.update(DT, {});
    vehicle.dispose();
    expect(scene.getObjectByName('SM_CoasterCar_Rail')).toBeUndefined();
    expect(scene.getObjectByName('SM_Coaster_SafetyBar')).toBeUndefined();
    expect(vehicle.fpvRig.isActive).toBe(false);
    expect(poppy.visible).toBe(true);
    vehicle.dispose();
  });
});

function endExitCount(mock: ReturnType<typeof vi.fn>): number {
  return mock.mock.calls.length;
}
