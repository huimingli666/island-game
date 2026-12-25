/**
 * 角色风格化占位（视觉急救 + DrawCall 合批版）：
 * - SK_Poppy：圆润胶囊头身 + 哑光白青烤漆分层 + 发光护目镜 + 小天线 + 胸口暖灯；
 *   保留 SK_Poppy_Body / SK_Poppy_Head / SK_Poppy_ChestLight / SK_Poppy_HandsMount 等既有节点名。
 * - SK_GoldenPuppy：圆润头耳身体 + 醒目红领巾 + 可轻摆尾巴；保留 MouthMount 等既有挂点。
 * 同一材质的小零件合并为单个 BufferGeometry（PartMerger），仅身体/头部/尾巴保留独立节点与描边，
 * 角色 DrawCall 从 ~60 降到 ~20，同时保持柔和深海青蓝 Inverted Hull。
 */

import {
  CapsuleGeometry,
  CylinderGeometry,
  Group,
  SphereGeometry,
  TorusGeometry,
} from 'three';
import { attachOutlineMesh } from '../../render/materials/OutlineHull';
import { groundHeightAt } from '../terrainHeight';
import {
  createPlaceholderMaterial,
  createScratchMaskTexture,
  type Vec3,
} from './PlaceholderHelpers';
import { addMergedMesh, part } from './PartMerger';

const OUTLINE_COLOR = 0x1b3650;

function ellipsoid(
  position: Vec3,
  scale: Vec3,
  segments = 12,
  rings = 9,
) {
  return part(new SphereGeometry(1, segments, rings), position, [0, 0, 0], scale);
}

function sphere(position: Vec3, radius: number, segments = 10, rings = 7) {
  return part(new SphereGeometry(radius, segments, rings), position);
}

function capsule(
  position: Vec3,
  radius: number,
  length: number,
  rotation: Vec3 = [0, 0, 0],
  radialSegments = 9,
  capSegments = 3,
) {
  return part(
    new CapsuleGeometry(radius, length, capSegments, radialSegments),
    position,
    rotation,
  );
}

export function createPoppyPlaceholder(): Group {
  const poppy = new Group();
  poppy.name = 'SK_Poppy';
  poppy.position.set(-6.5, 0, 5.6);
  poppy.rotation.y = -0.35;

  const scratchMask = createScratchMaskTexture(11, 64);
  const shellMaterial = createPlaceholderMaterial({
    name: 'M_Poppy_WhiteCyan',
    color: 0xe9fcf8,
    roughness: 0.46,
    metalness: 0.14,
    wearMask: scratchMask,
    wearStrength: 0.32,
    baseCoatColor: 0xb9e4de,
    rimColor: 0xdff8ff,
    rimPower: 2.8,
    rimStrength: 0.55,
    shadowTint: 0x6f8fb8,
  });
  const panelMaterial = createPlaceholderMaterial({
    name: 'M_Poppy_MintPanel',
    color: 0x7fd8d2,
    roughness: 0.36,
    metalness: 0.3,
    rimColor: 0xe6feff,
    rimStrength: 0.5,
    shadowTint: 0x6f8fb8,
  });
  const jointMaterial = createPlaceholderMaterial({
    name: 'M_Poppy_MetalLimb',
    color: 0x3d6f86,
    roughness: 0.42,
    metalness: 0.45,
    rimStrength: 0.42,
    shadowTint: 0x5d7fa8,
  });
  const goggleMaterial = createPlaceholderMaterial({
    name: 'M_Poppy_Goggles',
    color: 0xa8fbff,
    emissive: 0x38e8ff,
    emissiveIntensity: 1.7,
    roughness: 0.16,
    metalness: 0.2,
    rimStrength: 0.6,
  });
  const warmGlowMaterial = createPlaceholderMaterial({
    name: 'M_Poppy_ChestLight',
    color: 0xffd27a,
    emissive: 0xffa62b,
    emissiveIntensity: 1.6,
    roughness: 0.28,
    metalness: 0.08,
  });

  // 圆润胶囊躯干（保留独立节点 + 描边）
  const body = addMergedMesh(
    poppy,
    'SK_Poppy_Body',
    shellMaterial,
    [capsule([0, 1.07, 0], 0.36, 0.52, [0, 0, 0], 14, 5)],
  );
  // 圆润头部（保留独立节点 + 描边）
  const head = addMergedMesh(
    poppy,
    'SK_Poppy_Head',
    shellMaterial,
    [ellipsoid([0, 1.9, 0], [0.43, 0.4, 0.4], 18, 13)],
  );

  // 金属关节/四肢/护目镜框/天线（合并 1 DrawCall）
  addMergedMesh(poppy, 'SK_Poppy_MetalParts', jointMaterial, [
    capsule([-0.215, 0.28, 0], 0.115, 0.24, [0, 0, 0], 10, 4),
    capsule([0.215, 0.28, 0], 0.115, 0.24, [0, 0, 0], 10, 4),
    ellipsoid([0, 0.56, 0], [0.33, 0.21, 0.25], 14, 10),
    capsule([0, 1.98, 0.36], 0.105, 0.4, [0, 0, Math.PI / 2], 10, 4),
    part(new CylinderGeometry(0.02, 0.028, 0.26, 8), [0.12, 2.42, -0.02], [0.12, 0, -0.16]),
    sphere([-0.6, 0.8, 0.16], 0.11, 10, 8),
    sphere([0.6, 0.8, 0.16], 0.11, 10, 8),
  ]);

  // 白青烤漆分层件（脚/胸甲/腰带/耳罩/面甲/腮红/手臂，合并 1 DrawCall）
  addMergedMesh(poppy, 'SK_Poppy_PaintParts', panelMaterial, [
    ellipsoid([-0.215, 0.09, 0.08], [0.16, 0.1, 0.24], 12, 8),
    ellipsoid([0.215, 0.09, 0.08], [0.16, 0.1, 0.24], 12, 8),
    ellipsoid([0, 1.1, 0.19], [0.285, 0.31, 0.19], 14, 10),
    part(new TorusGeometry(0.325, 0.035, 8, 20), [0, 0.78, 0], [Math.PI / 2, 0, 0]),
    ellipsoid([-0.43, 1.9, 0], [0.11, 0.16, 0.16], 12, 8),
    ellipsoid([0.43, 1.9, 0], [0.11, 0.16, 0.16], 12, 8),
    ellipsoid([0, 1.88, 0.3], [0.3, 0.25, 0.16], 14, 10),
    ellipsoid([-0.3, 1.78, 0.3], [0.07, 0.045, 0.04], 10, 8),
    ellipsoid([0.3, 1.78, 0.3], [0.07, 0.045, 0.04], 10, 8),
    capsule([-0.54, 1.06, 0.07], 0.1, 0.42, [0.18, 0, 0.22], 10, 4),
    capsule([0.54, 1.06, 0.07], 0.1, 0.42, [0.18, 0, -0.22], 10, 4),
    // 背部青白分层护甲 + 尾迹鳍片（开屏越肩视角的背面细节）
    ellipsoid([0, 1.24, -0.27], [0.22, 0.26, 0.12], 14, 10),
    ellipsoid([0, 0.92, -0.28], [0.15, 0.14, 0.09], 12, 8),
  ], { castShadow: false });

  // 发光护目镜镜片（1 DrawCall）
  addMergedMesh(poppy, 'SK_Poppy_GoggleParts', goggleMaterial, [
    ellipsoid([-0.17, 1.99, 0.42], [0.13, 0.13, 0.075], 14, 10),
    ellipsoid([0.17, 1.99, 0.42], [0.13, 0.13, 0.075], 14, 10),
    // 背部青蓝能量灯带
    ellipsoid([0, 1.34, -0.4], [0.07, 0.05, 0.03], 10, 8),
  ], { castShadow: false, receiveShadow: false });

  // 胸口暖灯 + 天线暖光顶（1 DrawCall）
  addMergedMesh(poppy, 'SK_Poppy_ChestLight', warmGlowMaterial, [
    sphere([0, 1.22, 0.355], 0.085, 12, 10),
    sphere([0.16, 2.56, -0.02], 0.065, 10, 8),
  ], { castShadow: false, receiveShadow: false });

  attachOutlineMesh(body, { thickness: 0.016, color: OUTLINE_COLOR });
  attachOutlineMesh(head, { thickness: 0.015, color: OUTLINE_COLOR });

  const handsMount = new Group();
  handsMount.name = 'SK_Poppy_HandsMount';
  handsMount.position.set(0, 1.08, 0.42);
  poppy.add(handsMount);
  return poppy;
}

export function createGoldenPuppyPlaceholder(): Group {
  const puppy = new Group();
  puppy.name = 'SK_GoldenPuppy';
  // 开屏位于 Poppy 右前方，朝向街口/屋前，形成结伴同行感。
  puppy.position.set(-28.4, groundHeightAt(-28.4, -12.6), -12.6);
  puppy.rotation.y = -0.9;

  const furMaterial = createPlaceholderMaterial({
    name: 'M_GoldenPuppy_Fur',
    color: 0xf0b55e,
    roughness: 0.78,
    rimStrength: 0.48,
    rimColor: 0xfff1cf,
    shadowTint: 0x8b7aa8,
  });
  const furDarkMaterial = createPlaceholderMaterial({
    name: 'M_GoldenPuppy_Ear',
    color: 0xd9933f,
    roughness: 0.82,
    rimStrength: 0.35,
  });
  const bellyMaterial = createPlaceholderMaterial({
    name: 'M_GoldenPuppy_Belly',
    color: 0xfff0cf,
    roughness: 0.86,
    rimStrength: 0.3,
  });
  const scarfMaterial = createPlaceholderMaterial({
    name: 'M_GoldenPuppy_Scarf',
    color: 0xe8484d,
    roughness: 0.68,
    rimStrength: 0.45,
  });
  const eyeMaterial = createPlaceholderMaterial({
    name: 'M_GoldenPuppy_Eye',
    color: 0x202633,
    roughness: 0.16,
    metalness: 0.25,
    rimStrength: 0.5,
  });
  const tongueMaterial = createPlaceholderMaterial({
    name: 'M_GoldenPuppy_Tongue',
    color: 0xff8f9c,
    roughness: 0.62,
  });

  // 身体：沿前后方向的胶囊（独立节点 + 描边）
  const body = addMergedMesh(puppy, 'SK_GoldenPuppy_Body', furMaterial, [
    capsule([0, 0.47, 0], 0.285, 0.5, [Math.PI / 2, 0, 0], 14, 5),
  ]);
  // 头部：圆润球 + 脸颊 + 吻部（独立节点 + 描边）
  const head = addMergedMesh(puppy, 'SK_GoldenPuppy_Head', furMaterial, [
    ellipsoid([0, 0.87, 0.37], [0.35, 0.34, 0.34], 18, 13),
  ]);

  // 四条圆润短腿（合并 1 DrawCall）
  addMergedMesh(puppy, 'SK_GoldenPuppy_FurParts', furMaterial, [
    capsule([-0.21, 0.2, 0.26], 0.085, 0.17, [0, 0, 0], 9, 3),
    capsule([0.21, 0.2, 0.26], 0.085, 0.17, [0, 0, 0], 9, 3),
    capsule([-0.21, 0.2, -0.25], 0.085, 0.17, [0, 0, 0], 9, 3),
    capsule([0.21, 0.2, -0.25], 0.085, 0.17, [0, 0, 0], 9, 3),
  ], { castShadow: false });
  // 垂耳（合并 1 DrawCall）
  addMergedMesh(puppy, 'SK_GoldenPuppy_EarParts', furDarkMaterial, [
    capsule([-0.31, 0.9, 0.3], 0.095, 0.2, [0.28, 0, 0.62], 9, 3),
    capsule([0.31, 0.9, 0.3], 0.095, 0.2, [0.28, 0, -0.62], 9, 3),
  ], { castShadow: false });
  // 奶油色肚皮/脸颊/吻部/爪子/眼神光（合并 1 DrawCall）
  addMergedMesh(puppy, 'SK_GoldenPuppy_BellyParts', bellyMaterial, [
    ellipsoid([0, 0.33, 0.08], [0.22, 0.16, 0.36], 14, 10),
    ellipsoid([0, 0.48, 0.38], [0.19, 0.18, 0.16], 12, 9),
    ellipsoid([-0.21, 0.08, 0.295], [0.1, 0.07, 0.13], 10, 8),
    ellipsoid([0.21, 0.08, 0.295], [0.1, 0.07, 0.13], 10, 8),
    ellipsoid([-0.21, 0.08, -0.215], [0.1, 0.07, 0.13], 10, 8),
    ellipsoid([0.21, 0.08, -0.215], [0.1, 0.07, 0.13], 10, 8),
    ellipsoid([-0.19, 0.8, 0.56], [0.16, 0.13, 0.13], 14, 10),
    ellipsoid([0.19, 0.8, 0.56], [0.16, 0.13, 0.13], 14, 10),
    ellipsoid([0, 0.77, 0.68], [0.17, 0.125, 0.15], 14, 10),
    sphere([-0.105, 0.94, 0.7], 0.018, 8, 6),
    sphere([0.145, 0.94, 0.7], 0.018, 8, 6),
  ], { castShadow: false });

  // 红领巾：颈环 + 飘带（保留独立节点名与描边无关；合并 1 DrawCall）
  addMergedMesh(puppy, 'SK_GoldenPuppy_Scarf', scarfMaterial, [
    part(new TorusGeometry(0.255, 0.07, 8, 20), [0, 0.67, 0.31], [Math.PI / 2 - 0.18, 0, 0]),
    capsule([0.16, 0.5, 0.46], 0.068, 0.2, [0.38, 0, 0.22], 9, 3),
    capsule([-0.12, 0.52, 0.47], 0.055, 0.16, [0.42, 0, -0.18], 9, 3),
  ]);
  // 眼睛 + 鼻子（合并 1 DrawCall）
  addMergedMesh(puppy, 'SK_GoldenPuppy_FaceParts', eyeMaterial, [
    sphere([-0.125, 0.91, 0.66], 0.052, 12, 10),
    sphere([0.125, 0.91, 0.66], 0.052, 12, 10),
    ellipsoid([0, 0.82, 0.82], [0.065, 0.052, 0.05], 10, 8),
  ], { castShadow: false });
  // 小舌头
  addMergedMesh(puppy, 'SK_GoldenPuppy_Tongue', tongueMaterial, [
    ellipsoid([0, 0.69, 0.79], [0.06, 0.075, 0.045], 10, 8),
  ], { castShadow: false });

  // 可轻摆尾巴（pivot 组由 IslandSliceScene.update 驱动；保留独立节点）
  const tailPivot = new Group();
  tailPivot.name = 'SK_GoldenPuppy_TailPivot';
  tailPivot.position.set(0, 0.62, -0.44);
  puppy.add(tailPivot);
  addMergedMesh(tailPivot, 'SK_GoldenPuppy_Tail', furMaterial, [
    capsule([0, 0.18, -0.1], 0.075, 0.22, [-0.7, 0, 0], 9, 3),
  ], { castShadow: false });
  addMergedMesh(tailPivot, 'SK_GoldenPuppy_TailTip', bellyMaterial, [
    ellipsoid([0, 0.34, -0.2], [0.085, 0.09, 0.09], 10, 8),
  ], { castShadow: false });

  attachOutlineMesh(body, { thickness: 0.015, color: OUTLINE_COLOR });
  attachOutlineMesh(head, { thickness: 0.014, color: OUTLINE_COLOR });

  const mouthMount = new Group();
  mouthMount.name = 'SK_GoldenPuppy_MouthMount';
  mouthMount.position.set(0, 0.76, 0.86);
  puppy.add(mouthMount);
  return puppy;
}
