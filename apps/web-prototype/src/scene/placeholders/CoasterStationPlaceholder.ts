/**
 * 坡脚过山车上下客站台占位（视觉急救 + 合批版，SM_ 前缀）：
 * 木质站台 + 抬高的暖红顶棚/立柱（消除相机被雨棚压顶）+ 站牌 + 暖灯 + 停靠车厢，
 * 保留标准安全压杆挂点 SM_Coaster_SafetyBar（与 fpv_rig.json.foregroundMounts.coasterSafetyBar 对齐）。
 * 车厢停靠高度与 App 中 RailVehicle 的 carOffsetY=0.42 对齐：车轮坐在蓝管轨道上，管体不穿车厢底部。
 */

import {
  BoxGeometry,
  CylinderGeometry,
  Group,
  SphereGeometry,
  TorusGeometry,
} from 'three';
import { attachOutlineMesh } from '../../render/materials/OutlineHull';
import { addBox, addCylinder, createPlaceholderMaterial } from './PlaceholderHelpers';
import { addMergedMesh, part } from './PartMerger';

export function createCoasterStationPlaceholder(): Group {
  const station = new Group();
  station.name = 'SM_CoasterStation';

  const platformMaterial = createPlaceholderMaterial({
    name: 'M_CoasterStation_Platform',
    color: 0xd6c3a2,
    roughness: 0.84,
    rimStrength: 0.26,
  });
  const woodMaterial = createPlaceholderMaterial({
    name: 'M_CoasterStation_Wood',
    color: 0xb07a4e,
    roughness: 0.82,
    rimStrength: 0.3,
  });
  const roofMaterial = createPlaceholderMaterial({
    name: 'M_CoasterStation_Roof',
    color: 0xd96a4d,
    roughness: 0.7,
    rimStrength: 0.35,
    shadowTint: 0x7e6fa8,
  });
  const signMaterial = createPlaceholderMaterial({
    name: 'M_CoasterStation_Sign',
    color: 0xfff2c9,
    roughness: 0.62,
    rimStrength: 0.35,
  });
  const carMaterial = createPlaceholderMaterial({
    name: 'M_CoasterCar_Red',
    color: 0xe05353,
    roughness: 0.4,
    metalness: 0.32,
    rimStrength: 0.55,
    rimColor: 0xfff1de,
    shadowTint: 0x6f8fb8,
  });
  const carDeepMaterial = createPlaceholderMaterial({
    name: 'M_CoasterCar_DeepRed',
    color: 0xb63c3f,
    roughness: 0.46,
    metalness: 0.28,
    rimStrength: 0.4,
  });
  const metalMaterial = createPlaceholderMaterial({
    name: 'M_CoasterCar_Metal',
    color: 0xdbe3ea,
    roughness: 0.32,
    metalness: 0.72,
    rimStrength: 0.5,
  });
  const lampMaterial = createPlaceholderMaterial({
    name: 'M_CoasterStation_Lamp',
    color: 0xfff1c9,
    emissive: 0xffc85c,
    emissiveIntensity: 1.6,
    roughness: 0.35,
  });
  const headlightMaterial = createPlaceholderMaterial({
    name: 'M_CoasterCar_Headlight',
    color: 0xfff7cf,
    emissive: 0xffd166,
    emissiveIntensity: 1.8,
    roughness: 0.25,
  });

  // 站台（保留原碰撞盒）
  addBox(station, 'SM_CoasterStation_Platform', [9, 0.5, 5.5], platformMaterial, [28, 0.25, -6]);
  // 抬高顶棚（底面 4.2m）：合并檐口装饰条为 1 DrawCall，避免雨棚压顶
  addMergedMesh(station, 'SM_CoasterStation_Roof', roofMaterial, [
    part(new BoxGeometry(10, 0.3, 6.4), [28, 4.35, -6]),
    part(new BoxGeometry(10.2, 0.14, 0.22), [28, 4.22, -2.82]),
    part(new BoxGeometry(10.2, 0.14, 0.22), [28, 4.22, -9.18]),
  ]);
  // 四根立柱（保留独立圆柱碰撞，防止相机/角色穿柱）
  for (const [index, x] of [24.2, 31.8].entries()) {
    for (const z of [-8.2, -3.8]) {
      addCylinder(
        station,
        `SM_CoasterStation_Post_${index}_${z < -6 ? 'N' : 'S'}`,
        0.15,
        0.2,
        4.1,
        8,
        woodMaterial,
        [x, 2.15, z],
      );
    }
  }
  // 檐下暖灯（合并 1 DrawCall）
  addMergedMesh(station, 'SM_CoasterStation_Lamps', lampMaterial, [
    part(new SphereGeometry(0.16, 10, 8), [25.5, 3.95, -5.4]),
    part(new SphereGeometry(0.16, 10, 8), [30.5, 3.95, -5.4]),
  ], { castShadow: false, receiveShadow: false });
  // 站牌 + 停靠标记（合并 1 DrawCall）
  addMergedMesh(station, 'SM_CoasterStation_Sign', signMaterial, [
    part(new BoxGeometry(4, 0.8, 0.15), [28, 3.05, -3.2]),
    part(new BoxGeometry(3, 0.05, 0.4), [28, 0.53, -5.2]),
  ], { castShadow: false });

  // 停靠车厢占位：车厢 y = 轨道站点 y(1.3) + carOffsetY(0.42) = 1.72
  const car = new Group();
  car.name = 'SM_CoasterCar';
  car.position.set(28, 1.72, -6.2);

  // 车厢主体（保留盒体碰撞 + 柔和描边）
  const carBody = addBox(car, 'SM_CoasterCar_Body', [2.7, 0.72, 1.7], carMaterial, [0, 0.35, 0]);
  attachOutlineMesh(carBody, { thickness: 0.018, color: 0x1b3650 });
  // 圆润车头
  addMergedMesh(car, 'SM_CoasterCar_Nose', carMaterial, [
    part(new SphereGeometry(1, 14, 10), [0, 0.35, 0.9], [0, 0, 0], [0.575, 0.33, 0.29]),
  ]);
  // 车尾 / 车头装饰环 / 靠背（合并 1 DrawCall）
  addMergedMesh(car, 'SM_CoasterCar_Trim', carDeepMaterial, [
    part(new SphereGeometry(1, 12, 9), [0, 0.35, -0.88], [0, 0, 0], [0.5, 0.25, 0.22]),
    part(new TorusGeometry(0.36, 0.045, 8, 20), [0, 0.4, 1.16]),
    part(new BoxGeometry(1.8, 0.5, 0.16), [0, 0.86, -0.38], [-0.12, 0, 0]),
  ], { castShadow: false });
  // 座垫（保留盒体碰撞）
  addBox(car, 'SM_CoasterCar_Seat', [1.8, 0.32, 0.78], woodMaterial, [0, 0.7, 0.06]);
  // 车灯（合并 1 DrawCall）
  addMergedMesh(car, 'SM_CoasterCar_Lights', headlightMaterial, [
    part(new SphereGeometry(0.11, 10, 8), [0.62, 0.43, 1.12]),
    part(new SphereGeometry(0.11, 10, 8), [-0.62, 0.43, 1.12]),
  ], { castShadow: false, receiveShadow: false });
  // 四个车轮：半径 0.32，轮心在轨道中心线上方 0.42 → 轮底 1.40 ≈ 轨道顶 1.41（1 DrawCall）
  addMergedMesh(car, 'SM_CoasterCar_Wheels', metalMaterial, [
    part(new CylinderGeometry(0.32, 0.32, 0.16, 14), [-1.0, 0.0, 0.62], [0, 0, Math.PI / 2]),
    part(new CylinderGeometry(0.32, 0.32, 0.16, 14), [1.0, 0.0, 0.62], [0, 0, Math.PI / 2]),
    part(new CylinderGeometry(0.32, 0.32, 0.16, 14), [-1.0, 0.0, -0.7], [0, 0, Math.PI / 2]),
    part(new CylinderGeometry(0.32, 0.32, 0.16, 14), [1.0, 0.0, -0.7], [0, 0, Math.PI / 2]),
  ], { castShadow: false });

  // 安全压杆挂点（保留 Group 名称与父子关系；压杆/铰链合并 1 DrawCall）
  const safetyBarMount = new Group();
  safetyBarMount.name = 'SM_Coaster_SafetyBar';
  safetyBarMount.position.set(0, 0.95, -0.15);
  addMergedMesh(safetyBarMount, 'SM_Coaster_SafetyBar_Bar', metalMaterial, [
    part(new BoxGeometry(1.8, 0.1, 0.12), [0, 0, 0.1]),
    part(new BoxGeometry(0.1, 0.3, 0.1), [-0.85, -0.12, 0]),
    part(new BoxGeometry(0.1, 0.3, 0.1), [0.85, -0.12, 0]),
  ], { castShadow: false });
  car.add(safetyBarMount);
  station.add(car);
  return station;
}

