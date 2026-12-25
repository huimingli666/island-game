/**
 * 资产加载器（T08）：
 * 使用 Three.js 原生 GLTFLoader + KTX2Loader + MeshoptDecoder 加载正式 GLB；
 * 正式资产缺失 / 加载失败时平滑回退到程序化白盒占位（createPlaceholder）。
 */

import { LoadingManager, type Object3D, type WebGLRenderer } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
// @ts-ignore -- @types/three 的声明 re-export meshoptimizer 子包；运行时模块为 Three 自带的独立实现
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

export interface AssetLoaderOptions {
  /** 传入渲染器以启用 KTX2 压缩纹理支持（detectSupport）。 */
  renderer?: WebGLRenderer;
  manager?: LoadingManager;
  /** Basis Universal 转码器 WASM/JS 所在目录，默认 'assets/basis/'。 */
  ktx2TranscoderPath?: string;
}

export interface AssetLoadResult<T extends Object3D = Object3D> {
  object: T;
  source: 'glb' | 'placeholder';
  error?: Error;
}

export class AssetLoader {
  private readonly manager: LoadingManager;
  private readonly gltfLoader: GLTFLoader;
  private readonly ktx2Loader: KTX2Loader | null = null;

  constructor(options: AssetLoaderOptions = {}) {
    this.manager = options.manager ?? new LoadingManager();
    this.gltfLoader = new GLTFLoader(this.manager);
    this.gltfLoader.setMeshoptDecoder(MeshoptDecoder);
    if (options.renderer) {
      const ktx2 = new KTX2Loader(this.manager);
      ktx2.setTranscoderPath(options.ktx2TranscoderPath ?? 'assets/basis/');
      ktx2.detectSupport(options.renderer);
      this.gltfLoader.setKTX2Loader(ktx2);
      this.ktx2Loader = ktx2;
    }
  }

  /** 加载 GLB 并返回场景根节点；失败时 reject，由调用方决定回退策略。 */
  loadGLB(url: string): Promise<Object3D> {
    return new Promise<Object3D>((resolve, reject) => {
      this.gltfLoader.load(
        url,
        (gltf) => resolve(gltf.scene),
        undefined,
        (error) => {
          reject(
            error instanceof Error
              ? error
              : new Error(`AssetLoader: failed to load "${url}"`),
          );
        },
      );
    });
  }

  /** 加载正式 GLB；缺失或失败时调用 createPlaceholder 平滑回退，不向调用方抛错。 */
  async loadWithFallback<T extends Object3D>(
    url: string,
    createPlaceholder: () => T,
  ): Promise<AssetLoadResult<T>> {
    try {
      const object = await this.loadGLB(url);
      return { object: object as T, source: 'glb' };
    } catch (error) {
      const object = createPlaceholder();
      const normalized = error instanceof Error ? error : new Error(String(error));
      return { object, source: 'placeholder', error: normalized };
    }
  }

  dispose(): void {
    this.ktx2Loader?.dispose();
  }
}
