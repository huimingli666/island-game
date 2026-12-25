/**
 * T16 轮式载具 Three.js 渲染层（白盒复古越野车 + 测试地形 + 独立阻尼跟随相机 + 柔和泡泡视觉）。
 * 仅浏览器运行；不依赖主线渲染/相机/场景模块，也不修改它们。
 */

import * as THREE from 'three';
import { VEHICLE_TUNING } from './vehicleConfig';
import { TERRAIN, type TerrainBox } from './terrain';
import type { Quat, VehicleTelemetry } from './vehiclePhysics';
import type { SafePoint } from './vehicleRecovery';
import { FollowCameraRig } from './followCameraRig';

export interface VehicleSceneOptions {
  container: HTMLElement;
}

const WHEEL_CONNECTION = VEHICLE_TUNING.wheels.connection;
const RECOVERY = VEHICLE_TUNING.recovery;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function makeLabelSprite(text: string, accent = '#2c7a70'): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 88;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const radius = 22;
    ctx.beginPath();
    ctx.moveTo(radius, 6);
    ctx.lineTo(canvas.width - radius, 6);
    ctx.quadraticCurveTo(canvas.width - 6, 6, canvas.width - 6, 6 + radius);
    ctx.lineTo(canvas.width - 6, canvas.height - 6 - radius);
    ctx.quadraticCurveTo(canvas.width - 6, canvas.height - 6, canvas.width - 6 - radius, canvas.height - 6);
    ctx.lineTo(radius, canvas.height - 6);
    ctx.quadraticCurveTo(6, canvas.height - 6, 6, canvas.height - 6 - radius);
    ctx.lineTo(6, 6 + radius);
    ctx.quadraticCurveTo(6, 6, radius, 6);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = accent;
    ctx.stroke();
    ctx.fillStyle = '#1f2d2b';
    ctx.font = 'bold 34px "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(1.8, 0.495, 1);
  return sprite;
}

/** 白盒复古越野车（车体局部坐标：+Z 车头，+Y 上，原点在底盘质心）。 */
class RetroCarVisual {
  readonly group = new THREE.Group();
  readonly wheels: THREE.Group[] = [];
  private readonly wheelPivots: THREE.Group[] = [];
  private readonly wheelMeshes: THREE.Mesh[] = [];
  private readonly disposables: { dispose(): void }[] = [];

  constructor() {
    this.group.name = 'SM_Vehicle_RetroOffroader_Whitebox';
    const mats = {
      cream: this.mat(0xf4e6c8, 0.62, 0.06),
      creamDark: this.mat(0xe6d2a8, 0.7, 0.04),
      orange: this.mat(0xe58a4e, 0.55, 0.08),
      orangeDeep: this.mat(0xd0673a, 0.55, 0.08),
      dark: this.mat(0x3c4048, 0.6, 0.25),
      steel: this.mat(0x59606c, 0.45, 0.55),
      glass: this.mat(0x3f6b7d, 0.25, 0.2),
      tire: this.mat(0x2b2e35, 0.92, 0.02),
      rim: this.mat(0xf2e6cc, 0.5, 0.15),
      light: this.mat(0xfff0b8, 0.35, 0.0, 0xffe08a, 0.7),
      tail: this.mat(0xe2574c, 0.4, 0.0, 0xff6a5c, 0.5),
      cargo: this.mat(0xc9a26b, 0.85, 0.02),
      flag: this.mat(0xf2b24b, 0.7, 0.0),
    };

    // 车身主体
    this.box(1.72, 0.42, 3.06, 0, -0.02, 0, mats.cream);
    this.box(1.78, 0.16, 3.2, 0, -0.2, 0, mats.orange);
    this.box(1.62, 0.12, 1.02, 0, 0.24, 1.0, mats.creamDark);
    this.box(1.5, 0.04, 0.6, 0, 0.315, 0.95, mats.orange);
    // 车头格栅 / 大灯 / 保险杠
    this.box(0.94, 0.2, 0.08, 0, 0.03, 1.56, mats.dark);
    this.sphere(0.13, -0.54, 0.12, 1.55, mats.light);
    this.sphere(0.13, 0.54, 0.12, 1.55, mats.light);
    this.box(1.88, 0.15, 0.2, 0, -0.17, 1.63, mats.steel);
    this.box(0.08, 0.34, 0.08, -0.5, 0.0, 1.67, mats.steel);
    this.box(0.08, 0.34, 0.08, 0.5, 0.0, 1.67, mats.steel);
    this.box(1.88, 0.15, 0.2, 0, -0.17, -1.63, mats.steel);
    // 驾驶舱 / 车窗 / 车顶 / 行李架
    this.box(1.48, 0.5, 1.5, 0, 0.42, -0.34, mats.cream);
    this.box(1.52, 0.24, 1.3, 0, 0.47, -0.34, mats.glass);
    this.box(1.58, 0.1, 1.66, 0, 0.7, -0.34, mats.orange);
    this.box(0.06, 0.08, 1.72, -0.62, 0.78, -0.34, mats.dark);
    this.box(0.06, 0.08, 1.72, 0.62, 0.78, -0.34, mats.dark);
    this.box(1.28, 0.05, 0.06, 0, 0.78, 0.46, mats.dark);
    this.box(1.28, 0.06, 0.06, 0, 0.78, -1.14, mats.dark);
    this.box(0.72, 0.24, 0.86, 0, 0.9, -0.52, mats.cargo);
    // 备胎（车尾）
    const spare = this.cylinder(0.31, 0.19, 14, 0, 0.17, -1.74, mats.tire);
    spare.rotation.x = Math.PI / 2;
    const spareHub = this.cylinder(0.14, 0.21, 10, 0, 0.17, -1.74, mats.rim);
    spareHub.rotation.x = Math.PI / 2;
    // 尾灯
    this.box(0.16, 0.1, 0.06, -0.64, 0.06, -1.55, mats.tail);
    this.box(0.16, 0.1, 0.06, 0.64, 0.06, -1.55, mats.tail);
    // 轮眉
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        this.box(0.24, 0.1, 1.0, sx * 0.9, 0.1, sz * 1.12, mats.creamDark);
      }
    }
    // 天线与小旗
    const antenna = this.cylinder(0.022, 0.72, 6, 0.66, 0.92, -1.0, mats.dark);
    antenna.rotation.z = -0.1;
    const flagGeo = new THREE.PlaneGeometry(0.36, 0.24);
    this.disposables.push(flagGeo);
    const flag = new THREE.Mesh(flagGeo, mats.flag);
    this.disposables.push(mats.flag);
    flag.position.set(0.86, 1.26, -1.0);
    flag.rotation.y = Math.PI / 2;
    flag.castShadow = true;
    // 材质缓存返还：flag 用手动材质，不重复 dispose 两次也安全（three 幂等）
    this.group.add(flag);
    // 排气管
    const exhaust = this.cylinder(0.055, 0.28, 8, -0.62, -0.28, -1.58, mats.steel);
    exhaust.rotation.x = Math.PI / 2;

    // 四轮：轮序 0 左前、1 右前、2 左后、3 右后
    const wheelPositions: [number, number, number][] = [
      [-WHEEL_CONNECTION.x, WHEEL_CONNECTION.y, WHEEL_CONNECTION.zFront],
      [WHEEL_CONNECTION.x, WHEEL_CONNECTION.y, WHEEL_CONNECTION.zFront],
      [-WHEEL_CONNECTION.x, WHEEL_CONNECTION.y, WHEEL_CONNECTION.zRear],
      [WHEEL_CONNECTION.x, WHEEL_CONNECTION.y, WHEEL_CONNECTION.zRear],
    ];
    for (const [wx, wy, wz] of wheelPositions) {
      const pivot = new THREE.Group();
      pivot.position.set(wx, wy - 0.23, wz);
      const wheel = this.buildWheel(mats.tire, mats.rim, mats.dark);
      pivot.add(wheel);
      this.group.add(pivot);
      this.wheelPivots.push(pivot);
      this.wheels.push(pivot);
    }
    this.wheelMeshes.push(...this.wheelPivots.map((pivot) => pivot.children[0] as THREE.Mesh));
  }

  private mat(
    color: number,
    roughness: number,
    metalness: number,
    emissive = 0x000000,
    emissiveIntensity = 0,
  ): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({
      color,
      roughness,
      metalness,
      emissive,
      emissiveIntensity,
      flatShading: true,
    });
    this.disposables.push(material);
    return material;
  }

  private box(
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    material: THREE.Material,
  ): THREE.Mesh {
    const geometry = new THREE.BoxGeometry(w, h, d);
    this.disposables.push(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);
    return mesh;
  }

  private sphere(
    radius: number,
    x: number,
    y: number,
    z: number,
    material: THREE.Material,
  ): THREE.Mesh {
    const geometry = new THREE.SphereGeometry(radius, 12, 10);
    this.disposables.push(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    this.group.add(mesh);
    return mesh;
  }

  private cylinder(
    radius: number,
    height: number,
    segments: number,
    x: number,
    y: number,
    z: number,
    material: THREE.Material,
  ): THREE.Mesh {
    const geometry = new THREE.CylinderGeometry(radius, radius, height, segments);
    this.disposables.push(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);
    return mesh;
  }

  private buildWheel(
    tireMat: THREE.Material,
    rimMat: THREE.Material,
    darkMat: THREE.Material,
  ): THREE.Mesh {
    // 外层圆柱轴沿 X（绕 Z 转 90°），rotation.x 用于滚动
    const radius = VEHICLE_TUNING.wheels.radius;
    const width = 0.27;
    const tireGeo = new THREE.CylinderGeometry(radius, radius, width, 16, 1);
    tireGeo.rotateZ(Math.PI / 2);
    this.disposables.push(tireGeo);
    const tire = new THREE.Mesh(tireGeo, tireMat);
    tire.castShadow = true;
    tire.receiveShadow = true;

    const rimGeo = new THREE.CylinderGeometry(radius * 0.52, radius * 0.52, width + 0.03, 10, 1);
    rimGeo.rotateZ(Math.PI / 2);
    this.disposables.push(rimGeo);
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.position.x = 0;
    tire.add(rim);

    const hubGeo = new THREE.CylinderGeometry(radius * 0.2, radius * 0.2, width + 0.08, 8, 1);
    hubGeo.rotateZ(Math.PI / 2);
    this.disposables.push(hubGeo);
    const hub = new THREE.Mesh(hubGeo, darkMat);
    tire.add(hub);

    // 轮毂上的 4 个凸点（便于肉眼观察滚动）
    for (let i = 0; i < 4; i += 1) {
      const angle = (i / 4) * Math.PI * 2;
      const lugGeo = new THREE.BoxGeometry(width + 0.06, 0.06, 0.06);
      this.disposables.push(lugGeo);
      const lug = new THREE.Mesh(lugGeo, darkMat);
      lug.position.set(0, Math.cos(angle) * radius * 0.36, Math.sin(angle) * radius * 0.36);
      tire.add(lug);
    }
    return tire;
  }

  /** 根据物理遥测更新车体/车轮姿态（车体已按插值位姿设置）。 */
  updateWheels(telemetry: VehicleTelemetry): void {
    const rest = VEHICLE_TUNING.wheels.suspensionRestLength;
    for (let i = 0; i < 4; i += 1) {
      const pivot = this.wheelPivots[i];
      const mesh = this.wheelMeshes[i];
      const wheel = telemetry.wheels[i];
      if (!pivot || !mesh) continue;
      const suspensionLength = clamp(wheel?.suspensionLengthM ?? rest, 0.02, rest + 0.08);
      pivot.position.y = WHEEL_CONNECTION.y - suspensionLength;
      // 前轮转向（Rapier 的 wheelSteering 直接绕底盘 Y 轴）；后轮保持 0
      pivot.rotation.y = wheel?.steeringRad ?? 0;
      mesh.rotation.x = wheel?.rotationRad ?? 0;
    }
  }

  dispose(): void {
    for (const item of this.disposables) {
      try {
        item.dispose();
      } catch {
        // 忽略重复 dispose
      }
    }
    this.disposables.length = 0;
  }
}

export class VehicleScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly canvas: HTMLCanvasElement;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly car = new RetroCarVisual();
  private readonly bubble = new THREE.Group();
  private bubbleOuter!: THREE.Mesh;
  private bubbleOuterMat!: THREE.MeshStandardMaterial;
  private bubbleRing!: THREE.Mesh;
  private readonly sparkles: THREE.Mesh[] = [];
  private readonly disposables: { dispose(): void }[] = [];
  private readonly materials = new Map<string, THREE.Material>();
  private readonly cameraRig = new FollowCameraRig();
  private animationTimeSec = 0;
  private disposed = false;
  private readonly sparkleBasePositions: THREE.Vector3[] = [];

  constructor(options: VehicleSceneOptions) {
    const { container } = options;
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.className = 'vspike-canvas';
    this.renderer.domElement.setAttribute('aria-label', '越野车白盒测试场景');
    this.canvas = this.renderer.domElement;
    container.appendChild(this.canvas);

    this.scene.background = new THREE.Color(0xbfe2ff);
    this.scene.fog = new THREE.Fog(0xcfeaff, 62, 165);

    const cam = VEHICLE_TUNING.camera;
    this.camera = new THREE.PerspectiveCamera(cam.fovDeg, 16 / 9, cam.near, cam.far);
    this.camera.position.set(0, 5, -9);

    this.buildLights();
    this.buildSkyAndScenery();
    this.buildTerrain();
    this.buildSafePointMarkers();
    this.buildBubble();

    this.scene.add(this.car.group);
    this.resize();
  }

  // ---------- 构建场景 ----------

  private cachedMat(
    key: string,
    factory: () => THREE.Material,
  ): THREE.Material {
    const existing = this.materials.get(key);
    if (existing) return existing;
    const material = factory();
    this.materials.set(key, material);
    this.disposables.push(material);
    return material;
  }

  private standardMat(color: number, roughness = 0.88, metalness = 0.02): THREE.MeshStandardMaterial {
    return this.cachedMat(`std-${color}-${roughness}-${metalness}`, () => {
      const material = new THREE.MeshStandardMaterial({
        color,
        roughness,
        metalness,
        flatShading: true,
      });
      return material;
    }) as THREE.MeshStandardMaterial;
  }

  private buildLights(): void {
    const hemi = new THREE.HemisphereLight(0xe8f6ff, 0xffe4c0, 1.35);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff2dc, 2.1);
    sun.position.set(16, 28, 26);
    sun.target.position.set(0, 0, 24);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -30;
    sun.shadow.camera.right = 30;
    sun.shadow.camera.top = 34;
    sun.shadow.camera.bottom = -30;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 90;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.02;
    this.scene.add(sun);
    this.scene.add(sun.target);
  }

  private buildSkyAndScenery(): void {
    // 低多边形云朵
    const cloudMat = this.cachedMat('cloud', () => {
      const material = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 1,
        metalness: 0,
        flatShading: true,
        emissive: 0xbfd9ff,
        emissiveIntensity: 0.18,
      });
      return material;
    });
    const cloudGeo = new THREE.SphereGeometry(1, 9, 7);
    this.disposables.push(cloudGeo);
    const clouds: [number, number, number, number][] = [
      [-26, 22, 10, 2.6],
      [22, 25, 26, 3.0],
      [-12, 27, 58, 2.8],
      [30, 21, 70, 2.2],
      [-38, 24, 44, 2.4],
      [8, 29, 88, 3.2],
    ];
    for (const [cx, cy, cz, scale] of clouds) {
      const cloud = new THREE.Group();
      for (let i = 0; i < 3; i += 1) {
        const puff = new THREE.Mesh(cloudGeo, cloudMat);
        puff.position.set((i - 1) * 2.4 * scale * 0.55, (i === 1 ? 0.5 : 0) * scale * 0.5, (i % 2) * 0.6);
        puff.scale.set(scale * 1.5, scale * 0.82, scale * 1.05);
        cloud.add(puff);
      }
      cloud.position.set(cx, cy, cz);
      this.scene.add(cloud);
    }
    // 远景小岛山丘（纯装饰，无碰撞）
    const hillColors = [0x9ed3b4, 0x8ac7a8, 0xa9d9a2];
    const hillGeo = new THREE.ConeGeometry(1, 1, 7);
    this.disposables.push(hillGeo);
    const hills: [number, number, number, number, number][] = [
      [-48, -2, 26, 16, 12],
      [46, -2, 44, 22, 15],
      [-40, -2, 74, 20, 13],
      [40, -2, 86, 26, 17],
    ];
    for (let i = 0; i < hills.length; i += 1) {
      const [hx, hy, hz, hr, hh] = hills[i]!;
      const hill = new THREE.Mesh(
        hillGeo,
        this.standardMat(hillColors[i % hillColors.length]!, 1.0, 0),
      );
      hill.position.set(hx, hy + hh / 2, hz);
      hill.scale.set(hr, hh, hr);
      this.scene.add(hill);
    }
  }

  private buildTerrain(): void {
    for (const box of TERRAIN.boxes) {
      const geometry = new THREE.BoxGeometry(
        box.halfExtents.x * 2,
        box.halfExtents.y * 2,
        box.halfExtents.z * 2,
      );
      this.disposables.push(geometry);
      const material =
        box.kind === 'pad'
          ? this.cachedMat(`pad-${box.color}`, () => {
              const m = new THREE.MeshStandardMaterial({
                color: box.color,
                roughness: 0.95,
                metalness: 0,
              });
              return m;
            })
          : this.standardMat(box.color, 0.92, 0.0);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(box.center.x, box.center.y, box.center.z);
      mesh.rotation.x = box.rotationX;
      mesh.receiveShadow = true;
      mesh.castShadow = box.kind !== 'ground' && box.kind !== 'pad';
      this.scene.add(mesh);
      if (box.kind === 'wall') this.decorateWall(box);
    }
    for (const hump of TERRAIN.humps) {
      const geometry = new THREE.CylinderGeometry(hump.radius, hump.radius, hump.halfLengthX * 2, 14, 1);
      geometry.rotateZ(Math.PI / 2);
      this.disposables.push(geometry);
      const mesh = new THREE.Mesh(geometry, this.standardMat(hump.color, 0.9, 0.0));
      mesh.position.set(hump.center.x, hump.center.y, hump.center.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    }
    // 赛道装饰：起点斑马线 + 两侧小旗
    const stripeGeo = new THREE.BoxGeometry(0.86, 0.014, 0.34);
    this.disposables.push(stripeGeo);
    const stripeMat = this.standardMat(0xffffff, 0.9, 0);
    for (let i = -3; i <= 3; i += 1) {
      const stripe = new THREE.Mesh(stripeGeo, stripeMat);
      stripe.position.set(i * 1.15, 0.016, -1.6);
      stripe.receiveShadow = true;
      this.scene.add(stripe);
    }
    const poleGeo = new THREE.CylinderGeometry(0.045, 0.045, 2.1, 6);
    this.disposables.push(poleGeo);
    const poleMat = this.standardMat(0xf4f4f4, 0.6, 0.1);
    const flagGeo = new THREE.PlaneGeometry(0.62, 0.36);
    this.disposables.push(flagGeo);
    const flagMats = [
      this.cachedMat('flag-orange', () => {
        const m = new THREE.MeshStandardMaterial({ color: 0xf2a65a, roughness: 0.8, side: THREE.DoubleSide });
        return m;
      }),
      this.cachedMat('flag-teal', () => {
        const m = new THREE.MeshStandardMaterial({ color: 0x54c2b0, roughness: 0.8, side: THREE.DoubleSide });
        return m;
      }),
    ];
    const flags: [number, number, number][] = [
      [-5.2, 0, 12],
      [5.2, 0, 12],
      [-5.2, 0, 18],
      [5.2, 0, 18],
      [-5.2, 2, 23.5],
      [5.2, 2, 23.5],
      [-5.2, 2, 28.8],
      [5.2, 2, 28.8],
      [-4.4, 0, 38],
      [4.4, 0, 38],
      [-4.4, 0, 44],
      [4.4, 0, 44],
      [-4.4, 0, 52],
      [4.4, 0, 52],
    ];
    for (let i = 0; i < flags.length; i += 1) {
      const [fx, fy, fz] = flags[i]!;
      const group = new THREE.Group();
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.y = 1.05;
      pole.castShadow = true;
      group.add(pole);
      const flag = new THREE.Mesh(flagGeo, flagMats[i % 2]!);
      flag.position.set(0.33, 1.78, 0);
      flag.rotation.y = (i % 2 === 0 ? 1 : -1) * 0.35;
      group.add(flag);
      group.position.set(fx, fy, fz);
      this.scene.add(group);
    }
    // 小圆锥路标（坡道脚/跳台落点提示）
    const coneGeo = new THREE.ConeGeometry(0.2, 0.52, 8);
    this.disposables.push(coneGeo);
    const coneMat = this.standardMat(0xf28b5b, 0.75, 0);
    const cones: [number, number, number][] = [
      [-4.6, 0, 9.4],
      [4.6, 0, 9.4],
      [-4.6, 0, 21.8],
      [4.6, 0, 21.8],
      [-4.1, 0, 34.8],
      [4.1, 0, 34.8],
      [-4.6, 0, 41],
      [4.6, 0, 41],
    ];
    for (const [cx, cy, cz] of cones) {
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(cx, cy + 0.26, cz);
      cone.castShadow = true;
      this.scene.add(cone);
    }
  }

  private decorateWall(box: TerrainBox): void {
    // 卡死测试墙：正面加警示斜条与文字牌
    const stripeMat = this.cachedMat('wall-stripe', () => {
      const m = new THREE.MeshStandardMaterial({ color: 0xfff3e6, roughness: 0.85 });
      return m;
    });
    const stripeGeo = new THREE.BoxGeometry(0.55, 0.28, 0.04);
    this.disposables.push(stripeGeo);
    const frontZ = box.center.z - box.halfExtents.z - 0.025;
    for (let row = 0; row < 4; row += 1) {
      for (let col = 0; col < 7; col += 1) {
        const stripe = new THREE.Mesh(stripeGeo, stripeMat);
        stripe.position.set(
          box.center.x - box.halfExtents.x + 0.5 + col * 0.84,
          box.center.y - box.halfExtents.y + 0.45 + row * 0.78,
          frontZ,
        );
        stripe.rotation.z = row % 2 === 0 ? 0.35 : -0.35;
        this.scene.add(stripe);
      }
    }
    const label = makeLabelSprite('卡死测试墙（顶住 4s 救援）', '#c8564a');
    label.position.set(box.center.x, box.center.y + box.halfExtents.y + 0.62, box.center.z);
    label.scale.set(2.9, 0.72, 1);
    this.scene.add(label);
  }

  private buildSafePointMarkers(): void {
    for (const point of TERRAIN.safePoints) {
      this.addSafePointMarker(point);
    }
  }

  private addSafePointMarker(point: SafePoint): void {
    const ringGeo = new THREE.RingGeometry(0.95, 1.3, 30);
    ringGeo.rotateX(-Math.PI / 2);
    this.disposables.push(ringGeo);
    const ringMat = this.cachedMat('safe-ring', () => {
      const m = new THREE.MeshBasicMaterial({
        color: 0x2fbfa8,
        transparent: true,
        opacity: 0.82,
        side: THREE.DoubleSide,
      });
      return m;
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(point.position.x, point.position.y + 0.03, point.position.z);
    this.scene.add(ring);
    const discGeo = new THREE.CircleGeometry(0.92, 24);
    discGeo.rotateX(-Math.PI / 2);
    this.disposables.push(discGeo);
    const discMat = this.cachedMat('safe-disc', () => {
      const m = new THREE.MeshBasicMaterial({
        color: 0xd9fbf4,
        transparent: true,
        opacity: 0.4,
      });
      return m;
    });
    const disc = new THREE.Mesh(discGeo, discMat);
    disc.position.set(point.position.x, point.position.y + 0.025, point.position.z);
    this.scene.add(disc);
    const label = makeLabelSprite(`安全点 · ${point.label}`);
    label.position.set(point.position.x, point.position.y + 1.75, point.position.z);
    this.scene.add(label);
  }

  private buildBubble(): void {
    const outerGeo = new THREE.SphereGeometry(2.05, 24, 18);
    this.disposables.push(outerGeo);
    const outerMat = new THREE.MeshStandardMaterial({
      color: 0xffd0ea,
      roughness: 0.12,
      metalness: 0.05,
      transparent: true,
      opacity: 0.32,
      emissive: 0xff9fd4,
      emissiveIntensity: 0.3,
      depthWrite: false,
      side: THREE.DoubleSide,
      flatShading: false,
    });
    this.disposables.push(outerMat);
    this.bubbleOuterMat = outerMat;
    this.bubbleOuter = new THREE.Mesh(outerGeo, outerMat);
    this.bubbleOuter.renderOrder = 5;
    this.bubble.add(this.bubbleOuter);

    const ringGeo = new THREE.TorusGeometry(1.94, 0.045, 8, 40);
    this.disposables.push(ringGeo);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
    });
    this.disposables.push(ringMat);
    this.bubbleRing = new THREE.Mesh(ringGeo, ringMat);
    this.bubbleRing.rotation.x = Math.PI / 2.4;
    this.bubbleRing.renderOrder = 6;
    this.bubble.add(this.bubbleRing);

    const sparkleGeo = new THREE.OctahedronGeometry(0.2, 0);
    this.disposables.push(sparkleGeo);
    const sparkleColors = [0xfff3a8, 0xbdf2ff, 0xffc8e8, 0xc9f5d0, 0xffe0b0, 0xd9d0ff];
    for (let i = 0; i < sparkleColors.length; i += 1) {
      const sparkleMat = new THREE.MeshBasicMaterial({ color: sparkleColors[i]! });
      this.disposables.push(sparkleMat);
      const sparkle = new THREE.Mesh(sparkleGeo, sparkleMat);
      const angle = (i / sparkleColors.length) * Math.PI * 2;
      const base = new THREE.Vector3(Math.cos(angle) * 1.62, (i % 3 - 1) * 0.68, Math.sin(angle) * 1.62);
      sparkle.position.copy(base);
      sparkle.scale.setScalar(0.9 + (i % 3) * 0.25);
      this.bubble.add(sparkle);
      this.sparkles.push(sparkle);
      this.sparkleBasePositions.push(base);
    }
    this.bubble.visible = false;
    this.scene.add(this.bubble);
  }

  // ---------- 每帧更新 ----------

  resize(): void {
    if (this.disposed) return;
    const canvas = this.canvas;
    const parent = canvas.parentElement;
    const width = parent?.clientWidth || 640;
    const height = parent?.clientHeight || 360;
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** 立即把相机对齐到车后（重置/传送/初始化时使用，避免相机飞掠）。 */
  snapCamera(pose: { position: { x: number; y: number; z: number }; quaternion: Quat }): void {
    this.cameraRig.snap(pose.position, pose.quaternion);
    this.applyCamera();
  }

  /**
   * 渲染一帧。
   * @param pose 物理层按 alpha 插值后的车体位姿
   * @param telemetry 最近一步物理遥测（车轮/阶段等）
   * @param camDt 渲染帧间隔（秒），用于指数阻尼（1 - exp(-rate * dt)）
   */
  renderFrame(
    pose: { position: { x: number; y: number; z: number }; quaternion: Quat },
    telemetry: VehicleTelemetry,
    camDt: number,
  ): void {
    if (this.disposed) return;
    const dt = clamp(Number.isFinite(camDt) ? camDt : 0, 0, 0.1);
    this.animationTimeSec += dt;

    // 车体（插值位姿）
    this.car.group.position.set(pose.position.x, pose.position.y, pose.position.z);
    this.car.group.quaternion.set(
      pose.quaternion.x,
      pose.quaternion.y,
      pose.quaternion.z,
      pose.quaternion.w,
    );
    this.car.updateWheels(telemetry);

    // 泡泡视觉（仅救援阶段可见；尺寸随进度鼓起→收拢，柔和粉彩）
    const rescuing = telemetry.phase === 'bubbleRescuing';
    const progress = clamp(telemetry.recovery.rescueProgress, 0, 1);
    if (rescuing) {
      this.bubble.visible = true;
      const grow = Math.pow(Math.sin(Math.PI * progress), 0.55);
      const scale = 0.32 + 0.98 * grow;
      this.bubble.position.set(pose.position.x, pose.position.y + 0.25, pose.position.z);
      this.bubble.scale.setScalar(scale);
      this.bubbleOuter.rotation.y = this.animationTimeSec * 0.9;
      this.bubbleOuterMat.opacity = 0.22 + 0.16 * grow;
      this.bubbleRing.rotation.z = this.animationTimeSec * 1.4;
      for (let i = 0; i < this.sparkles.length; i += 1) {
        const sparkle = this.sparkles[i];
        const base = this.sparkleBasePositions[i];
        if (!sparkle || !base) continue;
        sparkle.position.set(
          base.x,
          base.y + Math.sin(this.animationTimeSec * 3 + i) * 0.16,
          base.z,
        );
        sparkle.rotation.y = this.animationTimeSec * 2 + i;
        sparkle.rotation.x = this.animationTimeSec * 1.3 + i * 0.7;
      }
    } else {
      this.bubble.visible = false;
    }

    // 相机独立阻尼跟随（指数平滑，与帧率无关；先物理后渲染 + 插值位姿降低抖动）
    if (dt > 0) {
      this.cameraRig.update(pose.position, pose.quaternion, dt);
      this.applyCamera();
    }

    this.renderer.render(this.scene, this.camera);
  }

  private applyCamera(): void {
    const state = this.cameraRig.getState();
    this.camera.position.set(state.position.x, state.position.y, state.position.z);
    this.camera.lookAt(state.look.x, state.look.y, state.look.z);
  }

  getCameraPosition(): [number, number, number] {
    const p = this.camera.position;
    return [p.x, p.y, p.z];
  }

  getCarRenderPosition(): [number, number, number] {
    const p = this.car.group.position;
    return [p.x, p.y, p.z];
  }

  /** WebGL 渲染器信息（用于报告环境说明；SwiftShader 等）。 */
  getRendererInfo(): { renderer: string; vendor: string; version: string } {
    try {
      const gl = this.renderer.getContext();
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = debugInfo
        ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
        : 'unknown';
      const vendor = debugInfo ? String(gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL)) : 'unknown';
      const version = String(gl.getParameter(gl.VERSION));
      return { renderer, vendor, version };
    } catch {
      return { renderer: 'unknown', vendor: 'unknown', version: 'unknown' };
    }
  }

  getDrawCallInfo(): { calls: number; triangles: number } {
    const info = this.renderer.info.render;
    return { calls: info.calls, triangles: info.triangles };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.car.dispose();
    for (const item of this.disposables) {
      try {
        item.dispose();
      } catch {
        // 忽略重复 dispose
      }
    }
    this.disposables.length = 0;
    this.materials.clear();
    this.renderer.dispose();
    if (this.canvas.parentElement) {
      this.canvas.parentElement.removeChild(this.canvas);
    }
  }
}

// 供 HUD 显示的固定参数引用（避免 HUD 与物理层各写一份）
export const RECOVERY_DISPLAY = {
  tiltEnterDeg: RECOVERY.tiltEnterDeg,
  tiltSustainSec: RECOVERY.tiltSustainSec,
  rescueSustainSec: RECOVERY.rescueSustainSec,
  autoRightDurationSec: RECOVERY.autoRightDurationSec,
  rescueDurationSec: RECOVERY.rescueDurationSec,
} as const;
