/**
 * R05 · 电影感轻后期（EffectComposer）：
 * RenderPass（线性 HDR）→ 极轻 UnrealBloom（仅高光波光/灯塔灯芯/亮云发光）→
 * OutputPass（ACESFilmic + sRGB）→ 微暖色温/轻对比/柔暗角（ShaderPass）。
 *
 * 性能守卫：Med/High 默认启用；Low 档、或 PixelRatio 被降级 ≤0.85 时自动关闭 Bloom（可 setEnabled 一键整体关闭），
 * 防止 SwiftShader/低端设备被全屏多 pass 拖垮。尺寸变化时由 EngineHost.resize 同步。
 */

import {
  HalfFloatType,
  Vector2,
  WebGLRenderTarget,
  type Camera,
  type Scene,
  type WebGLRenderer,
} from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { QualityState } from './QualityManager';

const GRADE_SHADER = {
  name: 'IslandColorGrade',
  uniforms: {
    tDiffuse: { value: null },
    uWarmth: { value: 0.22 },
    uContrast: { value: 1.035 },
    uSaturation: { value: 1.06 },
    uVignette: { value: 0.13 },
    uNightFactor: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uWarmth;
    uniform float uContrast;
    uniform float uSaturation;
    uniform float uVignette;
    uniform float uNightFactor;
    varying vec2 vUv;

    void main() {
      vec3 color = texture2D( tDiffuse, vUv ).rgb;
      // 轻饱和度 + 轻对比（保持发丝级高光不过曝）。
      float luma = dot( color, vec3( 0.2126, 0.7152, 0.0722 ) );
      color = mix( vec3( luma ), color, uSaturation );
      color = ( color - 0.5 ) * uContrast + 0.5;
      // 日间轻暖阳、夜间轻冷青；仅毫厘级偏移，避免滤镜感。
      float dayWarm = uWarmth * ( 1.0 - uNightFactor );
      color *= mix( vec3( 1.0 ), vec3( 1.035, 1.008, 0.965 ), dayWarm );
      color *= mix( vec3( 1.0 ), vec3( 0.955, 0.99, 1.045 ), uNightFactor * 0.55 );
      // 极淡暗角，聚焦画面中心主体。
      vec2 centered = vUv - 0.5;
      float vignette = smoothstep( 0.38, 0.92, length( centered ) );
      color *= 1.0 - uVignette * vignette;
      gl_FragColor = vec4( clamp( color, 0.0, 1.0 ), 1.0 );
    }
  `,
};

export interface PostPipelineOptions {
  width?: number;
  height?: number;
  /** 高光 Bloom 强度（默认 0.32，极轻）。 */
  bloomStrength?: number;
  /** Bloom 半径（默认 0.4）。 */
  bloomRadius?: number;
  /** Bloom 亮度阈值（默认 0.92，只照亮 HDR 高光）。 */
  bloomThreshold?: number;
  /** 是否启用色温/对比/暗角后期（默认 true）。 */
  colorGrade?: boolean;
  /** 总开关（默认 true）。 */
  enabled?: boolean;
  /** 采样数（默认 0，保证低端性能；抗锯齿由 renderer antialias 提供）。 */
  samples?: number;
}

export class PostPipeline {
  readonly composer: EffectComposer;
  readonly renderPass: RenderPass;
  readonly bloomPass: UnrealBloomPass;
  readonly outputPass: OutputPass;
  readonly gradePass: ShaderPass | null;
  readonly bloomResolution = new Vector2(1, 1);
  enabled: boolean;
  private bloomAllowed = true;
  private bloomBaseStrength: number;
  private width = 1;
  private height = 1;
  private pixelRatio = 1;

  constructor(
    renderer: WebGLRenderer,
    scene: Scene,
    camera: Camera,
    options: PostPipelineOptions = {},
  ) {
    this.enabled = options.enabled ?? true;
    this.bloomBaseStrength = options.bloomStrength ?? 0.32;
    const size = renderer.getSize(new Vector2());
    this.width = Math.max(1, Math.floor(options.width ?? size.x));
    this.height = Math.max(1, Math.floor(options.height ?? size.y));
    const target = new WebGLRenderTarget(this.width, this.height, {
      type: HalfFloatType,
      samples: options.samples ?? 0,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.composer = new EffectComposer(renderer, target);
    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);
    this.bloomResolution.set(this.width, this.height);
    this.bloomPass = new UnrealBloomPass(
      this.bloomResolution,
      this.bloomBaseStrength,
      options.bloomRadius ?? 0.4,
      options.bloomThreshold ?? 0.92,
    );
    this.composer.addPass(this.bloomPass);
    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);
    if (options.colorGrade ?? true) {
      this.gradePass = new ShaderPass(GRADE_SHADER);
      this.composer.addPass(this.gradePass);
    } else {
      this.gradePass = null;
    }
    this.composer.setPixelRatio(1);
    this.composer.setSize(this.width, this.height);
  }

  setSize(width: number, height: number, pixelRatio = 1): void {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return;
    }
    this.width = Math.floor(width);
    this.height = Math.floor(height);
    this.pixelRatio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1;
    this.composer.setPixelRatio(this.pixelRatio);
    this.composer.setSize(this.width, this.height);
    this.bloomResolution.set(
      Math.max(1, Math.floor(this.width * this.pixelRatio)),
      Math.max(1, Math.floor(this.height * this.pixelRatio)),
    );
  }

  /** 画质档位联动：Low 档 / 降级像素比 ≤0.85 时自动关闭 Bloom（保留色温后期）。 */
  setQualityState(state: Pick<QualityState, 'tier' | 'pixelRatio'>): void {
    this.bloomAllowed = state.tier !== 'Low' && state.pixelRatio > 0.85;
    this.bloomPass.enabled = this.bloomAllowed;
    this.bloomPass.strength = this.bloomAllowed ? this.bloomBaseStrength : 0;
  }

  setBloomEnabled(enabled: boolean): void {
    this.bloomAllowed = enabled;
    this.bloomPass.enabled = enabled;
    this.bloomPass.strength = enabled ? this.bloomBaseStrength : 0;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  setNightFactor(nightFactor: number): void {
    if (!Number.isFinite(nightFactor)) return;
    const clamped = Math.max(0, Math.min(1, nightFactor));
    if (this.gradePass) {
      const uniform = this.gradePass.uniforms.uNightFactor;
      if (uniform) uniform.value = clamped;
    }
    // 入夜时 Bloom 减弱，避免夜空/星星过曝。
    const strength = this.bloomAllowed
      ? this.bloomBaseStrength * (1 - clamped * 0.45)
      : 0;
    this.bloomPass.strength = strength;
  }

  render(deltaSeconds = 0): void {
    if (!this.enabled) return;
    this.composer.render(deltaSeconds);
  }

  dispose(): void {
    this.composer.dispose();
    this.bloomPass.dispose();
    this.outputPass.dispose();
    this.gradePass?.dispose();
  }
}
