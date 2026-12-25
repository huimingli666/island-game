/**
 * R07 · 蒸汽火车石桥巡航 + 烟囱白烟粒子池。
 *
 * - 读取 `island_anchors.json` 的 `train_curve_points`（跨海石桥 y=12.42 轨顶、z=-42），
 *   让 Blender 蒸汽火车（车头 +X、原点轮底 y=0、长 15.7m）在桥面上缓慢往返巡航；
 * - 在 `Mount_Smoke` 挂点（局部 [5.35, 4.10, 0]）以固定对象池持续喷出蓬松白色蒸汽：
 *   面向镜头柔边圆点、随生命周期膨胀/淡出/受风漂移；零每帧 new Vector3/Geometry/Array 分配；
 * - 到桥端前平滑减速、短暂停留、反向；始终沿 X 轴轨道，不穿桥墩、不脱轨。
 */

import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  MathUtils,
  Object3D,
  Points,
  ShaderMaterial,
  Vector3,
} from 'three';

export interface SteamTrainControllerOptions {
  parent: Object3D;
  train: Object3D;
  /** 轨道中心点（锚点 train_curve_points，y 为轨顶附近；实际以轨顶 y 为准）。 */
  trainCurvePoints?: ReadonlyArray<readonly [number, number, number]>;
  /** 开屏初始/巡航中心 X（火车中心，范围会被桥长收紧）。 */
  startX?: number;
  /** 巡航速度（m/s，慢速 2–3）。 */
  cruiseSpeedMps?: number;
  /** 桥面轨顶高度（Y），默认 12.42（R03 轨顶）。 */
  railTopY?: number;
  /** 轨道 Z，默认 -42。 */
  trackZ?: number;
  /** 火车总长（m），用于两端留白；默认 15.7。 */
  trainLengthM?: number;
  /** 烟粒子池大小。 */
  smokeParticles?: number;
  /** 每秒排放粒子数。 */
  smokePerSecond?: number;
  /** 烟雾初始种子（可复现）。 */
  randomSeed?: number;
}

export interface SteamTrainState {
  x: number;
  direction: 1 | -1;
  speedMps: number;
  running: boolean;
  smokeAlive: number;
}

const DEFAULT_START_X = 10.0;
const DEFAULT_SPEED = 2.7;
const DEFAULT_RAIL_Y = 12.42;
const DEFAULT_TRACK_Z = -42.0;
const DEFAULT_TRAIN_LENGTH = 15.7;
const DEFAULT_SMOKE_PARTICLES = 120;
const DEFAULT_SMOKE_RATE = 14;
const DEFAULT_SEED = 20261225;
const END_PAUSE_SEC = 1.6;
const ACCEL_RATE = 1.35;
const SMOKE_LIFE_MIN = 2.2;
const SMOKE_LIFE_MAX = 3.8;
const MOUNT_FALLBACK: readonly [number, number, number] = [5.35, 4.1, 0];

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

const SMOKE_VERTEX_SHADER = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
varying float vAlpha;
uniform float uPixelRatio;

void main() {
  vAlpha = aAlpha;
  vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  gl_PointSize = clamp( aSize * ( 520.0 / max( -mvPosition.z, 1.0 ) ) * uPixelRatio, 2.0, 260.0 );
}
`;

const SMOKE_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSmokeColor;
varying float vAlpha;

void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length( c );
  // 柔边云团：中心高光、外缘软衰减，叠加噪音让烟团不那么规整。
  float puff = smoothstep( 0.5, 0.02, d );
  float core = smoothstep( 0.28, 0.0, d ) * 0.25;
  float alpha = ( puff * 0.82 + core ) * vAlpha;
  if ( alpha < 0.012 ) discard;
  vec3 color = uSmokeColor * ( 0.86 + 0.22 * puff );
  gl_FragColor = vec4( color, alpha );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** 零每帧 GC 的蒸汽烟粒子池（单 Points / 单 drawcall）。 */
export class SteamSmokeEmitter {
  readonly points: Points<BufferGeometry, ShaderMaterial>;
  private readonly maxParticles: number;
  private readonly positions: Float32Array;
  private readonly sizes: Float32Array;
  private readonly alphas: Float32Array;
  private readonly velocities: Float32Array;
  private readonly ages: Float32Array;
  private readonly lives: Float32Array;
  private readonly baseSizes: Float32Array;
  private readonly random: () => number;
  private readonly color = new Color(0xf6f4ee);
  private cursor = 0;
  private emitAccumulator = 0;
  private alive = 0;
  private readonly perSecond: number;

  constructor(maxParticles = DEFAULT_SMOKE_PARTICLES, perSecond = DEFAULT_SMOKE_RATE, seed = DEFAULT_SEED) {
    this.maxParticles = Math.max(8, Math.floor(maxParticles));
    this.perSecond = Math.max(0, perSecond);
    this.random = mulberry32(seed);
    this.positions = new Float32Array(this.maxParticles * 3);
    this.velocities = new Float32Array(this.maxParticles * 3);
    this.sizes = new Float32Array(this.maxParticles);
    this.alphas = new Float32Array(this.maxParticles);
    this.ages = new Float32Array(this.maxParticles);
    this.lives = new Float32Array(this.maxParticles);
    this.baseSizes = new Float32Array(this.maxParticles);
    for (let i = 0; i < this.maxParticles; i += 1) {
      this.ages[i] = 0;
      this.lives[i] = 0;
      this.alphas[i] = 0;
      this.sizes[i] = 0.4;
      this.baseSizes[i] = 0.4;
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(this.positions, 3));
    geometry.setAttribute('aSize', new BufferAttribute(this.sizes, 1));
    geometry.setAttribute('aAlpha', new BufferAttribute(this.alphas, 1));
    geometry.boundingSphere = null;
    const material = new ShaderMaterial({
      name: 'M_SteamSmoke',
      uniforms: {
        uSmokeColor: { value: this.color },
        uPixelRatio: { value: 1 },
      },
      vertexShader: SMOKE_VERTEX_SHADER,
      fragmentShader: SMOKE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      toneMapped: true,
    });
    this.points = new Points(geometry, material);
    this.points.name = 'SM_SteamSmoke';
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  setPixelRatio(pixelRatio: number): void {
    if (Number.isFinite(pixelRatio) && pixelRatio > 0) {
      this.points.material.uniforms.uPixelRatio!.value = Math.min(2, pixelRatio);
    }
  }

  get aliveCount(): number {
    return this.alive;
  }

  /** 从烟囱口世界坐标发射烟团（仅更新池，不分配对象）。 */
  emit(originX: number, originY: number, originZ: number, count: number): void {
    if (count <= 0) return;
    for (let e = 0; e < count; e += 1) {
      const index = this.cursor;
      this.cursor = (this.cursor + 1) % this.maxParticles;
      const r1 = this.random();
      const r2 = this.random();
      const r3 = this.random();
      const r4 = this.random();
      const offset = index * 3;
      this.positions[offset] = originX + (r1 - 0.5) * 0.32;
      this.positions[offset + 1] = originY + r2 * 0.32;
      this.positions[offset + 2] = originZ + (r3 - 0.5) * 0.32;
      const up = 1.25 + r4 * 1.05;
      const side = (this.random() - 0.5) * 0.55;
      const drift = 0.18 + this.random() * 0.22;
      this.velocities[offset] = -drift * 0.6 + side;
      this.velocities[offset + 1] = up;
      this.velocities[offset + 2] = drift * 0.45 + (this.random() - 0.5) * 0.4;
      const life = SMOKE_LIFE_MIN + this.random() * (SMOKE_LIFE_MAX - SMOKE_LIFE_MIN);
      this.ages[index] = 0.0001;
      this.lives[index] = life;
      this.baseSizes[index] = 0.5 + this.random() * 0.35;
      this.sizes[index] = this.baseSizes[index];
      this.alphas[index] = 0.0;
    }
  }

  update(dt: number, originX: number, originY: number, originZ: number): void {
    const step = Math.min(0.1, Math.max(0, dt));
    this.emitAccumulator += step * this.perSecond;
    const emitCount = Math.min(6, Math.floor(this.emitAccumulator));
    if (emitCount > 0) {
      this.emitAccumulator -= emitCount;
      this.emit(originX, originY, originZ, emitCount);
    }
    let alive = 0;
    for (let i = 0; i < this.maxParticles; i += 1) {
      const life = this.lives[i]!;
      if (life <= 0) {
        this.alphas[i] = 0;
        this.sizes[i] = 0;
        continue;
      }
      const age = this.ages[i]! + step;
      this.ages[i] = age;
      if (age >= life) {
        this.lives[i] = 0;
        this.alphas[i] = 0;
        this.sizes[i] = 0;
        continue;
      }
      alive += 1;
      const t = age / life;
      const offset = i * 3;
      // 浮力渐减 + 风漂移 + 轻微湍流
      const drag = 1 - step * 0.42;
      this.velocities[offset] = this.velocities[offset]! * drag - step * 0.10;
      this.velocities[offset + 1] = this.velocities[offset + 1]! * drag + step * 0.06;
      this.velocities[offset + 2] = this.velocities[offset + 2]! * drag + step * 0.06;
      this.positions[offset] = this.positions[offset]! + this.velocities[offset]! * step;
      this.positions[offset + 1] = this.positions[offset + 1]! + this.velocities[offset + 1]! * step;
      this.positions[offset + 2] = this.positions[offset + 2]! + this.velocities[offset + 2]! * step;
      const grow = 1 + t * 3.4;
      this.sizes[i] = this.baseSizes[i]! * grow * (0.8 + 0.4 * Math.sin(t * 5.0 + i));
      const fadeIn = Math.min(1, t / 0.12);
      const fadeOut = 1 - Math.pow(t, 1.8);
      this.alphas[i] = Math.max(0, Math.min(1, fadeIn * fadeOut * 0.85));
    }
    this.alive = alive;
    const geometry = this.points.geometry;
    (geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
    (geometry.getAttribute('aSize') as BufferAttribute).needsUpdate = true;
    (geometry.getAttribute('aAlpha') as BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}

export class SteamTrainController {
  readonly group = new Group();
  readonly smoke: SteamSmokeEmitter;
  private readonly train: Object3D;
  private readonly parent: Object3D;
  private readonly smokeMount: Object3D | null;
  private readonly railTopY: number;
  private readonly trackZ: number;
  private readonly minCenterX: number;
  private readonly maxCenterX: number;
  private readonly cruiseSpeed: number;
  private readonly smokeWorld = new Vector3();
  private readonly localSmoke = new Vector3();
  private x: number;
  private direction: 1 | -1 = 1;
  private speed = 0;
  private endPause = 0;
  private running = true;
  private elapsed = 0;
  private disposed = false;

  constructor(options: SteamTrainControllerOptions) {
    this.parent = options.parent;
    this.train = options.train;
    this.railTopY = options.railTopY ?? DEFAULT_RAIL_Y;
    this.trackZ = options.trackZ ?? DEFAULT_TRACK_Z;
    const points = options.trainCurvePoints ?? [];
    let minX = -14;
    let maxX = 54;
    if (points.length >= 2) {
      minX = Math.min(...points.map((p) => p[0]));
      maxX = Math.max(...points.map((p) => p[0]));
    }
    const half = (options.trainLengthM ?? DEFAULT_TRAIN_LENGTH) * 0.5;
    // 让整列车始终留在桥面（x∈[-8,48]）附近；首尾仅保留极小引桥余量。
    this.minCenterX = Math.max(minX + half, -1.5);
    this.maxCenterX = Math.min(maxX - half, 39.5);
    if (this.maxCenterX <= this.minCenterX + 2) {
      this.minCenterX = -1.5;
      this.maxCenterX = 39.5;
    }
    this.cruiseSpeed = Math.max(0.6, options.cruiseSpeedMps ?? DEFAULT_SPEED);
    this.x = MathUtils.clamp(options.startX ?? DEFAULT_START_X, this.minCenterX, this.maxCenterX);
    this.smoke = new SteamSmokeEmitter(
      options.smokeParticles ?? DEFAULT_SMOKE_PARTICLES,
      options.smokePerSecond ?? DEFAULT_SMOKE_RATE,
      options.randomSeed ?? DEFAULT_SEED,
    );
    this.group.name = 'SM_SteamTrainRig';
    this.group.add(this.smoke.points);
    this.parent.add(this.group);
    this.smokeMount = this.train.getObjectByName('Mount_Smoke') ?? null;
    if (this.smokeMount) this.localSmoke.copy(this.smokeMount.position);
    else this.localSmoke.set(MOUNT_FALLBACK[0], MOUNT_FALLBACK[1], MOUNT_FALLBACK[2]);
    this.applyTransform();
    // 开屏前先补几团烟，避免首帧烟囱空着。
    this.smoke.emit(this.smokeWorld.x, this.smokeWorld.y, this.smokeWorld.z, 10);
  }

  get state(): SteamTrainState {
    return {
      x: this.x,
      direction: this.direction,
      speedMps: this.speed,
      running: this.running,
      smokeAlive: this.smoke.aliveCount,
    };
  }

  setPixelRatio(pixelRatio: number): void {
    this.smoke.setPixelRatio(pixelRatio);
  }

  setRunning(running: boolean): void {
    this.running = running;
  }

  update(dt: number): void {
    if (this.disposed) return;
    const step = Math.min(0.1, Math.max(0, dt));
    this.elapsed += step;
    if (this.running) {
      if (this.endPause > 0) {
        this.endPause -= step;
        this.speed = Math.max(0, this.speed - step * 2.4);
        if (this.endPause <= 0) {
          this.direction = this.direction === 1 ? -1 : 1;
        }
      } else {
        const targetSpeed = this.cruiseSpeed;
        const remaining =
          this.direction === 1 ? this.maxCenterX - this.x : this.x - this.minCenterX;
        const brakeDist = (this.speed * this.speed) / (2 * 1.15) + 1.2;
        const desired = remaining <= brakeDist ? Math.min(targetSpeed, Math.max(0.18, remaining * 0.55)) : targetSpeed;
        const rate = desired > this.speed ? ACCEL_RATE : 1.15;
        const delta = desired - this.speed;
        this.speed += Math.sign(delta) * Math.min(Math.abs(delta), rate * step);
        this.x += this.direction * this.speed * step;
        if (this.x >= this.maxCenterX - 0.02) {
          this.x = this.maxCenterX;
          this.endPause = END_PAUSE_SEC;
        } else if (this.x <= this.minCenterX + 0.02) {
          this.x = this.minCenterX;
          this.endPause = END_PAUSE_SEC;
        }
      }
    } else {
      this.speed = Math.max(0, this.speed - step * 2.2);
    }
    this.applyTransform();
    this.smoke.update(this.running ? step : 0, this.smokeWorld.x, this.smokeWorld.y, this.smokeWorld.z);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.parent.remove(this.group);
    this.smoke.dispose();
  }

  private applyTransform(): void {
    this.train.position.set(this.x, this.railTopY, this.trackZ);
    // 车头随行进方向：+X 为 0；反向时旋转 π（保持轮轨接触，不上下翻转）。
    const targetYaw = this.direction === 1 ? 0 : Math.PI;
    const current = this.train.rotation.y;
    let delta = targetYaw - current;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    this.train.rotation.y = current + delta * 0.08;
    this.train.updateMatrixWorld(true);
    if (this.smokeMount) {
      this.smokeMount.getWorldPosition(this.smokeWorld);
    } else {
      this.smokeWorld.copy(this.localSmoke);
      this.smokeWorld.applyMatrix4(this.train.matrixWorld);
    }
    if (!Number.isFinite(this.smokeWorld.x)) {
      this.smokeWorld.set(this.x + MOUNT_FALLBACK[0], this.railTopY + MOUNT_FALLBACK[1], this.trackZ);
    }
  }
}
