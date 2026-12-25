/**
 * 原生 Three.js 场景宿主（T06）：
 * - 锁定 WebGLRenderer（ACESFilmicToneMapping + SRGBColorSpace），不使用 WebGPU；
 * - 主循环：固定步长累加器 + 最大 dt 钳制，防止切后台回来跳变；
 * - ResizeObserver 自适应、画质状态应用（pixelRatio / 阴影开关 / DoF）、PerfHud 与 PhotoMode 挂钩；
 * - 完整 dispose() 释放监听、渲染器与上下文。
 */

import {
  ACESFilmicToneMapping,
  PCFSoftShadowMap,
  PerspectiveCamera,
  SRGBColorSpace,
  WebGLRenderer,
  type Camera,
  type Material,
  type Scene,
} from 'three';
import { PerfHud } from './PerfHud';
import { PhotoMode } from './PhotoMode';
import type { PostPipeline } from './PostPipeline';
import { QualityManager } from './QualityManager';
import type { QualityState } from './QualityManager';

const DEFAULT_FIXED_STEP_MS = 1000 / 60;
const DEFAULT_MAX_DELTA_MS = 100;
const DEFAULT_MAX_SUB_STEPS = 5;

export interface EngineHostOptions {
  canvas: HTMLCanvasElement;
  qualityManager?: QualityManager;
  perfHud?: PerfHud;
  photoMode?: PhotoMode;
  /** R05 可选电影感后期管线（RenderPass → Bloom → ACES OutputPass → 色温/暗角）。 */
  postPipeline?: PostPipeline | null;
  fixedStepMs?: number;
  maxDeltaMs?: number;
  maxSubSteps?: number;
  toneMappingExposure?: number;
  onFixedUpdate?: (fixedStepSeconds: number) => void;
  onFrame?: (deltaMs: number, frameIndex: number) => void;
  onQualityChange?: (state: QualityState) => void;
}

function markMaterialsNeedsUpdate(root: Scene): void {
  root.traverse((object) => {
    const material = (object as { material?: Material | Material[] }).material;
    if (!material) return;
    const materials = Array.isArray(material) ? material : [material];
    for (const entry of materials) {
      entry.needsUpdate = true;
    }
  });
}

export class EngineHost {
  readonly renderer: WebGLRenderer;
  readonly qualityManager: QualityManager;

  private readonly canvas: HTMLCanvasElement;
  private readonly perfHud: PerfHud | undefined;
  private readonly photoMode: PhotoMode | undefined;
  private readonly fixedStepMs: number;
  private readonly maxDeltaMs: number;
  private readonly maxSubSteps: number;
  private readonly unsubscribeQuality: () => void;
  private onFixedUpdate: ((fixedStepSeconds: number) => void) | undefined;
  private onFrame: ((deltaMs: number, frameIndex: number) => void) | undefined;
  private readonly onQualityChange: ((state: QualityState) => void) | undefined;
  private postPipeline: PostPipeline | null = null;

  private scene: Scene | null = null;
  private camera: Camera | null = null;
  private width = 1;
  private height = 1;
  private lastTimestamp: number | null = null;
  private accumulatorMs = 0;
  private frameIndex = 0;
  private rafId: number | null = null;
  private running = false;
  private disposed = false;
  private lastShadowsEnabled: boolean;
  private resizeObserver: ResizeObserver | null = null;

  constructor(options: EngineHostOptions) {
    this.canvas = options.canvas;
    this.qualityManager = options.qualityManager ?? new QualityManager();
    this.perfHud = options.perfHud;
    this.photoMode = options.photoMode;
    this.postPipeline = options.postPipeline ?? null;
    this.onFixedUpdate = options.onFixedUpdate;
    this.onFrame = options.onFrame;
    this.onQualityChange = options.onQualityChange;

    this.fixedStepMs = options.fixedStepMs ?? DEFAULT_FIXED_STEP_MS;
    this.maxDeltaMs = options.maxDeltaMs ?? DEFAULT_MAX_DELTA_MS;
    this.maxSubSteps = Math.max(1, Math.floor(options.maxSubSteps ?? DEFAULT_MAX_SUB_STEPS));
    if (!(this.fixedStepMs > 0) || !(this.maxDeltaMs > 0)) {
      throw new RangeError('EngineHost: fixedStepMs and maxDeltaMs must be > 0');
    }

    const initialQuality = this.qualityManager.getState();
    this.renderer = new WebGLRenderer({
      canvas: this.canvas,
      antialias: initialQuality.antialias,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    if (options.toneMappingExposure !== undefined) {
      this.renderer.toneMappingExposure = options.toneMappingExposure;
    }
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.lastShadowsEnabled = !initialQuality.shadowsEnabled;
    this.applyQuality(initialQuality);
    this.unsubscribeQuality = this.qualityManager.onChange((state) => {
      this.applyQuality(state);
    });

    this.handleResize();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.handleResize();
      });
      this.resizeObserver.observe(this.canvas);
    }
  }

  /** 绑定主场景与相机（相机若为 PerspectiveCamera 会自动同步宽高比）。 */
  setScene(scene: Scene, camera: Camera): void {
    this.scene = scene;
    this.camera = camera;
    this.applyCameraAspect();
    this.photoMode?.resize(this.width, this.height, this.qualityManager.getState().pixelRatio);
    this.postPipeline?.setSize(
      this.width,
      this.height,
      this.qualityManager.getState().pixelRatio,
    );
  }

  /** 装配/替换 R05 后期管线（null 表示直出渲染）。 */
  setPostPipeline(postPipeline: PostPipeline | null): void {
    this.postPipeline = postPipeline;
    if (postPipeline) {
      postPipeline.setSize(this.width, this.height, this.qualityManager.getState().pixelRatio);
      postPipeline.setQualityState(this.qualityManager.getState());
    }
  }

  get post(): PostPipeline | null {
    return this.postPipeline;
  }

  start(): void {
    if (this.running || this.disposed) return;
    this.running = true;
    this.lastTimestamp = null;
    this.accumulatorMs = 0;
    this.rafId = requestAnimationFrame(this.frame);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  get isRunning(): boolean {
    return this.running;
  }

  get frameCount(): number {
    return this.frameIndex;
  }

  get size(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  resize(width: number, height: number): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return;
    }
    this.width = Math.floor(width);
    this.height = Math.floor(height);
    this.renderer.setSize(this.width, this.height, false);
    this.applyCameraAspect();
    this.photoMode?.resize(
      this.width,
      this.height,
      this.qualityManager.getState().pixelRatio,
    );
    this.postPipeline?.setSize(
      this.width,
      this.height,
      this.qualityManager.getState().pixelRatio,
    );
  }

  /** 每帧手动渲染入口（测试或自定义循环使用）；正常由 start() 的 rAF 循环调用。 */
  renderOnce(timestampMs: number): void {
    this.stepFrame(timestampMs);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubscribeQuality();
    this.photoMode?.dispose();
    this.postPipeline?.dispose();
    this.postPipeline = null;
    this.perfHud?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.scene = null;
    this.camera = null;
    this.onFixedUpdate = undefined;
    this.onFrame = undefined;
  }

  private readonly frame = (timestamp: number): void => {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.frame);
    this.stepFrame(timestamp);
  };

  private stepFrame(timestamp: number): void {
    if (this.disposed) return;
    const rawDeltaMs =
      this.lastTimestamp === null ? 0 : Math.max(0, timestamp - this.lastTimestamp);
    this.lastTimestamp = timestamp;
    const deltaMs = Math.min(rawDeltaMs, this.maxDeltaMs);

    this.accumulatorMs += deltaMs;
    let subSteps = 0;
    while (this.accumulatorMs >= this.fixedStepMs && subSteps < this.maxSubSteps) {
      this.onFixedUpdate?.(this.fixedStepMs / 1000);
      this.accumulatorMs -= this.fixedStepMs;
      subSteps += 1;
    }
    if (subSteps >= this.maxSubSteps) {
      this.accumulatorMs = 0;
    }

    if (rawDeltaMs > 0) {
      this.qualityManager.recordFrame(rawDeltaMs, timestamp);
    }

    this.frameIndex += 1;
    this.onFrame?.(deltaMs, this.frameIndex);

    if (this.scene && this.camera) {
      const quality = this.qualityManager.getState();
      this.photoMode?.setDofEnabled(quality.dofAllowed);
      // R05：PostPipeline 多 pass 时 renderer.info 会在每次内部 render 自动重置；改为每帧手动 reset 并
      // 累计整个帧（阴影 + 场景 + Bloom/Output/Grade passes），PerfHud 才是真实 DC/Tris（含后期开销）。
      this.renderer.info.autoReset = false;
      this.renderer.info.reset();
      const renderedByPhotoMode = this.photoMode?.render(this.scene, this.camera) ?? false;
      if (!renderedByPhotoMode && this.postPipeline && this.postPipeline.enabled) {
        this.postPipeline.render(deltaMs / 1000);
      } else if (!renderedByPhotoMode) {
        this.renderer.render(this.scene, this.camera);
      }
      if (this.perfHud) {
        this.perfHud.recordFrame(
          rawDeltaMs,
          this.renderer.info,
          this.qualityManager.getState(),
        );
      }
    }
  }

  private applyQuality(state: QualityState): void {
    this.renderer.setPixelRatio(state.pixelRatio);
    const shadowsChanged = this.lastShadowsEnabled !== state.shadowsEnabled;
    this.renderer.shadowMap.enabled = state.shadowsEnabled;
    this.lastShadowsEnabled = state.shadowsEnabled;
    if (shadowsChanged && this.scene) {
      markMaterialsNeedsUpdate(this.scene);
    }
    this.photoMode?.setDofEnabled(state.dofAllowed);
    this.photoMode?.resize(this.width, this.height, state.pixelRatio);
    this.postPipeline?.setSize(this.width, this.height, state.pixelRatio);
    this.postPipeline?.setQualityState(state);
    this.onQualityChange?.(state);
  }

  private applyCameraAspect(): void {
    if (this.camera instanceof PerspectiveCamera) {
      this.camera.aspect = this.width / this.height;
      this.camera.updateProjectionMatrix();
    }
  }

  private handleResize(): void {
    const width =
      this.canvas.clientWidth ||
      (typeof window !== 'undefined' ? window.innerWidth : 0) ||
      this.width;
    const height =
      this.canvas.clientHeight ||
      (typeof window !== 'undefined' ? window.innerHeight : 0) ||
      this.height;
    this.resize(width, height);
  }
}
