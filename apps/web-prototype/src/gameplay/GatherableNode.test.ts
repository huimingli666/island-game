import { describe, expect, it } from 'vitest';
import { Group, Mesh, Points, Vector3 } from 'three';
import { GameEventBus } from './GameEventBus';
import {
  GAMEPLAY_EVENTS,
  type GatherableStateChangedEvent,
  type ItemCollectedEvent,
} from './gameEvents';
import { GatherableNode } from './GatherableNode';

function createNode(
  options: Partial<ConstructorParameters<typeof GatherableNode>[0]> = {},
) {
  const scene = new Group();
  const eventBus = new GameEventBus();
  const stateEvents: GatherableStateChangedEvent[] = [];
  const collectedEvents: ItemCollectedEvent[] = [];
  eventBus.on<GatherableStateChangedEvent>(
    GAMEPLAY_EVENTS.gatherableStateChanged,
    (event) => stateEvents.push(event),
  );
  eventBus.on<ItemCollectedEvent>(GAMEPLAY_EVENTS.itemCollected, (event) =>
    collectedEvents.push(event),
  );
  const node = new GatherableNode({
    scene,
    eventBus,
    nodeId: 'shell_01',
    itemType: 'shell',
    learningNodeId: 'math.counting.5',
    stars: 2,
    position: [5, 0, 5],
    digDurationSec: 0.3,
    revealDurationSec: 0.2,
    ...options,
  });
  return { scene, eventBus, node, stateEvents, collectedEvents };
}

function geometryFingerprint(mesh: Mesh): string {
  const attribute = mesh.geometry.getAttribute('position');
  let sum = 0;
  for (let index = 0; index < attribute.count; index += 1) {
    sum += attribute.getX(index) + attribute.getY(index) + attribute.getZ(index);
  }
  return `${attribute.count}:${sum.toFixed(4)}`;
}

describe('GatherableNode', () => {
  it('strictly follows Idle → Digging → Revealed → Collected with decal/particle visuals and item event', () => {
    const setup = createNode();
    const node = setup.node;
    const near = new Vector3(5.4, 0, 5.4);
    const far = new Vector3(0, 0, 0);
    expect(node.state).toBe('Idle');
    expect(node.canInteract(near)).toBe(true);
    expect(node.canInteract(far)).toBe(false);
    expect(node.snapshot).toMatchObject({
      nodeId: 'shell_01',
      itemType: 'shell',
      state: 'Idle',
      collectedCount: 0,
    });
    // 非法跳转必须抛错且状态不变
    expect(() => node.transitionTo('Revealed')).toThrow(/invalid transition Idle -> Revealed/);
    expect(() => node.transitionTo('Collected')).toThrow(/invalid transition/);
    expect(node.state).toBe('Idle');

    const group = setup.scene.getObjectByName('SM_Gatherable_shell_01') as Group;
    const mound = setup.scene.getObjectByName('SM_Gatherable_shell_01_Mound') as Mesh;
    const pit = setup.scene.getObjectByName('SM_Gatherable_shell_01_PitDecal') as Mesh;
    const item = setup.scene.getObjectByName('SM_Gatherable_shell_01_Item') as Mesh;
    const splash = setup.scene.getObjectByName('SM_Gatherable_shell_01_Splash') as Points;
    expect(group).toBeDefined();
    expect(mound.visible).toBe(true);
    expect(pit.visible).toBe(false);
    expect(item.visible).toBe(false);
    expect(splash.visible).toBe(false);
    const moundFingerprint = geometryFingerprint(mound);

    // 第一次交互 → Digging（贴花出现、沙堆隐藏、粒子飞溅）
    node.interact();
    expect(node.state).toBe('Digging');
    expect(setup.stateEvents).toHaveLength(1);
    expect(setup.stateEvents[0]).toMatchObject({
      nodeId: 'shell_01',
      state: 'Digging',
      previousState: 'Idle',
      itemType: 'shell',
    });
    expect(mound.visible).toBe(false);
    expect(pit.visible).toBe(true);
    expect(item.visible).toBe(false);
    expect(splash.visible).toBe(true);
    expect(node.snapshot.splashActive).toBe(true);

    // Digging 期间重复交互无效
    node.interact();
    expect(node.state).toBe('Digging');
    expect(setup.stateEvents).toHaveLength(1);

    // 0.3s 后自动 → Revealed，物件出现并再次粒子飞溅
    node.update(0.1);
    node.update(0.1);
    expect(node.state).toBe('Digging');
    node.update(0.1);
    expect(node.state).toBe('Revealed');
    expect(setup.stateEvents).toHaveLength(2);
    expect(setup.stateEvents[1]).toMatchObject({
      state: 'Revealed',
      previousState: 'Digging',
      message: expect.stringContaining('小贝壳'),
    });
    expect(item.visible).toBe(true);
    expect(pit.visible).toBe(true);
    expect(mound.visible).toBe(false);
    expect(splash.visible).toBe(true);

    // 在 Revealed 再次交互 → 立刻 Collected，发射 ItemCollectedEvent
    node.interact();
    expect(node.state).toBe('Collected');
    expect(item.visible).toBe(false);
    expect(pit.visible).toBe(true);
    expect(setup.stateEvents).toHaveLength(3);
    expect(setup.stateEvents[2]).toMatchObject({
      state: 'Collected',
      previousState: 'Revealed',
      message: expect.stringContaining('小贝壳'),
    });
    expect(setup.collectedEvents).toHaveLength(1);
    expect(setup.collectedEvents[0]).toEqual({
      nodeId: 'shell_01',
      itemType: 'shell',
      learningNodeId: 'math.counting.5',
      count: 1,
      stars: 2,
    });
    expect(node.snapshot.collectedCount).toBe(1);
    expect(node.isCollected).toBe(true);
    expect(node.canInteract(near)).toBe(false);

    // 终态后任何交互 / 更新都不重复发事件
    node.interact();
    node.update(1, near, { interactPressed: true });
    expect(setup.stateEvents).toHaveLength(3);
    expect(setup.collectedEvents).toHaveLength(1);
    // 沙堆网格顶点从未被修改（禁用体素/网格挖沙变形）
    expect(geometryFingerprint(mound)).toBe(moundFingerprint);
    expect(node.visualGroup).toBe(group);

    // 粒子生命周期结束自动隐藏
    for (let frame = 0; frame < 20; frame += 1) node.update(0.05);
    expect(splash.visible).toBe(false);
    expect(node.snapshot.splashActive).toBe(false);
    node.dispose();
    expect(setup.scene.getObjectByName('SM_Gatherable_shell_01')).toBeUndefined();
    node.dispose();
  });

  it('auto-collects after Revealed hold and links star item to learning node id', () => {
    const setup = createNode({
      nodeId: 'star_02',
      itemType: 'star',
      learningNodeId: 'english.star',
      stars: 3,
      digDurationSec: 0.2,
      revealDurationSec: 0.2,
    });
    const node = setup.node;
    node.interact();
    node.update(0.1);
    node.update(0.1);
    expect(node.state).toBe('Revealed');
    expect(setup.stateEvents.some((event) => event.message.includes('小星星'))).toBe(true);
    node.update(0.1);
    expect(node.state).toBe('Revealed');
    node.update(0.1);
    expect(node.state).toBe('Collected');
    expect(setup.collectedEvents).toEqual([
      {
        nodeId: 'star_02',
        itemType: 'star',
        learningNodeId: 'english.star',
        count: 1,
        stars: 3,
      },
    ]);
    expect(setup.stateEvents.map((event) => event.state)).toEqual([
      'Digging',
      'Revealed',
      'Collected',
    ]);
    const fadeSplash = setup.scene.getObjectByName(
      'SM_Gatherable_star_02_Splash',
    ) as Points;
    for (let frame = 0; frame < 20; frame += 1) node.update(0.05);
    expect(fadeSplash.visible).toBe(false);
    node.dispose();
  });

  it('requires proximity when updating with a player position and handles missing scene', () => {
    const setup = createNode({ digDurationSec: 0.05, revealDurationSec: 5 });
    const node = setup.node;
    const far = new Vector3(0, 0, 0);
    const near = new Vector3(5.2, 0, 5.1);
    node.update(0.05, far, { interactPressed: true });
    expect(node.state).toBe('Idle');
    expect(node.tryInteract(far)).toBe(false);
    expect(node.tryInteract(near)).toBe(true);
    expect(node.state).toBe('Digging');
    node.update(0.05, near);
    expect(node.state).toBe('Revealed');
    // Digging 状态下按键无效；Revealed 且在范围内按键 → 收集
    node.update(0.05, near, { interactPressed: true });
    expect(node.state).toBe('Collected');
    expect(setup.collectedEvents).toHaveLength(1);
    expect(setup.collectedEvents[0]?.learningNodeId).toBe('math.counting.5');
    node.dispose();

    // 无 scene：逻辑仍完整，无视觉资源
    const eventBus = new GameEventBus();
    const events: ItemCollectedEvent[] = [];
    eventBus.on<ItemCollectedEvent>(GAMEPLAY_EVENTS.itemCollected, (event) => events.push(event));
    const headless = new GatherableNode({
      eventBus,
      nodeId: 'shell_headless',
      itemType: 'shell',
      digDurationSec: 0.01,
      revealDurationSec: 0.01,
      learningNodeId: null,
    });
    expect(headless.visualGroup).toBeNull();
    headless.interact();
    headless.update(0.05);
    headless.update(0.05);
    expect(headless.state).toBe('Collected');
    expect(events).toHaveLength(1);
    expect(events[0]?.learningNodeId).toBeNull();
    headless.dispose();
    expect(() => new GatherableNode({ nodeId: '', itemType: 'shell' })).toThrow(/nodeId/);
    expect(() => new GatherableNode({ nodeId: 'x', itemType: '' })).toThrow(/itemType/);
  });
});
