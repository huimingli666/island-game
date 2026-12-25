/**
 * 拍照模式（T06）：
 * 仅在 PhotoMode.enter() 后启用轻量 DoF 景深后期管线（原生 Three.js addons：
 * EffectComposer + RenderPass + BokehPass + OutputPass），exit() 立即关闭并释放资源。
 * 日常漫游不启用 DoF；不使用 SSR / raymarch。
 */

import { Vector2, type Camera, type Scene, type WebGLRenderer } from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export interface PhotoModeOptions {
  renderer: WebGLRenderer;
  /** DoF 对焦距离（米），默认 8。 */
  focusDistance?: number;
  /** 光圈系数，越大景深越浅。 */
  aperture?: number;
  /** 最大模糊量。 */
  maxBlur?: number;
}

const DEFAULT_FOCUS_DISTANCE = 8;
const DEFAULT_APERTURE = 0.002;
const DEFAULT_MAX_BLUR = 0.008;

export class PhotoMode {
  private readonly renderer: WebGLRenderer;
  private readonly focusDistance: number;
  private readonly aperture: number;
  private readonly maxBlur: number;
  private composer: EffectComposer | null = null;
  private bokehPass: BokehPass | null = null;
  private renderPass: RenderPass | null = null;
  private outputPass: OutputPass | null = null;
  private activeFlag = false;
  private dofEnabledFlag = true;
  private sceneRef: Scene | null = null;
  private cameraRef: Camera | null = null;

  constructor(options: PhotoModeOptions) {
    this.renderer = options.renderer;
    this.focusDistance = options.focusDistance ?? DEFAULT_FOCUS_DISTANCE;
    this.aperture = options.aperture ?? DEFAULT_APERTURE;
    this.maxBlur = options.maxBlur ?? DEFAULT_MAX_BLUR;
  }

  get active(): boolean {
    return this.activeFlag;
  }

  get dofEnabled(): boolean {
    return this.dofEnabledFlag;
  }

  /** 进入拍照模式：按需创建后期管线并开启轻量 DoF。 */
  enter(scene: Scene, camera: Camera): void {
    this.sceneRef = scene;
    this.cameraRef = camera;
    if (this.activeFlag) {
      this.renderPass!.scene = scene;
      this.renderPass!.camera = camera;
      if (this.bokehPass) {
        this.bokehPass.scene = scene;
        this.bokehPass.camera = camera;
      }
      return;
    }
    this.activeFlag = true;
    this.buildComposer();
  }

  /** 退出拍照模式：立即关闭并释放后期管线资源。 */
  exit(): void {
    this.activeFlag = false;
    this.disposeComposer();
  }

  /** 画质降级或拍照参数控制：关闭 DoF 后管线仍可用于输出。 */
  setDofEnabled(enabled: boolean): void {
    this.dofEnabledFlag = enabled;
    if (this.bokehPass) {
      this.bokehPass.enabled = enabled;
    }
  }

  resize(width: number, height: number, pixelRatio: number): void {
    if (!this.composer) return;
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
  }

  /**
   * 每帧调用：处于拍照模式时通过后期管线渲染并返回 true；
   * 否则返回 false，由调用方走常规 renderer.render()。
   */
  render(scene: Scene, camera: Camera): boolean {
    if (!this.activeFlag) return false;
    if (!this.composer) {
      this.sceneRef = scene;
      this.cameraRef = camera;
      this.buildComposer();
    } else if (this.sceneRef !== scene || this.cameraRef !== camera) {
      this.sceneRef = scene;
      this.cameraRef = camera;
      if (this.renderPass) {
        this.renderPass.scene = scene;
        this.renderPass.camera = camera;
      }
      if (this.bokehPass) {
        this.bokehPass.scene = scene;
        this.bokehPass.camera = camera;
      }
    }
    if (this.composer) {
      this.composer.render();
      return true;
    }
    return false;
  }

  dispose(): void {
    this.activeFlag = false;
    this.disposeComposer();
    this.sceneRef = null;
    this.cameraRef = null;
  }

  private buildComposer(): void {
    const scene = this.sceneRef;
    const camera = this.cameraRef;
    if (!scene || !camera) {
      throw new Error('PhotoMode.enter: scene and camera are required');
    }
    this.disposeComposer();
    const composer = new EffectComposer(this.renderer);
    const renderPass = new RenderPass(scene, camera);
    const bokehPass = new BokehPass(scene, camera, {
      focus: this.focusDistance,
      aperture: this.aperture,
      maxblur: this.maxBlur,
    });
    bokehPass.enabled = this.dofEnabledFlag;
    const outputPass = new OutputPass();
    composer.addPass(renderPass);
    composer.addPass(bokehPass);
    composer.addPass(outputPass);

    const size = this.renderer.getSize(new Vector2());
    const pixelRatio = this.renderer.getPixelRatio();
    composer.setPixelRatio(pixelRatio);
    composer.setSize(size.x, size.y);

    this.composer = composer;
    this.renderPass = renderPass;
    this.bokehPass = bokehPass;
    this.outputPass = outputPass;
  }

  private disposeComposer(): void {
    this.bokehPass?.dispose();
    this.renderPass?.dispose();
    this.outputPass?.dispose();
    this.composer?.dispose();
    this.bokehPass = null;
    this.renderPass = null;
    this.outputPass = null;
    this.composer = null;
  }
}
