/**
 * 小屋日常交互（T12）：
 * - 门口衣柜：切换晴 / 雨穿搭（雨天自动穿上雨鞋）；
 * - 穿雨鞋踩进水坑 → 彩虹粒子爆点 + 正向事件（晴天 / 无雨鞋不会触发）；
 * - 餐桌 / 休息床：调用 core LifeStateMachine.replenish()，发射满格光环（life.presentation）
 *   与 home.interact 事件；隐藏饱食 / 精力数值永不出现在事件载荷中。
 */

import {
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  Group,
  Mesh,
  MeshStandardMaterial,
  Points,
  PointsMaterial,
  Vector3,
  type Object3D,
} from 'three';
import safetyJsonText from '../../../../packages/content/config/safety_thresholds.json?raw';
import type { IEventBus } from '@island/core/ports';
import {
  LifeStateMachine,
  SuppressScope,
  parseSafetyThresholds,
} from '@island/core/states';
import { GameEventBus } from './GameEventBus';
import {
  GAMEPLAY_EVENTS,
  type HomeInteractEvent,
  type HomeInteractKind,
  type HomeOutfit,
  type HomeOutfitChangedEvent,
  type HomePuddleRainbowEvent,
} from './gameEvents';

export interface PuddleSpec {
  x: number;
  z: number;
  radius: number;
}

export interface HomeInteractablesOptions {
  eventBus?: IEventBus;
  suppressScope?: SuppressScope;
  lifeStateMachine?: LifeStateMachine;
  scene?: Object3D | null;
  wardrobePoint?: readonly [number, number, number];
  mealPoint?: readonly [number, number, number];
  restPoint?: readonly [number, number, number];
  interactRadiusM?: number;
  puddles?: readonly PuddleSpec[];
  initialOutfit?: HomeOutfit;
  rainbowLifetimeSec?: number;
  createPuddleVisuals?: boolean;
}

export interface HomeInteractablesState {
  outfit: HomeOutfit;
  rainBoots: boolean;
  rainbowBursts: number;
  nearbyKind: HomeInteractKind | null;
}

export interface HomeInteractInput {
  interactPressed?: boolean;
}

const SAFETY_CONFIG = parseSafetyThresholds(JSON.parse(safetyJsonText) as unknown);
const DEFAULT_WARDROBE_POINT: readonly [number, number, number] = [-18.4, 0.5, 5.3];
const DEFAULT_MEAL_POINT: readonly [number, number, number] = [-21.4, 0.5, 5.5];
const DEFAULT_REST_POINT: readonly [number, number, number] = [-24.2, 0.5, 5.5];
const DEFAULT_INTERACT_RADIUS = 2.0;
const DEFAULT_PUDDLES: readonly PuddleSpec[] = [
  { x: -15.5, z: 4.3, radius: 1.15 },
  { x: -10.5, z: 5.2, radius: 1.0 },
];
const RAINBOW_PARTICLE_COUNT = 24;
const RAINBOW_LIFETIME = 1.2;
const RAINBOW_GRAVITY = 3.2;
const MAX_STEP_SEC = 0.05;

interface RainbowBurst {
  points: Points;
  geometry: BufferGeometry;
  material: PointsMaterial;
  positions: Float32Array;
  velocities: Float32Array;
  age: number;
  active: boolean;
}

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

export class HomeInteractables {
  readonly state: HomeInteractablesState;
  private readonly eventBus: IEventBus;
  private readonly scene: Object3D | null;
  private readonly suppressScope: SuppressScope;
  private readonly lifeMachine: LifeStateMachine;
  private readonly ownsLifeMachine: boolean;
  private readonly ownsSuppressScope: boolean;
  private readonly wardrobePoint: Vector3;
  private readonly mealPoint: Vector3;
  private readonly restPoint: Vector3;
  private readonly interactRadiusM: number;
  private readonly puddles: readonly PuddleSpec[];
  private readonly puddleTriggered: boolean[];
  private readonly interactionPoints: ReadonlyArray<{
    kind: HomeInteractKind;
    point: Vector3;
  }>;
  private readonly rainbowLifetimeSec: number;
  private readonly rainbow: RainbowBurst | null = null;
  private readonly puddleGroup: Group | null = null;
  private readonly puddleGeometry: CircleGeometry | null = null;
  private readonly puddleMaterials: MeshStandardMaterial[] = [];
  private readonly random = mulberry32(20250316);
  private outfit: HomeOutfit;
  private rainbowBursts = 0;
  private nearbyKind: HomeInteractKind | null = null;
  private disposed = false;

  constructor(options: HomeInteractablesOptions = {}) {
    this.eventBus = options.eventBus ?? new GameEventBus();
    this.scene = options.scene ?? null;
    this.ownsSuppressScope = !options.suppressScope;
    this.suppressScope = options.suppressScope ?? new SuppressScope();
    this.ownsLifeMachine = !options.lifeStateMachine;
    this.lifeMachine =
      options.lifeStateMachine ??
      new LifeStateMachine({
        eventBus: this.eventBus,
        suppressScope: this.suppressScope,
        lowThresholdRatio: SAFETY_CONFIG.life.lowThresholdRatio,
      });
    const wardrobe = options.wardrobePoint ?? DEFAULT_WARDROBE_POINT;
    this.wardrobePoint = new Vector3(wardrobe[0], wardrobe[1], wardrobe[2]);
    const meal = options.mealPoint ?? DEFAULT_MEAL_POINT;
    this.mealPoint = new Vector3(meal[0], meal[1], meal[2]);
    const rest = options.restPoint ?? DEFAULT_REST_POINT;
    this.restPoint = new Vector3(rest[0], rest[1], rest[2]);
    this.interactRadiusM = options.interactRadiusM ?? DEFAULT_INTERACT_RADIUS;
    this.puddles = options.puddles ?? DEFAULT_PUDDLES;
    this.puddleTriggered = this.puddles.map(() => false);
    this.interactionPoints = [
      { kind: 'wardrobe', point: this.wardrobePoint },
      { kind: 'meal', point: this.mealPoint },
      { kind: 'rest', point: this.restPoint },
    ];
    this.rainbowLifetimeSec = options.rainbowLifetimeSec ?? RAINBOW_LIFETIME;
    this.outfit = options.initialOutfit ?? 'sunny';

    if (this.scene && options.createPuddleVisuals !== false) {
      const group = new Group();
      group.name = 'SM_Puddles';
      const geometry = new CircleGeometry(1, 20);
      geometry.rotateX(-Math.PI / 2);
      this.puddles.forEach((puddle, index) => {
        const material = new MeshStandardMaterial({
          name: `M_Puddle_${String(index + 1).padStart(2, '0')}`,
          color: 0x7fc8e8,
          roughness: 0.18,
          metalness: 0.12,
          transparent: true,
          opacity: 0.55,
        });
        const mesh = new Mesh(geometry, material);
        mesh.name = `SM_Puddle_${String(index + 1).padStart(2, '0')}`;
        mesh.position.set(puddle.x, 0.215, puddle.z);
        mesh.scale.set(puddle.radius, 1, puddle.radius);
        mesh.receiveShadow = true;
        group.add(mesh);
        this.puddleMaterials.push(material);
      });
      this.scene.add(group);
      this.puddleGroup = group;
      this.puddleGeometry = geometry;
    }

    if (this.scene) {
      const geometry = new BufferGeometry();
      const positions = new Float32Array(RAINBOW_PARTICLE_COUNT * 3);
      const colors = new Float32Array(RAINBOW_PARTICLE_COUNT * 3);
      const color = new Color();
      for (let index = 0; index < RAINBOW_PARTICLE_COUNT; index += 1) {
        color.setHSL(index / RAINBOW_PARTICLE_COUNT, 0.9, 0.62);
        colors[index * 3] = color.r;
        colors[index * 3 + 1] = color.g;
        colors[index * 3 + 2] = color.b;
      }
      geometry.setAttribute('position', new BufferAttribute(positions, 3));
      geometry.setAttribute('color', new BufferAttribute(colors, 3));
      const material = new PointsMaterial({
        name: 'M_RainbowParticles',
        size: 0.11,
        vertexColors: true,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        toneMapped: false,
      });
      const points = new Points(geometry, material);
      points.name = 'SM_RainbowParticles';
      points.frustumCulled = false;
      points.visible = false;
      this.scene.add(points);
      const velocities = new Float32Array(RAINBOW_PARTICLE_COUNT * 3);
      this.rainbow = {
        points,
        geometry,
        material,
        positions,
        velocities,
        age: 0,
        active: false,
      };
    }

    this.state = {
      outfit: this.outfit,
      rainBoots: this.outfit === 'rainy',
      rainbowBursts: 0,
      nearbyKind: null,
    };
  }

  get outfitValue(): HomeOutfit {
    return this.outfit;
  }

  get rainBoots(): boolean {
    return this.outfit === 'rainy';
  }

  /** 玩家当前可交互的最近设施（衣柜 / 餐桌 / 休息床）。 */
  findNearby(playerPosition: Vector3): HomeInteractKind | null {
    let best: HomeInteractKind | null = null;
    let bestDistance = this.interactRadiusM;
    for (const candidate of this.interactionPoints) {
      const dx = playerPosition.x - candidate.point.x;
      const dy = playerPosition.y - candidate.point.y;
      const dz = playerPosition.z - candidate.point.z;
      const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = candidate.kind;
      }
    }
    return best;
  }

  /** 在玩家附近交互；不在任何设施范围返回 null。 */
  tryInteract(playerPosition: Vector3): HomeInteractKind | null {
    const kind = this.findNearby(playerPosition);
    if (!kind) return null;
    this.interact(kind);
    return kind;
  }

  /** 直接触发指定设施（UI 按钮或测试使用）。 */
  interact(kind: HomeInteractKind): void {
    if (this.disposed) return;
    if (kind === 'wardrobe') {
      this.outfit = this.outfit === 'sunny' ? 'rainy' : 'sunny';
      const rainBoots = this.outfit === 'rainy';
      const message = rainBoots
        ? '换上雨衣和雨鞋啦，可以去踩水坑咯！'
        : '换回晴天穿搭，阳光正好！';
      const outfitEvent: HomeOutfitChangedEvent = {
        outfit: this.outfit,
        rainBoots,
        message,
      };
      this.eventBus.emit(GAMEPLAY_EVENTS.homeOutfitChanged, outfitEvent);
      this.emitInteract({ kind: 'wardrobe', message });
      this.syncState(null);
      return;
    }
    if (kind === 'meal') {
      const presentation = this.lifeMachine.replenish();
      this.emitInteract({
        kind: 'meal',
        message: '吃了自制便当，波比和小金毛都充满能量！',
        lifeDirective: presentation.directive,
      });
      return;
    }
    const presentation = this.lifeMachine.replenish();
    this.emitInteract({
      kind: 'rest',
      message: '在小床上休息了一会儿，精力满满！',
      lifeDirective: presentation.directive,
    });
  }

  /**
   * 每帧更新：处理交互键（在最近设施旁）与踩水坑彩虹粒子。
   * 不提供 playerPosition 时仅更新粒子生命周期。
   */
  update(dt: number, playerPosition?: Vector3, input: HomeInteractInput = {}): void {
    if (this.disposed) return;
    const step = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), MAX_STEP_SEC) : 0;
    let nearby: HomeInteractKind | null = null;
    if (playerPosition) {
      nearby = this.findNearby(playerPosition);
      if (input.interactPressed === true && nearby) {
        this.interact(nearby);
        nearby = this.findNearby(playerPosition);
      }
      this.updatePuddles(playerPosition);
    }
    this.updateRainbow(step);
    this.syncState(nearby);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rainbow) {
      this.rainbow.points.removeFromParent();
      this.rainbow.geometry.dispose();
      this.rainbow.material.dispose();
    }
    this.puddleGroup?.removeFromParent();
    this.puddleGeometry?.dispose();
    for (const material of this.puddleMaterials) material.dispose();
    this.puddleMaterials.length = 0;
    if (this.ownsLifeMachine) this.lifeMachine.dispose();
    if (this.ownsSuppressScope) this.suppressScope.reset();
  }

  private updatePuddles(playerPosition: Vector3): void {
    for (let index = 0; index < this.puddles.length; index += 1) {
      const puddle = this.puddles[index];
      if (!puddle) continue;
      const dx = playerPosition.x - puddle.x;
      const dz = playerPosition.z - puddle.z;
      const inside = dx * dx + dz * dz <= puddle.radius * puddle.radius;
      if (!inside) {
        this.puddleTriggered[index] = false;
        continue;
      }
      if (this.puddleTriggered[index]) continue;
      if (this.outfit !== 'rainy') continue;
      this.puddleTriggered[index] = true;
      this.rainbowBursts += 1;
      const event: HomePuddleRainbowEvent = {
        outfit: 'rainy',
        message: '雨鞋踩出水花，彩虹出现啦！',
        sparkle: true,
        rainbow: true,
      };
      this.eventBus.emit(GAMEPLAY_EVENTS.homePuddleRainbow, event);
      this.triggerRainbow(playerPosition);
    }
  }

  private triggerRainbow(center: Vector3): void {
    const rainbow = this.rainbow;
    if (!rainbow) return;
    rainbow.age = 0;
    rainbow.active = true;
    for (let index = 0; index < RAINBOW_PARTICLE_COUNT; index += 1) {
      const offset = index * 3;
      const angle = this.random() * Math.PI * 2;
      const speed = 1.4 + this.random() * 2.4;
      rainbow.positions[offset] = center.x + (this.random() - 0.5) * 0.4;
      rainbow.positions[offset + 1] = center.y + 0.12;
      rainbow.positions[offset + 2] = center.z + (this.random() - 0.5) * 0.4;
      rainbow.velocities[offset] = Math.cos(angle) * speed * 0.65;
      rainbow.velocities[offset + 1] = 1.8 + this.random() * 1.8;
      rainbow.velocities[offset + 2] = Math.sin(angle) * speed * 0.65;
    }
    const positionAttribute = rainbow.geometry.getAttribute('position') as BufferAttribute;
    positionAttribute.needsUpdate = true;
    rainbow.points.visible = true;
    rainbow.material.opacity = 0.95;
  }

  private updateRainbow(step: number): void {
    const rainbow = this.rainbow;
    if (!rainbow || !rainbow.active) return;
    rainbow.age += step;
    if (rainbow.age >= this.rainbowLifetimeSec) {
      rainbow.active = false;
      rainbow.points.visible = false;
      rainbow.material.opacity = 0;
      return;
    }
    const fade = 1 - rainbow.age / this.rainbowLifetimeSec;
    for (let index = 0; index < RAINBOW_PARTICLE_COUNT; index += 1) {
      const offset = index * 3;
      rainbow.velocities[offset + 1] = (rainbow.velocities[offset + 1] ?? 0) - RAINBOW_GRAVITY * step;
      rainbow.positions[offset] = (rainbow.positions[offset] ?? 0) + (rainbow.velocities[offset] ?? 0) * step;
      rainbow.positions[offset + 1] =
        (rainbow.positions[offset + 1] ?? 0) + (rainbow.velocities[offset + 1] ?? 0) * step;
      rainbow.positions[offset + 2] =
        (rainbow.positions[offset + 2] ?? 0) + (rainbow.velocities[offset + 2] ?? 0) * step;
    }
    rainbow.material.opacity = Math.max(0, fade) * 0.95;
    const positionAttribute = rainbow.geometry.getAttribute('position') as BufferAttribute;
    positionAttribute.needsUpdate = true;
  }

  private emitInteract(event: Omit<HomeInteractEvent, 'kind'> & { kind: HomeInteractKind }): void {
    this.eventBus.emit(GAMEPLAY_EVENTS.homeInteract, event);
  }

  private syncState(nearby: HomeInteractKind | null): void {
    this.nearbyKind = nearby;
    this.state.outfit = this.outfit;
    this.state.rainBoots = this.outfit === 'rainy';
    this.state.rainbowBursts = this.rainbowBursts;
    this.state.nearbyKind = this.nearbyKind;
  }
}
