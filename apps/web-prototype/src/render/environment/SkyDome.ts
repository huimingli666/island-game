/**
 * 程序化天空（T07 + 视觉急救）：
 * - 三段式高饱和蓝天渐变（顶 #1f78e8 → 中 #64b5f6 → 地平线 #cdeaff）+ 暖阳散射光晕；
 * - InstancedMesh 卡片云：顶点着色器做面向相机的 billboard，片元用程序化噪声做蓬松边缘溶解；
 * - 云层压低到平视 12°–35° 视野区并加大云团，开屏即见层次分明的白色云朵（非 raymarch 体积云）。
 */

import {
  BackSide,
  Color,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  PlaneGeometry,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  type ColorRepresentation,
  type Texture,
} from 'three';

export interface SkyDomeOptions {
  radius?: number;
  topColor?: ColorRepresentation;
  midColor?: ColorRepresentation;
  horizonColor?: ColorRepresentation;
  bottomColor?: ColorRepresentation;
  sunDirection?: [number, number, number];
  sunColor?: ColorRepresentation;
  cloudCount?: number;
  cloudColor?: ColorRepresentation;
  cloudShadowColor?: ColorRepresentation;
  cloudOpacity?: number;
  randomSeed?: number;
  /** 可选：4K Equirectangular 全景天空贴图（热插拔替换程序渐变）。 */
  skyTexture?: Texture | null;
}

interface SkyUniforms {
  [uniform: string]: { value: unknown };
  uTopColor: { value: Color };
  uMidColor: { value: Color };
  uHorizonColor: { value: Color };
  uBottomColor: { value: Color };
  uSunDirection: { value: Vector3 };
  uSunColor: { value: Color };
  uSkyMap: { value: Texture | null };
  uUseSkyMap: { value: number };
}

interface CloudUniforms {
  [uniform: string]: { value: unknown };
  uTime: { value: number };
  uCloudColor: { value: Color };
  uCloudShadowColor: { value: Color };
  uOpacity: { value: number };
  uAspect: { value: number };
}

const DEFAULT_RADIUS = 420;
// 默认构造保持 T07 基线色（兼容既有 SunsetController 实时场景测试）；
// 正式海岛在 IslandSliceScene 显式传入新海诚三段色带（#1f78e8 / #64b5f6 / #cdeaff）。
const DEFAULT_TOP_COLOR = 0x4f9ef2;
const DEFAULT_MID_COLOR = 0x64b5f6;
const DEFAULT_HORIZON_COLOR = 0xe2f3ff;
const DEFAULT_BOTTOM_COLOR = 0xbfdff5;
const DEFAULT_SUN_COLOR = 0xfff2cf;
const DEFAULT_CLOUD_COLOR = 0xffffff;
const DEFAULT_CLOUD_SHADOW_COLOR = 0xb9d4f2;
const DEFAULT_CLOUD_COUNT = 24;
const DEFAULT_CLOUD_OPACITY = 0.96;
const DEFAULT_RANDOM_SEED = 777;
const DEFAULT_SUN_DIRECTION: [number, number, number] = [0.35, 0.55, 0.75];

const SKY_VERTEX_SHADER = /* glsl */ `
varying vec3 vDirection;

void main() {
  vDirection = normalize( mat3( modelMatrix ) * position );
  vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
}
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uTopColor;
uniform vec3 uMidColor;
uniform vec3 uHorizonColor;
uniform vec3 uBottomColor;
uniform vec3 uSunDirection;
uniform vec3 uSunColor;
uniform sampler2D uSkyMap;
uniform float uUseSkyMap;

varying vec3 vDirection;

void main() {
  vec3 dir = normalize( vDirection );
  vec3 color;
  if ( uUseSkyMap > 0.5 ) {
    vec2 eqUv = vec2( atan( dir.z, dir.x ) / 6.28318530718 + 0.5, asin( clamp( dir.y, -1.0, 1.0 ) ) / 3.14159265359 + 0.5 );
    color = texture2D( uSkyMap, eqUv ).rgb;
  } else {
    float up = max( dir.y, 0.0 );
    // 窄地平线暖带 + 更快过渡到深蓝天顶，让平视机位也能看到完整三段色带。
    color = mix( uHorizonColor, uMidColor, smoothstep( 0.0, 0.17, up ) );
    color = mix( color, uTopColor, smoothstep( 0.12, 0.58, up ) );
    color = mix( color, uBottomColor, smoothstep( 0.0, -0.32, dir.y ) );

    vec3 sunDir = normalize( uSunDirection );
    float sunDot = max( dot( dir, sunDir ), 0.0 );
    // 暖阳：大范围散射光晕 + 中核 + 紧致亮芯，增强“新海诚”通透逆光氛围。
    float halo = pow( sunDot, 5.0 ) * 0.16 + pow( sunDot, 26.0 ) * 0.24 + pow( sunDot, 180.0 ) * 0.42;
    color += uSunColor * halo;
    // 贴近地平线的暖色散射带
    vec2 flatDir = normalize( vec2( dir.x, dir.z ) + vec2( 0.0001 ) );
    vec2 flatSun = normalize( vec2( sunDir.x, sunDir.z ) + vec2( 0.0001 ) );
    float az = max( dot( flatDir, flatSun ), 0.0 );
    float horizonBand = exp( -abs( dir.y ) * 7.5 );
    color += uSunColor * pow( az, 3.0 ) * horizonBand * 0.10;
  }

  gl_FragColor = vec4( color, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const CLOUD_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  #ifdef USE_INSTANCING
    vec4 center = modelViewMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 );
    float scaleX = length( instanceMatrix[0].xyz );
    float scaleY = length( instanceMatrix[1].xyz );
    vec2 local = ( uv - 0.5 ) * 2.0;
    // 每朵云稍作滚转，形成自然云团而非整齐贴片。
    float roll = instanceMatrix[2].w * 0.10;
    float cr = cos( roll );
    float sr = sin( roll );
    vec2 spun = vec2( local.x * cr - local.y * sr, local.x * sr + local.y * cr );
    vec4 mvPosition = center + vec4( spun.x * scaleX, spun.y * scaleY, 0.0, 0.0 );
    gl_Position = projectionMatrix * mvPosition;
  #else
    gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
  #endif
}
`;

const CLOUD_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform vec3 uCloudColor;
uniform vec3 uCloudShadowColor;
uniform float uOpacity;
uniform float uAspect;

varying vec2 vUv;

float hash( vec2 p ) {
  return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453123 );
}

float noise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix(
    mix( hash( i ), hash( i + vec2( 1.0, 0.0 ) ), u.x ),
    mix( hash( i + vec2( 0.0, 1.0 ) ), hash( i + vec2( 1.0, 1.0 ) ), u.x ),
    u.y
  );
}

void main() {
  // 多层 FBM 积雨云轮廓（避免“白球拼出来的剪纸云”）：柔和蓬松边缘 + 冷蓝底影 + 暖奶油顶光。
  vec2 q = vec2( ( vUv.x - 0.5 ) * uAspect, vUv.y - 0.5 );
  vec2 noiseUv = vUv * vec2( 3.2, 2.2 ) + vec2( uTime * 0.008, 0.0 );
  float n1 = noise( noiseUv );
  float n2 = noise( noiseUv * 2.15 + vec2( 4.1, -2.3 ) );
  float n3 = noise( noiseUv * 4.5 + vec2( -1.7, 3.9 ) );
  float fbm = n1 * 0.54 + n2 * 0.30 + n3 * 0.16;

  // 略呈阶梯塔状的新海诚积雨云包络
  float dome = 1.0 - length( vec2( q.x * 0.72, ( q.y - 0.02 ) * 1.45 ) );
  float tower = 1.0 - length( vec2( ( q.x - 0.14 ) * 1.05, ( q.y - 0.14 ) * 1.45 ) );
  float wing = 1.0 - length( vec2( ( q.x + 0.36 ) * 0.92, ( q.y + 0.06 ) * 1.75 ) );
  float env = max( dome, max( tower * 0.92, wing * 0.84 ) );
  float flatBase = smoothstep( -0.34, -0.14, q.y );
  float density = env * mix( 0.48, 1.0, flatBase ) + ( fbm - 0.46 ) * 0.62;

  // UV 边缘柔和衰减，彻底避免卡片边缘裁切
  float border = smoothstep( 0.0, 0.14, vUv.x ) * smoothstep( 1.0, 0.86, vUv.x ) *
                 smoothstep( 0.0, 0.16, vUv.y ) * smoothstep( 1.0, 0.84, vUv.y );
  float dissolve = smoothstep( 0.16, 0.56, density ) * border;
  if ( dissolve < 0.02 ) discard;

  float lit = clamp( smoothstep( -0.26, 0.24, q.y ) * 0.68 + fbm * 0.44 - 0.12, 0.0, 1.0 );
  vec3 warmTop = vec3( 1.0, 0.99, 0.95 );
  vec3 coolBottom = mix( uCloudShadowColor, vec3( 0.56, 0.71, 0.89 ), 0.55 );
  vec3 color = mix( coolBottom, warmTop, lit );
  // 边缘暖阳散射透光
  float rim = smoothstep( 0.58, 0.22, density ) * smoothstep( -0.05, 0.25, q.y );
  color += vec3( 1.0, 0.93, 0.78 ) * rim * 0.18;

  gl_FragColor = vec4( color, dissolve * uOpacity );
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

export class SkyDome extends Group {
  readonly skyMesh: Mesh<SphereGeometry, ShaderMaterial>;
  readonly cloudMesh: InstancedMesh<PlaneGeometry, ShaderMaterial>;
  readonly skyUniforms: SkyUniforms;
  readonly cloudUniforms: CloudUniforms;

  constructor(options: SkyDomeOptions = {}) {
    super();
    this.name = 'SM_SkyDome';
    const radius = options.radius ?? DEFAULT_RADIUS;

    const skyUniforms: SkyUniforms = {
      uTopColor: { value: new Color(options.topColor ?? DEFAULT_TOP_COLOR) },
      uMidColor: { value: new Color(options.midColor ?? DEFAULT_MID_COLOR) },
      uHorizonColor: { value: new Color(options.horizonColor ?? DEFAULT_HORIZON_COLOR) },
      uBottomColor: { value: new Color(options.bottomColor ?? DEFAULT_BOTTOM_COLOR) },
      uSunDirection: { value: new Vector3(...(options.sunDirection ?? DEFAULT_SUN_DIRECTION)) },
      uSunColor: { value: new Color(options.sunColor ?? DEFAULT_SUN_COLOR) },
      uSkyMap: { value: options.skyTexture ?? null },
      uUseSkyMap: { value: options.skyTexture ? 1 : 0 },
    };
    const skyMaterial = new ShaderMaterial({
      name: 'M_SkyGradient',
      uniforms: skyUniforms,
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: BackSide,
      depthWrite: false,
      toneMapped: false,
    });
    const skyMesh = new Mesh(new SphereGeometry(radius, 32, 16), skyMaterial);
    skyMesh.name = 'SM_SkySphere';
    skyMesh.frustumCulled = false;
    skyMesh.renderOrder = -10;
    this.add(skyMesh);
    this.skyMesh = skyMesh;
    this.skyUniforms = skyUniforms;

    const cloudCount = Math.max(0, Math.floor(options.cloudCount ?? DEFAULT_CLOUD_COUNT));
    const cloudUniforms: CloudUniforms = {
      uTime: { value: 0 },
      uCloudColor: { value: new Color(options.cloudColor ?? DEFAULT_CLOUD_COLOR) },
      uCloudShadowColor: {
        value: new Color(options.cloudShadowColor ?? DEFAULT_CLOUD_SHADOW_COLOR),
      },
      uOpacity: { value: options.cloudOpacity ?? DEFAULT_CLOUD_OPACITY },
      uAspect: { value: 2.5 },
    };
    const cloudMaterial = new ShaderMaterial({
      name: 'M_CardCloud',
      uniforms: cloudUniforms,
      vertexShader: CLOUD_VERTEX_SHADER,
      fragmentShader: CLOUD_FRAGMENT_SHADER,
      side: DoubleSide,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
    const cloudGeometry = new PlaneGeometry(1, 1);
    const cloudMesh = new InstancedMesh(cloudGeometry, cloudMaterial, Math.max(1, cloudCount));
    cloudMesh.name = 'SM_Clouds';
    cloudMesh.count = cloudCount;
    cloudMesh.frustumCulled = false;
    cloudMesh.renderOrder = -5;
    const random = mulberry32(options.randomSeed ?? DEFAULT_RANDOM_SEED);
    const matrix = new Matrix4();
    const position = new Vector3();
    const quaternion = new Quaternion();
    const scale = new Vector3();
    // 以开屏越肩机位朝向（x≈+0.97, z≈-0.22）附近为云景重点区，环向仍有分布。
    const heroAzimuth = 1.02;
    const heroCount = Math.min(cloudCount, Math.ceil(cloudCount * 0.36));
    for (let index = 0; index < cloudCount; index += 1) {
      const evenly = (index / Math.max(1, cloudCount)) * Math.PI * 2;
      // 让前几朵云集中在开屏越肩视锥内（约 ±60°），其余按全环均匀铺开。
      let azimuth =
        index < heroCount
          ? heroAzimuth + (index - Math.floor(heroCount / 2)) * 0.27 + (random() - 0.5) * 0.1
          : evenly + (random() - 0.5) * 0.5;
      azimuth = ((azimuth % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const distance = 220 + random() * 200;
      // 平视 8°–26° 视野区，大朵积雨云拉开宏大天际线尺度
      const elevationDeg = index < heroCount ? 9 + random() * 13 : 8 + Math.pow(random(), 0.9) * 18;
      const elevationRad = (elevationDeg * Math.PI) / 180;
      position.set(
        Math.sin(azimuth) * distance,
        distance * Math.tan(elevationRad),
        Math.cos(azimuth) * distance,
      );
      const widthHalf = 62 + random() * 48;
      const heightHalf = 28 + random() * 24;
      scale.set(widthHalf, heightHalf, 1);
      // billboard 顶点着色器只取实例矩阵的平移列、缩放列长度与 [2].w 滚转角；
      // 保持单位旋转，把轻微滚转写入 instanceMatrix[2].w（elements[11]），不影响平移/缩放。
      quaternion.identity();
      matrix.compose(position, quaternion, scale);
      const roll = (random() - 0.5) * 0.28;
      matrix.elements[11] = roll;
      cloudMesh.setMatrixAt(index, matrix);
    }
    cloudMesh.instanceMatrix.needsUpdate = true;
    this.add(cloudMesh);
    this.cloudMesh = cloudMesh;
    this.cloudUniforms = cloudUniforms;
  }

  /** 热插拔 4K Equirectangular 全景天空图（传 null 回退至程序渐变天空）。 */
  setSkyTexture(texture: Texture | null): void {
    this.skyUniforms.uSkyMap.value = texture;
    this.skyUniforms.uUseSkyMap.value = texture ? 1 : 0;
    // 使用真实全景天空时隐藏程序卡片云，避免双层云叠加
    this.cloudMesh.visible = !texture;
  }

  /** 驱动云层噪声溶解漂移与缓慢环绕（非 raymarch 体积云）。 */
  update(elapsedSeconds: number): void {
    this.cloudUniforms.uTime.value = elapsedSeconds;
    this.cloudMesh.rotation.y = elapsedSeconds * 0.0025;
  }

  dispose(): void {
    this.skyMesh.geometry.dispose();
    this.skyMesh.material.dispose();
    this.cloudMesh.geometry.dispose();
    this.cloudMesh.material.dispose();
  }
}
