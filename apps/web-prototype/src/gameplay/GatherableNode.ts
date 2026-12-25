/**
 * Gatherable 四态采集节点（T12）：
 *   Idle → Digging → Revealed → Collected（严格顺序，非法跳转抛错）
 * - 仅使用预设沙堆 / 坑洼贴花 / 小物件可见性切换 + Points 粒子飞溅；
 *   不修改任何地形或沙堆网格顶点（禁用体素 / 网格挖沙变形）；
 * - 挖出后发射 ItemCollectedEvent，并携带 LearningNodeId 关联知识节点。
 */

import {
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Group,
  Mesh,
  Points,
  PointsMaterial,
  SphereGeometry,
  Vector3,
  type Object3D,
} from 'three';
import type { IEventBus } from '@island/core/ports';
import { createToonPbrMaterial } from '../render/materials/ToonPbrMaterial';
import { GameEventBus } from './GameEventBus';
import {
  GAMEPLAY_EVENTS,
  type GatherableState,
  type GatherableStateChangedEvent,
  type ItemCollectedEvent,
} from './gameEvents';

export interface GatherableNodeOptions {
  eventBus?: IEventBus;
  nodeId: string;
  /** 例如 'shell' / 'star'；用于事件与展示名称。 */
  itemType: string;
  learningNodeId?: string | null;
  stars?: number;
  scene?: Object3D | null;
  position?: readonly [number, number, number];
  interactRadiusM?: number;
  digDurationSec?: number;
  revealDurationSec?: number;
  createVisual?: boolean;
}

export interface GatherableInput {
  interactPressed?: boolean;
}

export interface GatherableSnapshot {
  nodeId: string;
  itemType: string;
  state: GatherableState;
  digTimer: number;
  revealTimer: number;
  splashActive: boolean;
  collectedCount: number;
}

const DEFAULT_INTERACT_RADIUS = 2.2;
const DEFAULT_DIG_DURATION = 0.9;
const DEFAULT_REVEAL_DURATION = 0.7;
const SPLASH_PARTICLE_COUNT = 18;
const SPLASH_LIFETIME = 0.55;
const SPLASH_GRAVITY = 5.5;
const MAX_STEP_SEC = 0.1;

const NEXT_STATE: Record<GatherableState, GatherableState | null> = {
  Idle: 'Digging',
  Digging: 'Revealed',
  Revealed: 'Collected',
  Collected: null,
};

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function displayNameFor(itemType: string): string {
  const normalized = itemType.toLowerCase();
  if (normalized.includes('shell')) return '小贝壳';
  if (normalized.includes('star')) return '小星星';
  return itemType;
}

function safeNamePart(value: string): string {
  return value.replace(/[^A-Za-z0-9_]/g, '_');
}

function messageFor(previous: GatherableState, next: GatherableState, name: string): string {
  if (previous === 'Idle' && next === 'Digging') return '正在轻轻挖沙…';
  if (next === 'Revealed') return `发现了${name}！`;
  if (next === 'Collected') return `收集到${name}！`;
  return `${previous} → ${next}`;
}

export class GatherableNode {
  readonly nodeId: string;
  readonly itemType: string;
  readonly learningNodeId: string | null;
  readonly stars: number;
  readonly position: Vector3;
  readonly snapshot: GatherableSnapshot;
  private readonly eventBus: IEventBus;
  private readonly interactRadiusM: number;
  private readonly digDurationSec: number;
  private readonly revealDurationSec: number;
  private readonly group: Group | null = null;
  private readonly mound: Mesh | null = null;
  private readonly pitDecal: Mesh | null = null;
  private readonly item: Mesh | null = null;
  private readonly splash: Points | null = null;
  private readonly splashGeometry: BufferGeometry | null = null;
  private readonly splashMaterial: PointsMaterial | null = null;
  private readonly splashPositions: Float32Array | null = null;
  private readonly splashVelocities: Float32Array | null = null;
  private readonly ownedGeometries: BufferGeometry[] = [];
  private readonly ownedMaterials: Array<{ dispose(): void }> = [];
  private readonly random = mulberry32(20250317);
  private phase: GatherableState = 'Idle';
  private digTimer = 0;
  private revealTimer = 0;
  private splashAge = 0;
  private splashActive = false;
  private collectedCount = 0;
  private collectEmitted = false;
  private disposed = false;

  constructor(options: GatherableNodeOptions) {
    if (!options.nodeId) throw new Error('GatherableNode: nodeId is required');
    if (!options.itemType) throw new Error('GatherableNode: itemType is required');
    this.nodeId = options.nodeId;
    this.itemType = options.itemType;
    this.learningNodeId = options.learningNodeId ?? null;
    this.stars = options.stars ?? 1;
    this.eventBus = options.eventBus ?? new GameEventBus();
    this.interactRadiusM = options.interactRadiusM ?? DEFAULT_INTERACT_RADIUS;
    this.digDurationSec = Math.max(0.01, options.digDurationSec ?? DEFAULT_DIG_DURATION);
    this.revealDurationSec = Math.max(
      0.01,
      options.revealDurationSec ?? DEFAULT_REVEAL_DURATION,
    );
    const position = options.position ?? [0, 0, 0];
    this.position = new Vector3(position[0], position[1], position[2]);

    if (options.scene && options.createVisual !== false) {
      const safeId = safeNamePart(options.nodeId);
      const group = new Group();
      group.name = `SM_Gatherable_${safeId}`;
      group.position.copy(this.position);

      // 预设沙堆（静态白盒，不参与任何顶点变形）
      const moundGeometry = new SphereGeometry(0.55, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2);
      const moundMaterial = createToonPbrMaterial({
        name: 'M_Gatherable_SandMound',
        color: 0xe9d3a6,
        roughness: 0.92,
        metalness: 0,
        rimStrength: 0.18,
      });
      const mound = new Mesh(moundGeometry, moundMaterial);
      mound.name = `SM_Gatherable_${safeId}_Mound`;
      mound.scale.set(1, 0.55, 1);
      mound.castShadow = true;
      mound.receiveShadow = true;
      group.add(mound);
      this.ownedGeometries.push(moundGeometry);
      this.ownedMaterials.push(moundMaterial);

      // 贴花坑洼（Idle 隐藏，Digging / Revealed / Collected 显示）
      const pitGeometry = new CircleGeometry(0.42, 16);
      pitGeometry.rotateX(-Math.PI / 2);
      const pitMaterial = createToonPbrMaterial({
        name: 'M_Gatherable_PitDecal',
        color: 0x6f5138,
        roughness: 0.95,
        metalness: 0,
        rimStrength: 0.08,
      });
      const pit = new Mesh(pitGeometry, pitMaterial);
      pit.name = `SM_Gatherable_${safeId}_PitDecal`;
      pit.position.set(0, 0.025, 0);
      pit.visible = false;
      pit.castShadow = false;
      pit.receiveShadow = true;
      group.add(pit);
      this.ownedGeometries.push(pitGeometry);
      this.ownedMaterials.push(pitMaterial);

      // 挖出的小物件（Revealed 时显示，Collected 后隐藏）
      const isStar = /star/i.test(options.itemType);
      const itemGeometry = new SphereGeometry(0.17, 10, 8);
      const itemMaterial = createToonPbrMaterial({
        name: 'M_Gatherable_Item',
        color: isStar ? 0xffd65a : 0xf7c9c1,
        roughness: 0.42,
        metalness: isStar ? 0.25 : 0.08,
        rimStrength: 0.5,
        emissive: isStar ? 0xffb300 : 0x000000,
        emissiveIntensity: isStar ? 0.35 : 0,
      });
      const item = new Mesh(itemGeometry, itemMaterial);
      item.name = `SM_Gatherable_${safeId}_Item`;
      item.position.set(0, 0.24, 0);
      item.scale.set(1, isStar ? 1 : 0.65, 1);
      item.visible = false;
      item.castShadow = true;
      item.receiveShadow = false;
      group.add(item);
      this.ownedGeometries.push(itemGeometry);
      this.ownedMaterials.push(itemMaterial);

      // 粒子飞溅（Points；只移动粒子，不修改地形/沙堆网格）
      const splashGeometry = new BufferGeometry();
      const splashPositions = new Float32Array(SPLASH_PARTICLE_COUNT * 3);
      const splashVelocities = new Float32Array(SPLASH_PARTICLE_COUNT * 3);
      splashGeometry.setAttribute('position', new BufferAttribute(splashPositions, 3));
      const splashMaterial = new PointsMaterial({
        name: 'M_Gatherable_Splash',
        color: 0xf6e7c8,
        size: 0.09,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        toneMapped: false,
      });
      const splash = new Points(splashGeometry, splashMaterial);
      splash.name = `SM_Gatherable_${safeId}_Splash`;
      splash.frustumCulled = false;
      splash.visible = false;
      group.add(splash);
      this.ownedGeometries.push(splashGeometry);
      this.ownedMaterials.push(splashMaterial);

      options.scene.add(group);
      this.group = group;
      this.mound = mound;
      this.pitDecal = pit;
      this.item = item;
      this.splash = splash;
      this.splashGeometry = splashGeometry;
      this.splashMaterial = splashMaterial;
      this.splashPositions = splashPositions;
      this.splashVelocities = splashVelocities;
    }

    this.snapshot = {
      nodeId: this.nodeId,
      itemType: this.itemType,
      state: this.phase,
      digTimer: 0,
      revealTimer: 0,
      splashActive: false,
      collectedCount: 0,
    };
  }

  get state(): GatherableState {
    return this.phase;
  }

  get isCollected(): boolean {
    return this.phase === 'Collected';
  }

  get visualGroup(): Group | null {
    return this.group;
  }

  /** 仅当节点仍可交互（Idle / Revealed）且玩家在范围内。 */
  canInteract(playerPosition: Vector3): boolean {
    if (this.phase !== 'Idle' && this.phase !== 'Revealed') return false;
    const dx = playerPosition.x - this.position.x;
    const dz = playerPosition.z - this.position.z;
    return dx * dx + dz * dz <= this.interactRadiusM * this.interactRadiusM;
  }

  tryInteract(playerPosition: Vector3): boolean {
    if (!this.canInteract(playerPosition)) return false;
    this.interact();
    return true;
  }

  /**
   * 触发当前状态允许的动作：Idle → 开始挖沙；Digging 忽略；Revealed → 立刻收集；
   * Collected 为终态，无副作用。
   */
  interact(): void {
    if (this.disposed) return;
    if (this.phase === 'Idle') {
      this.transitionTo('Digging');
      this.digTimer = 0;
      this.triggerSplash();
    } else if (this.phase === 'Revealed') {
      this.collect();
    }
    this.syncSnapshot();
  }

  /**
   * 严格状态机：仅允许 Idle→Digging→Revealed→Collected；非法跳转抛错。
   * 供内部与测试使用（正常交互通过 interact()/update()）。
   */
  transitionTo(next: GatherableState): void {
    const expected = NEXT_STATE[this.phase];
    if (expected !== next) {
      throw new Error(
        `GatherableNode(${this.nodeId}): invalid transition ${this.phase} -> ${next}`,
      );
    }
    const previous = this.phase;
    this.phase = next;
    this.applyVisualState();
    const event: GatherableStateChangedEvent = {
      nodeId: this.nodeId,
      state: next,
      previousState: previous,
      itemType: this.itemType,
      message: messageFor(previous, next, displayNameFor(this.itemType)),
    };
    this.eventBus.emit(GAMEPLAY_EVENTS.gatherableStateChanged, event);
    this.syncSnapshot();
  }

  update(dt: number, playerPosition?: Vector3, input: GatherableInput = {}): void {
    if (this.disposed) return;
    const step = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), MAX_STEP_SEC) : 0;
    if (input.interactPressed === true) {
      if (!playerPosition || this.canInteract(playerPosition)) {
        this.interact();
      }
    }
    if (step > 0) {
      if (this.phase === 'Digging') {
        this.digTimer += step;
        if (this.digTimer >= this.digDurationSec) {
          this.transitionTo('Revealed');
          this.revealTimer = 0;
          this.triggerSplash();
        }
      } else if (this.phase === 'Revealed') {
        this.revealTimer += step;
        if (this.revealTimer >= this.revealDurationSec) {
          this.collect();
        }
      }
      this.updateSplash(step);
    }
    this.syncSnapshot();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.group?.removeFromParent();
    for (const geometry of this.ownedGeometries) geometry.dispose();
    for (const material of this.ownedMaterials) material.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
  }

  private collect(): void {
    if (this.phase !== 'Revealed') return;
    this.transitionTo('Collected');
    this.collectedCount += 1;
    if (!this.collectEmitted) {
      this.collectEmitted = true;
      const event: ItemCollectedEvent = {
        nodeId: this.nodeId,
        itemType: this.itemType,
        learningNodeId: this.learningNodeId,
        count: 1,
        stars: this.stars,
      };
      this.eventBus.emit(GAMEPLAY_EVENTS.itemCollected, event);
    }
    this.syncSnapshot();
  }

  private applyVisualState(): void {
    if (this.mound) this.mound.visible = this.phase === 'Idle';
    if (this.pitDecal) this.pitDecal.visible = this.phase !== 'Idle';
    if (this.item) this.item.visible = this.phase === 'Revealed';
  }

  private triggerSplash(): void {
    const positions = this.splashPositions;
    const velocities = this.splashVelocities;
    if (!positions || !velocities || !this.splash || !this.splashMaterial) return;
    for (let index = 0; index < SPLASH_PARTICLE_COUNT; index += 1) {
      const offset = index * 3;
      const angle = this.random() * Math.PI * 2;
      const speed = 0.7 + this.random() * 1.6;
      positions[offset] = (this.random() - 0.5) * 0.25;
      positions[offset + 1] = 0.12 + this.random() * 0.08;
      positions[offset + 2] = (this.random() - 0.5) * 0.25;
      velocities[offset] = Math.cos(angle) * speed;
      velocities[offset + 1] = 1.4 + this.random() * 1.6;
      velocities[offset + 2] = Math.sin(angle) * speed;
    }
    const attribute = this.splashGeometry?.getAttribute('position') as
      | BufferAttribute
      | undefined;
    if (attribute) attribute.needsUpdate = true;
    this.splashAge = 0;
    this.splashActive = true;
    this.splash.visible = true;
    this.splashMaterial.opacity = 0.9;
  }

  private updateSplash(step: number): void {
    if (!this.splashActive) return;
    const positions = this.splashPositions;
    const velocities = this.splashVelocities;
    if (!positions || !velocities || !this.splash || !this.splashMaterial) {
      this.splashActive = false;
      return;
    }
    this.splashAge += step;
    if (this.splashAge >= SPLASH_LIFETIME) {
      this.splashActive = false;
      this.splash.visible = false;
      this.splashMaterial.opacity = 0;
      return;
    }
    for (let index = 0; index < SPLASH_PARTICLE_COUNT; index += 1) {
      const offset = index * 3;
      velocities[offset + 1] = (velocities[offset + 1] ?? 0) - SPLASH_GRAVITY * step;
      positions[offset] = (positions[offset] ?? 0) + (velocities[offset] ?? 0) * step;
      positions[offset + 1] =
        (positions[offset + 1] ?? 0) + (velocities[offset + 1] ?? 0) * step;
      positions[offset + 2] =
        (positions[offset + 2] ?? 0) + (velocities[offset + 2] ?? 0) * step;
    }
    const attribute = this.splashGeometry?.getAttribute('position') as
      | BufferAttribute
      | undefined;
    if (attribute) attribute.needsUpdate = true;
    this.splashMaterial.opacity = Math.max(0, 1 - this.splashAge / SPLASH_LIFETIME) * 0.9;
  }

  private syncSnapshot(): void {
    this.snapshot.state = this.phase;
    this.snapshot.digTimer = this.digTimer;
    this.snapshot.revealTimer = this.revealTimer;
    this.snapshot.splashActive = this.splashActive;
    this.snapshot.collectedCount = this.collectedCount;
  }
}
