/**
 * 海岛植被与路边点缀（全部 InstancedMesh 合批，严格 SM_ 命名，不参与碰撞）：
 * - 12 棵风格化多球簇合树（1 个树干 InstancedMesh + 1 个树冠 InstancedMesh）；
 * - 木质围栏（立柱 + 横杆，2 个 InstancedMesh）；
 * - 6 面彩色路标旗（旗杆 + 旗面，2 个 InstancedMesh）。
 * 所有贴地高度来自 groundHeightAt（地形 + 山坡），避开道路/步道/小屋/站台/滑草道/交互物。
 */

import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  Vector3,
} from 'three';
import { groundHeightAt } from '../terrainHeight';
import { createPlaceholderMaterial } from './PlaceholderHelpers';

interface TreeSpec {
  x: number;
  z: number;
  scale: number;
  tint: number;
  seed: number;
}

// 12 棵：草坡、路边、山坡与站台周边，兼顾开屏左/右构图与全景层次。
const TREES: readonly TreeSpec[] = [
  { x: -35.5, z: 16.5, scale: 1.16, tint: 0, seed: 1 },
  { x: -31.0, z: 22.5, scale: 1.28, tint: 1, seed: 2 },
  { x: -21.5, z: 18.5, scale: 1.08, tint: 2, seed: 3 },
  { x: -12.5, z: 22.0, scale: 1.22, tint: 0, seed: 4 },
  { x: -7.8, z: 16.5, scale: 0.98, tint: 3, seed: 5 },
  { x: 12.5, z: 20.5, scale: 1.12, tint: 1, seed: 6 },
  { x: 24.0, z: 23.0, scale: 1.3, tint: 2, seed: 7 },
  { x: 34.5, z: 14.0, scale: 1.1, tint: 0, seed: 8 },
  { x: 36.0, z: -16.0, scale: 1.24, tint: 3, seed: 9 },
  { x: -25.0, z: -34.0, scale: 1.18, tint: 1, seed: 10 },
  { x: -15.0, z: -25.0, scale: 1.06, tint: 2, seed: 11 },
  { x: 8.0, z: -13.0, scale: 1.0, tint: 4, seed: 12 },
];

const CROWN_PALETTE: readonly [number, number, number][] = [
  [0x2f8a58, 0x46ab6c, 0x77cf86],
  [0x39975f, 0x58b878, 0x8edb93],
  [0x2a8153, 0x409e66, 0x6fc57f],
  [0x46a363, 0x66bd7c, 0x9fe09b],
  [0x3a9260, 0x5cb376, 0x8bd591],
];

const FLAG_COLORS = [0xff5a5f, 0xffc93c, 0x7bd389, 0x4aa8ff, 0xff8a4c, 0xb388ff] as const;
const FLAG_SPOTS: readonly { x: number; z: number; poleHeight: number }[] = [
  { x: -17.6, z: 6.2, poleHeight: 2.0 },
  { x: -14.6, z: 6.25, poleHeight: 2.2 },
  { x: -10.6, z: 6.25, poleHeight: 2.0 },
  { x: -7.2, z: 6.3, poleHeight: 2.15 },
  { x: 12.6, z: -16.2, poleHeight: 2.15 },
  { x: 23.0, z: -10.2, poleHeight: 2.05 },
];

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

function createTrees(): { trunks: InstancedMesh; crowns: InstancedMesh } {
  const trunkGeometry = new CylinderGeometry(0.13, 0.21, 1, 7);
  const crownGeometry = new SphereGeometry(1, 7, 5);
  const trunkMaterial = createPlaceholderMaterial({
    name: 'M_Tree_Trunk',
    color: 0xffffff,
    roughness: 0.9,
    metalness: 0,
    rimStrength: 0.2,
    shadowTint: 0x6f8098,
  });
  const crownMaterial = createPlaceholderMaterial({
    name: 'M_Tree_Crown',
    color: 0xffffff,
    roughness: 0.8,
    metalness: 0,
    rimColor: 0xfff6d8,
    rimPower: 2.5,
    rimStrength: 0.42,
    shadowTint: 0x5d7f9c,
  });

  const trunks = new InstancedMesh(trunkGeometry, trunkMaterial, TREES.length);
  trunks.name = 'SM_Tree_Trunks';
  trunks.castShadow = true;
  trunks.receiveShadow = true;
  trunks.frustumCulled = false;
  const blobsPerTree = 3;
  const crowns = new InstancedMesh(crownGeometry, crownMaterial, TREES.length * blobsPerTree);
  crowns.name = 'SM_Tree_Crowns';
  crowns.castShadow = true;
  crowns.receiveShadow = true;
  crowns.frustumCulled = false;

  const matrix = new Matrix4();
  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3();
  const trunkColor = new Color();
  const crownColor = new Color();
  const up = new Vector3(0, 1, 0);
  let crownIndex = 0;

  TREES.forEach((tree, index) => {
    const random = mulberry32(1000 + tree.seed * 37);
    const baseY = groundHeightAt(tree.x, tree.z);
    const s = tree.scale;
    const trunkHeight = (1.65 + random() * 0.35) * s;
    // 树干
    position.set(tree.x, baseY + trunkHeight / 2, tree.z);
    quaternion.setFromAxisAngle(up, random() * Math.PI * 2);
    scale.set(s * 1.05, trunkHeight, s * 1.05);
    matrix.compose(position, quaternion, scale);
    trunks.setMatrixAt(index, matrix);
    trunkColor.setHex(index % 2 === 0 ? 0x8a5c3d : 0x7a4f35);
    trunkColor.offsetHSL(0, 0, (random() - 0.5) * 0.04);
    trunks.setColorAt(index, trunkColor);

    // 3 个球簇树冠：主冠 + 左右侧冠，底部偏深顶部偏亮
    const palette = CROWN_PALETTE[tree.tint % CROWN_PALETTE.length] ?? CROWN_PALETTE[0]!;
    const crownCenterY = baseY + trunkHeight + 0.85 * s;
    const blobs: Array<{ dx: number; dy: number; dz: number; radius: number; color: number }> = [
      { dx: 0, dy: 0.14 * s, dz: 0, radius: 1.18 * s, color: palette[1] },
      { dx: -0.74 * s, dy: -0.28 * s, dz: 0.16 * s, radius: 0.82 * s, color: palette[0] },
      { dx: 0.72 * s, dy: -0.18 * s, dz: -0.18 * s, radius: 0.88 * s, color: palette[2] },
    ];
    for (const blob of blobs) {
      position.set(
        tree.x + blob.dx,
        crownCenterY + blob.dy,
        tree.z + blob.dz,
      );
      quaternion.setFromAxisAngle(up, random() * Math.PI * 2);
      scale.set(blob.radius, blob.radius * (0.86 + random() * 0.16), blob.radius);
      matrix.compose(position, quaternion, scale);
      crowns.setMatrixAt(crownIndex, matrix);
      crownColor.setHex(blob.color);
      crownColor.offsetHSL((random() - 0.5) * 0.015, 0, (random() - 0.5) * 0.05);
      crowns.setColorAt(crownIndex, crownColor);
      crownIndex += 1;
    }
  });
  trunks.instanceMatrix.needsUpdate = true;
  crowns.instanceMatrix.needsUpdate = true;
  if (trunks.instanceColor) trunks.instanceColor.needsUpdate = true;
  if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
  return { trunks, crowns };
}

function createFence(): { posts: InstancedMesh; rails: InstancedMesh } {
  const postGeometry = new BoxGeometry(0.14, 0.88, 0.14);
  const railGeometry = new BoxGeometry(1, 0.085, 0.075);
  const woodMaterial = createPlaceholderMaterial({
    name: 'M_Fence_Wood',
    color: 0xffffff,
    roughness: 0.86,
    metalness: 0.02,
    rimColor: 0xfff2dc,
    rimStrength: 0.34,
  });
  const postCount = 8;
  const startX = -16.2;
  const endX = -6.2;
  const z = 7.65;
  const posts = new InstancedMesh(postGeometry, woodMaterial, postCount);
  posts.name = 'SM_Fence_Posts';
  posts.castShadow = true;
  posts.receiveShadow = true;
  posts.frustumCulled = false;
  const rails = new InstancedMesh(railGeometry, woodMaterial, (postCount - 1) * 2);
  rails.name = 'SM_Fence_Rails';
  rails.castShadow = true;
  rails.receiveShadow = true;
  rails.frustumCulled = false;

  const matrix = new Matrix4();
  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3();
  const color = new Color();
  const postPositions: Array<{ x: number; ground: number }> = [];
  for (let index = 0; index < postCount; index += 1) {
    const x = startX + ((endX - startX) * index) / (postCount - 1);
    const ground = groundHeightAt(x, z);
    postPositions.push({ x, ground });
    position.set(x, ground + 0.44, z);
    quaternion.identity();
    scale.set(1, 1, 1);
    matrix.compose(position, quaternion, scale);
    posts.setMatrixAt(index, matrix);
    color.setHex(index % 2 === 0 ? 0xb9855a : 0xa9774d);
    color.offsetHSL(0, 0, (index % 3) * 0.015);
    posts.setColorAt(index, color);
  }
  let railIndex = 0;
  for (let index = 0; index < postCount - 1; index += 1) {
    const a = postPositions[index]!;
    const b = postPositions[index + 1]!;
    const midX = (a.x + b.x) / 2;
    const midGround = (a.ground + b.ground) / 2;
    const length = Math.abs(b.x - a.x) + 0.02;
    for (const height of [0.36, 0.66]) {
      position.set(midX, midGround + height, z);
      quaternion.identity();
      scale.set(length, 1, 1);
      matrix.compose(position, quaternion, scale);
      rails.setMatrixAt(railIndex, matrix);
      color.setHex(height > 0.5 ? 0xc28c5e : 0xb37f54);
      rails.setColorAt(railIndex, color);
      railIndex += 1;
    }
  }
  posts.instanceMatrix.needsUpdate = true;
  rails.instanceMatrix.needsUpdate = true;
  if (posts.instanceColor) posts.instanceColor.needsUpdate = true;
  if (rails.instanceColor) rails.instanceColor.needsUpdate = true;
  return { posts, rails };
}

function createFlags(): { poles: InstancedMesh; flags: InstancedMesh } {
  const poleGeometry = new CylinderGeometry(0.032, 0.05, 1, 6);
  const flagGeometry = new PlaneGeometry(0.72, 0.44);
  const poleMaterial = createPlaceholderMaterial({
    name: 'M_Flag_Pole',
    color: 0xf6ead2,
    roughness: 0.55,
    metalness: 0.18,
    rimStrength: 0.35,
  });
  const flagMaterial = createPlaceholderMaterial({
    name: 'M_Flag_Cloth',
    color: 0xffffff,
    roughness: 0.72,
    metalness: 0,
    rimColor: 0xfff5dc,
    rimStrength: 0.42,
    side: DoubleSide,
  });
  const poles = new InstancedMesh(poleGeometry, poleMaterial, FLAG_SPOTS.length);
  poles.name = 'SM_Flag_Poles';
  poles.castShadow = false;
  poles.receiveShadow = false;
  poles.frustumCulled = false;
  const flags = new InstancedMesh(flagGeometry, flagMaterial, FLAG_SPOTS.length);
  flags.name = 'SM_Flags';
  flags.castShadow = false;
  flags.receiveShadow = false;
  flags.frustumCulled = false;

  const matrix = new Matrix4();
  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3(1, 1, 1);
  const color = new Color();
  // 旗面法线朝向开屏机位（略偏转避免侧立）。
  const flagYaw = -1.12;
  FLAG_SPOTS.forEach((spot, index) => {
    const ground = groundHeightAt(spot.x, spot.z);
    position.set(spot.x, ground + spot.poleHeight / 2, spot.z);
    quaternion.identity();
    scale.set(1, spot.poleHeight, 1);
    matrix.compose(position, quaternion, scale);
    poles.setMatrixAt(index, matrix);
    // 旗面挂在旗杆右侧、顶部下方
    position.set(spot.x + Math.cos(flagYaw) * 0.28, ground + spot.poleHeight - 0.28, spot.z - Math.sin(flagYaw) * 0.28);
    quaternion.setFromAxisAngle(new Vector3(0, 1, 0), flagYaw);
    scale.set(1, 1, 1);
    matrix.compose(position, quaternion, scale);
    flags.setMatrixAt(index, matrix);
    color.setHex(FLAG_COLORS[index % FLAG_COLORS.length]!);
    flags.setColorAt(index, color);
  });
  poles.instanceMatrix.needsUpdate = true;
  flags.instanceMatrix.needsUpdate = true;
  if (flags.instanceColor) flags.instanceColor.needsUpdate = true;
  return { poles, flags };
}

export function createIslandDecorations(): Group {
  const group = new Group();
  group.name = 'SM_IslandDecorations';
  const { trunks, crowns } = createTrees();
  const { posts, rails } = createFence();
  const { poles, flags } = createFlags();
  group.add(trunks, crowns, posts, rails, poles, flags);
  return group;
}
