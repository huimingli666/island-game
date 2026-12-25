/**
 * R05 · 真实 HDRI 天空与 IBL（PolyHaven CC0 2K HDR）。
 *
 * - 用 RGBELoader 加载 `assets/skybox/shinkai_sky.hdr` 等距柱状全景；
 * - 同一张 HDR 既作为 scene.background（真实积雨云天空），也经 PMREMGenerator.fromEquirectangular
 *   生成 scene.environment（真实环境反射/漫反射 IBL），彻底替换程序渐层天空；
 * - 支持天穹旋转对齐太阳/海浪波光方向、背景/环境曝光独立调节、护眼入夜的平滑曝光插值；
 * - .hdr 缺失或解码失败时安全回退（返回 false，不抛异常、不产生 console.error），由场景方接程序天空。
 */

import {
  EquirectangularReflectionMapping,
  PMREMGenerator,
  type Scene,
  type Texture,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';

export interface HdriEnvironmentOptions {
  /** 等距柱状 HDR 路径，默认 assets/skybox/shinkai_sky.hdr（2K，约 5.2MB）。 */
  url?: string;
  /** 白天背景曝光，默认 1.0。 */
  backgroundIntensity?: number;
  /** 白天环境 IBL 强度，默认 0.95。 */
  environmentIntensity?: number;
  /** 天穹/环境绕 Y 轴旋转（弧度）；用于对齐太阳光晕与海面碎光。 */
  rotationY?: number;
  /** 护眼入夜最低背景曝光比例（0..1），默认 0.14。 */
  nightBackgroundScale?: number;
  /** 护眼入夜最低 IBL 强度比例（0..1），默认 0.28。 */
  nightEnvironmentScale?: number;
}

export interface HdriEnvironmentState {
  loaded: boolean;
  usedHdri: boolean;
  url: string;
  backgroundIntensity: number;
  environmentIntensity: number;
  rotationY: number;
  nightFactor: number;
}

const DEFAULT_URL = 'assets/skybox/shinkai_sky.hdr';
const DEFAULT_BACKGROUND_INTENSITY = 1.0;
const DEFAULT_ENVIRONMENT_INTENSITY = 0.95;
const DEFAULT_NIGHT_BACKGROUND_SCALE = 0.14;
const DEFAULT_NIGHT_ENVIRONMENT_SCALE = 0.28;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export class HdriEnvironment {
  private scene: Scene | null = null;
  private hdrTexture: Texture | null = null;
  private pmremTarget: WebGLRenderTarget | null = null;
  private readonly options: Required<HdriEnvironmentOptions>;
  private loadedFlag = false;
  private usedHdriFlag = false;
  private nightFactor = 0;

  constructor(options: HdriEnvironmentOptions = {}) {
    this.options = {
      url: options.url ?? DEFAULT_URL,
      backgroundIntensity: options.backgroundIntensity ?? DEFAULT_BACKGROUND_INTENSITY,
      environmentIntensity: options.environmentIntensity ?? DEFAULT_ENVIRONMENT_INTENSITY,
      rotationY: options.rotationY ?? 0,
      nightBackgroundScale: options.nightBackgroundScale ?? DEFAULT_NIGHT_BACKGROUND_SCALE,
      nightEnvironmentScale: options.nightEnvironmentScale ?? DEFAULT_NIGHT_ENVIRONMENT_SCALE,
    };
  }

  get state(): HdriEnvironmentState {
    return {
      loaded: this.loadedFlag,
      usedHdri: this.usedHdriFlag,
      url: this.options.url,
      backgroundIntensity: this.scene?.backgroundIntensity ?? this.options.backgroundIntensity,
      environmentIntensity:
        this.scene?.environmentIntensity ?? this.options.environmentIntensity,
      rotationY: this.options.rotationY,
      nightFactor: this.nightFactor,
    };
  }

  get texture(): Texture | null {
    return this.hdrTexture;
  }

  get environmentTexture(): Texture | null {
    return this.pmremTarget?.texture ?? null;
  }

  /**
   * 异步加载 HDRI，设置 scene.background / scene.environment。
   * 失败时安全返回 false（不修改 scene 现有背景/环境，供调用方回退程序天空）。
   */
  async load(
    renderer: WebGLRenderer,
    scene: Scene,
    options: Partial<HdriEnvironmentOptions> = {},
  ): Promise<boolean> {
    const config = { ...this.options, ...options };
    this.scene = scene;
    let hdr: Texture | null = null;
    let generator: PMREMGenerator | null = null;
    let target: WebGLRenderTarget | null = null;
    try {
      const loader = new RGBELoader();
      hdr = await loader.loadAsync(config.url);
      hdr.mapping = EquirectangularReflectionMapping;
      hdr.needsUpdate = true;
      generator = new PMREMGenerator(renderer);
      generator.compileEquirectangularShader();
      target = generator.fromEquirectangular(hdr);
      this.hdrTexture = hdr;
      this.pmremTarget = target;
      scene.background = hdr;
      scene.backgroundIntensity = config.backgroundIntensity;
      scene.backgroundRotation.set(0, config.rotationY, 0);
      scene.environment = target.texture;
      scene.environmentIntensity = config.environmentIntensity;
      scene.environmentRotation.set(0, config.rotationY, 0);
      this.loadedFlag = true;
      this.usedHdriFlag = true;
      this.nightFactor = 0;
      return true;
    } catch (error) {
      // 仅 warn：视觉回退不是控制台错误；由调用方保持/创建程序天空。
      console.warn(
        `[island] HDRI environment fallback (${config.url}):`,
        error instanceof Error ? error.message : String(error),
      );
      if (target) target.dispose();
      if (hdr) hdr.dispose();
      this.hdrTexture = null;
      this.pmremTarget = null;
      this.loadedFlag = false;
      this.usedHdriFlag = false;
      return false;
    } finally {
      generator?.dispose();
    }
  }

  /** 调整天穹旋转（同时旋转背景与环境反射，保持太阳/海浪碎光一致）。 */
  setRotationY(rotationY: number): void {
    if (!Number.isFinite(rotationY)) return;
    this.options.rotationY = rotationY;
    if (!this.scene) return;
    this.scene.backgroundRotation.set(0, rotationY, 0);
    this.scene.environmentRotation.set(0, rotationY, 0);
  }

  /** 单独调曝光（拍/日落等），不改变夜间相对比例基线。 */
  setIntensity(backgroundIntensity: number, environmentIntensity: number): void {
    if (!Number.isFinite(backgroundIntensity) || !Number.isFinite(environmentIntensity)) return;
    this.options.backgroundIntensity = Math.max(0, backgroundIntensity);
    this.options.environmentIntensity = Math.max(0, environmentIntensity);
    this.applyIntensity();
  }

  /**
   * 护眼入夜：nightFactor 0（白天基线）→ 1（深蓝夜晚），平滑压暗 HDRI 天穹与 IBL，
   * 由 SunsetController 的 nightFactor 驱动，绝不突变成黑屏/纯色。
   */
  applyNightFactor(nightFactor: number): void {
    this.nightFactor = clamp01(nightFactor);
    this.applyIntensity();
  }

  dispose(): void {
    if (this.scene) {
      if (this.scene.background === this.hdrTexture) this.scene.background = null;
      if (this.pmremTarget && this.scene.environment === this.pmremTarget.texture) {
        this.scene.environment = null;
      }
    }
    this.pmremTarget?.dispose();
    this.pmremTarget = null;
    this.hdrTexture?.dispose();
    this.hdrTexture = null;
    this.scene = null;
    this.loadedFlag = false;
    this.usedHdriFlag = false;
  }

  private applyIntensity(): void {
    if (!this.scene) return;
    const smooth = this.nightFactor * this.nightFactor * (3 - 2 * this.nightFactor);
    const bgScale = 1 - smooth * (1 - this.options.nightBackgroundScale);
    const envScale = 1 - smooth * (1 - this.options.nightEnvironmentScale);
    this.scene.backgroundIntensity = this.options.backgroundIntensity * bgScale;
    this.scene.environmentIntensity = this.options.environmentIntensity * envScale;
  }
}
