/**
 * 街口 + 红绿灯 + 斑马线白盒占位（SM_ 前缀）：
 * 东西向主路与南北向支路在原点交汇；斑马线位于路口东侧；
 * 红绿灯包含灯杆、灯箱（Inverted Hull 描边）与红/黄/绿三灯。
 */

import {
  BoxGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Vector2,
  Vector3,
  type Mesh,
} from 'three';
import { attachOutlineMesh } from '../../render/materials/OutlineHull';
import { createRoadPbrTextures } from '../../render/materials/ProceduralPbrTextures';
import {
  addBox,
  addCylinder,
  addSphere,
  createPlaceholderMaterial,
} from './PlaceholderHelpers';

export function createStreetIntersectionPlaceholder(): Group {
  const street = new Group();
  street.name = 'SM_StreetIntersection';

  const roadPbr = createRoadPbrTextures(256, 6, 1);
  const asphaltMaterial = createPlaceholderMaterial({
    name: 'M_Street_Asphalt',
    color: 0x6b747d,
    map: roadPbr.map,
    normalMap: roadPbr.normalMap,
    normalScale: new Vector2(0.65, 0.65),
    roughness: 0.94,
    metalness: 0.02,
    rimStrength: 0.08,
  });
  const sidewalkMaterial = createPlaceholderMaterial({
    name: 'M_Street_Sidewalk',
    color: 0xe2ddd0,
    roughness: 0.9,
    rimStrength: 0.15,
  });
  const paintMaterial = createPlaceholderMaterial({
    name: 'M_Street_WhitePaint',
    color: 0xf7f7f2,
    roughness: 0.85,
    rimStrength: 0.18,
  });
  const metalMaterial = createPlaceholderMaterial({
    name: 'M_TrafficLight_Metal',
    color: 0x4b5563,
    roughness: 0.55,
    metalness: 0.55,
    rimStrength: 0.3,
  });
  const housingMaterial = createPlaceholderMaterial({
    name: 'M_TrafficLight_Housing',
    color: 0x31566b,
    roughness: 0.65,
    metalness: 0.25,
    rimStrength: 0.35,
  });
  const lampMaterial = (name: string, color: number) =>
    createPlaceholderMaterial({
      name,
      color,
      emissive: color,
      emissiveIntensity: 1.6,
      roughness: 0.35,
      metalness: 0.05,
      rimStrength: 0.4,
    });

  // 道路（东西向主路略低于南北向支路，避免共面闪烁）
  addBox(street, 'SM_Road_EW', [80, 0.08, 6], asphaltMaterial, [0, 0.04, 0], [0, 0, 0], {
    castShadow: false,
  });
  addBox(street, 'SM_Road_NS', [6, 0.08, 66], asphaltMaterial, [0, 0.05, -2], [0, 0, 0], {
    castShadow: false,
  });

  // 人行道条带（路口四角）
  addBox(street, 'SM_Sidewalk_NW', [37, 0.14, 1.5], sidewalkMaterial, [-21.5, 0.07, 3.75], [0, 0, 0], {
    castShadow: false,
  });
  addBox(street, 'SM_Sidewalk_NE', [37, 0.14, 1.5], sidewalkMaterial, [21.5, 0.07, 3.75], [0, 0, 0], {
    castShadow: false,
  });
  addBox(street, 'SM_Sidewalk_SW', [37, 0.14, 1.5], sidewalkMaterial, [-21.5, 0.07, -3.75], [0, 0, 0], {
    castShadow: false,
  });
  addBox(street, 'SM_Sidewalk_SE', [37, 0.14, 1.5], sidewalkMaterial, [21.5, 0.07, -3.75], [0, 0, 0], {
    castShadow: false,
  });
  // 南北向支路两侧人行道
  addBox(street, 'SM_Sidewalk_NS_W', [1.5, 0.14, 26], sidewalkMaterial, [-3.75, 0.07, 17], [0, 0, 0], {
    castShadow: false,
  });
  addBox(street, 'SM_Sidewalk_NS_E', [1.5, 0.14, 31], sidewalkMaterial, [3.75, 0.07, -20], [0, 0, 0], {
    castShadow: false,
  });

  // 斑马线（路口东侧，横跨东西向主路；条纹沿行车方向拉长）
  const zebra = new Group();
  zebra.name = 'SM_ZebraCrossing';
  for (let index = 0; index < 7; index += 1) {
    const z = -2.4 + index * 0.8;
    addBox(
      zebra,
      `SM_ZebraStripe_${String(index + 1).padStart(2, '0')}`,
      [2.4, 0.025, 0.45],
      paintMaterial,
      [8.5, 0.095, z],
      [0, 0, 0],
      { castShadow: false, receiveShadow: true },
    );
  }
  street.add(zebra);

  // 红绿灯（东北角人行道）
  const trafficLight = new Group();
  trafficLight.name = 'SM_TrafficLight';
  addCylinder(trafficLight, 'SM_TrafficLight_Pole', 0.11, 0.15, 3.5, 8, metalMaterial, [3.8, 1.75, 3.9]);
  addCylinder(
    trafficLight,
    'SM_TrafficLight_Base',
    0.38,
    0.42,
    0.16,
    10,
    metalMaterial,
    [3.8, 0.08, 3.9],
  );
  const housing: Mesh = addBox(
    trafficLight,
    'SM_TrafficLight_Housing',
    [0.92, 2.1, 0.48],
    housingMaterial,
    [3.8, 3.82, 4.0],
  );
  attachOutlineMesh(housing, { thickness: 0.022, color: 0x1b3650 });
  addSphere(
    trafficLight,
    'SM_TrafficLight_LampRed',
    0.23,
    12,
    8,
    lampMaterial('M_TrafficLight_Red', 0xff4d4f),
    [3.8, 4.4, 3.72],
    { castShadow: false, receiveShadow: false },
  );
  addSphere(
    trafficLight,
    'SM_TrafficLight_LampYellow',
    0.23,
    12,
    8,
    lampMaterial('M_TrafficLight_Yellow', 0xffcc4d),
    [3.8, 3.82, 3.72],
    { castShadow: false, receiveShadow: false },
  );
  addSphere(
    trafficLight,
    'SM_TrafficLight_LampGreen',
    0.23,
    12,
    8,
    lampMaterial('M_TrafficLight_Green', 0x4be07a),
    [3.8, 3.24, 3.72],
    { castShadow: false, receiveShadow: false },
  );
  street.add(trafficLight);

  // 车道中心虚线（InstancedMesh 1 DrawCall；不参与碰撞）
  const dashGeometry = new BoxGeometry(1.9, 0.02, 0.16);
  const dashPositions: Array<[number, number, number]> = [];
  for (const x of [-36, -30, -24, -18, -12, 14, 20, 26, 32, 38]) {
    dashPositions.push([x, 0.088, 0]);
  }
  for (const z of [-34, -28, -22, -16, 12, 18, 24, 30]) {
    dashPositions.push([0, 0.095, z]);
  }
  const dashes = new InstancedMesh(dashGeometry, paintMaterial, dashPositions.length);
  dashes.name = 'SM_RoadMarkings';
  dashes.castShadow = false;
  dashes.receiveShadow = true;
  dashes.frustumCulled = false;
  const dashMatrix = new Matrix4();
  const dashQuat = new Quaternion();
  const dashPos = new Vector3();
  const dashScale = new Vector3(1, 1, 1);
  dashPositions.forEach(([x, y, z], index) => {
    dashPos.set(x, y, z);
    // 南北支路虚线旋转 90°，沿 z 方向延伸
    dashQuat.setFromAxisAngle(new Vector3(0, 1, 0), x === 0 ? Math.PI / 2 : 0);
    dashMatrix.compose(dashPos, dashQuat, dashScale);
    dashes.setMatrixAt(index, dashMatrix);
  });
  dashes.instanceMatrix.needsUpdate = true;
  street.add(dashes);

  return street;
}
