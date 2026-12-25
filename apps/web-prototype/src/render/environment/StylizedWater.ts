/**
 * 风格化水体（T07 + 视觉急救）：
 * - 近岸浅青绿 → 中海天蓝 → 远海蔚蓝的三段平滑渐变；
 * - 依海岛圆角矩形轮廓计算离岸距离，叠加柔和白沫与有机岸线扰动，替代生硬的圆形近似；
 * - 保留双层平滑焦散贴图采样（低对比、扭曲放大、非网格瓷砖感）；
 * - 菲涅尔天空反射 + 暖阳碎光 + 地平线雾化，不使用全分辨率实时反射 / SSR / raymarch。
 */

import {
  Color,
  DataTexture,
  LinearFilter,
  Mesh,
  PlaneGeometry,
  RGBAFormat,
  RepeatWrapping,
  ShaderMaterial,
  Vector2,
  Vector3,
  Vector4,
  type ColorRepresentation,
  type Texture,
} from 'three';

export interface StylizedWaterOptions {
  width?: number;
  depth?: number;
  shallowColor?: ColorRepresentation;
  deepColor?: ColorRepresentation;
  midColor?: ColorRepresentation;
  horizonColor?: ColorRepresentation;
  sunColor?: ColorRepresentation;
  sunDirection?: [number, number, number];
  maxDepthM?: number;
  shallowCenter?: [number, number];
  shallowRadius?: number;
  islandCenter?: [number, number];
  islandHalfExtents?: [number, number];
  shoreWidthM?: number;
  causticScale?: number;
  causticSpeed?: number;
  causticsSize?: number;
  causticStrength?: number;
  /**
   * R05：真实岸线高度图（R02 shore_height.png，512×512 单通道 PNG）。
   * 约定：row 0 = minZ、col 0 = minX，像素值线性映射 [minY, maxY]；标准 TextureLoader 默认 flipY=true 即可。
   */
  shoreHeightMap?: Texture | null;
  shoreBounds?: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    minY: number;
    maxY: number;
  } | null;
  /** 水面世界高度（默认 0），用于从岸线高度图求真实水深。 */
  waterLevel?: number;
}

interface WaterUniforms {
  [uniform: string]: { value: unknown };
  uTime: { value: number };
  uShallowColor: { value: Color };
  uMidColor: { value: Color };
  uDeepColor: { value: Color };
  uHorizonColor: { value: Color };
  uSunColor: { value: Color };
  uSunDirection: { value: Vector3 };
  uCausticsMap: { value: Texture };
  uCausticScale: { value: number };
  uCausticSpeed: { value: number };
  uCausticStrength: { value: number };
  uDepthMap: { value: Texture };
  uHasDepthMap: { value: number };
  uResolution: { value: Vector2 };
  uCameraNear: { value: number };
  uCameraFar: { value: number };
  uMaxDepthM: { value: number };
  uShallowCenter: { value: Vector2 };
  uShallowRadius: { value: number };
  uIslandCenter: { value: Vector2 };
  uIslandHalfExtents: { value: Vector2 };
  uShoreWidthM: { value: number };
  uShoreHeightMap: { value: Texture };
  uHasShoreHeightMap: { value: number };
  /** (minX, minZ, 1/(maxX-minX), 1/(maxZ-minZ)) */
  uShoreBounds: { value: Vector4 };
  /** (minY, maxY-minY) */
  uShoreHeightRange: { value: Vector2 };
  uWaterLevel: { value: number };
  /** 1.0 = row0 对应 minZ（使用默认 flipY=true 的纹理）；0.0 = 反转。 */
  uShoreRow0MinZ: { value: number };
}

const DEFAULT_WIDTH = 160;
const DEFAULT_DEPTH = 140;
// 默认构造保持 T07 基线色（兼容既有 SunsetController 实时场景测试）；
// 正式海岛在 IslandSliceScene 显式传入浅青绿→天蓝→蔚蓝新色带。
const DEFAULT_SHALLOW_COLOR = 0x72e0d6;
const DEFAULT_MID_COLOR = 0x2ea7d8;
const DEFAULT_DEEP_COLOR = 0x134a7c;
const DEFAULT_HORIZON_COLOR = 0xcdeaff;
const DEFAULT_SUN_COLOR = 0xfff1c9;
const DEFAULT_SUN_DIRECTION: [number, number, number] = [0.56, 0.66, -0.5];
const DEFAULT_MAX_DEPTH_M = 24;
const DEFAULT_SHALLOW_RADIUS = 46;
const DEFAULT_ISLAND_CENTER: [number, number] = [0, -3];
const DEFAULT_ISLAND_HALF: [number, number] = [50, 44];
const DEFAULT_SHORE_WIDTH_M = 3.4;
const DEFAULT_CAUSTIC_SCALE = 0.052;
const DEFAULT_CAUSTIC_SPEED = 0.045;
const DEFAULT_CAUSTIC_STRENGTH = 0.45;
const DEFAULT_CAUSTICS_SIZE = 64;
const DEFAULT_WATER_LEVEL = 0;
const DEFAULT_SHORE_BOUNDS = {
  minX: -110,
  maxX: 110,
  minZ: -110,
  maxZ: 110,
  minY: -6,
  maxY: 26,
} as const;

const WATER_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorldPosition;
varying float vViewDepth;

void main() {
  vUv = uv;
  vec4 worldPosition = modelMatrix * vec4( position, 1.0 );
  vWorldPosition = worldPosition.xyz;
  vec4 mvPosition = viewMatrix * worldPosition;
  vViewDepth = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
}
`;

const WATER_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform vec3 uShallowColor;
uniform vec3 uMidColor;
uniform vec3 uDeepColor;
uniform vec3 uHorizonColor;
uniform vec3 uSunColor;
uniform vec3 uSunDirection;
uniform sampler2D uCausticsMap;
uniform float uCausticScale;
uniform float uCausticSpeed;
uniform float uCausticStrength;
uniform sampler2D uDepthMap;
uniform float uHasDepthMap;
uniform vec2 uResolution;
uniform float uCameraNear;
uniform float uCameraFar;
uniform float uMaxDepthM;
uniform vec2 uShallowCenter;
uniform float uShallowRadius;
uniform vec2 uIslandCenter;
uniform vec2 uIslandHalfExtents;
uniform float uShoreWidthM;
uniform sampler2D uShoreHeightMap;
uniform float uHasShoreHeightMap;
uniform vec4 uShoreBounds;
uniform vec2 uShoreHeightRange;
uniform float uWaterLevel;
uniform float uShoreRow0MinZ;

varying vec2 vUv;
varying vec3 vWorldPosition;
varying float vViewDepth;

float hash21( vec2 p ) {
  return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453123 );
}

float valueNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix(
    mix( hash21( i ), hash21( i + vec2( 1.0, 0.0 ) ), u.x ),
    mix( hash21( i + vec2( 0.0, 1.0 ) ), hash21( i + vec2( 1.0, 1.0 ) ), u.x ),
    u.y
  );
}

float linearizeDepth( float depth ) {
  float z = depth * 2.0 - 1.0;
  return ( 2.0 * uCameraNear * uCameraFar ) / ( uCameraFar + uCameraNear - z * ( uCameraFar - uCameraNear ) );
}

void main() {
  vec2 p = vWorldPosition.xz;
  float waterDepth;
  float shoreInsideMask = 1.0;
  if ( uHasShoreHeightMap > 0.5 ) {
    // 真实岸线高度图：按世界 x/z 采样 seabed 高度，水深 = 水面高度 - 海床高度。
    // 图内严格贴合 Blender 地形的沙滩/峭壁岸线；图外平滑推深到远海并淡出白沫，避免方形边界。
    vec2 shoreUv = vec2(
      ( p.x - uShoreBounds.x ) * uShoreBounds.z,
      ( p.y - uShoreBounds.y ) * uShoreBounds.w
    );
    float outside = max(
      max( -shoreUv.x, shoreUv.x - 1.0 ),
      max( -shoreUv.y, shoreUv.y - 1.0 )
    );
    float clampedU = clamp( shoreUv.x, 0.0, 1.0 );
    float clampedV = clamp( shoreUv.y, 0.0, 1.0 );
    vec2 edgeUv = vec2( clampedU, uShoreRow0MinZ > 0.5 ? 1.0 - clampedV : clampedV );
    float sandHeight = uShoreHeightRange.x + texture2D( uShoreHeightMap, edgeUv ).r * uShoreHeightRange.y;
    float edgeDepth = max( 0.0, uWaterLevel - sandHeight );
    float farDepth = max( edgeDepth, uWaterLevel - uShoreHeightRange.x + 18.0 );
    waterDepth = mix( edgeDepth, farDepth, smoothstep( 0.0, 0.28, outside ) );
    shoreInsideMask = 1.0 - smoothstep( 0.0, 0.015, outside );
  } else if ( uHasDepthMap > 0.5 ) {
    vec2 screenUv = gl_FragCoord.xy / max( uResolution, vec2( 1.0 ) );
    float sceneDepth = linearizeDepth( texture2D( uDepthMap, screenUv ).x );
    waterDepth = max( 0.0, sceneDepth - vViewDepth );
  } else {
    // 与 terrainHeight.ts 完全一致的圆角超椭圆海岸函数，彻底消灭方形浅水框。
    vec2 coastLocal = vec2( p.x / 44.0, ( p.y + 3.0 ) / 38.0 );
    float radius = pow(
      pow( abs( coastLocal.x ), 4.0 ) + pow( abs( coastLocal.y ), 4.0 ),
      0.25
    );
    float angle = atan( coastLocal.y, coastLocal.x );
    float coastVar =
      1.0 +
      0.07 * sin( angle * 3.0 + 0.6 ) +
      0.045 * sin( angle * 5.0 - 1.1 ) +
      0.03 * sin( angle * 7.0 + 2.2 );
    float coastFactor = radius / max( coastVar, 0.001 );
    // coastFactor ≈ 1.04 为实际入水岸线，外扩平滑映射为离岸水深（米）。
    float shoreDistance = max( 0.0, ( coastFactor - 1.03 ) * 38.0 );
    waterDepth = shoreDistance;
  }

  float depthMix = clamp( waterDepth / max( uMaxDepthM, 0.001 ), 0.0, 1.0 );
  // 三段式浅青绿 → 天蓝 → 蔚蓝
  vec3 baseColor = mix( uShallowColor, uMidColor, smoothstep( 0.0, 0.42, depthMix ) );
  baseColor = mix( baseColor, uDeepColor, smoothstep( 0.34, 1.0, depthMix ) );

  // 低对比双层焦散：域扭曲 + 拉大尺度 + 低强度，消除瓷砖重复感
  vec2 warp = vec2(
    sin( p.y * 0.21 + uTime * 0.16 ) * 0.55,
    sin( p.x * 0.17 - uTime * 0.13 ) * 0.55
  );
  vec2 flowA = ( p + warp ) * uCausticScale + vec2( uTime * uCausticSpeed, uTime * uCausticSpeed * 0.6 );
  vec2 flowB = ( p - warp * 0.7 ) * uCausticScale * 1.31 - vec2( uTime * uCausticSpeed * 0.7, uTime * uCausticSpeed * 0.9 );
  float causticA = texture2D( uCausticsMap, flowA ).r;
  float causticB = texture2D( uCausticsMap, flowB ).r;
  float caustic = causticA * causticB;
  float shimmer = 0.55 + 0.45 * sin( p.x * 0.27 + p.y * 0.19 + uTime * 0.55 );
  baseColor += vec3( 0.12, 0.27, 0.25 ) * caustic * uCausticStrength * shimmer * ( 1.0 - depthMix * 0.72 );

  // P0：多层推进式拍岸白浪（基于真实 shore_height.png 水深）
  float foamNoise = valueNoise( p * 0.36 + vec2( uTime * 0.12, uTime * 0.07 ) ) * 0.60 +
                    valueNoise( p * 0.92 - vec2( uTime * 0.09, -uTime * 0.05 ) ) * 0.40;
  float shoreBand = ( 1.0 - smoothstep( 0.0, uShoreWidthM * 0.95, waterDepth + ( foamNoise - 0.5 ) * 1.35 ) ) * shoreInsideMask;
  float surfPhase = waterDepth * 1.45 - uTime * 1.35 + foamNoise * 1.4;
  float surfWaves = pow( max( 0.0, sin( surfPhase ) ), 6.0 );
  float surfZone = smoothstep( 6.5, 0.8, waterDepth ) * smoothstep( 0.05, 0.55, waterDepth ) * shoreInsideMask;
  float breaker = surfWaves * surfZone * ( 0.45 + 0.55 * foamNoise );
  float foam = clamp( shoreBand * ( 0.58 + 0.42 * foamNoise ) + breaker * 0.85, 0.0, 1.0 );
  foam *= 1.0 - smoothstep( 0.0, 0.38, depthMix );
  vec3 foamColor = vec3( 0.96, 0.99, 1.0 );
  baseColor = mix( baseColor, foamColor, foam * 0.84 );

  // P0：中远海有效的多频海浪法线（衰减区间放宽到 120m–720m，消除塑料平板海面）
  // 本地适配：P0 把衰减区间放宽到 120–720m 后俯瞰出现明显摩尔纹网格；收紧到 35–180m，
  // 近岸保留 P0 的多频波法线与碎金波光，远海恢复平滑。
  float waveFar = 1.0 - smoothstep( 35.0, 180.0, vViewDepth ) * 0.95;
  float waveAmp = mix( 0.075, 0.115, smoothstep( 0.0, 0.45, depthMix ) ) * waveFar;
  float nA = valueNoise( p * 0.24 + vec2( uTime * 0.35, uTime * 0.22 ) );
  float nB = valueNoise( p * 0.58 - vec2( uTime * 0.48, -uTime * 0.31 ) );
  float nx = ( cos( p.x * 0.34 + p.y * 0.22 + uTime * 1.25 ) * 0.55
             + sin( p.y * 0.68 - p.x * 0.28 - uTime * 1.05 ) * 0.35
             + ( nA - 0.5 ) * 0.65 + ( nB - 0.5 ) * 0.35 ) * waveAmp;
  float nz = ( sin( p.y * 0.38 - p.x * 0.26 - uTime * 1.40 ) * 0.55
             + cos( p.x * 0.62 + p.y * 0.31 + uTime * 1.15 ) * 0.35
             + ( nB - 0.5 ) * 0.65 - ( nA - 0.5 ) * 0.35 ) * waveAmp;
  vec3 waveNormal = normalize( vec3( nx, 1.0, nz ) );

  vec3 viewDir = normalize( cameraPosition - vWorldPosition );
  float ndotv = clamp( dot( waveNormal, viewDir ), 0.0, 1.0 );
  float fresnel = pow( 1.0 - ndotv, 3.2 );
  vec3 skyReflection = mix( uHorizonColor, vec3( 0.52, 0.80, 0.98 ), 0.42 );
  vec3 color = mix( baseColor, skyReflection, fresnel * 0.62 );

  // P0：逆光太阳碎金波光长廊（宽泛反光 + 高频闪烁星芒）
  vec3 sunDir = normalize( uSunDirection );
  vec3 halfDir = normalize( sunDir + viewDir );
  float ndoth = max( dot( waveNormal, halfDir ), 0.0 );
  float sparkleMask = smoothstep( 0.38, 0.82, valueNoise( p * 1.35 + vec2( uTime * 0.42, -uTime * 0.28 ) ) );
  float broadGlint = pow( ndoth, 36.0 ) * 0.58;
  float sharpGlint = pow( ndoth, 220.0 ) * ( 1.25 + sparkleMask * 1.85 );
  color += uSunColor * ( broadGlint + sharpGlint ) * ( 1.0 - foam * 0.65 );

  // 远海强地平线雾化融合（与 scene.fog 0xd8ecff 同步，消除海平线断层）
  float horizonHaze = clamp(
    smoothstep( 140.0, 780.0, vViewDepth ) * 0.86 + ( 1.0 - exp( -vViewDepth * 0.0022 ) ) * 0.28,
    0.0,
    1.0
  );
  color = mix( color, uHorizonColor, horizonHaze );

  gl_FragColor = vec4( color, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function createCausticsTexture(size: number): DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = (x / size) * Math.PI * 2;
      const v = (y / size) * Math.PI * 2;
      const waveA = Math.sin(u * 2 + Math.sin(v * 2) * 1.3);
      const waveB = Math.sin(v * 3 + Math.sin(u * 2) * 1.1);
      const ridge = Math.abs(waveA * 0.6 + waveB * 0.4);
      const value = Math.max(0, 1 - ridge * 1.7);
      const offset = (y * size + x) * 4;
      data[offset] = Math.round(value * 255);
      data[offset + 1] = Math.round(value * 255);
      data[offset + 2] = Math.round(value * 255);
      data[offset + 3] = 255;
    }
  }
  const texture = new DataTexture(data, size, size, RGBAFormat);
  texture.name = 'T_Water_Caustics';
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function createDummyDepthTexture(): DataTexture {
  const texture = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, RGBAFormat);
  texture.needsUpdate = true;
  return texture;
}

export class StylizedWater extends Mesh<PlaneGeometry, ShaderMaterial> {
  readonly waterUniforms: WaterUniforms;
  private readonly causticsTexture: DataTexture;
  private readonly dummyDepthTexture: DataTexture;
  private suppliedDepthTexture: Texture | null = null;

  constructor(options: StylizedWaterOptions = {}) {
    const geometry = new PlaneGeometry(
      options.width ?? DEFAULT_WIDTH,
      options.depth ?? DEFAULT_DEPTH,
      1,
      1,
    );
    const causticsTexture = createCausticsTexture(
      options.causticsSize ?? DEFAULT_CAUSTICS_SIZE,
    );
    const dummyDepthTexture = createDummyDepthTexture();
    const shallowCenter = new Vector2(
      options.shallowCenter?.[0] ?? 0,
      options.shallowCenter?.[1] ?? 0,
    );
    const islandCenter = new Vector2(
      options.islandCenter?.[0] ?? DEFAULT_ISLAND_CENTER[0],
      options.islandCenter?.[1] ?? DEFAULT_ISLAND_CENTER[1],
    );
    const islandHalfExtents = new Vector2(
      options.islandHalfExtents?.[0] ?? DEFAULT_ISLAND_HALF[0],
      options.islandHalfExtents?.[1] ?? DEFAULT_ISLAND_HALF[1],
    );
    const waterUniforms: WaterUniforms = {
      uTime: { value: 0 },
      uShallowColor: { value: new Color(options.shallowColor ?? DEFAULT_SHALLOW_COLOR) },
      uMidColor: { value: new Color(options.midColor ?? DEFAULT_MID_COLOR) },
      uDeepColor: { value: new Color(options.deepColor ?? DEFAULT_DEEP_COLOR) },
      uHorizonColor: { value: new Color(options.horizonColor ?? DEFAULT_HORIZON_COLOR) },
      uSunColor: { value: new Color(options.sunColor ?? DEFAULT_SUN_COLOR) },
      uSunDirection: { value: new Vector3(...(options.sunDirection ?? DEFAULT_SUN_DIRECTION)) },
      uCausticsMap: { value: causticsTexture },
      uCausticScale: { value: options.causticScale ?? DEFAULT_CAUSTIC_SCALE },
      uCausticSpeed: { value: options.causticSpeed ?? DEFAULT_CAUSTIC_SPEED },
      uCausticStrength: { value: options.causticStrength ?? DEFAULT_CAUSTIC_STRENGTH },
      uDepthMap: { value: dummyDepthTexture },
      uHasDepthMap: { value: 0 },
      uResolution: { value: new Vector2(1, 1) },
      uCameraNear: { value: 0.1 },
      uCameraFar: { value: 1000 },
      uMaxDepthM: { value: options.maxDepthM ?? DEFAULT_MAX_DEPTH_M },
      uShallowCenter: { value: shallowCenter },
      uShallowRadius: { value: options.shallowRadius ?? DEFAULT_SHALLOW_RADIUS },
      uIslandCenter: { value: islandCenter },
      uIslandHalfExtents: { value: islandHalfExtents },
      uShoreWidthM: { value: options.shoreWidthM ?? DEFAULT_SHORE_WIDTH_M },
      uShoreHeightMap: { value: dummyDepthTexture },
      uHasShoreHeightMap: { value: 0 },
      uShoreBounds: { value: new Vector4(
        DEFAULT_SHORE_BOUNDS.minX,
        DEFAULT_SHORE_BOUNDS.minZ,
        1 / (DEFAULT_SHORE_BOUNDS.maxX - DEFAULT_SHORE_BOUNDS.minX),
        1 / (DEFAULT_SHORE_BOUNDS.maxZ - DEFAULT_SHORE_BOUNDS.minZ),
      ) },
      uShoreHeightRange: { value: new Vector2(0, 1) },
      uWaterLevel: { value: options.waterLevel ?? DEFAULT_WATER_LEVEL },
      uShoreRow0MinZ: { value: 1 },
    };
    const material = new ShaderMaterial({
      name: 'M_StylizedWater',
      uniforms: waterUniforms,
      vertexShader: WATER_VERTEX_SHADER,
      fragmentShader: WATER_FRAGMENT_SHADER,
      // 保持高饱和青绿→蔚蓝（ACES 会把大面积蓝色压灰）；与 SkyDome/云卡一致直接输出 sRGB。
      toneMapped: false,
    });
    super(geometry, material);
    this.name = 'SM_Water_Surface';
    this.waterUniforms = waterUniforms;
    this.causticsTexture = causticsTexture;
    this.dummyDepthTexture = dummyDepthTexture;
    this.rotation.x = -Math.PI / 2;
    if (options.shoreHeightMap && options.shoreBounds) {
      this.setShoreHeightMap(options.shoreHeightMap, options.shoreBounds);
    }
  }

  /** R05：注入真实岸线高度图（R02 shore_height.png）与精确世界 bounds，驱动贴岸水深/白浪。 */
  setShoreHeightMap(
    texture: Texture | null,
    bounds: NonNullable<StylizedWaterOptions['shoreBounds']> | null,
    options: { waterLevel?: number; row0MinZ?: boolean } = {},
  ): void {
    if (!texture || !bounds) {
      this.waterUniforms.uHasShoreHeightMap.value = 0;
      this.waterUniforms.uShoreHeightMap.value = this.dummyDepthTexture;
      return;
    }
    const spanX = bounds.maxX - bounds.minX;
    const spanZ = bounds.maxZ - bounds.minZ;
    if (!(spanX > 0) || !(spanZ > 0)) return;
    this.waterUniforms.uShoreHeightMap.value = texture;
    this.waterUniforms.uHasShoreHeightMap.value = 1;
    this.waterUniforms.uShoreBounds.value.set(
      bounds.minX,
      bounds.minZ,
      1 / spanX,
      1 / spanZ,
    );
    this.waterUniforms.uShoreHeightRange.value.set(
      bounds.minY,
      Math.max(0.001, bounds.maxY - bounds.minY),
    );
    this.waterUniforms.uWaterLevel.value = options.waterLevel ?? DEFAULT_WATER_LEVEL;
    this.waterUniforms.uShoreRow0MinZ.value = options.row0MinZ === false ? 0 : 1;
  }

  /** 注入场景深度贴图（非 null 时启用真实水深采样，浅深渐变更准确）。 */
  setDepthTexture(depthTexture: Texture | null): void {
    this.suppliedDepthTexture = depthTexture;
    this.waterUniforms.uDepthMap.value = depthTexture ?? this.dummyDepthTexture;
    this.waterUniforms.uHasDepthMap.value = depthTexture ? 1 : 0;
  }

  get depthTexture(): Texture | null {
    return this.suppliedDepthTexture;
  }

  setResolution(width: number, height: number): void {
    this.waterUniforms.uResolution.value.set(Math.max(1, width), Math.max(1, height));
  }

  setCameraClip(near: number, far: number): void {
    this.waterUniforms.uCameraNear.value = near;
    this.waterUniforms.uCameraFar.value = far;
  }

  update(elapsedSeconds: number): void {
    this.waterUniforms.uTime.value = elapsedSeconds;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.causticsTexture.dispose();
    this.dummyDepthTexture.dispose();
  }
}
