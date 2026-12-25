/**
 * 翡翠山坡 + 滑草道白盒占位（SM_ 前缀）：
 * - 低面半球草坡（SM_EmeraldHill_Slope）；
 * - 从坡顶斜向坡脚的滑草道（SM_GrassSlideTrack 组）；
 * - 坡顶滑草车占位（SM_GrassSled）与标准挂点 SM_GrassSled_HandleBar。
 */

import {
  Group,
  Mesh,
  Quaternion,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import { attachOutlineMesh } from '../../render/materials/OutlineHull';
import { addBox, createPlaceholderMaterial } from './PlaceholderHelpers';

function createRampGroup(
  name: string,
  top: Vector3,
  bottom: Vector3,
  width: number,
  thickness: number,
  rampMaterial: Material,
  railMaterial: Material,
): Group {
  const direction = new Vector3().subVectors(bottom, top);
  const length = direction.length();
  const midpoint = new Vector3().addVectors(top, bottom).multiplyScalar(0.5);
  const ramp = new Group();
  ramp.name = name;
  ramp.position.copy(midpoint);
  ramp.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), direction.normalize());

  addBox(ramp, `${name}_Deck`, [width, thickness, length], rampMaterial, [0, 0, 0]);
  addBox(ramp, `${name}_RailL`, [0.14, 0.32, length], railMaterial, [-width / 2 + 0.1, 0.2, 0]);
  addBox(ramp, `${name}_RailR`, [0.14, 0.32, length], railMaterial, [width / 2 - 0.1, 0.2, 0]);
  return ramp;
}

export function createHillsidePlaceholder(): Group {
  const hillside = new Group();
  hillside.name = 'SM_EmeraldHill';

  const hillMaterial = createPlaceholderMaterial({
    name: 'M_Hill_Emerald',
    color: 0x3fa66b,
    roughness: 0.94,
    metalness: 0,
    rimStrength: 0.2,
  });
  const trackMaterial = createPlaceholderMaterial({
    name: 'M_Hill_SlideTrack',
    color: 0x8fe28a,
    roughness: 0.78,
    metalness: 0.02,
    rimStrength: 0.3,
  });
  const railMaterial = createPlaceholderMaterial({
    name: 'M_Hill_SlideRail',
    color: 0xb57b4d,
    roughness: 0.82,
  });
  const sledMaterial = createPlaceholderMaterial({
    name: 'M_GrassSled_Blue',
    color: 0x6fa8dc,
    roughness: 0.45,
    metalness: 0.45,
    rimStrength: 0.4,
  });

  // 半球草坡：半径 13，垂直压扁 0.72 → 坡高约 9.36m
  const hillGeometry: BufferGeometry = new SphereGeometry(13, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2);
  const hill = new Mesh(hillGeometry, hillMaterial);
  hill.name = 'SM_EmeraldHill_Slope';
  hill.position.set(18, 0, -18);
  hill.scale.set(1, 0.72, 1);
  hill.castShadow = true;
  hill.receiveShadow = true;
  hillside.add(hill);

  // 坡顶 → 坡脚滑草道
  const track = createRampGroup(
    'SM_GrassSlideTrack',
    new Vector3(18.5, 7.45, -20),
    new Vector3(22.5, 0.45, -6),
    2.8,
    0.22,
    trackMaterial,
    railMaterial,
  );
  hillside.add(track);

  // 坡顶滑草车占位与挂点
  const sled = new Group();
  sled.name = 'SM_GrassSled';
  sled.position.set(18.5, 7.65, -20.2);
  const sledBody = addBox(sled, 'SM_GrassSled_Body', [1.4, 0.28, 2.2], sledMaterial, [0, 0.2, 0]);
  attachOutlineMesh(sledBody, { thickness: 0.035, color: 0x1b2430 });
  addBox(sled, 'SM_GrassSled_Seat', [1.0, 0.12, 1.2], railMaterial, [0, 0.38, 0.2]);

  const handleBarMount = new Group();
  handleBarMount.name = 'SM_GrassSled_HandleBar';
  handleBarMount.position.set(0, 0.95, 0.85);
  addBox(handleBarMount, 'SM_GrassSled_HandleBar_Grip', [1.2, 0.1, 0.1], sledMaterial, [0, 0, 0]);
  addBox(handleBarMount, 'SM_GrassSled_HandleBar_StemL', [0.08, 0.6, 0.08], sledMaterial, [-0.5, -0.3, 0]);
  addBox(handleBarMount, 'SM_GrassSled_HandleBar_StemR', [0.08, 0.6, 0.08], sledMaterial, [0.5, -0.3, 0]);
  sled.add(handleBarMount);
  hillside.add(sled);

  // 坡顶出发点标识牌
  const sign = new Group();
  sign.name = 'SM_GrassSlide_Sign';
  sign.position.set(15.4, 8.1, -20.6);
  addBox(sign, 'SM_GrassSlide_Sign_Post', [0.14, 1.5, 0.14], railMaterial, [0, -0.75, 0]);
  addBox(sign, 'SM_GrassSlide_Sign_Board', [1.8, 0.7, 0.12], trackMaterial, [0, 0.3, 0]);
  hillside.add(sign);

  // 坡脚防撞护栏（视觉提示滑草道终点）
  const bumper = new Group();
  bumper.name = 'SM_GrassSlide_Bumper';
  bumper.position.set(22.5, 0.3, -5.5);
  addBox(bumper, 'SM_GrassSlide_Bumper_Bar', [4.2, 0.4, 0.3], railMaterial, [0, 0.2, 0], [0, 0.22, 0]);
  hillside.add(bumper);

  return hillside;
}
