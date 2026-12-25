<script setup lang="ts">
// 《光之积木岛》Phase A 主入口（T13–T18 由主控统一合并）。
// 引擎运行时全部在此装配：Three.js 场景 + Rapier 物理 + 相机/输入 + 玩法系统 + 加密存档。
// UI 组件与 /spike 懒加载路由在合流阶段接入。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import {
  FogExp2,
  Object3D,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
} from 'three';
import { EngineHost } from './render/EngineHost';
import { QualityManager } from './render/QualityManager';
import { PerfHud } from './render/PerfHud';
import { BlenderIslandScene } from './scene/BlenderIslandScene';
import { RealAssetRegistry } from './scene/RealAssetRegistry';
import { PhysicsWorld } from './physics/PhysicsWorld';
import { PlayerController } from './physics/PlayerController';
import { InputManager } from './input/InputManager';
import { OrbitFollowCamera } from './camera/OrbitFollowCamera';
import { CAMERA_CONFIG } from './camera/cameraConfig';
import { FpvRig } from './camera/FpvRig';
import { GameEventBus } from './gameplay/GameEventBus';
import {
  GAMEPLAY_EVENTS,
  type HomeInteractEvent,
  type HomeOutfit,
  type HomeOutfitChangedEvent,
  type HomePuddleRainbowEvent,
  type ItemCollectedEvent,
  type TrafficCrossingRewardEvent,
  type TrafficGentleGuideEvent,
  type TrafficLightChangedEvent,
  type GrassSlideEndedEvent,
  type CoasterStationStopEvent,
} from './gameplay/gameEvents';
import { GrassSlideController } from './gameplay/GrassSlideController';
import { RailVehicle, TRACK_COASTER_CONFIG } from './gameplay/RailVehicle';
import { SteamTrainController } from './gameplay/SteamTrainController';
import { TrafficLightSystem } from './gameplay/TrafficLightSystem';
import { HomeInteractables } from './gameplay/HomeInteractables';
import { GatherableNode } from './gameplay/GatherableNode';
import {
  GameUiRoot,
  createSafetyHabits,
  createUiStore,
  normalizeDiarySummary,
  type DiarySummaryData,
  type DragTrayCompletePayload,
  type EyeCareSetting,
  type SavePort,
  type ScanTargetPosition,
  type UiSaveData,
  type UiStore,
} from './ui';
import { AudioManager } from './audio';
import { SunsetController } from './render/SunsetController';
import { HdriEnvironment } from './render/environment/HdriEnvironment';
import { PostPipeline } from './render/PostPipeline';
import {
  LEARNING_EVENTS,
  LearningService,
  SeededRandom,
  type LearningHintEvent,
  type LearningRewardEvent,
} from '@island/core/learning';
import type { LearningNodeV2 } from '@island/core/types';
import { SuppressScope } from '@island/core/states';
import {
  AesGcmCipher,
  IndexedDbStorage,
  SaveManager,
  createIndexedDbStore,
  createMemoryKeyValueStore,
} from './storage';

type GameMode = 'onFoot' | 'slide' | 'rail';
type TrafficLightColor = 'red' | 'yellow' | 'green';

interface SaveData {
  version: 1;
  ui: UiSaveData;
  diaryTags: string[];
  outfit: HomeOutfit;
  position?: [number, number, number];
  facingYaw?: number;
  savedAt: number;
}

interface Runtime {
  engine: EngineHost;
  physics: PhysicsWorld;
  island: BlenderIslandScene;
  hdri: HdriEnvironment | null;
  post: PostPipeline | null;
  steam: SteamTrainController | null;
  assetRegistry: RealAssetRegistry;
  scene: Scene;
  camera: PerspectiveCamera;
  player: PlayerController;
  orbit: OrbitFollowCamera;
  input: InputManager;
  fpvRig: FpvRig;
  slide: GrassSlideController;
  rail: RailVehicle;
  traffic: TrafficLightSystem;
  home: HomeInteractables;
  gathers: GatherableNode[];
  eventBus: GameEventBus;
  suppressScope: SuppressScope;
  learning: LearningService;
  nodes: Record<string, LearningNodeV2>;
  saveManager: SaveManager;
  savePersistent: boolean;
  saves: SaveManager;
  unsubscribers: Array<() => void>;
  cleanupDom: Array<() => void>;
  elapsed: number;
  disposed: boolean;
  mode: GameMode;
  lastOnFootPosition: [number, number, number];
  lastOnFootFacing: number;
  saveCount: number;
  lastSavedAt: number | null;
  saveError: string | null;
  pendingSave: boolean;
  saveChain: Promise<void>;
  lastTrafficRemainingSec: number;
  trafficRewardCount: number;
  trafficGuideCount: number;
  toast: string;
  toastUntil: number;
  lastHint: string;
  audio: AudioManager;
  sunset: SunsetController;
  onFootFpv: boolean;
  fpvYaw: number;
  fpvPitch: number;
  /** 调试用自由相机（仅 ?e2e=1/?debug 的截图/验收接口使用；玩家一有输入即退出）。 */
  freeCamera: {
    position: [number, number, number];
    target: [number, number, number];
    fovDeg: number;
  } | null;
}

const canvasRef = ref<HTMLCanvasElement | null>(null);
const spikeContainerRef = ref<HTMLElement | null>(null);
const spikePath = ref<'/spike/voice' | '/spike/vehicle' | null>(resolveSpikePath());
let spikeHandle: { dispose(): void } | null = null;
const uiRootRef = ref<InstanceType<typeof GameUiRoot> | null>(null);
const uiReady = ref(false);
const uiStore: UiStore = createUiStore();
const cameraRef = shallowRef<PerspectiveCamera | null>(null);
const inputRef = shallowRef<InputManager | null>(null);
const learningRef = shallowRef<LearningService | null>(null);
const audioRef = shallowRef<AudioManager | null>(null);
const eventBusRef = shallowRef<GameEventBus | null>(null);
const uiSavePort = shallowRef<SavePort | null>(null);
const scanTargetsRef = ref<ScanTargetPosition[]>([]);
const viewMode = ref<'third' | 'first'>('third');
const ready = ref(false);
const bootError = ref<string | null>(null);
const mode = ref<GameMode>('onFoot');
const stars = computed(() => uiStore.state.stars);
const eyeCareSummary = computed(() => {
  const setting = uiStore.state.eyeCare;
  return setting.kind === 'minutes' ? setting.minutes : Math.round(setting.totalMs / 1000);
});
const diaryTags = ref<string[]>([]);
const outfit = ref<HomeOutfit>('sunny');
const trafficColor = ref<TrafficLightColor>('red');
const trafficRemainingSec = ref(0);
const statusLine = ref('');
const audioControlsMuted = ref(false);
const debugEnabled =
  typeof window !== 'undefined' &&
  (new URLSearchParams(window.location.search).has('e2e') ||
    new URLSearchParams(window.location.search).has('debug') ||
    import.meta.env.DEV);
const debugHudEnabled =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debug');

let runtime: Runtime | null = null;
let debugApi: Record<string, unknown> | null = null;

function resolveSpikePath(): '/spike/voice' | '/spike/vehicle' | null {
  if (typeof window === 'undefined') return null;
  const path = window.location.pathname.replace(/\/+$/, '');
  if (path === '/spike/voice') return '/spike/voice';
  if (path === '/spike/vehicle') return '/spike/vehicle';
  return null;
}

async function mountSpike(): Promise<void> {
  const container = spikeContainerRef.value;
  const path = spikePath.value;
  if (!container || !path) throw new Error('spike container is missing');
  if (path === '/spike/voice') {
    const { mountVoiceSpike } = await import('./spikes/voice');
    spikeHandle = mountVoiceSpike(container);
  } else {
    const { mountVehicleSpike } = await import('./spikes/vehicle');
    spikeHandle = mountVehicleSpike(container);
  }
  ready.value = true;
}

const NODE_MODULES = import.meta.glob<LearningNodeV2>('../../../packages/content/nodes/*.json', {
  eager: true,
  import: 'default',
});

function defaultUiSave(): UiSaveData {
  return {
    version: 1,
    stars: 0,
    codex: [],
    tier: 'starter_6_7',
    eyeCare: { kind: 'minutes', minutes: 20 },
    muted: false,
  };
}

function defaultSave(): SaveData {
  return {
    version: 1,
    ui: defaultUiSave(),
    diaryTags: [],
    outfit: 'sunny',
    savedAt: 0,
  };
}

function loadNodes(): Record<string, LearningNodeV2> {
  const map: Record<string, LearningNodeV2> = {};
  for (const node of Object.values(NODE_MODULES)) {
    if (node && typeof node.nodeId === 'string') {
      map[node.nodeId] = node;
    }
  }
  return map;
}

function sanitizeSave(raw: unknown): SaveData {
  if (typeof raw !== 'object' || raw === null) return defaultSave();
  const value = raw as Partial<SaveData> & Record<string, unknown>;
  const uiProbe = createUiStore();
  if (typeof value.ui === 'object' && value.ui !== null) {
    uiProbe.hydrate(value.ui as Partial<UiSaveData>);
  } else {
    // 兼容早期字段结构（stars / learnedNodeIds / tier / eyeCareMinutes）。
    const legacyTier = value.tier === 'advanced_8_10' ? 'advanced_8_10' : 'starter_6_7';
    const legacyMinutes = value.eyeCareMinutes === 30 ? 30 : 20;
    uiProbe.hydrate({
      stars: typeof value.stars === 'number' ? value.stars : 0,
      tier: legacyTier,
      eyeCare: { kind: 'minutes', minutes: legacyMinutes },
    });
  }
  const tags = Array.isArray(value.diaryTags)
    ? value.diaryTags.filter((tag): tag is string => typeof tag === 'string')
    : [];
  const savedOutfit: HomeOutfit = value.outfit === 'rainy' ? 'rainy' : 'sunny';
  const position =
    Array.isArray(value.position) &&
    value.position.length === 3 &&
    value.position.every((item) => typeof item === 'number' && Number.isFinite(item))
      ? ([value.position[0], value.position[1], value.position[2]] as [number, number, number])
      : undefined;
  return {
    version: 1,
    ui: uiProbe.toSaveData(),
    diaryTags: [...new Set(tags)],
    outfit: savedOutfit,
    position,
    facingYaw:
      typeof value.facingYaw === 'number' && Number.isFinite(value.facingYaw)
        ? value.facingYaw
        : undefined,
    savedAt: typeof value.savedAt === 'number' ? value.savedAt : 0,
  };
}

async function createSaveManager(): Promise<{
  manager: SaveManager;
  loaded: SaveData | null;
  persistent: boolean;
}> {
  let storage: IndexedDbStorage;
  let cipher: AesGcmCipher;
  let persistent = false;
  try {
    const store = createIndexedDbStore<string>();
    const keyStore = createIndexedDbStore<CryptoKey>({
      databaseName: 'island-game-keys',
      storeName: 'keys',
    });
    storage = new IndexedDbStorage({ store });
    cipher = await AesGcmCipher.loadOrCreate(keyStore, 'island.save.key');
    persistent = true;
  } catch {
    const memoryStore = createMemoryKeyValueStore<string>();
    const memoryKeys = createMemoryKeyValueStore<CryptoKey>();
    storage = new IndexedDbStorage({ store: memoryStore });
    cipher = await AesGcmCipher.loadOrCreate(memoryKeys, 'island.save.key');
  }
  const manager = new SaveManager({ storage, cipher });
  try {
    await manager.initialize();
  } catch {
    // 持久化存储申请失败不阻塞游戏运行。
  }
  let loaded: SaveData | null = null;
  try {
    const raw = await manager.load<SaveData>();
    loaded = raw === null ? null : sanitizeSave(raw);
  } catch {
    loaded = null;
  }
  return { manager, loaded, persistent };
}

function syncDebug(): void {
  if (!runtime || !debugEnabled || !debugApi) return;
  debugApi.getState = () => {
    const current = runtime;
    if (!current) return null;
    const player = current.player;
    return {
      ready: ready.value,
      mode: current.mode,
      player: {
        x: Number(player.position.x.toFixed(3)),
        y: Number(player.position.y.toFixed(3)),
        z: Number(player.position.z.toFixed(3)),
        facing: Number(player.facing.toFixed(3)),
        grounded: player.isGrounded,
      },
      stars: stars.value,
      learnedNodeIds: uiStore.state.codex.map((entry) => entry.nodeId),
      codexCount: uiStore.state.codex.length,
      diaryTags: [...diaryTags.value],
      outfit: outfit.value,
      tier: uiStore.state.tier,
      eyeCareMinutes: eyeCareSummary.value,
      eyeCare: { ...uiStore.state.eyeCare },
      ui: uiStore.toSaveData(),
      view: { mode: viewMode.value, onFootFpv: current.onFootFpv },
      night: {
        factor: Number(current.sunset.nightFactor.toFixed(3)),
        phase: current.sunset.state.phase,
      },
      traffic: {
        color: current.traffic.currentColor,
        remainingSec: Number(current.traffic.state.remainingSec.toFixed(2)),
        rewardCount: current.traffic.state.rewardCount,
        guideCount: current.traffic.state.guideCount,
        onCrossing: current.traffic.state.onCrossing,
      },
      slide: {
        sliding: current.slide.isSliding,
        phase: current.slide.state.phase,
        progressM: Number(current.slide.state.progressM.toFixed(2)),
        lengthM: Number(current.slide.state.lengthM.toFixed(2)),
        speed: Number(current.slide.state.speed.toFixed(2)),
      },
      rail: {
        riding: current.rail.isRiding,
        phase: current.rail.state.phase,
        speed: Number(current.rail.state.speed.toFixed(2)),
        distanceM: Number(current.rail.state.distanceM.toFixed(2)),
        lapCount: current.rail.state.lapCount,
        stationIndex: current.rail.state.stationIndex,
      },
      gathers: current.gathers.map((gather) => ({
        nodeId: gather.nodeId,
        state: gather.state,
        collectedCount: gather.snapshot.collectedCount,
      })),
      saves: {
        count: current.saveCount,
        lastSavedAt: current.lastSavedAt,
        error: current.saveError,
        pending: current.pendingSave,
        persistent: current.savePersistent,
      },
      render: {
        calls: current.engine.renderer.info.render.calls,
        triangles: current.engine.renderer.info.render.triangles,
        geometries: current.engine.renderer.info.memory.geometries,
        textures: current.engine.renderer.info.memory.textures,
      },
      camera: {
        x: Number(current.camera.position.x.toFixed(3)),
        y: Number(current.camera.position.y.toFixed(3)),
        z: Number(current.camera.position.z.toFixed(3)),
        fov: Number(current.camera.fov.toFixed(2)),
        free: current.freeCamera !== null,
      },
    };
  };
  debugApi.teleport = (x: number, z: number, y?: number) => {
    const current = runtime;
    if (!current) return false;
    const targetY =
      typeof y === 'number' && Number.isFinite(y)
        ? y
        : current.island.heightAt(x, z) + 0.06;
    current.freeCamera = null;
    current.player.teleport(x, targetY, z);
    current.physics.step();
    current.orbit.snapTo({
      position: current.player.position,
      facingYaw: current.player.facing,
    });
    if (current.onFootFpv) {
      current.fpvYaw = current.orbit.state.yaw;
      current.fpvPitch = 0;
    }
    return true;
  };
  debugApi.setTrafficColor = (color: TrafficLightColor, remainingSec = 10) => {
    runtime?.traffic.setColor(color, remainingSec);
    return runtime?.traffic.currentColor ?? null;
  };
  debugApi.setFacing = (yaw: number) => {
    const current = runtime;
    if (!current) return null;
    current.freeCamera = null;
    current.player.setFacing(yaw);
    current.orbit.snapTo({
      position: current.player.position,
      facingYaw: current.player.facing,
    });
    if (current.onFootFpv) {
      current.fpvYaw = current.orbit.state.yaw;
      current.fpvPitch = 0;
    }
    return current.player.facing;
  };
  // 仅验收/截图用：固定自由相机机位（玩家有任何移动/视角输入、传送或切换视角即恢复越肩机位）。
  debugApi.setCameraPose = (
    position: [number, number, number],
    target: [number, number, number],
    fovDeg = 55,
  ) => {
    const current = runtime;
    if (!current) return false;
    current.freeCamera = {
      position: [position[0], position[1], position[2]],
      target: [target[0], target[1], target[2]],
      fovDeg,
    };
    return true;
  };
  debugApi.clearCameraPose = () => {
    const current = runtime;
    if (!current) return false;
    current.freeCamera = null;
    current.orbit.snapTo({
      position: current.player.position,
      facingYaw: current.player.facing,
    });
    return true;
  };
  debugApi.setPostEnabled = (enabled: boolean): boolean => {
    const current = runtime;
    if (!current) return false;
    current.post?.setEnabled(enabled);
    return current.post?.enabled ?? false;
  };
  // 验收调色辅助（?e2e=1 可用，不影响正式逻辑；用于对齐 HDRI 太阳光晕与画面色温）。
  debugApi.setSunDebug = (options: {
    direction?: [number, number, number];
    bias?: number;
    normalBias?: number;
    mapSize?: number;
  }): Record<string, unknown> => {
    const current = runtime;
    if (!current) return {};
    const sun = current.island.sunLight;
    if (options.direction) {
      const dir = new Vector3(...options.direction).normalize();
      sun.position.set(sun.target.position.x + dir.x * 82, sun.target.position.y + dir.y * 82, sun.target.position.z + dir.z * 82);
    }
    if (typeof options.bias === 'number') sun.shadow.bias = options.bias;
    if (typeof options.normalBias === 'number') sun.shadow.normalBias = options.normalBias;
    if (typeof options.mapSize === 'number') {
      sun.shadow.mapSize.set(options.mapSize, options.mapSize);
      sun.shadow.map?.dispose();
      sun.shadow.map = null as never;
    }
    sun.shadow.camera.updateProjectionMatrix();
    current.engine.renderer.shadowMap.needsUpdate = true;
    return { sunPosition: sun.position.toArray(), bias: sun.shadow.bias, normalBias: sun.shadow.normalBias, mapSize: sun.shadow.mapSize.toArray() };
  };
  debugApi.getShadowDebug = (): Record<string, unknown> => {
    const current = runtime;
    if (!current) return {};
    const sun = current.island.sunLight;
    const shadowCamera = sun.shadow.camera;
    const casters: string[] = [];
    const receivers: string[] = [];
    current.scene.traverse((object) => {
      const mesh = object as unknown as { isMesh?: boolean; castShadow?: boolean; receiveShadow?: boolean; name?: string };
      if (mesh.isMesh) {
        if (mesh.castShadow) casters.push(mesh.name ?? '?');
        if (mesh.receiveShadow) receivers.push(mesh.name ?? '?');
      }
    });
    return {
      shadowMapEnabled: current.engine.renderer.shadowMap.enabled,
      shadowMapType: current.engine.renderer.shadowMap.type,
      sunCastShadow: sun.castShadow,
      sunIntensity: sun.intensity,
      sunPosition: sun.position.toArray(),
      targetPosition: sun.target.position.toArray(),
      targetInScene: Boolean(sun.target.parent),
      shadowMapSize: sun.shadow.mapSize.toArray(),
      hasShadowMap: Boolean(sun.shadow.map),
      camera: {
        left: shadowCamera.left,
        right: shadowCamera.right,
        top: shadowCamera.top,
        bottom: shadowCamera.bottom,
        near: shadowCamera.near,
        far: shadowCamera.far,
      },
      bias: sun.shadow.bias,
      normalBias: sun.shadow.normalBias,
      casters,
      receivers,
    };
  };
  debugApi.setHdriRotationY = (radians: number): number | null => {
    const current = runtime;
    if (!current?.hdri) return null;
    current.hdri.setRotationY(radians);
    return radians;
  };
  debugApi.setLook = (options: {
    exposure?: number;
    sunIntensity?: number;
    envIntensity?: number;
    bgIntensity?: number;
  }): Record<string, number | null> => {
    const current = runtime;
    if (!current) return {};
    if (typeof options.exposure === 'number') current.engine.renderer.toneMappingExposure = options.exposure;
    if (typeof options.sunIntensity === 'number') current.island.sunLight.intensity = options.sunIntensity;
    if (current.hdri) {
      if (typeof options.bgIntensity === 'number' || typeof options.envIntensity === 'number') {
        current.hdri.setIntensity(
          options.bgIntensity ?? current.hdri.state.backgroundIntensity,
          options.envIntensity ?? current.hdri.state.environmentIntensity,
        );
      }
    }
    return {
      exposure: current.engine.renderer.toneMappingExposure,
      sunIntensity: current.island.sunLight.intensity,
      envIntensity: current.hdri?.state.environmentIntensity ?? null,
      bgIntensity: current.hdri?.state.backgroundIntensity ?? null,
    };
  };
  debugApi.flushSave = async (): Promise<boolean> => {
    if (!runtime) return false;
    await queueSave(true);
    return runtime.lastSavedAt !== null;
  };
  debugApi.getSaveData = () => (runtime ? buildSaveData(runtime) : null);
  debugApi.getNodes = () => Object.keys(runtime?.nodes ?? {});
  debugApi.setTier = (next: 'starter_6_7' | 'advanced_8_10') => {
    uiStore.setTier(next);
    if (runtime) scheduleSave();
    return uiStore.state.tier;
  };
  debugApi.setEyeCareMinutes = (minutes: number) => {
    uiStore.setEyeCare({ kind: 'minutes', minutes: minutes === 30 ? 30 : 20 });
    if (runtime) scheduleSave();
    return eyeCareSummary.value;
  };
  debugApi.getUiState = () => uiStore.toSaveData();
  debugApi.openScanner = (targetName?: string): boolean => {
    let resolved = targetName ?? 'SK_GoldenPuppy';
    const node = runtime?.nodes[resolved];
    if (node?.assets.target) resolved = node.assets.target;
    return uiRootRef.value?.openScanner(resolved) ?? false;
  };
  debugApi.openDragTray = (nodeId?: string): boolean =>
    uiRootRef.value?.openDragTray(nodeId) ?? false;
  debugApi.openParentalGate = (): boolean => {
    if (!uiRootRef.value) return false;
    uiRootRef.value.openParentalGate();
    return true;
  };
  debugApi.openDiary = async (): Promise<boolean> => {
    if (!uiRootRef.value) return false;
    await uiRootRef.value.openDiary();
    return true;
  };
  debugApi.startEyeCare = (totalMs?: number) => {
    if (!uiRootRef.value) return null;
    if (typeof totalMs === 'number') {
      return uiRootRef.value.startEyeCare(undefined, { totalMs, sunsetLeadMs: Math.min(totalMs, 6000) });
    }
    return uiRootRef.value.startEyeCare();
  };
  debugApi.triggerNightNow = (): boolean => {
    if (!uiRootRef.value) return false;
    uiRootRef.value.triggerNightNow();
    return true;
  };
  debugApi.toggleView = (): boolean => {
    if (!uiRootRef.value) return false;
    uiRootRef.value.toggleView();
    return true;
  };
  debugApi.triggerInteract = (): boolean => {
    if (!runtime) return false;
    runtime.input.triggerInteract();
    return true;
  };
  debugApi.advance = (seconds: number) => {
    const current = runtime;
    if (!current || current.disposed) return null;
    const steps = Math.max(1, Math.min(3600, Math.round(seconds * 60)));
    for (let index = 0; index < steps; index += 1) {
      tick(current, 1 / 60);
    }
    syncDebug();
    return {
      steps,
      mode: current.mode,
      player: {
        x: Number(current.player.position.x.toFixed(2)),
        y: Number(current.player.position.y.toFixed(2)),
        z: Number(current.player.position.z.toFixed(2)),
      },
      traffic: current.traffic.currentColor,
      slide: current.slide.state.phase,
      rail: current.rail.state.phase,
    };
  };
}

function buildSaveData(current: Runtime): SaveData {
  const onFoot = current.mode === 'onFoot';
  return {
    version: 1,
    ui: uiStore.toSaveData(),
    diaryTags: [...diaryTags.value],
    outfit: outfit.value,
    position: onFoot
      ? [
          Number(current.player.position.x.toFixed(3)),
          Number(current.player.position.y.toFixed(3)),
          Number(current.player.position.z.toFixed(3)),
        ]
      : [...current.lastOnFootPosition],
    facingYaw: onFoot ? current.player.facing : current.lastOnFootFacing,
    savedAt: Date.now(),
  };
}

function scheduleSave(): void {
  if (!runtime) return;
  void queueSave(false);
}

async function queueSave(force: boolean): Promise<void> {
  const current = runtime;
  if (!current || current.disposed) return;
  if (!force && current.pendingSave) {
    return current.saveChain;
  }
  current.pendingSave = true;
  current.saveChain = current.saveChain.then(async () => {
    const active = runtime;
    if (!active || active.disposed) return;
    active.pendingSave = false;
    const data = buildSaveData(active);
    try {
      await active.saveManager.save(data);
      active.saveCount += 1;
      active.lastSavedAt = Date.now();
      active.saveError = null;
    } catch (error) {
      active.saveError = error instanceof Error ? error.message : String(error);
    }
  });
  return current.saveChain;
}

function showToast(text: string): void {
  statusLine.value = text;
  if (runtime) {
    runtime.toast = text;
    runtime.toastUntil = performance.now() + 3200;
  }
}

function buildDiaryData(): DiarySummaryData {
  const codex = uiStore.state.codex;
  const newWords = codex.map((entry) => ({
    word: entry.word,
    subject: entry.subject,
    nodeId: entry.nodeId,
  }));
  const tags = diaryTags.value;
  const habits = createSafetyHabits([
    { id: 'traffic', label: '过马路先看红绿灯', done: tags.includes('安全过绿灯') },
    { id: 'puddle', label: '穿雨鞋踩水坑', done: tags.includes('穿雨鞋踩水坑') },
    { id: 'meal', label: '好好吃饭', done: tags.includes('好好吃饭') },
    { id: 'rest', label: '按时休息', done: tags.includes('按时休息') },
    { id: 'slide', label: '完成山坡滑草', done: tags.includes('完成山坡滑草') },
    { id: 'coaster', label: '完成过山车一圈', done: tags.includes('完成过山车一圈') },
  ]);
  return normalizeDiarySummary({
    newWordsCount: newWords.length,
    newWords,
    starsEarned: uiStore.state.stars,
    safetyHabits: habits,
  });
}

function resetOrbitCamera(current: Runtime): void {
  current.freeCamera = null;
  current.camera.fov = current.orbit.state.fovDeg;
  current.camera.updateProjectionMatrix();
  current.orbit.snapTo({ position: current.player.position, facingYaw: current.player.facing });
}

function handleToggleView(next: 'third' | 'first'): void {
  const current = runtime;
  if (!current || current.disposed) return;
  current.freeCamera = null;
  if (current.slide.isSliding || current.rail.isRiding) {
    if ((next === 'first') !== current.fpvRig.state.firstPerson) {
      current.fpvRig.toggleThirdPerson();
    }
    viewMode.value = next;
    return;
  }
  if (next === 'first') {
    current.onFootFpv = true;
    current.fpvYaw = current.orbit.state.yaw;
    current.fpvPitch = 0;
    current.fpvRig.activate({ mountNames: [], firstPerson: true, fovDeg: 65 });
    current.fpvRig.setPose({
      position: current.player.position,
      yaw: current.fpvYaw,
      pitch: 0,
      roll: 0,
      fovDeg: 65,
      forwardSpeed: 0,
    });
    current.fpvRig.update(1 / 60);
    viewMode.value = 'first';
  } else {
    current.onFootFpv = false;
    current.fpvRig.deactivate();
    resetOrbitCamera(current);
    viewMode.value = 'third';
  }
}

function handlePrimaryScan(): void {
  const current = runtime;
  if (!current || current.disposed) return;
  const pos = current.player.position;
  const nearInteractable =
    (current.mode === 'onFoot' &&
      (current.home.findNearby(pos) !== null ||
        current.gathers.some((gather) => gather.canInteract(pos)) ||
        current.slide.canStart(pos) ||
        current.rail.canBoard(pos))) ||
    current.slide.isSliding ||
    current.rail.isRiding;
  if (!nearInteractable) return;
  // 主交互/扫描眼是同一个按钮：靠近可互动物或载具时优先触发交互，避免误开扫描卡。
  uiRootRef.value?.closeScanner();
  current.input.triggerInteract();
}

function handleCapsule(): void {
  const current = runtime;
  if (!current || current.disposed) return;
  if (current.mode === 'onFoot') {
    const apple = current.scene.getObjectByName('SM_Market_Apple');
    if (apple) {
      const dx = current.player.position.x - apple.position.x;
      const dz = current.player.position.z - apple.position.z;
      if (Math.hypot(dx, dz) <= 3.2) {
        if (uiRootRef.value?.openDragTray('market_buy_apple_01')) {
          showToast('小集市零钱包打开啦，把正好的硬币拖进托盘吧');
          return;
        }
      } else {
        showToast('到小集市苹果摊旁边，再用万能胶囊袋打开零钱包');
        return;
      }
    }
  }
  showToast('万能胶囊袋准备好啦');
}

function handleDragTrayComplete(payload: DragTrayCompletePayload): void {
  // 小金毛示范（completeDemo）不会触发 LearningService.rewardGranted；
  // 由 DragTray 完成事件统一补写日记标签，直接命中路径由 addDiaryTag 去重。
  const diaryTag = payload.reward?.diaryTag;
  if (diaryTag) addDiaryTag(diaryTag);
  if (runtime) scheduleSave();
  syncDebug();
}

function installClickToScan(current: Runtime): void {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const raycaster = new Raycaster();
  const ndc = new Vector2();
  const targetNames = new Set(['SM_Market_Apple', 'SK_GoldenPuppy']);
  let downX = 0;
  let downY = 0;
  let downAt = 0;
  const onDown = (event: PointerEvent): void => {
    downX = event.clientX;
    downY = event.clientY;
    downAt = performance.now();
  };
  const onUp = (event: PointerEvent): void => {
    if (current.disposed || current.mode !== 'onFoot') return;
    if (Math.hypot(event.clientX - downX, event.clientY - downY) > 9) return;
    if (performance.now() - downAt > 500) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    ndc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, current.camera);
    const targets = [...targetNames]
      .map((name) => current.scene.getObjectByName(name))
      .filter((object): object is Object3D => Boolean(object));
    if (targets.length === 0) return;
    const hits = raycaster.intersectObjects(targets, true);
    if (hits.length === 0) return;
    let node: Object3D | null = hits[0]?.object ?? null;
    while (node && !targetNames.has(node.name)) {
      node = node.parent;
    }
    if (!node) return;
    const targetWorld = new Vector3();
    node.getWorldPosition(targetWorld);
    if (current.player.position.distanceTo(targetWorld) > 14) return;
    uiRootRef.value?.closeScanner();
    uiRootRef.value?.openScanner(node.name);
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  current.cleanupDom.push(() => {
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointerup', onUp);
  });
}

function addStar(count: number): void {
  if (count <= 0) return;
  uiStore.addStars(count, 'gameplay');
}

function addDiaryTag(tag: string): void {
  if (!tag) return;
  if (!diaryTags.value.includes(tag)) {
    diaryTags.value = [...diaryTags.value, tag];
  }
}

async function enqueueSavePayload(current: Runtime, payload: unknown): Promise<unknown> {
  const data =
    typeof payload === 'object' && payload !== null
      ? { ...(payload as Record<string, unknown>), savedAt: Date.now() }
      : { ...buildSaveData(current), savedAt: Date.now() };
  const run = current.saveChain.then(async () => {
    try {
      const result = await current.saveManager.save(data);
      current.saveCount += 1;
      current.lastSavedAt = Date.now();
      current.saveError = null;
      syncDebug();
      return result;
    } catch (error) {
      current.saveError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  });
  current.saveChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function applyImportedSave(raw: unknown): void {
  const imported = sanitizeSave(raw);
  uiStore.hydrate(imported.ui);
  diaryTags.value = [...imported.diaryTags];
  outfit.value = imported.outfit;
  const current = runtime;
  if (current) {
    if (imported.position) {
      current.player.teleport(imported.position[0], imported.position[1], imported.position[2]);
      current.physics.step();
      current.orbit.snapTo({
        position: current.player.position,
        facingYaw: current.player.facing,
      });
      if (current.onFootFpv) {
        current.fpvYaw = current.orbit.state.yaw;
        current.fpvPitch = 0;
      }
    }
  }
  syncDebug();
  scheduleSave();
}

function buildScanTargets(
  root: Scene,
  nodes: Record<string, LearningNodeV2>,
): ScanTargetPosition[] {
  const names = new Set<string>();
  for (const node of Object.values(nodes)) {
    if (node.uiComponent === 'scanner' && node.assets.target) {
      names.add(node.assets.target);
    }
  }
  const targets: ScanTargetPosition[] = [];
  const position = new Vector3();
  for (const name of names) {
    const object = root.getObjectByName(name);
    if (!object) continue;
    object.getWorldPosition(position);
    targets.push({
      targetName: name,
      worldPosition: [position.x, position.y + 0.45, position.z],
    });
  }
  return targets;
}

function subscribe(runtimeRef: Runtime): void {
  const { eventBus } = runtimeRef;
  runtimeRef.unsubscribers.push(
    eventBus.on<LearningRewardEvent>(LEARNING_EVENTS.rewardGranted, (event) => {
      // 星星与图鉴由 ScannerEye/DragTray 通过共享 UiStore 发放，主控只记录日记与存档。
      addDiaryTag(event.reward.diaryTag);
      showToast(`获得 ${event.reward.star} 颗小星星`);
      scheduleSave();
    }),
  );
  runtimeRef.unsubscribers.push(
    eventBus.on<LearningHintEvent>(LEARNING_EVENTS.hintTriggered, (event) => {
      runtimeRef.lastHint = event.action;
    }),
  );
  runtimeRef.unsubscribers.push(
    eventBus.on<TrafficLightChangedEvent>(GAMEPLAY_EVENTS.trafficLightChanged, (event) => {
      trafficColor.value = event.color;
      trafficRemainingSec.value = event.remainingSec;
    }),
  );
  runtimeRef.unsubscribers.push(
    eventBus.on<TrafficGentleGuideEvent>(GAMEPLAY_EVENTS.trafficGentleGuide, (event) => {
      runtimeRef.trafficGuideCount += 1;
      showToast(event.message);
    }),
  );
  runtimeRef.unsubscribers.push(
    eventBus.on<TrafficCrossingRewardEvent>(
      GAMEPLAY_EVENTS.trafficCrossingReward,
      (event) => {
        runtimeRef.trafficRewardCount += 1;
        addStar(event.stars);
        addDiaryTag('安全过绿灯');
        showToast(`${event.sticker ?? '绿灯小卫士'}！${event.message}`);
        scheduleSave();
      },
    ),
  );
  runtimeRef.unsubscribers.push(
    eventBus.on<HomeOutfitChangedEvent>(GAMEPLAY_EVENTS.homeOutfitChanged, (event) => {
      outfit.value = event.outfit;
      showToast(event.message);
      scheduleSave();
    }),
  );
  runtimeRef.unsubscribers.push(
    eventBus.on<HomePuddleRainbowEvent>(GAMEPLAY_EVENTS.homePuddleRainbow, (event) => {
      addStar(1);
      addDiaryTag('穿雨鞋踩水坑');
      showToast(event.message);
      scheduleSave();
    }),
  );
  runtimeRef.unsubscribers.push(
    eventBus.on<HomeInteractEvent>(GAMEPLAY_EVENTS.homeInteract, (event) => {
      if (event.kind === 'meal') addDiaryTag('好好吃饭');
      if (event.kind === 'rest') addDiaryTag('按时休息');
      showToast(event.message);
      scheduleSave();
    }),
  );
  runtimeRef.unsubscribers.push(
    eventBus.on<ItemCollectedEvent>(GAMEPLAY_EVENTS.itemCollected, (event) => {
      addStar(event.stars);
      addDiaryTag(`收集到${event.itemType === 'star' ? '小星星' : '小贝壳'}`);
      showToast(`收集到${event.itemType === 'star' ? '小星星' : '小贝壳'}！`);
      scheduleSave();
    }),
  );
  runtimeRef.unsubscribers.push(
    eventBus.on<GrassSlideEndedEvent>(GAMEPLAY_EVENTS.grassSlideEnded, () => {
      addDiaryTag('完成山坡滑草');
      scheduleSave();
    }),
  );
  runtimeRef.unsubscribers.push(
    eventBus.on<CoasterStationStopEvent>(GAMEPLAY_EVENTS.coasterStationStop, (event) => {
      if (event.cheer) {
        addStar(1);
      }
      addDiaryTag('完成过山车一圈');
      showToast('过山车到站啦！');
      scheduleSave();
    }),
  );
  runtimeRef.unsubscribers.push(
    uiStore.subscribe((uiState) => {
      for (const entry of uiState.codex) {
        if (entry.diaryTag) addDiaryTag(entry.diaryTag);
      }
      if (!runtime || runtime.disposed) return;
      scheduleSave();
      syncDebug();
    }),
  );
}

async function boot(): Promise<void> {
  const canvas = canvasRef.value;
  if (!canvas) throw new Error('canvas element is missing');

  const eventBus = new GameEventBus();
  const suppressScope = new SuppressScope();
  const scene = new Scene();
  // R06：真实 Blender 整景场景（coastal_island.glb + 地标/火车/灯塔/小屋/过山车/角色/树/草 + COL_Terrain）。
  const island = new BlenderIslandScene();
  await island.load();
  scene.add(island);
  const anchors = island.anchors;
  // 柔和海天空气透视：让远景/海面/山坡产生纵深层次（夜色会由 SunsetController 同步变色）。
  scene.fog = new FogExp2(0xd8ecff, 0.0022);
  // 真实海岸尺度（220m 海岛 + 130m 外灯塔）：FogExp2 密度压低，远景仍清晰而有空气透视。
  const heroCamera = anchors.camera_hero ?? {
    position: [-40.8, 18.188, 33] as [number, number, number],
    target: [-37.6, 16.016, 26.4] as [number, number, number],
    fov: 54,
    far: 2600,
  };
  const camera = new PerspectiveCamera(
    heroCamera?.fov ?? 54,
    16 / 9,
    0.1,
    heroCamera?.far ?? 2600,
  );
  // FpvRig 前景（草坡车把/双手、过山车安全杆）挂在相机子节点；相机必须入 scene 才会被渲染。
  scene.add(camera);
  const assetRegistry = new RealAssetRegistry();

  const saved = await createSaveManager();
  const loaded = saved.loaded;
  if (loaded) {
    uiStore.hydrate(loaded.ui);
    diaryTags.value = [...loaded.diaryTags];
    outfit.value = loaded.outfit;
  }
  const audio = new AudioManager();
  audioRef.value = audio;
  const sunset = new SunsetController({ root: scene, durationMs: 180_000 });

  const quality = new QualityManager({
    devicePixelRatio: typeof window === 'undefined' ? 1 : window.devicePixelRatio,
    initialTier: 'Med',
  });
  // 正式入口默认启用 PerfHud（真实非零 FPS/DC/Tris，右上角可折叠，不挡主画面）。
  const perfHud = new PerfHud({ enabled: true });
  let runtimeRef: Runtime | null = null;
  const engine = new EngineHost({
    canvas,
    qualityManager: quality,
    perfHud,
    fixedStepMs: 1000 / 60,
    maxDeltaMs: 100,
    onFixedUpdate: (fixedStepSeconds) => {
      if (runtimeRef) tick(runtimeRef, fixedStepSeconds);
    },
    onQualityChange: (qualityState) => {
      island.applyQuality(qualityState);
    },
    toneMappingExposure: 1.0,
  });
  engine.setScene(scene, camera);
  // 开屏越肩明信片机位（anchors.camera_hero）：先对齐相机，随后在 tick 中作为 freeCamera 保持；
  // 玩家一有移动/视角输入即切回 54° 越肩 Orbit Follow。
  camera.position.set(heroCamera.position[0], heroCamera.position[1], heroCamera.position[2]);
  camera.lookAt(heroCamera.target[0], heroCamera.target[1], heroCamera.target[2]);
  camera.updateProjectionMatrix();

  // R05 真 HDRI 天空 + IBL：成功则同时驱动 scene.background 与 scene.environment；
  // .hdr 缺失/解码失败时安全回退 BlenderIslandScene 的程序 SkyDome + PMREM（不产生 console.error）。
  let hdri: HdriEnvironment | null = null;
  const hdriCandidate = new HdriEnvironment({
    url: 'assets/skybox/shinkai_sky.hdr',
    backgroundIntensity: 1.05,
    // 本地适配：P0 补丁的 0.62 环境光 + 后置太阳方向会让石桥/角色阴影发灰；压到 0.08 保留 P0 海天/崖壁色彩与清晰投影。
    environmentIntensity: 0.08,
    rotationY: 1.95,
  });
  try {
    const loadedHdri = await hdriCandidate.load(engine.renderer, scene);
    if (loadedHdri) {
      hdri = hdriCandidate;
      sunset.setHdriTarget(hdri);
    } else {
      hdriCandidate.dispose();
    }
  } catch (error) {
    console.warn('[island] HDRI environment fallback', error);
  }
  if (!hdri) {
    try {
      const envTexture = island.enableFallbackSky(engine.renderer);
      if (envTexture) {
        scene.environment = envTexture;
        scene.environmentIntensity = 0.9;
      }
    } catch (error) {
      console.warn('[island] procedural sky fallback failed', error);
    }
  }

  // R05 电影感轻后期（极轻 Bloom + 色温/轻对比/柔暗角；Low/降级自动关 Bloom）。
  let post: PostPipeline | null = null;
  try {
    post = new PostPipeline(engine.renderer, scene, camera, {
      bloomStrength: 0.28,
      bloomRadius: 0.42,
      bloomThreshold: 0.98,
      colorGrade: true,
      enabled: true,
    });
    engine.setPostPipeline(post);
  } catch (error) {
    console.warn('[island] post pipeline disabled', error);
    engine.setPostPipeline(null);
    post = null;
  }

  const physics = await PhysicsWorld.create();
  // 真实 Rapier trimesh：从 coastal_island.glb 的 COL_Terrain 提取（不再用旧方块静态碰撞）。
  try {
    island.buildTerrainCollider(physics);
  } catch (error) {
    console.warn('[island] terrain collider setup failed', error);
  }
  const poppy = island.getObjectByName('SK_Poppy');
  if (!poppy) throw new Error('SK_Poppy 节点缺失');
  // 概念图站位的真实地面出生点；旧存档坐标若与新岛地形不符则回退默认出生。
  const defaultSpawn: [number, number, number] = [
    anchors.spawn_poppy[0],
    anchors.spawn_poppy[1] + 0.06,
    anchors.spawn_poppy[2],
  ];
  const defaultFacingYaw = anchors.spawn_poppy_yaw;
  let spawn: [number, number, number] = defaultSpawn;
  if (loaded?.position) {
    const [sx, sy, sz] = loaded.position;
    const ground = island.heightAt(sx, sz);
    if (
      Number.isFinite(ground) &&
      ground > 0.2 &&
      Math.abs(sy - ground) < 1.8
    ) {
      spawn = [sx, sy, sz];
    }
  }
  const player = new PlayerController({ physics, object: poppy, spawn });
  // 小狗与小金毛静立在概念图站位（自然面向海湾/石桥）；由场景资产负责贴地。
  const puppyNode = island.getObjectByName('SK_GoldenPuppy');
  if (puppyNode) {
    puppyNode.position.set(
      anchors.spawn_puppy[0],
      anchors.spawn_puppy[1],
      anchors.spawn_puppy[2],
    );
    puppyNode.rotation.y = anchors.spawn_puppy_yaw;
  }
  if (loaded?.facingYaw !== undefined) {
    // 读档朝向在首次物理稳定后应用，避免 0 值与默认冲突。
    player.teleport(spawn[0], spawn[1], spawn[2]);
  }
  if (!loaded) {
    player.setFacing(defaultFacingYaw);
  }
  const probe = physics.createCameraProbe(player.colliderHandle);
  // 越肩跟随：54° 电影感 FOV + 6.2m 弹簧臂 + 0.9m 肩偏移；默认俯仰 8°。初始画面仍由 camera_hero 取景。
  const orbit = new OrbitFollowCamera({
    camera,
    probe,
    defaultPitchDeg: 8,
    config: {
      ...CAMERA_CONFIG,
      fovMinDeg: 46,
      fovMaxDeg: 62,
      defaultFovDeg: heroCamera?.fov ?? 54,
      springArm: {
        ...CAMERA_CONFIG.springArm,
        distanceM: 6.2,
        minDistanceM: 1.4,
        targetHeightM: 1.4,
        shoulderOffsetM: 0.9,
      },
    },
  });
  orbit.snapTo({
    position: player.position,
    facingYaw: loaded?.facingYaw ?? player.facing,
  });
  const input = new InputManager({
    target: window,
    getGamepads: () => {
      if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
        return null;
      }
      return navigator.getGamepads();
    },
  });
  const fpvRig = new FpvRig({ camera, scene, eventBus, rigId: 'grassSlide' });
  const onRideExit = (): void => {
    if (!runtimeRef) return;
    runtimeRef.onFootFpv = false;
    resetOrbitCamera(runtimeRef);
    viewMode.value = 'third';
    syncMode(runtimeRef);
  };
  const slide = new GrassSlideController({
    scene,
    camera,
    fpvRig,
    eventBus,
    suppressScope,
    playerController: player,
    startPoint: anchors.slide_start,
    pathPoints: anchors.slide_path_points,
    exitPoint: anchors.slide_path_points[anchors.slide_path_points.length - 1],
    hideObjectNames: ['SK_Poppy', 'SK_GoldenPuppy'],
    onExit: onRideExit,
  });
  // 过山车：沿 anchors.coaster_curve_points 9 段闭环驱动 Blender 车厢；旧程序化蓝管不再生成。
  const coasterPoints = anchors.coaster_curve_points
    .slice(0, -1)
    .map((p) => [p[0], p[1] + 3.2, p[2]] as readonly [number, number, number]);
  const coasterConfig = {
    ...TRACK_COASTER_CONFIG,
    closed: true,
    points: coasterPoints,
    stationStopIndices: [0],
    stationDwellSec: 2.2,
    maxSpeed: 10.5,
    cruiseSpeed: 4.6,
    minSpeed: 1.8,
  };
  const rail = new RailVehicle({
    scene,
    camera,
    fpvRig,
    eventBus,
    suppressScope,
    playerController: player,
    config: coasterConfig,
    createTrackGeometry: false,
    // 轨道模块中心线高 3.2 / 轨顶 3.3；Blender 车厢轮底已重定位为本地 0。
    carOffsetY: 0.1,
    // Blender 车厢余量：轮底本地 0 / 车顶 ~1.75m；FPV 镜头坐在座椅上方（高于车体，不糊屏）。
    fpvSeatOffsetY: 1.32,
    fpvSeatOffsetForward: 0.12,
    carObject: island.getObjectByName('SM_CoasterCar') ?? undefined,
    exitPoint: anchors.coaster_station,
    onExit: onRideExit,
  });
  const trafficAnchor = anchors.traffic_crossing;
  const traffic = new TrafficLightSystem({
    eventBus,
    scene,
    redSec: 8,
    greenSec: 8,
    yellowSec: 2,
    zone: {
      minX: trafficAnchor[0] - 2.2,
      maxX: trafficAnchor[0] + 2.2,
      minZ: trafficAnchor[2] - 2.2,
      maxZ: trafficAnchor[2] + 2.2,
    },
    northReturnZ: trafficAnchor[2] + 2.8,
    southReturnZ: trafficAnchor[2] - 2.8,
    createZebraIndicators: false,
  });
  // 小屋门廊交互点：以 cottage 局部坐标（正门 +Z）经 yaw -1.2 旋转到世界。
  const cottageAnchor = anchors.cottage_pos;
  const cottageYaw = anchors.cottage_yaw;
  const cottageToWorld = (lx: number, lz: number): [number, number, number] => {
    const cos = Math.cos(cottageYaw);
    const sin = Math.sin(cottageYaw);
    return [
      cottageAnchor[0] + lx * cos + lz * sin,
      cottageAnchor[1] + 0.55,
      cottageAnchor[2] - lx * sin + lz * cos,
    ];
  };
  const home = new HomeInteractables({
    eventBus,
    suppressScope,
    scene,
    initialOutfit: outfit.value,
    wardrobePoint: cottageToWorld(-1.6, 6.4),
    mealPoint: cottageToWorld(0.2, 6.8),
    restPoint: cottageToWorld(1.9, 6.6),
    puddles: [
      { x: cottageAnchor[0] - 2.5, z: cottageAnchor[2] + 10.5, radius: 1.1 },
      { x: cottageAnchor[0] + 1.8, z: cottageAnchor[2] + 11.2, radius: 1.0 },
    ],
    createPuddleVisuals: false,
  });
  const gatherLearningCycle = [
    'market_apple_hanzi_01',
    'market_apple_english_01',
    'market_apple_pinyin_01',
  ];
  const gathers = (anchors.gather_points ?? []).map(
    (point, index) =>
      new GatherableNode({
        eventBus,
        scene,
        nodeId: point.id ?? `gather_${index + 1}`,
        itemType: point.kind ?? 'apple',
        learningNodeId: gatherLearningCycle[index % gatherLearningCycle.length] ?? null,
        stars: 1,
        position: point.position,
        createVisual: false,
      }),
  );
  const nodes = loadNodes();
  scanTargetsRef.value = buildScanTargets(scene, nodes);
  const learning = new LearningService({
    nodes,
    random: new SeededRandom((Date.now() & 0x7fffffff) || 20250101),
    clock: {
      nowMs: () => performance.now(),
      todayIndex: () => Math.floor(Date.now() / 86_400_000),
    },
    eventBus,
  });
  // 蒸汽火车石桥巡航 + 烟囱白烟（零每帧 GC 粒子池）。
  const trainNode = island.getObjectByName('SM_SteamTrain');
  const steam =
    trainNode !== undefined
      ? new SteamTrainController({
          parent: scene,
          train: trainNode,
          trainCurvePoints: anchors.train_curve_points,
          railTopY: 12.42,
          trackZ: -42,
          startX: 10,
          cruiseSpeedMps: 2.6,
        })
      : null;
  steam?.setPixelRatio(quality.getState().pixelRatio);

  runtimeRef = {
    engine,
    physics,
    island,
    hdri,
    post,
    steam,
    assetRegistry,
    scene,
    camera,
    player,
    orbit,
    input,
    fpvRig,
    slide,
    rail,
    traffic,
    home,
    gathers,
    eventBus,
    suppressScope,
    learning,
    nodes,
    saveManager: saved.manager,
    saves: saved.manager,
    savePersistent: saved.persistent,
    unsubscribers: [],
    cleanupDom: [],
    elapsed: 0,
    disposed: false,
    mode: 'onFoot',
    lastOnFootPosition: [
      Number(player.position.x.toFixed(3)),
      Number(player.position.y.toFixed(3)),
      Number(player.position.z.toFixed(3)),
    ],
    lastOnFootFacing: player.facing,
    saveCount: 0,
    lastSavedAt: loaded?.savedAt && loaded.savedAt > 0 ? loaded.savedAt : null,
    saveError: null,
    pendingSave: false,
    saveChain: Promise.resolve(),
    lastTrafficRemainingSec: traffic.state.remainingSec,
    trafficRewardCount: traffic.state.rewardCount,
    trafficGuideCount: traffic.state.guideCount,
    toast: '',
    toastUntil: 0,
    lastHint: '',
    audio,
    sunset,
    onFootFpv: false,
    fpvYaw: orbit.state.yaw,
    fpvPitch: 0,
    // 开屏即 1:1 概念图机位（camera_hero）；玩家一有输入在 tick 顶部清除并切回越肩跟随。
    freeCamera: {
      position: [heroCamera.position[0], heroCamera.position[1], heroCamera.position[2]],
      target: [heroCamera.target[0], heroCamera.target[1], heroCamera.target[2]],
      fovDeg: heroCamera.fov ?? 54,
    },
  };
  runtime = runtimeRef;
  subscribe(runtimeRef);
  cameraRef.value = camera;
  inputRef.value = input;
  learningRef.value = learning;
  eventBusRef.value = eventBus;
  const savePort: SavePort = {
    save: async (payload: unknown) => enqueueSavePayload(runtimeRef!, payload),
    exportRecoveryCode: async (data?: unknown) =>
      saved.manager.exportRecoveryCode(data ?? buildSaveData(runtimeRef!)),
    importRecoveryCode: async (code: string) => {
      const imported = await saved.manager.importRecoveryCode(code);
      applyImportedSave(imported);
      return imported;
    },
  };
  uiSavePort.value = savePort;
  trafficColor.value = traffic.currentColor;
  trafficRemainingSec.value = traffic.state.remainingSec;
  installClickToScan(runtimeRef);

  const onPageHide = (): void => {
    void queueSave(true);
  };
  window.addEventListener('pagehide', onPageHide);
  runtimeRef.cleanupDom.push(() => window.removeEventListener('pagehide', onPageHide));
  if (debugEnabled) {
    debugApi = {};
    debugApi.__scene = scene;
    debugApi.__renderer = engine.renderer;
    debugApi.__camera = camera;
    debugApi.__island = island;
    debugApi.__input = input;
    debugApi.__player = player;
    debugApi.__orbit = orbit;
    (window as unknown as { __islandDebug?: Record<string, unknown> }).__islandDebug = debugApi;
    syncDebug();
  }
  debugApi = debugApi ?? null;

  engine.start();
  uiReady.value = true;
  ready.value = true;
  syncDebug();
  await nextTick();
  uiRootRef.value?.startEyeCare();
}

function syncMode(current: Runtime | null): void {
  if (!current) return;
  let next: GameMode = 'onFoot';
  if (current.slide.isSliding) next = 'slide';
  else if (current.rail.isRiding) next = 'rail';
  if (current.mode !== next) {
    current.mode = next;
    mode.value = next;
    if (next !== 'onFoot') current.onFootFpv = false;
  }
  if (next === 'onFoot') {
    current.lastOnFootPosition = [
      Number(current.player.position.x.toFixed(3)),
      Number(current.player.position.y.toFixed(3)),
      Number(current.player.position.z.toFixed(3)),
    ];
    current.lastOnFootFacing = current.player.facing;
  }
}

function tick(current: Runtime, dt: number): void {
  if (current.disposed) return;
  const snapshot = current.input.update(dt);
  current.elapsed += dt;
  if (
    current.freeCamera &&
    (snapshot.moveX !== 0 ||
      snapshot.moveY !== 0 ||
      snapshot.jump ||
      snapshot.lookX !== 0 ||
      snapshot.lookY !== 0 ||
      snapshot.toggleViewPressed)
  ) {
    current.freeCamera = null;
  }

  let onFoot = !current.slide.isSliding && !current.rail.isRiding;
  current.traffic.update(dt, onFoot ? current.player.position : undefined);
  if (current.traffic.state.remainingSec !== current.lastTrafficRemainingSec) {
    current.lastTrafficRemainingSec = current.traffic.state.remainingSec;
    trafficRemainingSec.value = current.traffic.state.remainingSec;
  }
  if (current.traffic.currentColor !== trafficColor.value) {
    trafficColor.value = current.traffic.currentColor;
  }

  if (current.slide.isSliding) {
    current.slide.update(dt, {
      moveX: snapshot.moveX,
      toggleViewPressed: snapshot.toggleViewPressed,
      interactPressed: snapshot.interactPressed,
    });
  } else if (current.rail.isRiding) {
    current.rail.update(dt, {
      toggleViewPressed: snapshot.toggleViewPressed,
      interactPressed: snapshot.interactPressed,
    });
  } else {
    let consumedInteract = false;
    if (snapshot.interactPressed) {
      if (current.rail.tryBoard(current.player.position)) {
        consumedInteract = true;
      } else if (current.slide.tryStart(current.player.position)) {
        consumedInteract = true;
      } else {
        consumedInteract = false;
      }
    }
    current.home.update(dt, current.player.position, {
      interactPressed: snapshot.interactPressed && !consumedInteract,
    });
    for (const gather of current.gathers) {
      gather.update(dt, current.player.position, {
        interactPressed: snapshot.interactPressed && !consumedInteract,
      });
    }
    if (current.slide.isSliding || current.rail.isRiding) {
      current.onFootFpv = false;
      current.fpvRig.update(dt);
    } else if (current.onFootFpv) {
      current.fpvYaw -= snapshot.lookX;
      current.fpvPitch = Math.max(-1.0, Math.min(1.0, current.fpvPitch + snapshot.lookY));
      current.player.update(dt, {
        moveX: snapshot.moveX,
        moveY: snapshot.moveY,
        jump: snapshot.jump,
        cameraYaw: current.fpvYaw,
      });
      current.physics.step();
      current.fpvRig.setPose({
        position: current.player.position,
        yaw: current.fpvYaw,
        pitch: current.fpvPitch,
        roll: 0,
        fovDeg: 65,
        forwardSpeed: current.player.state.moving ? 4.2 : 0,
      });
      current.fpvRig.update(dt);
    } else {
      current.player.update(dt, {
        moveX: snapshot.moveX,
        moveY: snapshot.moveY,
        jump: snapshot.jump,
        cameraYaw: current.orbit.state.yaw,
      });
      current.physics.step();
      if (current.freeCamera) {
        const pose = current.freeCamera;
        current.camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
        current.camera.fov = pose.fovDeg;
        current.camera.updateProjectionMatrix();
        current.camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
      } else {
        current.orbit.update(
          dt,
          {
            position: current.player.position,
            facingYaw: current.player.facing,
            moving: current.player.state.moving,
          },
          { lookX: snapshot.lookX, lookY: snapshot.lookY },
        );
      }
    }
  }
  current.island.update(current.elapsed, dt);
  current.steam?.update(dt);
  if (current.post) current.post.setNightFactor(current.sunset.nightFactor);
  current.assetRegistry.update(dt);
  syncMode(current);
  current.sunset.update(dt * 1000);
  if (current.mode === 'onFoot') {
    const desired = current.onFootFpv ? 'first' : 'third';
    if (viewMode.value !== desired) viewMode.value = desired;
  } else {
    const actual = current.fpvRig.state.firstPerson ? 'first' : 'third';
    if (viewMode.value !== actual) viewMode.value = actual;
  }
  if (current.toast !== '' && performance.now() > current.toastUntil) {
    current.toast = '';
    statusLine.value = '';
  }
}

async function disposeRuntime(): Promise<void> {
  const current = runtime;
  if (!current) return;
  current.disposed = true;
  runtime = null;
  try {
    await queueSave(true);
  } catch {
    // 关闭时存档失败不阻塞释放。
  }
  for (const unsubscribe of current.unsubscribers) unsubscribe();
  for (const cleanup of current.cleanupDom) cleanup();
  current.eventBus.clear?.();
  uiReady.value = false;
  current.engine.stop();
  current.engine.dispose();
  current.audio.dispose();
  current.sunset.dispose();
  current.steam?.dispose();
  current.hdri?.dispose();
  current.slide.dispose();
  current.rail.dispose();
  current.traffic.dispose();
  current.home.dispose();
  for (const gather of current.gathers) gather.dispose();
  current.fpvRig.dispose();
  current.physics.dispose();
  current.assetRegistry.dispose();
  current.island.dispose?.();
  current.scene.clear();
  cameraRef.value = null;
  inputRef.value = null;
  learningRef.value = null;
  eventBusRef.value = null;
  audioRef.value = null;
  uiSavePort.value = null;
  scanTargetsRef.value = [];
  if (debugApi) {
    delete (window as unknown as { __islandDebug?: Record<string, unknown> }).__islandDebug;
    debugApi = null;
  }
  ready.value = false;
}

onMounted(() => {
  const start = spikePath.value ? mountSpike() : boot();
  start.catch((error: unknown) => {
    bootError.value = error instanceof Error ? error.message : String(error);
    console.error('[island] boot failed', error);
  });
});

onBeforeUnmount(() => {
  if (spikeHandle) {
    try {
      spikeHandle.dispose();
    } catch {
      // 隔离 Spike 卸载失败不影响主应用释放。
    }
    spikeHandle = null;
  }
  if (!spikePath.value) void disposeRuntime();
});

</script>

<template>
  <main class="island-shell">
    <template v-if="spikePath">
      <div ref="spikeContainerRef" class="spike-root" data-testid="spike-root"></div>
      <a class="spike-back" href="/" data-testid="spike-back">← 返回光之积木岛</a>
    </template>
    <template v-else>
      <canvas ref="canvasRef" class="island-canvas" data-testid="game-canvas"></canvas>
      <GameUiRoot
        v-if="uiReady"
        ref="uiRootRef"
        :camera="cameraRef"
        :scan-targets="scanTargetsRef"
        :learning="learningRef"
        :store="uiStore"
        :audio="audioRef"
        :event-bus="eventBusRef"
        :input-manager="inputRef"
        :save-port="uiSavePort"
        :diary-provider="buildDiaryData"
        :save-data-provider="() => (runtime ? buildSaveData(runtime) : null)"
        :view-mode="viewMode"
        :auto-collect-gameplay-stars="false"
        :auto-save-on-night="true"
        @toggle-view="handleToggleView"
        @scan="handlePrimaryScan"
        @capsule="handleCapsule"
        @drag-tray-complete="handleDragTrayComplete"
      />
    </template>
    <div v-if="!ready && !bootError" class="island-loading" data-testid="boot-loading">
      正在登陆光之积木岛…
    </div>
    <div v-if="bootError" class="island-error" data-testid="boot-error">
      启动失败：{{ bootError }}
    </div>
    <div
      v-if="!spikePath && ready && statusLine"
      class="island-toast"
      data-testid="island-toast"
      role="status"
    >
      {{ statusLine }}
    </div>
    <div v-if="!spikePath && ready && debugHudEnabled" class="island-debug" data-testid="debug-state">
      <span>mode: {{ mode }}</span>
      <span>stars: {{ stars }}</span>
      <span>traffic: {{ trafficColor }} {{ trafficRemainingSec.toFixed(1) }}s</span>
    </div>
  </main>
</template>

<style>
:root {
  color-scheme: light;
  font-family: "PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  background: #ffffff;
  color: #0d0d0d;
}

* {
  box-sizing: border-box;
}

html,
body,
#app {
  width: 100%;
  height: 100%;
  margin: 0;
  overflow: hidden;
  background: #ffffff;
}

.island-shell {
  position: relative;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: #ffffff;
}

.island-canvas {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
}

.spike-root {
  position: absolute;
  inset: 0;
  width: 100vw;
  height: 100vh;
  overflow: auto;
  background: #ffffff;
}

.spike-back {
  position: fixed;
  top: 12px;
  right: 14px;
  z-index: 60;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid #ececf1;
  color: #6e6e80;
  font-size: 12px;
  text-decoration: none;
}

.spike-back:hover {
  color: #0d0d0d;
}

.island-loading,
.island-error {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 24px;
  background: #ffffff;
  color: #0d0d0d;
  font-size: 18px;
  z-index: 30;
}

.island-error {
  color: #b42318;
}

.island-toast {
  position: absolute;
  left: 50%;
  top: 84px;
  transform: translateX(-50%);
  max-width: min(520px, 86vw);
  padding: 10px 18px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.94);
  box-shadow: 0 8px 24px rgba(13, 13, 13, 0.1);
  border: 1px solid #ececf1;
  color: #0d0d0d;
  font-size: 14px;
  font-weight: 600;
  text-align: center;
  pointer-events: none;
  z-index: 18;
}

.island-debug {
  position: absolute;
  left: 50%;
  top: 66px;
  transform: translateX(-50%);
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  max-width: 46vw;
  padding: 6px 10px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.82);
  color: #6e6e80;
  font-size: 11px;
  pointer-events: none;
  z-index: 20;
}
</style>
