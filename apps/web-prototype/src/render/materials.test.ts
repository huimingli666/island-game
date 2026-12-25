import { describe, expect, it } from 'vitest';
import {
  BackSide,
  BoxGeometry,
  DataTexture,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  RGBAFormat,
  type WebGLProgramParametersWithUniforms,
  type WebGLRenderer,
} from 'three';
import { createToonPbrMaterial } from './materials/ToonPbrMaterial';
import { attachOutlineMesh } from './materials/OutlineHull';

function fakeCompileShader(
  vertexShader: string,
  fragmentShader: string,
): WebGLProgramParametersWithUniforms {
  return {
    uniforms: {},
    vertexShader,
    fragmentShader,
  } as unknown as WebGLProgramParametersWithUniforms;
}

describe('ToonPbrMaterial', () => {
  it('creates a MeshStandardMaterial with default Toon-PBR uniforms', () => {
    const material = createToonPbrMaterial({ color: 0xdff6f2, roughness: 0.7, metalness: 0.1 });
    expect(material).toBeInstanceOf(MeshStandardMaterial);
    expect(material.color.getHex()).toBe(0xdff6f2);
    expect(material.roughness).toBe(0.7);
    expect(material.metalness).toBe(0.1);
    expect(material.toonUniforms.uRampEdge.value).toBe(0.42);
    expect(material.toonUniforms.uRampSmooth.value).toBe(0.08);
    expect(material.toonUniforms.uRimPower.value).toBe(3);
    expect(material.toonUniforms.uRimStrength.value).toBe(0.35);
    expect(material.toonUniforms.uUseWearMask.value).toBe(0);
    expect(material.toonUniforms.uWearMask.value).toBeNull();
    expect(material.customProgramCacheKey()).toBe('island-toon-pbr-v1');
    material.dispose();
  });

  it('honours custom parameters and wear mask', () => {
    const mask = new DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1, RGBAFormat);
    const material = createToonPbrMaterial({
      color: 0xffffff,
      rampEdge: 0.55,
      rampSmooth: 0.12,
      shadowTint: 0x334455,
      rimColor: 0xaabbcc,
      rimPower: 4,
      rimStrength: 0.8,
      wearMask: mask,
      wearStrength: 1.5,
      baseCoatColor: 0x112233,
    });
    expect(material.toonUniforms.uRampEdge.value).toBe(0.55);
    expect(material.toonUniforms.uRampSmooth.value).toBe(0.12);
    expect(material.toonUniforms.uShadowTint.value.getHex()).toBe(0x334455);
    expect(material.toonUniforms.uRimColor.value.getHex()).toBe(0xaabbcc);
    expect(material.toonUniforms.uRimPower.value).toBe(4);
    expect(material.toonUniforms.uRimStrength.value).toBe(0.8);
    expect(material.toonUniforms.uUseWearMask.value).toBe(1);
    expect(material.toonUniforms.uWearMask.value).toBe(mask);
    expect(material.toonUniforms.uWearStrength.value).toBe(1);
    expect(material.toonUniforms.uBaseCoatColor.value.getHex()).toBe(0x112233);
    mask.dispose();
    material.dispose();
  });

  it('injects Ramp, wear mask, Rim and preserves PBR specular chunks', () => {
    const material = createToonPbrMaterial({ wearMask: null });
    const shader = fakeCompileShader(
      '#include <common>\n#include <begin_vertex>',
      '#include <common>\n#include <roughnessmap_fragment>\n#include <lights_fragment_end>',
    );
    material.onBeforeCompile(shader, {} as WebGLRenderer);
    expect(shader.uniforms.uRampEdge).toBe(material.toonUniforms.uRampEdge);
    expect(shader.uniforms.uRampSmooth).toBe(material.toonUniforms.uRampSmooth);
    expect(shader.vertexShader).toContain('varying vec2 vToonUv;');
    expect(shader.vertexShader).toContain('vToonUv = uv;');
    expect(shader.fragmentShader).toContain('uniform sampler2D uWearMask;');
    expect(shader.fragmentShader).toContain('float toonWear = 0.0;');
    expect(shader.fragmentShader).toContain('roughnessFactor = mix(');
    expect(shader.fragmentShader).toContain('smoothstep( uRampEdge - uRampSmooth');
    expect(shader.fragmentShader).toContain('reflectedLight.directDiffuse = toonDiffuse');
    expect(shader.fragmentShader).toContain('uRimColor * toonRim');
    // 不修改 directSpecular / indirectSpecular，保留 PBR 烤漆高光
    expect(shader.fragmentShader).not.toContain('reflectedLight.directSpecular =');
    expect(shader.fragmentShader).not.toContain('reflectedLight.indirectSpecular =');
    material.dispose();
  });
});

describe('attachOutlineMesh', () => {
  it('attaches a BackSide Inverted Hull child and hides it at LOD1+', () => {
    const target = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    target.name = 'SK_Test';
    const handle = attachOutlineMesh(target, { thickness: 0.05, color: 0x112233 });
    expect(handle.mesh.name).toBe('SK_Test_Outline');
    expect(handle.mesh.parent).toBe(target);
    expect(target.getObjectByName('SK_Test_Outline')).toBe(handle.mesh);
    const outlineMaterial = handle.mesh.material as MeshBasicMaterial;
    expect(outlineMaterial).toBeInstanceOf(MeshBasicMaterial);
    expect(outlineMaterial.side).toBe(BackSide);
    expect(outlineMaterial.color.getHex()).toBe(0x112233);
    expect(handle.mesh.userData.isOutline).toBe(true);
    expect(handle.mesh.castShadow).toBe(false);
    expect(handle.mesh.visible).toBe(true);

    handle.setLodLevel(0);
    expect(handle.mesh.visible).toBe(true);
    handle.setLodLevel(1);
    expect(handle.mesh.visible).toBe(false);
    handle.setLodLevel(2);
    expect(handle.mesh.visible).toBe(false);
    handle.setLodLevel(0);
    expect(handle.mesh.visible).toBe(true);

    const shader = fakeCompileShader(
      '#include <common>\n#include <begin_vertex>\n#include <project_vertex>',
      '',
    );
    outlineMaterial.onBeforeCompile(shader, {} as WebGLRenderer);
    expect(shader.uniforms.uOutlineThickness).toEqual({ value: 0.05 });
    expect(shader.vertexShader).toContain('uniform float uOutlineThickness;');
    expect(shader.vertexShader).toContain('transformed += normalize( objectNormal )');
    expect(outlineMaterial.customProgramCacheKey()).toBe('island-outline-hull-v1');

    handle.dispose();
    expect(target.getObjectByName('SK_Test_Outline')).toBeUndefined();
    handle.dispose();
    target.geometry.dispose();
    (target.material as MeshBasicMaterial).dispose();
  });

  it('supports hidden-by-default outlines and custom names', () => {
    const target = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    const handle = attachOutlineMesh(target, {
      visible: false,
      name: 'SK_Custom_Outline',
      color: 0x000000,
    });
    expect(handle.mesh.name).toBe('SK_Custom_Outline');
    expect(handle.mesh.visible).toBe(false);
    handle.setLodLevel(0);
    expect(handle.mesh.visible).toBe(false);
    handle.dispose();
    target.geometry.dispose();
    (target.material as MeshBasicMaterial).dispose();
  });
});
