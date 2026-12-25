/**
 * 真实资产即插即用注册表（路线 A）：
 * - 读取 public/assets/asset-manifest.json；仅对 enabled: true 的条目发起加载（零 404）。
 * - 模型：自动按 Box3 归一化缩放至 targetHeightM、脚底对齐 y=0、开启投影、保留原父节点与挂点；
 *   若自带骨骼/关键帧动画，自动挂载 AnimationMixer 由 update(dt) 驱动。
 * - 天空盒与贴图：加载后热替换 SkyDome + scene.environment (PMREM) 以及地形/道路/屋瓦 PBR 贴图。
 */

import {
  AnimationMixer,
  Box3,
  Mesh,
  MeshStandardMaterial,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
  type Group,
  type Object3D,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
// @ts-ignore -- 运行时为 Three.js 自带的 meshopt decoder 模块
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { IslandSliceScene } from './IslandSliceScene';
import { groundHeightAt } from './terrainHeight';

export interface AssetManifestSkybox {
  enabled: boolean;
  url: string;
  environmentIntensity?: number;
}

export interface AssetManifestTextureItem {
  enabled: boolean;
  url: string;
}

export interface AssetManifestModelItem {
  id: string;
  targetNode: string;
  url: string;
  enabled: boolean;
  mode: 'replace' | 'add';
  targetHeightM: number;
  rotationYDeg?: number;
  position?: [number, number, number];
  playAnimation?: boolean;
}

export interface AssetManifest {
  version: number;
  skybox?: AssetManifestSkybox;
  textures?: Record<string, AssetManifestTextureItem>;
  models?: AssetManifestModelItem[];
}

export interface RealAssetApplyReport {
  skyboxLoaded: boolean;
  texturesLoaded: string[];
  modelsLoaded: string[];
  errors: string[];
}

/** 根据 Box3 计算等比缩放系数与脚底 y 归零偏移（纯函数，方便单元测试）。 */
export function computeModelNormalization(
  boxMinY: number,
  boxMaxY: number,
  targetHeightM: number,
): { scale: number; offsetY: number } {
  const height = boxMaxY - boxMinY;
  if (!Number.isFinite(height) || height <= 0.0001 || !Number.isFinite(targetHeightM) || targetHeightM <= 0) {
    return { scale: 1, offsetY: 0 };
  }
  const scale = targetHeightM / height;
  const offsetY = -boxMinY * scale;
  return { scale, offsetY };
}

/** 仅筛选 manifest 中明确启用的资产条目。 */
export function getEnabledManifestEntries(manifest: AssetManifest): {
  skybox: AssetManifestSkybox | null;
  textures: Array<{ key: string; item: AssetManifestTextureItem }>;
  models: AssetManifestModelItem[];
} {
  const skybox = manifest.skybox?.enabled ? manifest.skybox : null;
  const textures = Object.entries(manifest.textures ?? {})
    .filter(([, item]) => item?.enabled)
    .map(([key, item]) => ({ key, item }));
  const models = (manifest.models ?? []).filter((item) => item?.enabled);
  return { skybox, textures, models };
}

export class RealAssetRegistry {
  private readonly mixers: AnimationMixer[] = [];
  private readonly loadedTextures: Texture[] = [];
  private readonly addedObjects: Array<{ parent: Object3D; child: Object3D }> = [];
  private ktx2Loader: KTX2Loader | null = null;
  private disposed = false;

  /**
   * 异步读取并应用 manifest；任何单个资产失败只记录警告，绝不阻塞游戏主流程。
   */
  async loadFromManifest(
    manifestUrl: string,
    island: IslandSliceScene,
    scene: Scene,
    renderer: WebGLRenderer,
  ): Promise<RealAssetApplyReport> {
    const report: RealAssetApplyReport = {
      skyboxLoaded: false,
      texturesLoaded: [],
      modelsLoaded: [],
      errors: [],
    };
    if (this.disposed) return report;

    let manifest: AssetManifest;
    try {
      const response = await fetch(manifestUrl, { cache: 'no-cache' });
      if (!response.ok) {
        report.errors.push(`manifest HTTP ${response.status}`);
        return report;
      }
      manifest = (await response.json()) as AssetManifest;
    } catch (error) {
      report.errors.push(`manifest fetch failed: ${String(error)}`);
      return report;
    }

    const enabled = getEnabledManifestEntries(manifest);
    if (!enabled.skybox && enabled.textures.length === 0 && enabled.models.length === 0) {
      return report;
    }

    const textureLoader = new TextureLoader();

    // 1. 4K Equirectangular 全景天空盒 + 高精 PMREM IBL
    if (enabled.skybox) {
      try {
        const tex = await textureLoader.loadAsync(enabled.skybox.url);
        if (this.disposed) {
          tex.dispose();
          return report;
        }
        tex.colorSpace = SRGBColorSpace;
        this.loadedTextures.push(tex);
        const envTex = island.applySkyTexture(renderer, tex);
        scene.environment = envTex;
        if (typeof enabled.skybox.environmentIntensity === 'number') {
          scene.environmentIntensity = enabled.skybox.environmentIntensity;
        }
        report.skyboxLoaded = true;
      } catch (error) {
        report.errors.push(`skybox(${enabled.skybox.url}): ${String(error)}`);
      }
    }

    // 2. 地表 / 道路 / 屋瓦 PBR 无缝贴图热替换
    for (const { key, item } of enabled.textures) {
      try {
        const tex = await textureLoader.loadAsync(item.url);
        if (this.disposed) {
          tex.dispose();
          return report;
        }
        const isNormal = key.toLowerCase().includes('normal');
        tex.colorSpace = isNormal ? NoColorSpace : SRGBColorSpace;
        tex.wrapS = RepeatWrapping;
        tex.wrapT = RepeatWrapping;
        tex.needsUpdate = true;
        this.loadedTextures.push(tex);
        this.applyTextureByKey(island, key, tex);
        report.texturesLoaded.push(key);
      } catch (error) {
        report.errors.push(`texture(${key}): ${String(error)}`);
      }
    }

    // 3. 真实 GLB 模型（支持 Meshopt + KTX2 + 自动归一化 + AnimationMixer）
    if (enabled.models.length > 0) {
      const gltfLoader = new GLTFLoader();
      gltfLoader.setMeshoptDecoder(MeshoptDecoder);
      try {
        const ktx2 = new KTX2Loader();
        ktx2.setTranscoderPath('assets/basis/');
        ktx2.detectSupport(renderer);
        gltfLoader.setKTX2Loader(ktx2);
        this.ktx2Loader = ktx2;
      } catch {
        // 未部署 basis 转码器时不阻塞普通 PBR GLB 加载
      }

      for (const entry of enabled.models) {
        try {
          const gltf = await gltfLoader.loadAsync(entry.url);
          if (this.disposed) return report;
          const modelRoot: Group = gltf.scene;
          modelRoot.name = `${entry.targetNode}_GLB`;

          // 计算包围盒并等比归一化至目标高度、脚底归零
          const box = new Box3().setFromObject(modelRoot);
          const { scale, offsetY } = computeModelNormalization(
            box.min.y,
            box.max.y,
            entry.targetHeightM,
          );
          modelRoot.scale.setScalar(scale);
          modelRoot.position.y += offsetY;
          if (entry.rotationYDeg) {
            modelRoot.rotation.y = (entry.rotationYDeg * Math.PI) / 180;
          }
          modelRoot.traverse((child) => {
            const mesh = child as Mesh;
            if (mesh.isMesh) {
              mesh.castShadow = true;
              mesh.receiveShadow = true;
            }
          });

          if (entry.mode === 'replace') {
            const target = island.getObjectByName(entry.targetNode);
            if (!target) {
              report.errors.push(`model(${entry.id}): target node ${entry.targetNode} not found`);
              continue;
            }
            // 隐藏原白盒占位子网格，但保留原父节点、接触阴影与标准挂载点（如 SK_Poppy_HandsMount）
            for (const child of target.children) {
              if (child.name.endsWith('_ContactShadow') || child.name.endsWith('Mount')) {
                continue;
              }
              child.visible = false;
            }
            target.add(modelRoot);
            this.addedObjects.push({ parent: target, child: modelRoot });
          } else {
            const [px = 0, py = 0, pz = 0] = entry.position ?? [0, 0, 0];
            const worldY = py === 0 ? groundHeightAt(px, pz) : py;
            modelRoot.position.set(px, worldY + offsetY, pz);
            island.add(modelRoot);
            this.addedObjects.push({ parent: island, child: modelRoot });
          }

          if (entry.playAnimation && gltf.animations.length > 0) {
            const mixer = new AnimationMixer(modelRoot);
            const action = mixer.clipAction(gltf.animations[0]!);
            action.play();
            this.mixers.push(mixer);
          }

          report.modelsLoaded.push(entry.id);
        } catch (error) {
          report.errors.push(`model(${entry.id}): ${String(error)}`);
        }
      }
    }

    // 防止未使用变量警告
    void Vector3;
    return report;
  }

  private applyTextureByKey(island: IslandSliceScene, key: string, tex: Texture): void {
    const mapTarget = (objectName: string, isNormal: boolean, repeat?: [number, number]): void => {
      const obj = island.getObjectByName(objectName) as Mesh | undefined;
      if (!obj || !(obj.material instanceof MeshStandardMaterial)) return;
      if (repeat) tex.repeat.set(repeat[0], repeat[1]);
      if (isNormal) {
        obj.material.normalMap = tex;
      } else {
        obj.material.map = tex;
      }
      obj.material.needsUpdate = true;
    };

    switch (key) {
      case 'grassAlbedo':
        mapTarget('SM_Island_Base', false);
        break;
      case 'grassNormal':
        mapTarget('SM_Island_Base', true);
        break;
      case 'roadAlbedo':
        mapTarget('SM_Road_EW', false, [8, 1]);
        mapTarget('SM_Road_NS', false, [1, 7]);
        break;
      case 'roadNormal':
        mapTarget('SM_Road_EW', true, [8, 1]);
        mapTarget('SM_Road_NS', true, [1, 7]);
        break;
      case 'roofAlbedo':
        mapTarget('SM_Home_Roof', false, [2, 2]);
        break;
      default:
        break;
    }
  }

  update(deltaSeconds: number): void {
    if (this.disposed) return;
    for (const mixer of this.mixers) {
      mixer.update(deltaSeconds);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const mixer of this.mixers) {
      mixer.stopAllAction();
    }
    this.mixers.length = 0;
    for (const { parent, child } of this.addedObjects) {
      parent.remove(child);
    }
    this.addedObjects.length = 0;
    for (const tex of this.loadedTextures) {
      tex.dispose();
    }
    this.loadedTextures.length = 0;
    this.ktx2Loader?.dispose();
    this.ktx2Loader = null;
  }
}
