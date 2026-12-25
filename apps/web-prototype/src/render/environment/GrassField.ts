/**
 * 草浪 InstancedMesh（T07）：
 * - 单片低面草叶（2 三角形）批量实例化，数量硬上限来自 quality_tiers.json.budgets（≤60k）；
 * - 顶点着色器施加正弦风场（随高度二次衰减的摆动），无每帧 CPU 更新；
 * - 支持随 QualityManager 动态调整可见实例密度（setDensityScale）。
 */

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  InstancedMesh,
  Matrix4,
  Quaternion,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  Vector2,
  Vector3,
  type ColorRepresentation,
} from 'three';
import { QUALITY_TIERS_CONFIG } from '../qualityConfig';

export interface GrassFieldOptions {
  maxInstances?: number;
  densityScale?: number;
  areaMinX?: number;
  areaMaxX?: number;
  areaMinZ?: number;
  areaMaxZ?: number;
  bladeWidth?: number;
  bladeHeight?: number;
  windSpeed?: number;
  windStrength?: number;
  windDirection?: [number, number];
  baseColor?: ColorRepresentation;
  tipColor?: ColorRepresentation;
  randomSeed?: number;
  /** 可选：按世界 x/z 返回地表高度（草浪贴合草坡 / 翡翠山坡）。缺省 0。 */
  heightAt?: (x: number, z: number) => number;
  /** 可选：可生长区域判定（排除道路、步道、小屋、站台、滑草道与交互物）。 */
  isAllowed?: (x: number, z: number) => boolean;
  /** 可选：有机椭圆衰减边界（默认 true，消除俯瞰矩形草地边界；滑草走廊可设 false 保持近景密度）。 */
  organicEdge?: boolean;
  /**
   * R05：外部草丛簇几何（R03 `SM_GrassClump.glb` 合并后的 BufferGeometry，含 position/normal/color）。
   * 传入后以真实多叶片簇做 InstancedMesh 批量铺展（仍遵守 60k 上限与密度档位）。
   */
  clumpGeometry?: BufferGeometry;
  /** clumpGeometry 最高顶点高度（m），用于风摆/根部 AO 归一化；默认自动取 bbox maxY。 */
  clumpMaxHeightM?: number;
  /** 太阳方向（指向光源）。 */
  sunDirection?: [number, number, number];
  /** 太阳光颜色与强度（草丛簇简单受光着色）。 */
  sunColor?: ColorRepresentation;
  sunIntensity?: number;
  /** 天光/地面反弹色（阴影冷蓝青）。 */
  skyColor?: ColorRepresentation;
  groundColor?: ColorRepresentation;
}

interface GrassUniforms {
  [uniform: string]: { value: unknown };
  uTime: { value: number };
  uWindStrength: { value: number };
  uWindSpeed: { value: number };
  uWindDir: { value: Vector2 };
  uBaseColor: { value: Color };
  uTipColor: { value: Color };
  uSunDir: { value: Vector3 };
  uSunColor: { value: Color };
  uSunIntensity: { value: number };
  uSkyColor: { value: Color };
  uGroundColor: { value: Color };
  uMaxHeight: { value: number };
}

const DEFAULT_AREA = { minX: -36, maxX: -6, minZ: 5, maxZ: 28 } as const;
const DEFAULT_BLADE_WIDTH = 0.064;
const DEFAULT_BLADE_HEIGHT = 0.36;
const DEFAULT_WIND_SPEED = 1.6;
const DEFAULT_WIND_STRENGTH = 0.11;
const DEFAULT_BASE_COLOR = 0x1f5f32;
const DEFAULT_TIP_COLOR = 0x96d954;
const DEFAULT_RANDOM_SEED = 20241224;

const GRASS_VERTEX_SHADER = /* glsl */ `
#include <common>
#include <shadowmap_pars_vertex>
uniform float uTime;
uniform float uWindStrength;
uniform float uWindSpeed;
uniform vec2 uWindDir;

varying float vHeight;
varying float vSway;
varying float vGrassViewDepth;
varying vec2 vGrassWorldXZ;

void main() {
  vec3 transformed = position;
  float heightFactor = clamp( uv.y, 0.0, 1.0 );
  vHeight = heightFactor;
  float phase = instanceMatrix[3].x * 0.35 + instanceMatrix[3].z * 0.27;
  // 自然微弧度弯曲，告别直挺挺塑料片感。
  float curveBend = heightFactor * heightFactor * 0.085;
  float sway = sin( uTime * uWindSpeed + phase ) * uWindStrength * heightFactor * heightFactor;
  transformed.x += uWindDir.x * sway;
  transformed.z += uWindDir.y * sway + curveBend;
  vSway = sway;
  vec4 worldPosition = modelMatrix * instanceMatrix * vec4( transformed, 1.0 );
  vGrassWorldXZ = worldPosition.xz;
  vec3 transformedNormal = normalize(
    ( modelViewMatrix * instanceMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz
  );
  #include <shadowmap_vertex>
  vec4 mvPosition = viewMatrix * worldPosition;
  vGrassViewDepth = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
}
`;

const GRASS_FRAGMENT_SHADER = /* glsl */ `
#include <common>
#include <packing>
#include <shadowmap_pars_fragment>
uniform vec3 uBaseColor;
uniform vec3 uTipColor;

varying float vHeight;
varying float vSway;
varying float vGrassViewDepth;
varying vec2 vGrassWorldXZ;

void main() {
  // 低频草浪色斑变化（暖黄绿 ↔ 浓郁翠绿），避免大面积单调塑料绿。
  float patchWave = sin( vGrassWorldXZ.x * 0.11 + vGrassWorldXZ.y * 0.08 ) * 0.5 + 0.5;
  float fineWave = sin( vGrassWorldXZ.x * 0.31 - vGrassWorldXZ.y * 0.24 ) * 0.5 + 0.5;
  vec3 baseCol = uBaseColor * mix( 0.72, 1.05, patchWave * 0.65 + fineWave * 0.35 );
  vec3 tipCol = mix( uTipColor, vec3( 0.74, 0.90, 0.34 ), patchWave * 0.32 );
  // 根部柔和过渡（与地表草坡融为一体，不再呈现黑刺插秧感），叶尖带暖阳透光。
  float rootAo = smoothstep( 0.0, 0.38, vHeight ) * 0.24 + 0.76;
  vec3 color = mix( baseCol, tipCol, smoothstep( 0.08, 0.96, vHeight ) ) * rootAo;
  color += vec3( 0.04, 0.06, 0.02 ) * vSway;
  #if defined( USE_SHADOWMAP ) && ( NUM_DIR_LIGHT_SHADOWS > 0 )
    // 近景草浪接收太阳阴影（远距离跳过采样，控制逐像素开销）：阴影里转冷青蓝并压暗。
    if ( vGrassViewDepth < 36.0 ) {
      DirectionalLightShadow grassShadow = directionalLightShadows[ 0 ];
      float lit = getShadow(
        directionalShadowMap[ 0 ],
        grassShadow.shadowMapSize,
        grassShadow.shadowIntensity,
        grassShadow.shadowBias,
        grassShadow.shadowRadius,
        vDirectionalShadowCoord[ 0 ]
      );
      color *= mix( vec3( 0.5, 0.64, 0.86 ), vec3( 1.0 ), lit );
    }
  #endif
  gl_FragColor = vec4( color, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const CLUMP_VERTEX_SHADER = /* glsl */ `
uniform float uTime;
uniform float uWindStrength;
uniform float uWindSpeed;
uniform vec2 uWindDir;
uniform float uMaxHeight;

varying float vHeight;
varying float vSway;
varying vec3 vNormal;
varying vec3 vColor;

void main() {
  vec3 baseColor = vec3( 0.18, 0.42, 0.14 );
  #ifdef USE_COLOR
    baseColor = color.rgb;
  #endif
  vColor = baseColor;
  float heightFactor = clamp( position.y / max( uMaxHeight, 0.001 ), 0.0, 1.0 );
  vHeight = heightFactor;
  float phase = instanceMatrix[3].x * 0.42 + instanceMatrix[3].z * 0.31;
  // 整簇风摆 + 叶尖二次弯曲：根部几乎不动，顶端柔摆。
  float sway = sin( uTime * uWindSpeed + phase ) * uWindStrength * heightFactor * heightFactor;
  float gust = sin( uTime * uWindSpeed * 0.37 + phase * 0.7 ) * uWindStrength * 0.45 * heightFactor;
  vec4 localPosition = instanceMatrix * vec4( position, 1.0 );
  vec4 worldPosition = modelMatrix * localPosition;
  worldPosition.x += uWindDir.x * ( sway + gust );
  worldPosition.z += uWindDir.y * ( sway + gust );
  vSway = sway;
  vec3 instanceNormal = mat3( instanceMatrix ) * normal;
  vNormal = normalize( mat3( modelMatrix ) * instanceNormal );
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const CLUMP_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform vec3 uBaseColor;
uniform vec3 uTipColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform float uMaxHeight;

varying float vHeight;
varying float vSway;
varying vec3 vNormal;
varying vec3 vColor;

void main() {
  vec3 color = vColor;
  #ifndef USE_COLOR
    color = mix( uBaseColor, uTipColor, smoothstep( 0.05, 1.0, vHeight ) );
  #endif
  // 顶光暖绿 + 阴面冷蓝：与 HDRI 晴空/暖阳一致的轻量半兰伯特。
  vec3 normal = normalize( vNormal );
  vec3 sunDirection = normalize( uSunDir );
  float halfLambert = dot( normal, sunDirection ) * 0.5 + 0.5;
  float upFactor = normal.y * 0.5 + 0.5;
  vec3 ambient = mix( uGroundColor, uSkyColor, upFactor ) * 0.62;
  vec3 light = ambient + uSunColor * uSunIntensity * ( 0.18 + 0.72 * halfLambert );
  // 根部柔和融合，叶尖增加暖阳次表面透光感。
  float rootAo = smoothstep( 0.0, 0.38, vHeight ) * 0.26 + 0.74;
  vec3 aoTint = mix( vec3( 0.84, 0.92, 0.88 ), vec3( 1.04, 1.03, 0.96 ), smoothstep( 0.15, 0.85, vHeight ) );
  color = color * light * rootAo * aoTint;
  color += vec3( 0.035, 0.055, 0.02 ) * vSway;
  gl_FragColor = vec4( color, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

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

function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function createBladeGeometry(width: number, height: number): BufferGeometry {
  const half = width / 2;
  const tipHalf = half * 0.08;
  const geometry = new BufferGeometry();
  const positions = new Float32Array([
    -half, 0, 0,
    half, 0, 0,
    -tipHalf, height, 0,
    tipHalf, height, 0,
  ]);
  const uvs = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
  geometry.setIndex([0, 1, 2, 2, 1, 3]);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

export class GrassField extends InstancedMesh {
  private readonly uniforms: GrassUniforms;
  private readonly densityScaleLimit: number;
  private densityScale: number;
  private readonly maxInstanceCount: number;

  constructor(options: GrassFieldOptions = {}) {
    const budget = QUALITY_TIERS_CONFIG.budgets;
    const defaultTier = QUALITY_TIERS_CONFIG.tiers[QUALITY_TIERS_CONFIG.defaultTier];
    const requested = options.maxInstances ?? budget.maxGrassInstances;
    const maxInstances = Math.max(
      1,
      Math.min(Math.floor(requested), budget.maxGrassInstances),
    );
    const clump = options.clumpGeometry ?? null;
    const geometry = clump
      ? clump
      : createBladeGeometry(
          options.bladeWidth ?? DEFAULT_BLADE_WIDTH,
          options.bladeHeight ?? DEFAULT_BLADE_HEIGHT,
        );
    let clumpMaxHeight = options.clumpMaxHeightM;
    if (clump && clumpMaxHeight === undefined) {
      clump.computeBoundingBox();
      clumpMaxHeight = Math.max(0.3, clump.boundingBox?.max.y ?? 0.75);
    }
    const windDir = new Vector2(
      options.windDirection?.[0] ?? 1,
      options.windDirection?.[1] ?? 0.35,
    );
    if (windDir.lengthSq() === 0) windDir.set(1, 0);
    windDir.normalize();
    const material = new ShaderMaterial({
      name: clump ? 'M_GrassClump' : 'M_GrassBlade',
      uniforms: UniformsUtils.merge([
        UniformsLib.lights,
        {
          uTime: { value: 0 },
          uWindStrength: { value: options.windStrength ?? DEFAULT_WIND_STRENGTH },
          uWindSpeed: { value: options.windSpeed ?? DEFAULT_WIND_SPEED },
          uWindDir: { value: windDir.clone() },
          uBaseColor: { value: new Color(options.baseColor ?? DEFAULT_BASE_COLOR) },
          uTipColor: { value: new Color(options.tipColor ?? DEFAULT_TIP_COLOR) },
          uSunDir: {
            value: new Vector3(...(options.sunDirection ?? [0.45, 0.72, -0.35])).normalize(),
          },
          uSunColor: { value: new Color(options.sunColor ?? 0xfff0d2) },
          uSunIntensity: { value: options.sunIntensity ?? 0.9 },
          uSkyColor: { value: new Color(options.skyColor ?? 0xa9d8ff) },
          uGroundColor: { value: new Color(options.groundColor ?? 0x3f5d40) },
          uMaxHeight: { value: clumpMaxHeight ?? 0.75 },
        },
      ]) as unknown as GrassUniforms,
      vertexShader: clump ? CLUMP_VERTEX_SHADER : GRASS_VERTEX_SHADER,
      fragmentShader: clump ? CLUMP_FRAGMENT_SHADER : GRASS_FRAGMENT_SHADER,
      side: DoubleSide,
      toneMapped: true,
      lights: !clump,
      vertexColors: clump ? true : false,
    });
    super(geometry, material, maxInstances);

    this.name = 'SM_GrassField';
    this.uniforms = material.uniforms as GrassUniforms;
    this.maxInstanceCount = maxInstances;
    this.densityScaleLimit = 1;
    this.densityScale = clamp01(
      options.densityScale ?? defaultTier.grassDensityScale,
    );
    this.frustumCulled = false;
    this.castShadow = false;
    this.receiveShadow = true;

    this.populateInstances(options);
    this.count = this.targetCount();
  }

  get maxInstances(): number {
    return this.maxInstanceCount;
  }

  get grassCount(): number {
    return this.count;
  }

  get density(): number {
    return this.densityScale;
  }

  /** 随画质档位/降级动态调整可见草片数量（不重建矩阵，仅调整绘制 count）。 */
  setDensityScale(scale: number): void {
    this.densityScale = clamp01(scale) * this.densityScaleLimit;
    this.count = this.targetCount();
  }

  update(elapsedSeconds: number): void {
    this.uniforms.uTime.value = elapsedSeconds;
  }

  override dispose(): this {
    super.dispose();
    this.geometry.dispose();
    (this.material as ShaderMaterial).dispose();
    return this;
  }

  private targetCount(): number {
    return Math.max(
      0,
      Math.min(this.maxInstanceCount, Math.floor(this.maxInstanceCount * this.densityScale)),
    );
  }

  private populateInstances(options: GrassFieldOptions): void {
    const random = mulberry32(options.randomSeed ?? DEFAULT_RANDOM_SEED);
    const minX = options.areaMinX ?? DEFAULT_AREA.minX;
    const maxX = options.areaMaxX ?? DEFAULT_AREA.maxX;
    const minZ = options.areaMinZ ?? DEFAULT_AREA.minZ;
    const maxZ = options.areaMaxZ ?? DEFAULT_AREA.maxZ;
    const centerX = (minX + maxX) * 0.5;
    const centerZ = (minZ + maxZ) * 0.5;
    const halfX = Math.max(0.001, (maxX - minX) * 0.5);
    const halfZ = Math.max(0.001, (maxZ - minZ) * 0.5);
    const matrix = new Matrix4();
    const position = new Vector3();
    const quaternion = new Quaternion();
    const scale = new Vector3();
    const upAxis = new Vector3(0, 1, 0);

    const sampleOrganic = (): [number, number] => {
      // 有机椭圆 + 低频扰动分布，彻底消除高空俯瞰时的“正方形草地硬边界”
      const sx = minX + random() * (maxX - minX);
      const sz = minZ + random() * (maxZ - minZ);
      return [sx, sz];
    };
    const useOrganicEdge = options.organicEdge !== false;
    const passOrganicEdge = (x: number, z: number): boolean => {
      if (!useOrganicEdge || !options.isAllowed) return true;
      const nx = (x - centerX) / halfX;
      const nz = (z - centerZ) / halfZ;
      const r = Math.hypot(nx, nz);
      const wobble = 0.14 * Math.sin(x * 0.13 + z * 0.09) + 0.08 * Math.cos(x * 0.21 - z * 0.17);
      const threshold = 0.72 + wobble;
      if (r <= threshold) return true;
      const fade = Math.max(0, 1 - (r - threshold) / 0.36);
      return random() < fade * fade;
    };

    for (let index = 0; index < this.maxInstanceCount; index += 1) {
      let [x, z] = sampleOrganic();
      if (options.isAllowed) {
        let attempts = 0;
        while ((!options.isAllowed(x, z) || !passOrganicEdge(x, z)) && attempts < 240) {
          [x, z] = sampleOrganic();
          attempts += 1;
        }
      }
      const surfaceY = options.heightAt ? options.heightAt(x, z) : 0;
      position.set(x, surfaceY + 0.012, z);
      quaternion.setFromAxisAngle(upAxis, random() * Math.PI * 2);
      scale.set(0.75 + random() * 0.6, 0.7 + random() * 0.65, 1);
      matrix.compose(position, quaternion, scale);
      this.setMatrixAt(index, matrix);
    }
    this.instanceMatrix.needsUpdate = true;
  }
}
