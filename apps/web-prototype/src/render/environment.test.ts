import { describe, expect, it } from 'vitest';
import { DataTexture, DoubleSide, RGBAFormat, ShaderMaterial, Vector2 } from 'three';
import { GrassField } from './environment/GrassField';
import { StylizedWater } from './environment/StylizedWater';
import { SkyDome } from './environment/SkyDome';

describe('GrassField', () => {
  it('instantiates low-poly blades with density control and wind update', () => {
    const grass = new GrassField({
      maxInstances: 100,
      densityScale: 0.5,
      areaMinX: -2,
      areaMaxX: 2,
      areaMinZ: -2,
      areaMaxZ: 2,
    });
    expect(grass.name).toBe('SM_GrassField');
    expect(grass.isInstancedMesh).toBe(true);
    expect(grass.maxInstances).toBe(100);
    expect(grass.count).toBe(50);
    expect(grass.grassCount).toBe(50);
    expect(grass.density).toBe(0.5);
    expect(grass.frustumCulled).toBe(false);
    expect(grass.castShadow).toBe(false);
    expect(grass.receiveShadow).toBe(true);
    expect(grass.material).toBeInstanceOf(ShaderMaterial);
    const material = grass.material as ShaderMaterial;
    expect(material.side).toBe(DoubleSide);
    expect(material.uniforms.uTime?.value).toBe(0);

    // 单片草叶：4 顶点 / 2 三角形
    expect(grass.geometry.getAttribute('position').count).toBe(4);
    expect(grass.geometry.getIndex()?.count).toBe(6);

    grass.update(2.5);
    expect(material.uniforms.uTime?.value).toBe(2.5);
    grass.setDensityScale(1);
    expect(grass.count).toBe(100);
    grass.setDensityScale(2);
    expect(grass.count).toBe(100);
    grass.setDensityScale(-1);
    expect(grass.count).toBe(0);
    grass.setDensityScale(0.25);
    expect(grass.count).toBe(25);
    expect(grass.dispose()).toBe(grass);
  });

  it('uses the default content density and enforces the 60k budget cap', () => {
    const grass = new GrassField({ maxInstances: 70000 });
    expect(grass.maxInstances).toBe(60000);
    // Med 默认密度 0.7 → 42000 片
    expect(grass.count).toBe(42000);
    expect(grass.grassCount).toBe(42000);
    grass.dispose();
  });

  it('handles zero wind direction and custom colors', () => {
    const grass = new GrassField({
      maxInstances: 8,
      windDirection: [0, 0],
      baseColor: 0x112233,
      tipColor: 0x445566,
      randomSeed: 1,
    });
    const material = grass.material as ShaderMaterial;
    const windDir = material.uniforms.uWindDir?.value as Vector2;
    expect(windDir.length()).toBeCloseTo(1, 6);
    expect(grass.maxInstances).toBe(8);
    grass.dispose();
  });
});

describe('StylizedWater', () => {
  it('creates a depth-aware water plane with dual caustics layers', () => {
    const water = new StylizedWater({
      width: 20,
      depth: 14,
      shallowCenter: [1, -2],
      shallowRadius: 5,
      causticsSize: 16,
    });
    expect(water.name).toBe('SM_Water_Surface');
    expect(water.rotation.x).toBeCloseTo(-Math.PI / 2, 8);
    const material = water.material;
    expect(material).toBeInstanceOf(ShaderMaterial);
    expect(material.fragmentShader).toContain('uDepthMap');
    expect(material.fragmentShader).toContain('texture2D( uCausticsMap, flowA )');
    expect(material.fragmentShader).toContain('texture2D( uCausticsMap, flowB )');
    expect(material.fragmentShader).not.toContain('raymarch');
    expect(water.waterUniforms.uHasDepthMap.value).toBe(0);
    expect(water.waterUniforms.uResolution.value).toEqual(new Vector2(1, 1));

    water.update(3);
    expect(water.waterUniforms.uTime.value).toBe(3);
    water.setResolution(1280, 720);
    expect(water.waterUniforms.uResolution.value).toEqual(new Vector2(1280, 720));
    water.setCameraClip(0.5, 220);
    expect(water.waterUniforms.uCameraNear.value).toBe(0.5);
    expect(water.waterUniforms.uCameraFar.value).toBe(220);

    const depthTexture = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, RGBAFormat);
    water.setDepthTexture(depthTexture);
    expect(water.depthTexture).toBe(depthTexture);
    expect(water.waterUniforms.uHasDepthMap.value).toBe(1);
    expect(water.waterUniforms.uDepthMap.value).toBe(depthTexture);
    water.setDepthTexture(null);
    expect(water.depthTexture).toBeNull();
    expect(water.waterUniforms.uHasDepthMap.value).toBe(0);
    expect(water.waterUniforms.uDepthMap.value).not.toBeNull();

    depthTexture.dispose();
    water.dispose();
  });
});

describe('SkyDome', () => {
  it('builds a gradient sky sphere and billboard card clouds', () => {
    const sky = new SkyDome({ radius: 60, cloudCount: 4, randomSeed: 1 });
    expect(sky.name).toBe('SM_SkyDome');
    expect(sky.skyMesh.name).toBe('SM_SkySphere');
    expect(sky.skyMesh.material).toBeInstanceOf(ShaderMaterial);
    expect(sky.skyMesh.material.fragmentShader).not.toContain('raymarch');
    expect(sky.skyMesh.material.fragmentShader).toContain('uTopColor');
    expect(sky.cloudMesh.name).toBe('SM_Clouds');
    expect(sky.cloudMesh.count).toBe(4);
    expect(sky.cloudMesh.material.fragmentShader).toContain('discard');
    expect(sky.cloudMesh.material.fragmentShader).toContain('noise');

    sky.update(4);
    expect(sky.cloudUniforms.uTime.value).toBe(4);
    expect(sky.cloudMesh.rotation.y).toBeCloseTo(0.01, 8);
    expect(sky.children).toHaveLength(2);

    // 云实例矩阵具有合理的空间分布
    const matrix = sky.cloudMesh.instanceMatrix.array;
    expect(matrix.length).toBe(4 * 16);
    expect(Number.isFinite(matrix[12])).toBe(true);
    sky.dispose();
  });

  it('supports zero clouds and custom colors', () => {
    const sky = new SkyDome({
      cloudCount: 0,
      topColor: 0x112233,
      horizonColor: 0x445566,
      sunDirection: [0, 1, 0],
    });
    expect(sky.cloudMesh.count).toBe(0);
    expect(sky.skyUniforms.uTopColor.value.getHex()).toBe(0x112233);
    expect(sky.skyUniforms.uHorizonColor.value.getHex()).toBe(0x445566);
    sky.dispose();
  });
});
