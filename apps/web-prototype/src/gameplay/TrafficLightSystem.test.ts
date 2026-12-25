import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  SphereGeometry,
  Vector3,
} from 'three';
import { GameEventBus } from './GameEventBus';
import {
  GAMEPLAY_EVENTS,
  type TrafficCrossingRewardEvent,
  type TrafficGentleGuideEvent,
  type TrafficLightChangedEvent,
} from './gameEvents';
import { TrafficLightSystem } from './TrafficLightSystem';

const DT = 0.1;

function createScenario(options: ConstructorParameters<typeof TrafficLightSystem>[0] = {}) {
  const eventBus = new GameEventBus();
  const lights: TrafficLightChangedEvent[] = [];
  const guides: TrafficGentleGuideEvent[] = [];
  const rewards: TrafficCrossingRewardEvent[] = [];
  eventBus.on<TrafficLightChangedEvent>(GAMEPLAY_EVENTS.trafficLightChanged, (event) =>
    lights.push(event),
  );
  eventBus.on<TrafficGentleGuideEvent>(GAMEPLAY_EVENTS.trafficGentleGuide, (event) =>
    guides.push(event),
  );
  eventBus.on<TrafficCrossingRewardEvent>(GAMEPLAY_EVENTS.trafficCrossingReward, (event) =>
    rewards.push(event),
  );
  const system = new TrafficLightSystem({
    eventBus,
    redSec: 0.25,
    greenSec: 0.3,
    yellowSec: 0.15,
    ...options,
  });
  return { eventBus, system, lights, guides, rewards };
}

describe('TrafficLightSystem', () => {
  it('cycles red → green → yellow and emits light-changed events', () => {
    const { system, lights } = createScenario();
    expect(system.state.color).toBe('red');
    expect(system.isCrossingAllowed).toBe(false);
    system.update(0.1);
    expect(system.state.color).toBe('red');
    expect(system.state.remainingSec).toBeCloseTo(0.15, 6);
    expect(lights).toHaveLength(0);
    system.update(0.1);
    system.update(0.1); // 0.25s 吃完 → 绿灯
    expect(system.state.color).toBe('green');
    expect(system.state.crossingAllowed).toBe(true);
    expect(lights).toHaveLength(1);
    expect(lights[0]).toMatchObject({
      color: 'green',
      crossingAllowed: true,
    });
    expect(lights[0]?.message).toContain('绿灯');
    // 0.3s 绿灯 → 黄灯
    system.update(0.1);
    system.update(0.1);
    system.update(0.1);
    expect(system.state.color).toBe('yellow');
    expect(system.state.crossingAllowed).toBe(false);
    expect(lights).toHaveLength(2);
    // 0.15s 黄灯 → 红灯
    system.update(0.1);
    system.update(0.1);
    expect(system.state.color).toBe('red');
    expect(lights).toHaveLength(3);
    expect(lights.map((event) => event.color)).toEqual(['green', 'yellow', 'red']);
    expect(lights[2]?.crossingAllowed).toBe(false);
    system.dispose();
  });

  it('gently guides red-light walkers back to the sidewalk without penalties', () => {
    const { system, guides, rewards } = createScenario();
    // 从北侧踏入斑马线（红灯）
    system.update(DT, new Vector3(8.5, 0.2, 2.5));
    expect(guides).toHaveLength(1);
    expect(guides[0]).toEqual({
      message: expect.stringContaining('红灯'),
      npc: 'traffic_guard_placeholder',
      whistle: true,
      returnSide: 'north',
      returnToZ: 3.9,
    });
    expect(rewards).toHaveLength(0);
    expect(system.state.guideCount).toBe(1);
    expect(system.state.rewardCount).toBe(0);
    // 停留在斑马线内不会重复吹哨
    system.update(DT, new Vector3(8.5, 0.2, 1.0));
    expect(guides).toHaveLength(1);
    // 红灯穿越到对面离开：没有任何惩罚/奖励事件
    system.update(DT, new Vector3(8.5, 0.2, -3.2));
    expect(rewards).toHaveLength(0);
    expect(guides).toHaveLength(1);
    // 从南侧再次红灯进入 → 温和引导回南侧
    system.setColor('red', 10, false);
    system.update(DT, new Vector3(8.5, 0.2, -2.5));
    expect(guides).toHaveLength(2);
    expect(guides[1]).toMatchObject({
      whistle: true,
      returnSide: 'south',
      returnToZ: -3.9,
    });
    // 区域外（x 不在斑马线）不触发
    system.update(DT, new Vector3(3, 0.2, 1.0));
    system.update(DT, new Vector3(6.8, 0.2, 1.0));
    expect(guides).toHaveLength(2);
    system.dispose();
  });

  it('rewards green-light crossings with stars and a sticker, and ignores mid-crossing light changes', () => {
    const { system, rewards, guides } = createScenario();
    system.setColor('green', 5, false);
    // 北 → 南
    system.update(0.01, new Vector3(8.5, 0.2, 2.2));
    expect(system.state.pendingReward).toBe('north');
    system.update(0.01, new Vector3(8.5, 0.2, -3.1));
    expect(rewards).toHaveLength(1);
    expect(rewards[0]).toEqual({
      stars: 1,
      sticker: '绿灯小卫士',
      message: expect.stringContaining('绿灯'),
      direction: 'north',
    });
    expect(system.state.rewardCount).toBe(1);
    expect(system.state.pendingReward).toBeNull();
    expect(guides).toHaveLength(0);

    // 绿灯已进入斑马线，中途转红后到达对面仍奖励，不追溯吹哨
    system.update(0.01, new Vector3(8.5, 0.2, -2.2));
    system.setColor('red', 5, false);
    system.update(0.01, new Vector3(8.5, 0.2, 3.2));
    expect(guides).toHaveLength(0);
    expect(rewards).toHaveLength(2);
    expect(rewards[1]?.direction).toBe('south');

    // 绿灯折返回原侧不奖励
    system.setColor('green', 5, false);
    system.update(0.01, new Vector3(8.5, 0.2, 2.0));
    system.update(0.01, new Vector3(8.5, 0.2, 3.2));
    expect(rewards).toHaveLength(2);
    system.dispose();
  });

  it('treats yellow light as wait gently (no whistle) and never rewards', () => {
    const { system, guides, rewards } = createScenario({ initialColor: 'yellow' });
    system.update(0.01, new Vector3(8.5, 0.2, 2.0));
    expect(guides).toHaveLength(1);
    expect(guides[0]).toMatchObject({
      whistle: false,
      returnSide: 'north',
      npc: 'traffic_guard_placeholder',
    });
    expect(guides[0]?.message).toContain('黄灯');
    system.update(0.01, new Vector3(8.5, 0.2, -3.2));
    expect(rewards).toHaveLength(0);
    system.dispose();
  });

  it('synchronizes T08 lamp emissive intensities and zebra indicators', () => {
    const scene = new Group();
    const lampMaterials = {
      red: new MeshStandardMaterial({ name: 'M_RedLamp', emissive: 0xff0000, emissiveIntensity: 0.9 }),
      yellow: new MeshStandardMaterial({ name: 'M_YellowLamp', emissive: 0xffcc00, emissiveIntensity: 0.9 }),
      green: new MeshStandardMaterial({ name: 'M_GreenLamp', emissive: 0x00ff00, emissiveIntensity: 0.9 }),
    };
    const lampMeshes: Record<string, Mesh> = {};
    for (const [color, material] of Object.entries(lampMaterials)) {
      const mesh = new Mesh(new SphereGeometry(0.15, 8, 6), material);
      mesh.name = `SM_TrafficLight_Lamp${color[0]?.toUpperCase()}${color.slice(1)}`;
      scene.add(mesh);
      lampMeshes[color] = mesh;
    }
    const { system } = createScenario({ scene, initialColor: 'red' });
    expect(lampMaterials.red.emissiveIntensity).toBeGreaterThanOrEqual(1.4);
    expect(lampMaterials.green.emissiveIntensity).toBe(0.08);
    expect(lampMaterials.yellow.emissiveIntensity).toBe(0.08);
    const indicatorGroup = scene.getObjectByName('SM_ZebraCrossing_Lights');
    expect(indicatorGroup).toBeDefined();
    const north = scene.getObjectByName('SM_ZebraSignal_North') as Mesh;
    const south = scene.getObjectByName('SM_ZebraSignal_South') as Mesh;
    expect(north).toBeDefined();
    expect(south).toBeDefined();
    expect((north.material as MeshBasicMaterial).color.getHex()).toBe(0xff4d4f);
    expect((south.material as MeshBasicMaterial).color.getHex()).toBe(0xff4d4f);

    system.setColor('green', 3, false);
    expect(lampMaterials.green.emissiveIntensity).toBeGreaterThanOrEqual(1.4);
    expect(lampMaterials.red.emissiveIntensity).toBe(0.08);
    expect(lampMaterials.yellow.emissiveIntensity).toBe(0.08);
    expect((north.material as MeshBasicMaterial).color.getHex()).toBe(0x4be07a);
    expect((south.material as MeshBasicMaterial).color.getHex()).toBe(0x4be07a);

    system.setColor('yellow', 2, false);
    expect((north.material as MeshBasicMaterial).color.getHex()).toBe(0xffcc4d);
    expect(lampMaterials.yellow.emissiveIntensity).toBeGreaterThanOrEqual(1.4);

    system.dispose();
    expect(scene.getObjectByName('SM_ZebraCrossing_Lights')).toBeUndefined();
    expect(lampMaterials.red.emissiveIntensity).toBe(0.9);
    expect(lampMaterials.yellow.emissiveIntensity).toBe(0.9);
    expect(lampMaterials.green.emissiveIntensity).toBe(0.9);
    system.dispose();
    void lampMeshes;
  });

  it('validates timing and zone configuration', () => {
    expect(() => new TrafficLightSystem({ redSec: 0 })).toThrow(RangeError);
    expect(() => new TrafficLightSystem({ greenSec: Number.NaN })).toThrow(RangeError);
    expect(() => new TrafficLightSystem({ yellowSec: -1 })).toThrow(RangeError);
    expect(
      () => new TrafficLightSystem({ zone: { minX: 10, maxX: 7, minZ: -2, maxZ: 2 } }),
    ).toThrow(RangeError);
    // 无场景也必须可工作
    const system = new TrafficLightSystem({ eventBus: new GameEventBus() });
    system.update(0.1);
    expect(system.currentColor).toBe('red');
    system.dispose();
  });
});
