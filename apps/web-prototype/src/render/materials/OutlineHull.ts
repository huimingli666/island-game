/**
 * Inverted Hull 描边（T07）：
 * 为网格挂载 BackSide + 法线外扩的子网格；LOD1 及以上自动隐藏描边子网格以控制 Overdraw。
 * 通过 MeshBasicMaterial.onBeforeCompile 注入外扩位移，兼容静态网格与 SkinnedMesh 的蒙皮路径。
 */

import {
  BackSide,
  Mesh,
  MeshBasicMaterial,
  SkinnedMesh,
  type ColorRepresentation,
} from 'three';

export interface OutlineMeshOptions {
  color?: ColorRepresentation;
  /** 法线外扩厚度（物体空间单位）。 */
  thickness?: number;
  visible?: boolean;
  name?: string;
}

export interface OutlineHandle {
  mesh: Mesh;
  /** LOD0 显示描边，LOD1 及以上隐藏。 */
  setLodLevel(level: number): void;
  dispose(): void;
}

// 深海青蓝柔和描边（替代纯黑粗框）；默认厚度减薄，仅在主角与关键交互机械上保留。
const DEFAULT_OUTLINE_COLOR = 0x1b3650;
const DEFAULT_OUTLINE_THICKNESS = 0.016;

export function attachOutlineMesh(target: Mesh, options: OutlineMeshOptions = {}): OutlineHandle {
  const color = options.color ?? DEFAULT_OUTLINE_COLOR;
  const thickness = options.thickness ?? DEFAULT_OUTLINE_THICKNESS;
  const baseVisible = options.visible ?? true;
  const thicknessUniform = { value: thickness };

  const material = new MeshBasicMaterial({
    color,
    side: BackSide,
  });
  material.toneMapped = false;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uOutlineThickness = thicknessUniform;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uOutlineThickness;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
#if !defined( USE_ENVMAP ) && !defined( USE_SKINNING )
  #include <beginnormal_vertex>
#endif`,
      )
      .replace(
        '#include <project_vertex>',
        `transformed += normalize( objectNormal ) * uOutlineThickness;
#include <project_vertex>`,
      );
  };
  material.customProgramCacheKey = () => 'island-outline-hull-v1';

  const skinnedTarget = target as SkinnedMesh;
  let outlineMesh: Mesh;
  if (skinnedTarget.isSkinnedMesh === true) {
    const skinnedOutline = new SkinnedMesh(target.geometry, material);
    skinnedOutline.bind(skinnedTarget.skeleton, skinnedTarget.bindMatrix);
    skinnedOutline.bindMode = skinnedTarget.bindMode;
    outlineMesh = skinnedOutline;
  } else {
    outlineMesh = new Mesh(target.geometry, material);
  }

  outlineMesh.name = options.name ?? `${target.name || 'Mesh'}_Outline`;
  outlineMesh.userData.isOutline = true;
  outlineMesh.visible = baseVisible;
  outlineMesh.castShadow = false;
  outlineMesh.receiveShadow = false;
  outlineMesh.frustumCulled = target.frustumCulled;
  outlineMesh.renderOrder = target.renderOrder - 1;
  target.add(outlineMesh);

  let disposed = false;
  return {
    mesh: outlineMesh,
    setLodLevel(level: number): void {
      outlineMesh.visible = baseVisible && level < 1;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      target.remove(outlineMesh);
      material.dispose();
    },
  };
}
