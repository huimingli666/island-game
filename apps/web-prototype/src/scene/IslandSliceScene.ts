/**
 * V0.5 竖切片白盒占位场景（T08）：
 * 阳光小屋门廊 → 带红绿灯与斑马线的街口 → 翡翠山坡滑草道 → 坡脚过山车上下客站台；
 * 放置 SK_Poppy（哑光白青 + 划痕 Toon-PBR）、SK_GoldenPuppy（红领巾）与标准挂点；
 * 复用 T07 的 Toon-PBR / 描边 / 草浪 / 水体 / 天空。正式 GLB 到位前由本场景跑通验收。
 */

import {
  DirectionalLight,
  Group,
  HemisphereLight,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  PMREMGenerator,
  PlaneGeometry,
  type BufferGeometry,
  type Material,
  type Object3D,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { createSkyEnvironment, type SkyEnvironment } from '../render/environment/EnvironmentMap';
import { GrassField } from '../render/environment/GrassField';
import { SkyDome } from '../render/environment/SkyDome';
import { StylizedWater } from '../render/environment/StylizedWater';
import { createContactShadowTexture } from '../render/materials/ProceduralPbrTextures';
import type { ToonPbrMaterial } from '../render/materials/ToonPbrMaterial';
import { QUALITY_TIERS_CONFIG } from '../render/qualityConfig';
import type { QualityState } from '../render/QualityManager';
import {
  addBox,
  createPlaceholderMaterial,
  createCoasterStationPlaceholder,
  createGoldenPuppyPlaceholder,
  createHillsidePlaceholder,
  createHomePlaceholder,
  createPoppyPlaceholder,
  createStreetIntersectionPlaceholder,
} from './placeholders/index';
import { createIslandDecorations } from './placeholders/DecorationsPlaceholder';
import { createTerrainPlaceholder } from './placeholders/TerrainPlaceholder';
import { groundHeightAt, isGrassAllowed } from './terrainHeight';

/** 白盒占位与正式 GLB 共用的标准挂点名称（与 fpv_rig.json.foregroundMounts 对齐）。 */
export const ISLAND_MOUNTS = {
  poppyHands: 'SK_Poppy_HandsMount',
  puppyMouth: 'SK_GoldenPuppy_MouthMount',
  grassSledHandleBar: 'SM_GrassSled_HandleBar',
  coasterSafetyBar: 'SM_Coaster_SafetyBar',
} as const;

export type IslandMountName = (typeof ISLAND_MOUNTS)[keyof typeof ISLAND_MOUNTS];

export interface IslandSliceSceneOptions {
  includeEnvironment?: boolean;
  grassDensityScale?: number;
  grassMaxInstances?: number;
  cloudCount?: number;
  shadowMapSize?: number;
  shadowDistanceM?: number;
}

export interface IslandSliceStats {
  /** 估算的对象总三角形数（InstancedMesh 按可见实例数相乘）。 */
  triangles: number;
  /** 估算 DrawCall 数（每个可见 Mesh / InstancedMesh 记为 1 次）。 */
  drawCalls: number;
  /** 当前草片可见实例数。 */
  grassInstances: number;
  meshCount: number;
  lightCount: number;
}

// 侧逆暖阳：来自东南偏东约 32° 高度角（开屏机位右前方逆光），
// 阴影相机收紧到核心可玩区以提升角色/小屋/树影清晰度，光晕可落入开屏天空。
const DEFAULT_SHADOW_CAMERA_EXTENT = 34;
const SUN_TARGET: readonly [number, number, number] = [-1, 0, -3];
const SUN_DIRECTION: readonly [number, number, number] = [0.85, 0.5, -0.16];
const DEFAULT_SUN_POSITION: readonly [number, number, number] = [
  SUN_TARGET[0] + SUN_DIRECTION[0] * 70,
  SUN_TARGET[1] + SUN_DIRECTION[1] * 70,
  SUN_TARGET[2] + SUN_DIRECTION[2] * 70,
];

export class IslandSliceScene extends Group {
  readonly sky: SkyDome | null = null;
  readonly water: StylizedWater | null = null;
  readonly grass: GrassField | null = null;
  readonly sunLight: DirectionalLight;
  readonly mounts: Record<IslandMountName, Object3D>;
  private environment: SkyEnvironment | null = null;
  private tailPivot: Object3D | null = null;

  constructor(options: IslandSliceSceneOptions = {}) {
    super();
    this.name = 'IslandSlice';
    this.userData = {
      whitebox: true,
      zone: 'v0.5_vertical_slice',
      description: 'SM_/SK_ 程序化白盒占位场景，可在正式 GLB 到位后替换',
    };

    const includeEnvironment = options.includeEnvironment ?? true;
    const defaultTier = QUALITY_TIERS_CONFIG.tiers[QUALITY_TIERS_CONFIG.defaultTier];
    const shadowDistanceM = options.shadowDistanceM ?? defaultTier.shadows.distanceM;
    const shadowMapSize =
      options.shadowMapSize ??
      Math.min(2048, Math.max(512, Math.round(defaultTier.shadows.mapSize)));

    if (includeEnvironment) {
      const sky = new SkyDome({
        ...(options.cloudCount !== undefined ? { cloudCount: options.cloudCount } : {}),
        radius: 1100,
        topColor: 0x1a6fd9,
        midColor: 0x5cb2f7,
        horizonColor: 0xcce9ff,
        bottomColor: 0x99d0f0,
        sunColor: 0xfff1c9,
        sunDirection: [SUN_DIRECTION[0], SUN_DIRECTION[1], SUN_DIRECTION[2]],
      });
      this.add(sky);
      this.sky = sky;

      const water = new StylizedWater({
        width: 1800,
        depth: 1800,
        shallowCenter: [0, -3],
        shallowRadius: 46,
        shallowColor: 0x62dfd2,
        midColor: 0x269ed4,
        deepColor: 0x125da8,
        horizonColor: 0xcce9ff,
        sunDirection: [SUN_DIRECTION[0], SUN_DIRECTION[1], SUN_DIRECTION[2]],
        maxDepthM: 22,
        islandCenter: [0, -3],
        islandHalfExtents: [50, 44],
        shoreWidthM: 3.2,
      });
      water.position.set(0, -0.25, 0);
      this.add(water);
      this.water = water;
    }

    // 风格化立体海岛：细分地形 + 缓坡入海 + 海拔顶点色（保留 SM_Island_Base 节点名）
    this.add(createTerrainPlaceholder());

    // 区域闭环：小屋门廊 → 街口（红绿灯 + 斑马线）→ 翡翠山坡滑草道 → 坡脚站台
    this.add(createHomePlaceholder());
    this.add(createStreetIntersectionPlaceholder());
    this.add(createHillsidePlaceholder());
    this.add(createCoasterStationPlaceholder());

    // 小屋 → 街口连接步道
    const pathMaterial = createPlaceholderMaterial({
      name: 'M_Path_Paving',
      color: 0xd6c7a8,
      roughness: 0.9,
      rimStrength: 0.15,
    });
    addBox(
      this,
      'SM_Path_HomeToStreet',
      [19, 0.1, 1.9],
      pathMaterial,
      [-12.5, 0.15, 4.3],
      [0, 0, 0],
      { castShadow: false, receiveShadow: true },
    );

    // 树丛 / 木围栏 / 彩色路标旗（InstancedMesh 合批，不参与碰撞）
    this.add(createIslandDecorations());

    // 角色占位（含描边、标准挂点与脚底接触阴影贴片）
    const contactShadowTex = createContactShadowTexture(64);
    const contactShadowMat = new MeshBasicMaterial({
      name: 'M_ContactShadow',
      map: contactShadowTex,
      transparent: true,
      depthWrite: false,
    });
    const poppy = createPoppyPlaceholder();
    const poppyShadow = new Mesh(new PlaneGeometry(1.5, 1.5), contactShadowMat);
    poppyShadow.name = 'SM_Poppy_ContactShadow';
    poppyShadow.rotation.x = -Math.PI / 2;
    poppyShadow.position.set(0, 0.03, 0);
    poppy.add(poppyShadow);
    this.add(poppy);

    const puppy = createGoldenPuppyPlaceholder();
    const puppyShadow = new Mesh(new PlaneGeometry(1.05, 1.05), contactShadowMat);
    puppyShadow.name = 'SM_GoldenPuppy_ContactShadow';
    puppyShadow.rotation.x = -Math.PI / 2;
    puppyShadow.position.set(0, 0.03, 0);
    puppy.add(puppyShadow);
    this.add(puppy);

    const homeNode = this.getObjectByName('SM_Home');
    if (homeNode) {
      const homeShadow = new Mesh(new PlaneGeometry(11.8, 10.2), contactShadowMat);
      homeShadow.name = 'SM_Home_ContactShadow';
      homeShadow.rotation.x = -Math.PI / 2;
      // SM_Home 内部建筑中心在 (-22, 1.9, 10)，门廊朝 -z 延伸
      homeShadow.position.set(-22, 0.05, 9.2);
      homeNode.add(homeShadow);
    }
    this.tailPivot = this.getObjectByName('SK_GoldenPuppy_TailPivot') ?? null;

    // 草浪实例（单 DrawCall，数量来自 quality_tiers.json 预算与档位密度）
    if (includeEnvironment) {
      const grass = new GrassField({
        maxInstances: options.grassMaxInstances,
        densityScale: options.grassDensityScale,
        areaMinX: -42,
        areaMaxX: 42,
        areaMinZ: -40,
        areaMaxZ: 34,
        randomSeed: 20241224,
        heightAt: groundHeightAt,
        isAllowed: isGrassAllowed,
      });
      grass.position.set(0, 0.005, 0);
      this.add(grass);
      this.grass = grass;
    }

    // 光照：适度压低半球天光增强明暗层次，强化暖阳主光与干净投影
    const hemisphere = new HemisphereLight(0xcfe8ff, 0x3b6e4c, 0.62);
    hemisphere.name = 'SM_Light_Hemisphere';
    this.add(hemisphere);

    const sun = new DirectionalLight(0xfff1d2, 2.65);
    sun.name = 'SM_Light_Sun';
    sun.position.set(
      DEFAULT_SUN_POSITION[0],
      DEFAULT_SUN_POSITION[1],
      DEFAULT_SUN_POSITION[2],
    );
    sun.target.position.set(SUN_TARGET[0], SUN_TARGET[1], SUN_TARGET[2]);
    sun.castShadow = defaultTier.shadows.enabled;
    sun.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    sun.shadow.camera.left = -DEFAULT_SHADOW_CAMERA_EXTENT;
    sun.shadow.camera.right = DEFAULT_SHADOW_CAMERA_EXTENT;
    sun.shadow.camera.top = DEFAULT_SHADOW_CAMERA_EXTENT;
    sun.shadow.camera.bottom = -DEFAULT_SHADOW_CAMERA_EXTENT;
    sun.shadow.camera.near = 5;
    sun.shadow.camera.far =
      Math.hypot(DEFAULT_SUN_POSITION[0], DEFAULT_SUN_POSITION[1], DEFAULT_SUN_POSITION[2]) +
      shadowDistanceM +
      50;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.04;
    sun.shadow.camera.updateProjectionMatrix();
    this.add(sun);
    this.add(sun.target);
    this.sunLight = sun;

    this.mounts = {
      [ISLAND_MOUNTS.poppyHands]: this.requireMount(ISLAND_MOUNTS.poppyHands),
      [ISLAND_MOUNTS.puppyMouth]: this.requireMount(ISLAND_MOUNTS.puppyMouth),
      [ISLAND_MOUNTS.grassSledHandleBar]: this.requireMount(ISLAND_MOUNTS.grassSledHandleBar),
      [ISLAND_MOUNTS.coasterSafetyBar]: this.requireMount(ISLAND_MOUNTS.coasterSafetyBar),
    };
  }

  /** 每帧驱动草浪 / 水体 / 云层动画（elapsedSeconds 为累计秒数）。 */
  update(elapsedSeconds: number): void {
    this.grass?.update(elapsedSeconds);
    this.water?.update(elapsedSeconds);
    this.sky?.update(elapsedSeconds);
    if (this.tailPivot) {
      this.tailPivot.rotation.z = Math.sin(elapsedSeconds * 3.1) * 0.26;
      this.tailPivot.rotation.x = Math.sin(elapsedSeconds * 1.7) * 0.05;
    }
  }

  /**
   * 用 PMREMGenerator 从程序天空生成轻量环境贴图（调用方赋给 scene.environment）。
   * 返回 null 表示当前场景未包含天空环境。
   */
  setupEnvironment(renderer: WebGLRenderer): Texture | null {
    if (!this.sky) return null;
    this.environment?.dispose();
    const uniforms = this.sky.skyUniforms;
    const sun = uniforms.uSunDirection.value;
    this.environment = createSkyEnvironment(renderer, {
      topColor: uniforms.uTopColor.value,
      midColor: uniforms.uMidColor.value,
      horizonColor: uniforms.uHorizonColor.value,
      bottomColor: 0x8fca86,
      sunColor: uniforms.uSunColor.value,
      sunDirection: [sun.x, sun.y, sun.z],
    });
    return this.environment.texture;
  }

  /**
   * 应用外部 4K Equirectangular 全景天空贴图：
   * 同时更新 SkyDome 画面与 PMREMGenerator.fromEquirectangular 高精环境反射 IBL。
   */
  applySkyTexture(renderer: WebGLRenderer, texture: Texture): Texture {
    this.sky?.setSkyTexture(texture);
    this.environment?.dispose();
    const generator = new PMREMGenerator(renderer);
    let renderTarget: ReturnType<PMREMGenerator['fromEquirectangular']> | null = null;
    try {
      generator.compileEquirectangularShader();
      renderTarget = generator.fromEquirectangular(texture);
    } finally {
      generator.dispose();
    }
    const target = renderTarget;
    this.environment = {
      texture: target.texture,
      dispose: () => target.dispose(),
    };
    return target.texture;
  }

  /**
   * 接收 QualityManager 状态：同步草浪密度、阴影开关与阴影距离（减半即时生效）。
   * 可通过 EngineHost.options.onQualityChange 直接挂接。
   */
  applyQuality(state: QualityState): void {
    this.grass?.setDensityScale(state.grassDensityScale);
    this.sunLight.castShadow = state.shadowsEnabled;
    const sunDistance = this.sunLight.position.distanceTo(this.sunLight.target.position);
    // far 必须覆盖逆光侧（西侧）角色/小屋到光源的距离（约 sunDistance + 35），
    // 否则阴影相机远裁剪会悄悄吞掉西侧角色的投影；随 shadowDistanceM 同步可降级。
    this.sunLight.shadow.camera.far = sunDistance + state.shadowDistanceM + 50;
    this.sunLight.shadow.camera.updateProjectionMatrix();
  }

  getStats(): IslandSliceStats {
    let triangles = 0;
    let drawCalls = 0;
    let meshCount = 0;
    let lightCount = 0;
    let grassInstances = 0;
    this.traverse((object) => {
      const light = object as { isLight?: boolean };
      if (light.isLight) {
        lightCount += 1;
        return;
      }
      const mesh = object as Mesh;
      if (mesh.isMesh !== true) return;
      meshCount += 1;
      if (!mesh.visible) return;
      drawCalls += 1;
      const geometry = mesh.geometry;
      const position = geometry.getAttribute('position');
      const index = geometry.getIndex();
      const vertexOrIndexCount = index ? index.count : position ? position.count : 0;
      const meshTriangles = Math.floor(vertexOrIndexCount / 3);
      const instanced = mesh as InstancedMesh;
      if (instanced.isInstancedMesh === true) {
        const count = instanced.count;
        triangles += meshTriangles * count;
        if (mesh === this.grass) grassInstances = count;
      } else {
        triangles += meshTriangles;
      }
    });
    return { triangles, drawCalls, grassInstances, meshCount, lightCount };
  }

  dispose(): void {
    this.grass?.dispose();
    this.water?.dispose();
    this.sky?.dispose();
    this.environment?.dispose();
    this.environment = null;

    const geometries = new Set<BufferGeometry>();
    const materials = new Set<Material>();
    const textures = new Set<Texture>();
    this.traverse((object) => {
      const mesh = object as Mesh;
      if (mesh.isMesh !== true) return;
      geometries.add(mesh.geometry);
      const materialList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materialList) {
        if (!material) continue;
        materials.add(material);
        for (const value of Object.values(material)) {
          const texture = value as Texture | null;
          if (texture && typeof texture === 'object' && texture.isTexture === true) {
            textures.add(texture);
          }
        }
        const toonUniforms = (material as Partial<ToonPbrMaterial>).toonUniforms;
        const wearMask = toonUniforms?.uWearMask.value;
        if (wearMask) textures.add(wearMask);
      }
    });
    for (const geometry of geometries) geometry.dispose();
    for (const texture of textures) texture.dispose();
    for (const material of materials) material.dispose();
    this.clear();
  }

  private requireMount(name: IslandMountName): Object3D {
    const mount = this.getObjectByName(name);
    if (!mount) {
      throw new Error(`IslandSliceScene: required mount "${name}" is missing`);
    }
    return mount;
  }
}
