/**
 * SunsetController（T14）：护眼入夜收尾的渲染驱动。
 *
 * 读取真实场景对象（按标准节点名，不修改其它 render/scene 文件）：
 * - SM_Light_Sun（DirectionalLight）：颜色 / 光强 → 暖金夕阳 → 清冷月光；
 * - SM_Light_Hemisphere（HemisphereLight）：天空色 / 地面色 / 光强；
 * - SM_SkySphere（ShaderMaterial uniforms uTopColor / uHorizonColor / uBottomColor / uSunColor / uSunDirection）；
 * - SM_Water_Surface（ShaderMaterial uniforms uShallowColor / uDeepColor）；
 * - SM_Clouds（可选，云色随黄昏 / 夜晚变暖、变蓝）；
 * - 程序化 Points「SM_NightStars」：由本控制器创建并负责 dispose。
 *
 * nightFactor 0→1：0 = 白天（保持场景原始光照基线），0.5 = 暖金黄昏，1 = 深蓝星空入夜。
 * 提供 attach / setTargetNightFactor / goToNight / goToDay / snapTo / update / state / dispose，
 * 时间由 update(deltaMs) 累加驱动，便于单测；到点后仍有月光与深蓝天光，绝不黑屏、不强退。
 */

import {
  AdditiveBlending,
  BufferGeometry,
  Color,
  DirectionalLight,
  FogExp2,
  Float32BufferAttribute,
  HemisphereLight,
  Mesh,
  Object3D,
  Points,
  PointsMaterial,
  ShaderMaterial,
  Vector3,
  type ColorRepresentation,
} from 'three';

export const SUNSET_OBJECT_NAMES = {
  sunLight: 'SM_Light_Sun',
  hemisphereLight: 'SM_Light_Hemisphere',
  skySphere: 'SM_SkySphere',
  waterSurface: 'SM_Water_Surface',
  clouds: 'SM_Clouds',
  nightStars: 'SM_NightStars',
} as const;

export type SunsetPhase = 'day' | 'dusk' | 'night';

/** R05/R08：HDRI 天穹曝光目标（HdriEnvironment 实现）；nightFactor 平滑压暗背景/IBL，绝不黑屏。 */
export interface SunsetHdriTarget {
  applyNightFactor(nightFactor: number): void;
}

export interface SunsetControllerOptions {
  /** 场景根节点（或 IslandSliceScene）；也可稍后 attach()。 */
  root?: Object3D | null;
  /** nightFactor 从 0 到 1 的默认过渡时长（毫秒），默认 180000（3 分钟）。 */
  durationMs?: number;
  /** 初始 nightFactor（0..1），默认 0（白天）。 */
  initialNightFactor?: number;
  /** 是否创建程序化星空 Points「SM_NightStars」，默认 true。 */
  stars?: boolean;
  starCount?: number;
  starRadius?: number;
  randomSeed?: number;
  /** 可选：同步驱动真实 HDRI 背景曝光与 IBL 强度（避免日落→入夜背景亮度突变）。 */
  hdri?: SunsetHdriTarget | null;
}

export interface SunsetState {
  /** 当前 nightFactor（0..1，含缓动）。 */
  nightFactor: number;
  /** 目标 nightFactor（0..1）。 */
  targetNightFactor: number;
  transitioning: boolean;
  phase: SunsetPhase;
  /** 当前过渡的原始线性进度 0..1（未过渡时为 1）。 */
  progress: number;
  /** 当前过渡的设定时长（毫秒）。 */
  durationMs: number;
  starOpacity: number;
  attached: boolean;
}

export interface SunsetAttachedObjects {
  sun: DirectionalLight | null;
  hemisphere: HemisphereLight | null;
  sky: Mesh | null;
  water: Mesh | null;
  clouds: Mesh | null;
  stars: Points | null;
}

interface Palette {
  skyTop: Color;
  skyMid: Color;
  skyHorizon: Color;
  skyBottom: Color;
  skySun: Color;
  skySunDirection: Vector3;
  sunColor: Color;
  sunIntensity: number;
  hemiSky: Color;
  hemiGround: Color;
  hemiIntensity: number;
  waterShallow: Color;
  waterMid: Color;
  waterDeep: Color;
  waterHorizon: Color;
  cloudColor: Color;
  cloudShadowColor: Color;
  fogColor: Color;
  fogDensity: number;
  starOpacity: number;
}

const DEFAULT_DURATION_MS = 3 * 60 * 1000;
const DEFAULT_STAR_COUNT = 360;
const DEFAULT_STAR_RADIUS = 360;
const DEFAULT_RANDOM_SEED = 20241224;

const FALLBACK_DAY: Palette = makePalette({
  skyTop: 0x4f9ef2,
  skyMid: 0x64b5f6,
  skyHorizon: 0xe2f3ff,
  skyBottom: 0xbfdff5,
  skySun: 0xfff2cf,
  skySunDirection: [0.35, 0.55, 0.75],
  sunColor: 0xfff2d8,
  sunIntensity: 2.4,
  hemiSky: 0xdff2ff,
  hemiGround: 0x4c7a4a,
  hemiIntensity: 1.15,
  waterShallow: 0x72e0d6,
  waterMid: 0x2ea7d8,
  waterDeep: 0x134a7c,
  waterHorizon: 0xcdeaff,
  cloudColor: 0xffffff,
  cloudShadowColor: 0xb7d2ee,
  fogColor: 0xcfe9ff,
  fogDensity: 0.0042,
  starOpacity: 0,
});

/** 暖金黄昏：低角度金色太阳、橙粉天空、暖色水面。 */
const DUSK_PALETTE: Palette = makePalette({
  skyTop: 0xf08b52,
  skyMid: 0xf6b06e,
  skyHorizon: 0xffd9a0,
  skyBottom: 0xffbd82,
  skySun: 0xffb347,
  skySunDirection: [0.58, 0.14, 0.8],
  sunColor: 0xffb266,
  sunIntensity: 1.85,
  hemiSky: 0xffd6ad,
  hemiGround: 0x6a5a40,
  hemiIntensity: 1.0,
  waterShallow: 0xf0ad76,
  waterMid: 0xb9827e,
  waterDeep: 0x3a4c78,
  waterHorizon: 0xffd9a0,
  cloudColor: 0xffd8b6,
  cloudShadowColor: 0xcf8f76,
  fogColor: 0xf2c79a,
  fogDensity: 0.0048,
  starOpacity: 0,
});

/** 深蓝星空入夜：保留月光与天光，不黑屏。 */
const NIGHT_PALETTE: Palette = makePalette({
  skyTop: 0x122554,
  skyMid: 0x1e3568,
  skyHorizon: 0x2f4a86,
  skyBottom: 0x1a2c5a,
  skySun: 0xa9c0ff,
  skySunDirection: [-0.28, 0.42, 0.86],
  sunColor: 0xa9c4ff,
  sunIntensity: 0.95,
  hemiSky: 0x7896e6,
  hemiGround: 0x2c3558,
  hemiIntensity: 0.85,
  waterShallow: 0x3f65b0,
  waterMid: 0x1e3b78,
  waterDeep: 0x0d1d4a,
  waterHorizon: 0x2f4a86,
  cloudColor: 0x5a6fa8,
  cloudShadowColor: 0x2d3c6a,
  fogColor: 0x17264a,
  fogDensity: 0.006,
  starOpacity: 1,
});

interface PaletteInputs {
  skyTop: ColorRepresentation;
  skyMid: ColorRepresentation;
  skyHorizon: ColorRepresentation;
  skyBottom: ColorRepresentation;
  skySun: ColorRepresentation;
  skySunDirection: readonly [number, number, number];
  sunColor: ColorRepresentation;
  sunIntensity: number;
  hemiSky: ColorRepresentation;
  hemiGround: ColorRepresentation;
  hemiIntensity: number;
  waterShallow: ColorRepresentation;
  waterMid: ColorRepresentation;
  waterDeep: ColorRepresentation;
  waterHorizon: ColorRepresentation;
  cloudColor: ColorRepresentation;
  cloudShadowColor: ColorRepresentation;
  fogColor: ColorRepresentation;
  fogDensity: number;
  starOpacity: number;
}

function makePalette(input: PaletteInputs): Palette {
  return {
    skyTop: new Color(input.skyTop),
    skyMid: new Color(input.skyMid),
    skyHorizon: new Color(input.skyHorizon),
    skyBottom: new Color(input.skyBottom),
    skySun: new Color(input.skySun),
    skySunDirection: new Vector3(...input.skySunDirection).normalize(),
    sunColor: new Color(input.sunColor),
    sunIntensity: input.sunIntensity,
    hemiSky: new Color(input.hemiSky),
    hemiGround: new Color(input.hemiGround),
    hemiIntensity: input.hemiIntensity,
    waterShallow: new Color(input.waterShallow),
    waterMid: new Color(input.waterMid),
    waterDeep: new Color(input.waterDeep),
    waterHorizon: new Color(input.waterHorizon),
    cloudColor: new Color(input.cloudColor),
    cloudShadowColor: new Color(input.cloudShadowColor),
    fogColor: new Color(input.fogColor),
    fogDensity: input.fogDensity,
    starOpacity: input.starOpacity,
  };
}

function clonePalette(palette: Palette): Palette {
  return {
    skyTop: palette.skyTop.clone(),
    skyMid: palette.skyMid.clone(),
    skyHorizon: palette.skyHorizon.clone(),
    skyBottom: palette.skyBottom.clone(),
    skySun: palette.skySun.clone(),
    skySunDirection: palette.skySunDirection.clone(),
    sunColor: palette.sunColor.clone(),
    sunIntensity: palette.sunIntensity,
    hemiSky: palette.hemiSky.clone(),
    hemiGround: palette.hemiGround.clone(),
    hemiIntensity: palette.hemiIntensity,
    waterShallow: palette.waterShallow.clone(),
    waterMid: palette.waterMid.clone(),
    waterDeep: palette.waterDeep.clone(),
    waterHorizon: palette.waterHorizon.clone(),
    cloudColor: palette.cloudColor.clone(),
    cloudShadowColor: palette.cloudShadowColor.clone(),
    fogColor: palette.fogColor.clone(),
    fogDensity: palette.fogDensity,
    starOpacity: palette.starOpacity,
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smoothstep(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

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

function isShaderMesh(object: Object3D | null): object is Mesh<BufferGeometry, ShaderMaterial> {
  if (!object) return false;
  const mesh = object as Mesh;
  return mesh.isMesh === true && (mesh.material as ShaderMaterial | undefined)?.isShaderMaterial === true;
}

function readUniformColor(mesh: Mesh | null, name: string): Color | null {
  if (!isShaderMesh(mesh)) return null;
  const uniform = mesh.material.uniforms[name];
  const value = uniform?.value;
  return value instanceof Color ? value.clone() : null;
}

function readUniformVector3(mesh: Mesh | null, name: string): Vector3 | null {
  if (!isShaderMesh(mesh)) return null;
  const uniform = mesh.material.uniforms[name];
  const value = uniform?.value as { isVector3?: boolean; x?: number; y?: number; z?: number } | undefined;
  if (value && value.isVector3 === true && typeof value.x === 'number') {
    return new Vector3(value.x, value.y, value.z);
  }
  return null;
}

function writeUniformColor(mesh: Mesh | null, name: string, color: Color): void {
  if (!isShaderMesh(mesh)) return;
  const uniform = mesh.material.uniforms[name];
  if (!uniform) return;
  const value = uniform.value;
  if (value instanceof Color) value.copy(color);
  else uniform.value = color.clone();
}

function writeUniformVector3(mesh: Mesh | null, name: string, vector: Vector3): void {
  if (!isShaderMesh(mesh)) return;
  const uniform = mesh.material.uniforms[name];
  if (!uniform) return;
  const value = uniform.value as { isVector3?: boolean; copy?: (v: Vector3) => void } | undefined;
  if (value && value.isVector3 === true && typeof value.copy === 'function') value.copy(vector);
  else uniform.value = vector.clone();
}

export class SunsetController {
  private root: Object3D | null = null;
  private sun: DirectionalLight | null = null;
  private hemisphere: HemisphereLight | null = null;
  private sky: Mesh | null = null;
  private water: Mesh | null = null;
  private clouds: Mesh | null = null;
  private fog: FogExp2 | null = null;
  private hdri: SunsetHdriTarget | null = null;
  private stars: Points<BufferGeometry, PointsMaterial> | null = null;
  private starsOwned = false;
  private dayPalette: Palette = clonePalette(FALLBACK_DAY);

  private current = 0;
  private target = 0;
  private startFactor = 0;
  private durationMs: number;
  private elapsedMs = 0;
  private transitioning = false;
  private starOpacity = 0;
  private disposed = false;

  private readonly defaultDurationMs: number;
  private readonly createStarsEnabled: boolean;
  private readonly starCount: number;
  private readonly starRadius: number;
  private readonly randomSeed: number;
  private readonly tempColor = new Color();
  private readonly tempVector = new Vector3();

  constructor(options: SunsetControllerOptions = {}) {
    this.defaultDurationMs = Math.max(1, Math.round(options.durationMs ?? DEFAULT_DURATION_MS));
    this.durationMs = this.defaultDurationMs;
    this.createStarsEnabled = options.stars ?? true;
    this.starCount = Math.max(0, Math.floor(options.starCount ?? DEFAULT_STAR_COUNT));
    this.starRadius = Math.max(1, options.starRadius ?? DEFAULT_STAR_RADIUS);
    this.randomSeed = options.randomSeed ?? DEFAULT_RANDOM_SEED;
    this.hdri = options.hdri ?? null;
    this.current = clamp01(options.initialNightFactor ?? 0);
    this.target = this.current;
    this.starOpacity = this.current >= 1 ? 1 : 0;
    if (options.root) this.attach(options.root);
  }

  // ---------------- 只读状态 ----------------

  /** 绑定/替换 HDRI 曝光目标（App 在 HDRI 异步加载完成后调用）。 */
  setHdriTarget(target: SunsetHdriTarget | null): void {
    this.hdri = target;
    if (target) target.applyNightFactor(this.state.nightFactor);
  }

  get nightFactor(): number {
    return this.current;
  }

  get isAttached(): boolean {
    return this.root !== null;
  }

  get state(): SunsetState {
    const nightFactor = this.current;
    let phase: SunsetPhase = 'dusk';
    if (nightFactor <= 0.02) phase = 'day';
    else if (nightFactor >= 0.98) phase = 'night';
    const progress = this.transitioning
      ? Math.min(1, Math.max(0, this.elapsedMs / this.durationMs))
      : 1;
    return {
      nightFactor,
      targetNightFactor: this.target,
      transitioning: this.transitioning,
      phase,
      progress,
      durationMs: this.durationMs,
      starOpacity: this.starOpacity,
      attached: this.root !== null,
    };
  }

  getAttachedObjects(): SunsetAttachedObjects {
    return {
      sun: this.sun,
      hemisphere: this.hemisphere,
      sky: this.sky,
      water: this.water,
      clouds: this.clouds,
      stars: this.stars,
    };
  }

  // ---------------- 绑定场景 ----------------

  /**
   * 绑定场景根节点：按标准节点名读取太阳 / 半球光 / 天空 uniforms / 水体 uniforms，
   * 记录当前为“白天基线”，创建 SM_NightStars，并立即应用当前 nightFactor。
   */
  attach(root: Object3D | null | undefined): void {
    if (this.disposed) return;
    if (!root) return;
    if (this.root === root) {
      this.apply(this.current);
      return;
    }
    this.detach();
    this.root = root;
    this.findObjects(root);
    this.fog = null;
    const sceneFog = (root as { fog?: unknown }).fog;
    if (sceneFog instanceof FogExp2) this.fog = sceneFog;
    this.captureDayPalette();
    this.ensureStars();
    this.apply(this.current);
  }

  /** 解除绑定：恢复白天基线并移除 / 释放星空 Points。 */
  detach(): void {
    if (!this.root) return;
    this.restorePalette(this.dayPalette);
    this.disposeStars();
    this.sun = null;
    this.hemisphere = null;
    this.sky = null;
    this.water = null;
    this.clouds = null;
    this.fog = null;
    this.root = null;
  }

  // ---------------- 过渡控制 ----------------

  /** 设置目标 nightFactor；durationMs 缺省使用构造时的默认时长（0 表示立即切换）。 */
  setTargetNightFactor(targetFactor: number, durationOverrideMs?: number): void {
    if (!Number.isFinite(targetFactor)) {
      throw new RangeError('SunsetController: target nightFactor must be a finite number');
    }
    const nextTarget = clamp01(targetFactor);
    const duration =
      durationOverrideMs === undefined
        ? this.defaultDurationMs
        : Math.max(0, Math.round(durationOverrideMs));
    if (nextTarget === this.current) {
      this.target = nextTarget;
      this.transitioning = false;
      this.elapsedMs = 0;
      this.apply(this.current);
      return;
    }
    if (duration <= 0) {
      this.snapTo(nextTarget);
      return;
    }
    this.startFactor = this.current;
    this.target = nextTarget;
    this.durationMs = duration;
    this.elapsedMs = 0;
    this.transitioning = true;
  }

  /** 平滑进入夜晚（默认用构造时长）。 */
  goToNight(durationMs?: number): void {
    this.setTargetNightFactor(1, durationMs);
  }

  /** 平滑回到白天。 */
  goToDay(durationMs?: number): void {
    this.setTargetNightFactor(0, durationMs);
  }

  /** 立即应用指定 nightFactor（无过渡，测试 / 降级用）。 */
  snapTo(factor: number): void {
    const next = clamp01(factor);
    this.current = next;
    this.startFactor = next;
    this.target = next;
    this.transitioning = false;
    this.elapsedMs = 0;
    this.apply(next);
  }

  /**
   * 推进过渡（毫秒）。返回最新 nightFactor。
   * 时间完全由 deltaMs 累加，不读取系统时钟，便于确定性测试。
   */
  update(deltaMs: number): number {
    if (!this.transitioning) return this.current;
    if (!Number.isFinite(deltaMs) || deltaMs <= 0) return this.current;
    this.elapsedMs = Math.min(this.durationMs, this.elapsedMs + deltaMs);
    const t = this.durationMs <= 0 ? 1 : this.elapsedMs / this.durationMs;
    const eased = smoothstep(t);
    this.current = clamp01(this.startFactor + (this.target - this.startFactor) * eased);
    if (t >= 1) {
      this.current = this.target;
      this.transitioning = false;
    }
    this.apply(this.current);
    return this.current;
  }

  /** 释放：恢复场景白天基线、移除并释放 SM_NightStars，之后所有方法安全 no-op。 */
  dispose(): void {
    if (this.disposed) return;
    this.detach();
    this.disposed = true;
    this.transitioning = false;
  }

  // ---------------- 内部：对象查找与基线 ----------------

  private findObjects(root: Object3D): void {
    let sun: DirectionalLight | null = null;
    let sunFallback: DirectionalLight | null = null;
    let hemi: HemisphereLight | null = null;
    let hemiFallback: HemisphereLight | null = null;
    let sky: Mesh | null = null;
    let water: Mesh | null = null;
    let clouds: Mesh | null = null;

    root.traverse((object) => {
      const name = object.name;
      if (name === SUNSET_OBJECT_NAMES.sunLight && (object as DirectionalLight).isDirectionalLight) {
        sun = object as DirectionalLight;
      } else if ((object as DirectionalLight).isDirectionalLight && !sunFallback) {
        sunFallback = object as DirectionalLight;
      }
      if (name === SUNSET_OBJECT_NAMES.hemisphereLight && (object as HemisphereLight).isHemisphereLight) {
        hemi = object as HemisphereLight;
      } else if ((object as HemisphereLight).isHemisphereLight && !hemiFallback) {
        hemiFallback = object as HemisphereLight;
      }
      if (name === SUNSET_OBJECT_NAMES.skySphere && isShaderMesh(object)) sky = object;
      if (name === SUNSET_OBJECT_NAMES.waterSurface && isShaderMesh(object)) water = object;
      if (name === SUNSET_OBJECT_NAMES.clouds && isShaderMesh(object)) clouds = object;
    });

    this.sun = sun ?? sunFallback;
    this.hemisphere = hemi ?? hemiFallback;
    this.sky = sky;
    this.water = water;
    this.clouds = clouds;
  }

  /** 读取当前真实场景数值作为 day 关键帧（缺省对象用内置白天值兜底）。 */
  private captureDayPalette(): void {
    const day = clonePalette(FALLBACK_DAY);
    if (this.sun) {
      day.sunColor.copy(this.sun.color);
      day.sunIntensity = this.sun.intensity;
    }
    if (this.hemisphere) {
      day.hemiSky.copy(this.hemisphere.color);
      day.hemiGround.copy(this.hemisphere.groundColor);
      day.hemiIntensity = this.hemisphere.intensity;
    }
    const skyTop = readUniformColor(this.sky, 'uTopColor');
    if (skyTop) day.skyTop.copy(skyTop);
    const skyMid = readUniformColor(this.sky, 'uMidColor');
    if (skyMid) day.skyMid.copy(skyMid);
    const skyHorizon = readUniformColor(this.sky, 'uHorizonColor');
    if (skyHorizon) day.skyHorizon.copy(skyHorizon);
    const skyBottom = readUniformColor(this.sky, 'uBottomColor');
    if (skyBottom) day.skyBottom.copy(skyBottom);
    const skySun = readUniformColor(this.sky, 'uSunColor');
    if (skySun) day.skySun.copy(skySun);
    const skySunDir = readUniformVector3(this.sky, 'uSunDirection');
    if (skySunDir) day.skySunDirection.copy(skySunDir);
    const shallow = readUniformColor(this.water, 'uShallowColor');
    if (shallow) day.waterShallow.copy(shallow);
    const waterMid = readUniformColor(this.water, 'uMidColor');
    if (waterMid) day.waterMid.copy(waterMid);
    const deep = readUniformColor(this.water, 'uDeepColor');
    if (deep) day.waterDeep.copy(deep);
    const waterHorizon = readUniformColor(this.water, 'uHorizonColor');
    if (waterHorizon) day.waterHorizon.copy(waterHorizon);
    const cloudColor = readUniformColor(this.clouds, 'uCloudColor');
    if (cloudColor) day.cloudColor.copy(cloudColor);
    const cloudShadow = readUniformColor(this.clouds, 'uCloudShadowColor');
    if (cloudShadow) day.cloudShadowColor.copy(cloudShadow);
    if (this.fog) {
      day.fogColor.copy(this.fog.color);
      day.fogDensity = this.fog.density;
    }
    day.starOpacity = 0;
    this.dayPalette = day;
  }

  // ---------------- 内部：星空 ----------------

  private ensureStars(): void {
    if (!this.createStarsEnabled || !this.root || this.stars) return;
    // 场景里已有同名星点（例如外部预先创建）时直接复用，避免重复。
    const existing = this.root.getObjectByName(SUNSET_OBJECT_NAMES.nightStars);
    if (existing && (existing as Points).isPoints) {
      this.stars = existing as Points<BufferGeometry, PointsMaterial>;
      this.starsOwned = false;
      return;
    }
    const count = this.starCount;
    const geometry = new BufferGeometry();
    const positions = new Float32Array(Math.max(0, count) * 3);
    const random = mulberry32(this.randomSeed);
    for (let index = 0; index < count; index += 1) {
      // 上半球均匀分布（y > 0.04），避开地平线以下与正下方。
      const y = 0.05 + random() * 0.95;
      const radiusAtY = Math.sqrt(Math.max(0, 1 - y * y));
      const angle = random() * Math.PI * 2;
      const radius = this.starRadius * (0.86 + random() * 0.12);
      positions[index * 3] = Math.cos(angle) * radiusAtY * radius;
      positions[index * 3 + 1] = y * radius;
      positions[index * 3 + 2] = Math.sin(angle) * radiusAtY * radius;
    }
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.name = 'G_NightStars';
    const material = new PointsMaterial({
      name: 'M_NightStars',
      color: 0xfff4d6,
      size: 1.9,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: AdditiveBlending,
      toneMapped: false,
      fog: false,
    });
    const points = new Points(geometry, material);
    points.name = SUNSET_OBJECT_NAMES.nightStars;
    points.frustumCulled = false;
    points.renderOrder = -6;
    points.visible = false;
    this.root.add(points);
    this.stars = points;
    this.starsOwned = true;
  }

  private disposeStars(): void {
    const stars = this.stars;
    if (!stars) return;
    if (this.starsOwned) {
      if (stars.parent) stars.parent.remove(stars);
      stars.geometry.dispose();
      (stars.material as PointsMaterial).dispose();
    } else {
      // 复用的外部星点：只恢复为隐藏，不擅自移除或释放。
      const material = stars.material as PointsMaterial | undefined;
      if (material) {
        material.opacity = 0;
        material.needsUpdate = true;
      }
      stars.visible = false;
    }
    this.stars = null;
    this.starsOwned = false;
  }

  // ---------------- 内部：调色与写回 ----------------

  private apply(factor: number): void {
    const f = clamp01(factor);
    const t = f <= 0.5 ? f * 2 : (f - 0.5) * 2;
    const firstHalf = f <= 0.5;
    const day = this.dayPalette;
    const dusk = DUSK_PALETTE;
    const night = NIGHT_PALETTE;

    type ColorKey =
      | 'skyTop'
      | 'skyMid'
      | 'skyHorizon'
      | 'skyBottom'
      | 'skySun'
      | 'sunColor'
      | 'hemiSky'
      | 'hemiGround'
      | 'waterShallow'
      | 'waterMid'
      | 'waterDeep'
      | 'waterHorizon'
      | 'cloudColor'
      | 'cloudShadowColor'
      | 'fogColor';
    const mixColor = (out: Color, key: ColorKey): void => {
      // 前半段：白天的真实场景基线 → 暖金黄昏；后半段：黄昏 → 深蓝入夜。
      const from = firstHalf ? day[key] : dusk[key];
      const to = firstHalf ? dusk[key] : night[key];
      out.lerpColors(from, to, t);
    };
    const mixNumber = (
      key: 'sunIntensity' | 'hemiIntensity' | 'starOpacity' | 'fogDensity',
    ): number => {
      const from = firstHalf ? day[key] : dusk[key];
      const to = firstHalf ? dusk[key] : night[key];
      return from + (to - from) * t;
    };
    const mixVector = (out: Vector3, key: 'skySunDirection'): void => {
      const from = firstHalf ? day[key] : dusk[key];
      const to = firstHalf ? dusk[key] : night[key];
      // 不做额外 normalize：白天基线保持真实场景原值；着色器内部会 normalize。
      out.copy(from).lerp(to, t);
    };

    // 太阳光
    if (this.sun) {
      mixColor(this.tempColor, 'sunColor');
      this.sun.color.copy(this.tempColor);
      this.sun.intensity = mixNumber('sunIntensity');
    }

    // 半球天光
    if (this.hemisphere) {
      mixColor(this.tempColor, 'hemiSky');
      this.hemisphere.color.copy(this.tempColor);
      mixColor(this.tempColor, 'hemiGround');
      this.hemisphere.groundColor.copy(this.tempColor);
      this.hemisphere.intensity = mixNumber('hemiIntensity');
    }

    // 天空 uniforms
    if (this.sky && isShaderMesh(this.sky)) {
      mixColor(this.tempColor, 'skyTop');
      writeUniformColor(this.sky, 'uTopColor', this.tempColor);
      mixColor(this.tempColor, 'skyMid');
      writeUniformColor(this.sky, 'uMidColor', this.tempColor);
      mixColor(this.tempColor, 'skyHorizon');
      writeUniformColor(this.sky, 'uHorizonColor', this.tempColor);
      mixColor(this.tempColor, 'skyBottom');
      writeUniformColor(this.sky, 'uBottomColor', this.tempColor);
      mixColor(this.tempColor, 'skySun');
      writeUniformColor(this.sky, 'uSunColor', this.tempColor);
      mixVector(this.tempVector, 'skySunDirection');
      writeUniformVector3(this.sky, 'uSunDirection', this.tempVector);
    }

    // 水体 uniforms
    if (this.water && isShaderMesh(this.water)) {
      mixColor(this.tempColor, 'waterShallow');
      writeUniformColor(this.water, 'uShallowColor', this.tempColor);
      mixColor(this.tempColor, 'waterMid');
      writeUniformColor(this.water, 'uMidColor', this.tempColor);
      mixColor(this.tempColor, 'waterDeep');
      writeUniformColor(this.water, 'uDeepColor', this.tempColor);
      mixColor(this.tempColor, 'waterHorizon');
      writeUniformColor(this.water, 'uHorizonColor', this.tempColor);
      mixColor(this.tempColor, 'skySun');
      writeUniformColor(this.water, 'uSunColor', this.tempColor);
      mixVector(this.tempVector, 'skySunDirection');
      writeUniformVector3(this.water, 'uSunDirection', this.tempVector);
    }

    // 指数雾随昼夜同步（夜景不会残留白昼浅蓝雾）
    if (this.fog) {
      mixColor(this.tempColor, 'fogColor');
      this.fog.color.copy(this.tempColor);
      this.fog.density = mixNumber('fogDensity');
    }

    // 云层（可选）
    if (this.clouds && isShaderMesh(this.clouds)) {
      mixColor(this.tempColor, 'cloudColor');
      writeUniformColor(this.clouds, 'uCloudColor', this.tempColor);
      mixColor(this.tempColor, 'cloudShadowColor');
      writeUniformColor(this.clouds, 'uCloudShadowColor', this.tempColor);
    }

    // 星空 Points 透明度
    const starOpacity = mixNumber('starOpacity');
    this.starOpacity = clamp01(starOpacity);
    if (this.stars) {
      const material = this.stars.material as PointsMaterial;
      material.opacity = this.starOpacity;
      material.size = 1.6 + this.starOpacity * 0.9;
      this.stars.visible = this.starOpacity > 0.01;
    }

    // HDRI 天穹/IBL 曝光：与 nightFactor 同步做平滑曲线，避免入夜背景突变或黑屏。
    this.hdri?.applyNightFactor(f);
  }

  /** 恢复一组关键帧到场景对象（不触碰星空）。 */
  private restorePalette(palette: Palette): void {
    this.hdri?.applyNightFactor(0);
    if (this.sun) {
      this.sun.color.copy(palette.sunColor);
      this.sun.intensity = palette.sunIntensity;
    }
    if (this.hemisphere) {
      this.hemisphere.color.copy(palette.hemiSky);
      this.hemisphere.groundColor.copy(palette.hemiGround);
      this.hemisphere.intensity = palette.hemiIntensity;
    }
    if (this.sky && isShaderMesh(this.sky)) {
      writeUniformColor(this.sky, 'uTopColor', palette.skyTop);
      writeUniformColor(this.sky, 'uMidColor', palette.skyMid);
      writeUniformColor(this.sky, 'uHorizonColor', palette.skyHorizon);
      writeUniformColor(this.sky, 'uBottomColor', palette.skyBottom);
      writeUniformColor(this.sky, 'uSunColor', palette.skySun);
      writeUniformVector3(this.sky, 'uSunDirection', palette.skySunDirection);
    }
    if (this.water && isShaderMesh(this.water)) {
      writeUniformColor(this.water, 'uShallowColor', palette.waterShallow);
      writeUniformColor(this.water, 'uMidColor', palette.waterMid);
      writeUniformColor(this.water, 'uDeepColor', palette.waterDeep);
      writeUniformColor(this.water, 'uHorizonColor', palette.waterHorizon);
      writeUniformColor(this.water, 'uSunColor', palette.skySun);
      writeUniformVector3(this.water, 'uSunDirection', palette.skySunDirection);
    }
    if (this.clouds && isShaderMesh(this.clouds)) {
      writeUniformColor(this.clouds, 'uCloudColor', palette.cloudColor);
      writeUniformColor(this.clouds, 'uCloudShadowColor', palette.cloudShadowColor);
    }
    if (this.fog) {
      this.fog.color.copy(palette.fogColor);
      this.fog.density = palette.fogDensity;
    }
    this.starOpacity = palette.starOpacity;
  }
}

/** 供主控/测试读取当前 nightFactor 对应的参考色（例如给 UI 主题提示用）。 */
export const SUNSET_REFERENCE_COLORS = {
  duskSkyHorizon: DUSK_PALETTE.skyHorizon.getHex(),
  nightSkyTop: NIGHT_PALETTE.skyTop.getHex(),
  nightSkyHorizon: NIGHT_PALETTE.skyHorizon.getHex(),
  nightSunIntensity: NIGHT_PALETTE.sunIntensity,
  nightHemiIntensity: NIGHT_PALETTE.hemiIntensity,
} as const;
