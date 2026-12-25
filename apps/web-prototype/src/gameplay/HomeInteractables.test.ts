import { describe, expect, it } from 'vitest';
import { Group, Points, Vector3 } from 'three';
import {
  LifeStateMachine,
  LIFE_EVENTS,
  SuppressScope,
  type LifePresentationEvent,
} from '@island/core/states';
import { GameEventBus } from './GameEventBus';
import {
  GAMEPLAY_EVENTS,
  type HomeInteractEvent,
  type HomeOutfitChangedEvent,
  type HomePuddleRainbowEvent,
} from './gameEvents';
import { HomeInteractables } from './HomeInteractables';

const DT = 0.05;

function createHome(options: { withScene?: boolean } = {}) {
  const eventBus = new GameEventBus();
  const suppressScope = new SuppressScope();
  const scene = options.withScene === false ? null : new Group();
  const lifeMachine = new LifeStateMachine({
    eventBus,
    suppressScope,
    lowThresholdRatio: 0.3,
    initialSatiety: 0.1,
    initialEnergy: 0.12,
  });
  const outfitEvents: HomeOutfitChangedEvent[] = [];
  const rainbowEvents: HomePuddleRainbowEvent[] = [];
  const interactEvents: HomeInteractEvent[] = [];
  const lifeEvents: LifePresentationEvent[] = [];
  eventBus.on<HomeOutfitChangedEvent>(GAMEPLAY_EVENTS.homeOutfitChanged, (event) =>
    outfitEvents.push(event),
  );
  eventBus.on<HomePuddleRainbowEvent>(GAMEPLAY_EVENTS.homePuddleRainbow, (event) =>
    rainbowEvents.push(event),
  );
  eventBus.on<HomeInteractEvent>(GAMEPLAY_EVENTS.homeInteract, (event) =>
    interactEvents.push(event),
  );
  eventBus.on<LifePresentationEvent>(LIFE_EVENTS.presentation, (event) => lifeEvents.push(event));
  const home = new HomeInteractables({
    eventBus,
    suppressScope,
    lifeStateMachine: lifeMachine,
    scene,
    initialOutfit: 'sunny',
  });
  return {
    eventBus,
    suppressScope,
    lifeMachine,
    home,
    outfitEvents,
    rainbowEvents,
    interactEvents,
    lifeEvents,
  };
}

describe('HomeInteractables', () => {
  it('toggles sunny / rainy outfit with rain boots and emits events', () => {
    const setup = createHome();
    expect(setup.home.outfitValue).toBe('sunny');
    expect(setup.home.rainBoots).toBe(false);
    setup.home.interact('wardrobe');
    expect(setup.home.outfitValue).toBe('rainy');
    expect(setup.home.rainBoots).toBe(true);
    expect(setup.home.state).toMatchObject({ outfit: 'rainy', rainBoots: true });
    expect(setup.outfitEvents).toHaveLength(1);
    expect(setup.outfitEvents[0]).toMatchObject({
      outfit: 'rainy',
      rainBoots: true,
    });
    expect(setup.outfitEvents[0]?.message).toContain('雨鞋');
    expect(setup.interactEvents).toHaveLength(1);
    expect(setup.interactEvents[0]).toMatchObject({ kind: 'wardrobe' });

    setup.home.interact('wardrobe');
    expect(setup.home.outfitValue).toBe('sunny');
    expect(setup.home.rainBoots).toBe(false);
    expect(setup.outfitEvents).toHaveLength(2);
    expect(setup.outfitEvents[1]).toMatchObject({ outfit: 'sunny', rainBoots: false });
    setup.home.dispose();
  });

  it('finds nearby facilities and reacts to interactPressed only in range', () => {
    const setup = createHome();
    expect(setup.home.findNearby(new Vector3(0, 0, 0))).toBeNull();
    expect(setup.home.findNearby(new Vector3(-18.4, 0.5, 5.3))).toBe('wardrobe');
    expect(setup.home.findNearby(new Vector3(-21.4, 0.5, 5.5))).toBe('meal');
    expect(setup.home.findNearby(new Vector3(-24.2, 0.5, 5.5))).toBe('rest');
    expect(setup.home.tryInteract(new Vector3(0, 0, 0))).toBeNull();
    expect(setup.home.tryInteract(new Vector3(-18.4, 0.5, 5.3))).toBe('wardrobe');
    expect(setup.home.outfitValue).toBe('rainy');

    // update 距离外按交互无效果
    setup.home.update(DT, new Vector3(0, 0, 0), { interactPressed: true });
    expect(setup.interactEvents).toHaveLength(1);
    // 餐桌旁按交互 → meal
    setup.home.update(DT, new Vector3(-21.4, 0.5, 5.5), { interactPressed: true });
    expect(setup.interactEvents).toHaveLength(2);
    expect(setup.interactEvents[1]).toMatchObject({ kind: 'meal', lifeDirective: 'full_halo' });
    setup.home.dispose();
  });

  it('triggers rainbow particles only when wearing rain boots in a puddle', () => {
    const setup = createHome();
    const puddle = new Vector3(-15.5, 0.2, 4.3);
    // 晴天踩水坑不触发
    setup.home.update(DT, puddle);
    expect(setup.rainbowEvents).toHaveLength(0);
    expect(setup.home.state.rainbowBursts).toBe(0);

    // 换雨鞋后仍在坑里 → 下一帧触发一次
    setup.home.interact('wardrobe');
    setup.home.update(DT, puddle);
    expect(setup.rainbowEvents).toHaveLength(1);
    expect(setup.rainbowEvents[0]).toEqual({
      outfit: 'rainy',
      message: expect.stringContaining('彩虹'),
      sparkle: true,
      rainbow: true,
    });
    expect(setup.home.state.rainbowBursts).toBe(1);
    const points = (setup.home as unknown as { scene: Group }).scene.getObjectByName(
      'SM_RainbowParticles',
    ) as Points | undefined;
    expect(points?.isPoints).toBe(true);
    expect(points?.visible).toBe(true);
    const material = points?.material as { opacity: number };
    expect(material.opacity).toBeGreaterThan(0);

    // 持续站在水坑里不重复触发
    for (let frame = 0; frame < 10; frame += 1) {
      setup.home.update(DT, puddle);
    }
    expect(setup.rainbowEvents).toHaveLength(1);
    // 等粒子生命周期结束自动隐藏
    for (let frame = 0; frame < 20; frame += 1) {
      setup.home.update(DT, puddle);
    }
    expect(points?.visible).toBe(false);

    // 离开再进入 → 第二次触发
    setup.home.update(DT, new Vector3(-30, 0.2, 0));
    setup.home.update(DT, puddle);
    expect(setup.rainbowEvents).toHaveLength(2);
    expect(setup.home.state.rainbowBursts).toBe(2);

    // 换回晴天 + 离开再进入 → 不触发
    setup.home.interact('wardrobe');
    setup.home.update(DT, new Vector3(-30, 0.2, 0));
    setup.home.update(DT, puddle);
    expect(setup.rainbowEvents).toHaveLength(2);
    setup.home.dispose();
  });

  it('replenishes hidden satiety/energy via LifeStateMachine and emits full_halo', () => {
    const setup = createHome();
    expect(setup.lifeMachine.getPresentation().mood).toBe('low_both');
    // 静默作用域激活时，正向满格恢复事件仍应发出
    setup.suppressScope.enter('slide');
    setup.home.interact('meal');
    expect(setup.lifeEvents).toHaveLength(1);
    expect(setup.lifeEvents[0]).toEqual({ mood: 'replenished', directive: 'full_halo' });
    expect(setup.interactEvents[0]).toEqual({
      kind: 'meal',
      message: expect.stringContaining('便当'),
      lifeDirective: 'full_halo',
    });
    expect(setup.lifeMachine.getPresentation().mood).toBe('content');
    expect(JSON.stringify(setup.lifeEvents)).not.toContain('satiety');
    expect(JSON.stringify(setup.lifeEvents)).not.toContain('energy');
    setup.suppressScope.exit('slide');

    setup.home.interact('rest');
    expect(setup.lifeEvents).toHaveLength(2);
    expect(setup.lifeEvents[1]).toEqual({ mood: 'replenished', directive: 'full_halo' });
    expect(setup.interactEvents[1]).toMatchObject({ kind: 'rest', lifeDirective: 'full_halo' });
    setup.home.dispose();
  });

  it('creates puddle and rainbow visuals, cleans them up on dispose, and can run scene-less', () => {
    const setup = createHome();
    expect(setup.home.state.outfit).toBe('sunny');
    const scene = (setup.home as unknown as { scene: Group }).scene;
    expect(scene.getObjectByName('SM_Puddles')).toBeDefined();
    expect(scene.getObjectByName('SM_Puddle_01')).toBeDefined();
    expect(scene.getObjectByName('SM_Puddle_02')).toBeDefined();
    setup.home.dispose();
    expect(scene.getObjectByName('SM_Puddles')).toBeUndefined();
    expect(scene.getObjectByName('SM_RainbowParticles')).toBeUndefined();
    setup.home.dispose();
    setup.lifeMachine.dispose();

    // 无 scene、无外部 LifeStateMachine（内部按 safety_thresholds.json 自动创建）
    const eventBus = new GameEventBus();
    const lifeEvents: LifePresentationEvent[] = [];
    eventBus.on<LifePresentationEvent>(LIFE_EVENTS.presentation, (event) => lifeEvents.push(event));
    const headless = new HomeInteractables({ eventBus, suppressScope: new SuppressScope() });
    headless.interact('meal');
    expect(lifeEvents).toHaveLength(1);
    expect(lifeEvents[0]?.directive).toBe('full_halo');
    headless.dispose();
    expect(() => new HomeInteractables({ initialOutfit: 'rainy' })).not.toThrow();
  });
});
