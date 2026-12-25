/**
 * Hybrid Toon-PBR 材质（T07）：
 * 基于 MeshStandardMaterial.onBeforeCompile 注入：
 * - 2 阶柔和 Ramp 漫反射（对反射直接漫反射亮度做 smoothstep 量化）；
 * - 保留 directSpecular / indirectSpecular 烤漆与金属高光，保留环境 IBL；
 * - 可选 wearMask 战损遮罩：混合底漆颜色并提高粗糙度；
 * - 柔和 Rim 光增强赛璐璐通透感。
 * 不引入第三方依赖，仅使用 Three.js 原生 ShaderChunk。
 */

import {
  Color,
  MeshStandardMaterial,
  type ColorRepresentation,
  type MeshStandardMaterialParameters,
  type Texture,
} from 'three';

export interface ToonPbrUniforms {
  uRampEdge: { value: number };
  uRampSmooth: { value: number };
  uShadowTint: { value: Color };
  uRimColor: { value: Color };
  uRimPower: { value: number };
  uRimStrength: { value: number };
  uWearMask: { value: Texture | null };
  uUseWearMask: { value: number };
  uWearStrength: { value: number };
  uBaseCoatColor: { value: Color };
}

export interface ToonPbrParams extends MeshStandardMaterialParameters {
  /** 2 阶 Ramp 的亮度阈值（0..1）。 */
  rampEdge?: number;
  /** Ramp 柔和过渡宽度。 */
  rampSmooth?: number;
  /** 阴影侧乘以的反照率色调。 */
  shadowTint?: ColorRepresentation;
  rimColor?: ColorRepresentation;
  rimPower?: number;
  rimStrength?: number;
  /** 战损遮罩（r 通道）；null 表示不启用。 */
  wearMask?: Texture | null;
  wearStrength?: number;
  /** 战损处混合的底漆颜色。 */
  baseCoatColor?: ColorRepresentation;
}

export interface ToonPbrMaterial extends MeshStandardMaterial {
  toonUniforms: ToonPbrUniforms;
}

const DEFAULT_RAMP_EDGE = 0.42;
const DEFAULT_RAMP_SMOOTH = 0.08;
const DEFAULT_SHADOW_TINT = 0x6f8fb8;
const DEFAULT_RIM_COLOR = 0xfff1d6;
const DEFAULT_RIM_POWER = 3;
const DEFAULT_RIM_STRENGTH = 0.35;
const DEFAULT_WEAR_STRENGTH = 0.6;
const DEFAULT_BASE_COAT_COLOR = 0xdde6f0;

const TOON_FRAGMENT_DECLARATIONS = /* glsl */ `
uniform float uRampEdge;
uniform float uRampSmooth;
uniform vec3 uShadowTint;
uniform vec3 uRimColor;
uniform float uRimPower;
uniform float uRimStrength;
uniform sampler2D uWearMask;
uniform float uUseWearMask;
uniform float uWearStrength;
uniform vec3 uBaseCoatColor;
varying vec2 vToonUv;
`;

const WEAR_ROUGHNESS_INJECTION = /* glsl */ `
#include <roughnessmap_fragment>
float toonWear = 0.0;
if ( uUseWearMask > 0.5 ) {
  toonWear = texture2D( uWearMask, vToonUv ).r * uWearStrength;
  roughnessFactor = mix( roughnessFactor, min( 1.0, roughnessFactor + 0.35 ), toonWear );
}
`;

const TOON_LIGHTING_INJECTION = /* glsl */ `
#include <lights_fragment_end>
{
  vec3 toonNormal = normalize( geometryNormal );
  vec3 toonViewDir = normalize( geometryViewDir );
  vec3 toonAlbedo = mix( diffuseColor.rgb, uBaseCoatColor, toonWear * 0.45 );
  float toonLuminance = dot( reflectedLight.directDiffuse, vec3( 0.299, 0.587, 0.114 ) );
  float toonRamp = smoothstep( uRampEdge - uRampSmooth, uRampEdge + uRampSmooth, toonLuminance );
  // 冷青蓝通透阴影：保留一层柔和的体积色，避免纯黑脏影；高金属件少染阴影色。
  vec3 toonShadow = mix( toonAlbedo * 0.40, uShadowTint * toonAlbedo, 0.86 ) * ( 1.0 - metalnessFactor * 0.6 );
  vec3 toonLit = max( reflectedLight.directDiffuse, toonShadow );
  vec3 toonDiffuse = mix( toonShadow, toonLit, toonRamp );
  float toonFresnel = 1.0 - clamp( dot( toonNormal, toonViewDir ), 0.0, 1.0 );
  float toonRim = pow( toonFresnel, uRimPower ) * uRimStrength;
  // 柔和边缘光：只在受光/半受光侧轻轻提亮，保持赛璐璐清爽感。
  vec3 toonRimLight = uRimColor * toonRim * ( 0.30 + 0.70 * toonRamp );
  reflectedLight.directDiffuse = toonDiffuse + toonRimLight;
}
`;

/**
 * 创建 Hybrid Toon-PBR 材质。同一份 root material 的 uniforms 通过
 * material.toonUniforms 暴露，运行时可直接修改 .value 而无需重编译。
 */
export function createToonPbrMaterial(params: ToonPbrParams = {}): ToonPbrMaterial {
  const {
    rampEdge = DEFAULT_RAMP_EDGE,
    rampSmooth = DEFAULT_RAMP_SMOOTH,
    shadowTint = DEFAULT_SHADOW_TINT,
    rimColor = DEFAULT_RIM_COLOR,
    rimPower = DEFAULT_RIM_POWER,
    rimStrength = DEFAULT_RIM_STRENGTH,
    wearMask = null,
    wearStrength = DEFAULT_WEAR_STRENGTH,
    baseCoatColor = DEFAULT_BASE_COAT_COLOR,
    ...standardParams
  } = params;

  const material = new MeshStandardMaterial(standardParams) as ToonPbrMaterial;
  const uniforms: ToonPbrUniforms = {
    uRampEdge: { value: rampEdge },
    uRampSmooth: { value: Math.max(0.0001, rampSmooth) },
    uShadowTint: { value: new Color(shadowTint) },
    uRimColor: { value: new Color(rimColor) },
    uRimPower: { value: Math.max(0.1, rimPower) },
    uRimStrength: { value: Math.max(0, rimStrength) },
    uWearMask: { value: wearMask },
    uUseWearMask: { value: wearMask ? 1 : 0 },
    uWearStrength: { value: Math.min(1, Math.max(0, wearStrength)) },
    uBaseCoatColor: { value: new Color(baseCoatColor) },
  };
  material.toonUniforms = uniforms;

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vToonUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvToonUv = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${TOON_FRAGMENT_DECLARATIONS}`)
      .replace('#include <roughnessmap_fragment>', WEAR_ROUGHNESS_INJECTION)
      .replace('#include <lights_fragment_end>', TOON_LIGHTING_INJECTION);
  };
  material.customProgramCacheKey = () => 'island-toon-pbr-v1';
  return material;
}
