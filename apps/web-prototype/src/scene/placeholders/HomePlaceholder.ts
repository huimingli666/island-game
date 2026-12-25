/**
 * 阳光小屋门廊占位（视觉急救 + 合批版，SM_ 前缀）：
 * 奶油色墙体 + 暖红瓦双坡屋顶/门廊檐 + 暖光窗 + 木门廊/立柱/台阶 + 烟囱炊烟；
 * 保留既有 SM_Home_Body / SM_Home_Roof / SM_Home_Porch 等节点名/位置/碰撞体积；
 * 装饰细节按材质合并（PartMerger）以压低 DrawCall，新增装饰不产生额外碰撞。
 */

import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  SphereGeometry,
  TorusGeometry,
  Vector2,
} from 'three';
import { createRoofPbrTextures } from '../../render/materials/ProceduralPbrTextures';
import { addMergedMesh, part } from './PartMerger';
import {
  addBox,
  addCylinder,
  createPlaceholderMaterial,
} from './PlaceholderHelpers';

/** 人字形双坡屋顶（屋脊沿 z 轴，山墙朝前 -z）。 */
function createGableRoofGeometry(width: number, depth: number, height: number): BufferGeometry {
  const halfW = width / 2;
  const halfD = depth / 2;
  const positions = new Float32Array([
    -halfW, 0, -halfD,
    halfW, 0, -halfD,
    0, height, -halfD,
    -halfW, 0, halfD,
    halfW, 0, halfD,
    0, height, halfD,
  ]);
  const indices = [
    0, 3, 5, 0, 5, 2, // 左坡
    4, 1, 2, 4, 2, 5, // 右坡
    0, 2, 1, // 前山墙
    3, 4, 5, // 后山墙
  ];
  const uvs = new Float32Array([
    0, 0,
    1, 0,
    0.5, 1,
    0, 1,
    1, 1,
    0.5, 0,
  ]);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export function createHomePlaceholder(): Group {
  const home = new Group();
  home.name = 'SM_Home';

  const wallMaterial = createPlaceholderMaterial({
    name: 'M_Home_Wall',
    color: 0xf8e9cc,
    roughness: 0.86,
    rimStrength: 0.26,
  });
  const trimMaterial = createPlaceholderMaterial({
    name: 'M_Home_Trim',
    color: 0xfff6e4,
    roughness: 0.78,
    rimStrength: 0.28,
  });
  const roofPbr = createRoofPbrTextures(256, 2, 2);
  const roofMaterial = createPlaceholderMaterial({
    name: 'M_Home_Roof',
    color: 0xd96a4d,
    map: roofPbr.map,
    normalMap: roofPbr.normalMap,
    normalScale: new Vector2(0.7, 0.7),
    roughness: 0.72,
    rimStrength: 0.34,
    shadowTint: 0x7e6fa8,
  });
  roofMaterial.side = DoubleSide;
  const roofDeepMaterial = createPlaceholderMaterial({
    name: 'M_Home_RoofDeep',
    color: 0xb9513c,
    roughness: 0.72,
    rimStrength: 0.32,
  });
  const woodMaterial = createPlaceholderMaterial({
    name: 'M_Home_Wood',
    color: 0xb9855a,
    roughness: 0.84,
    rimStrength: 0.28,
  });
  const woodDarkMaterial = createPlaceholderMaterial({
    name: 'M_Home_WoodDark',
    color: 0x91643f,
    roughness: 0.84,
    rimStrength: 0.3,
  });
  const glassMaterial = createPlaceholderMaterial({
    name: 'M_Home_Window',
    color: 0xffe5ae,
    emissive: 0xffb347,
    emissiveIntensity: 2.1,
    roughness: 0.3,
    metalness: 0.05,
    rimStrength: 0.45,
  });
  const metalMaterial = createPlaceholderMaterial({
    name: 'M_Home_Brass',
    color: 0xffd27a,
    roughness: 0.3,
    metalness: 0.65,
    rimStrength: 0.5,
  });
  const smokeMaterial = createPlaceholderMaterial({
    name: 'M_Home_ChimneySmoke',
    color: 0xffffff,
    roughness: 1,
    metalness: 0,
    rimStrength: 0.2,
  });
  smokeMaterial.transparent = true;
  smokeMaterial.opacity = 0.48;
  smokeMaterial.depthWrite = false;

  // ---- 结构 / 碰撞节点（保持原尺寸与位置） ----
  addBox(home, 'SM_Home_Body', [7.5, 3.8, 6], wallMaterial, [-22, 1.9, 10]);
  addBox(home, 'SM_Home_Porch', [6.5, 0.3, 3], woodMaterial, [-22, 0.15, 5.8]);
  addBox(home, 'SM_Home_PorchPost_L', [0.24, 2.7, 0.24], woodMaterial, [-24.9, 1.6, 4.5]);
  addBox(home, 'SM_Home_PorchPost_R', [0.24, 2.7, 0.24], woodMaterial, [-19.1, 1.6, 4.5]);
  addBox(home, 'SM_Home_Step_Lower', [3, 0.16, 0.9], woodMaterial, [-22, 0.08, 3.9]);
  addBox(home, 'SM_Home_Step_Upper', [3, 0.16, 0.6], woodMaterial, [-22, 0.24, 4.35]);
  addCylinder(home, 'SM_Home_LampPole', 0.07, 0.09, 2.2, 6, woodMaterial, [-18.2, 1.1, 4.2]);

  // ---- 合并装饰层（每材质 1 DrawCall） ----
  // 双坡暖红瓦主屋顶 + 微微下倾的门廊檐
  const roofMesh = addMergedMesh(home, 'SM_Home_Roof', roofMaterial, [
    part(createGableRoofGeometry(8.8, 7.3, 2.5), [-22, 3.82, 10]),
    part(new BoxGeometry(7.0, 0.22, 3.3), [-22, 3.14, 5.82], [0.08, 0, 0]),
  ]);
  // 双面坡屋顶在低角度侧逆光下易与自身阴影贴图产生干涉条纹；屋体/门廊立柱仍投影，
  // 屋顶不投影即可保留柔和建筑阴影并消除瓦面条纹噪声。
  roofMesh.castShadow = false;
  // 屋脊 / 檐口 / 烟囱帽
  addMergedMesh(home, 'SM_Home_RoofTrim', roofDeepMaterial, [
    part(new CylinderGeometry(0.12, 0.12, 7.35, 8), [-22, 6.31, 10], [Math.PI / 2, 0, 0]),
    part(new CylinderGeometry(0.1, 0.1, 7.35, 8), [-26.4, 3.84, 10], [Math.PI / 2, 0, 0]),
    part(new CylinderGeometry(0.1, 0.1, 7.35, 8), [-17.6, 3.84, 10], [Math.PI / 2, 0, 0]),
    part(new BoxGeometry(0.92, 0.14, 0.92), [-24.3, 6.34, 11.2]),
  ], { castShadow: false });

  // 浅色装饰木条 + 柱顶圆帽 + 门廊扶手
  addMergedMesh(home, 'SM_Home_TrimParts', trimMaterial, [
    part(new BoxGeometry(7.66, 0.16, 0.12), [-22, 3.66, 6.97]),
    part(new BoxGeometry(0.16, 3.7, 0.14), [-25.68, 1.9, 6.98]),
    part(new BoxGeometry(0.16, 3.7, 0.14), [-18.32, 1.9, 6.98]),
    part(new BoxGeometry(0.12, 0.12, 2.9), [-24.9, 1.32, 5.85]),
    part(new BoxGeometry(0.12, 0.12, 2.9), [-19.1, 1.32, 5.85]),
  ], { castShadow: false });

  // 深木色：拱顶门 / 门环 / 窗框窗棂 / 柱帽 / 烟囱 / 门廊檐柱头
  addMergedMesh(home, 'SM_Home_WoodDarkParts', woodDarkMaterial, [
    part(new BoxGeometry(1.4, 2.2, 0.14), [-22, 1.15, 6.92]),
    part(new TorusGeometry(0.7, 0.08, 8, 20, Math.PI), [-22, 2.25, 6.94]),
    part(new SphereGeometry(0.2, 10, 8), [-24.9, 3.0, 4.5]),
    part(new SphereGeometry(0.2, 10, 8), [-19.1, 3.0, 4.5]),
    part(new BoxGeometry(0.7, 1.6, 0.7), [-24.3, 5.5, 11.2]),
    ...[-24.2, -19.8].flatMap((x) => [
      part(new BoxGeometry(1.5, 0.1, 0.2), [x, 2.92, 6.95]),
      part(new BoxGeometry(1.5, 0.14, 0.28), [x, 1.58, 6.98]),
      part(new BoxGeometry(0.07, 1.24, 0.16), [x, 2.25, 6.99]),
      part(new BoxGeometry(1.24, 0.07, 0.16), [x, 2.25, 6.99]),
    ]),
  ], { castShadow: false });

  // 暖光窗（两扇）+ 门前暖灯（合并 1 DrawCall，发光不投影）
  addMergedMesh(home, 'SM_Home_Windows', glassMaterial, [
    part(new BoxGeometry(1.25, 1.25, 0.12), [-24.2, 2.25, 6.93]),
    part(new BoxGeometry(1.25, 1.25, 0.12), [-19.8, 2.25, 6.93]),
    part(new SphereGeometry(0.16, 10, 8), [-18.2, 2.3, 4.2]),
  ], { castShadow: false, receiveShadow: false });

  // 黄铜门把手
  addMergedMesh(home, 'SM_Home_DoorKnob', metalMaterial, [
    part(new SphereGeometry(0.09, 10, 8), [-21.48, 1.12, 7.03]),
  ], { castShadow: false });

  // 烟囱三团炊烟（半透明，合并 1 DrawCall）
  addMergedMesh(home, 'SM_Home_ChimneySmoke', smokeMaterial, [
    part(new SphereGeometry(0.28, 10, 8), [-24.15, 6.75, 11.1]),
    part(new SphereGeometry(0.36, 10, 8), [-23.8, 7.2, 10.95]),
    part(new SphereGeometry(0.45, 10, 8), [-23.35, 7.78, 10.75]),
  ], { castShadow: false, receiveShadow: false });

  return home;
}
