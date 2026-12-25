import { describe, expect, it } from 'vitest';
import { Mesh, type Object3D } from 'three';
import {
  ISLAND_MOUNTS,
  IslandSliceScene,
  type IslandSliceStats,
} from './IslandSliceScene';
import { QualityManager } from '../render/QualityManager';

describe('IslandSliceScene whitebox', () => {
  it('contains the complete V0.5 spatial loop with SM_ / SK_ named nodes and mounts', () => {
    const scene = new IslandSliceScene();
    const requiredNames = [
      'SM_Home',
      'SM_Home_Body',
      'SM_Home_Roof',
      'SM_Home_Porch',
      'SM_StreetIntersection',
      'SM_Road_EW',
      'SM_Road_NS',
      'SM_ZebraCrossing',
      'SM_ZebraStripe_01',
      'SM_TrafficLight',
      'SM_TrafficLight_Housing',
      'SM_TrafficLight_LampRed',
      'SM_TrafficLight_LampGreen',
      'SM_EmeraldHill',
      'SM_EmeraldHill_Slope',
      'SM_GrassSlideTrack',
      'SM_GrassSlideTrack_Deck',
      'SM_GrassSled',
      'SM_CoasterStation',
      'SM_CoasterStation_Platform',
      'SM_CoasterStation_Roof',
      'SM_CoasterCar',
      'SK_Poppy',
      'SK_Poppy_Body',
      'SK_Poppy_Head',
      'SK_GoldenPuppy',
      'SK_GoldenPuppy_Body',
      'SK_GoldenPuppy_Head',
      'SK_GoldenPuppy_Scarf',
      'SM_SkyDome',
      'SM_SkySphere',
      'SM_Clouds',
      'SM_Water_Surface',
      'SM_GrassField',
      'SM_Island_Base',
      'SM_Path_HomeToStreet',
    ];
    for (const name of requiredNames) {
      expect(scene.getObjectByName(name), `missing node ${name}`).toBeDefined();
    }

    // 标准挂点必须存在且与场景挂点表一致
    expect(scene.mounts[ISLAND_MOUNTS.poppyHands]).toBe(scene.getObjectByName('SK_Poppy_HandsMount'));
    expect(scene.mounts[ISLAND_MOUNTS.puppyMouth]).toBe(scene.getObjectByName('SK_GoldenPuppy_MouthMount'));
    expect(scene.mounts[ISLAND_MOUNTS.grassSledHandleBar]).toBe(
      scene.getObjectByName('SM_GrassSled_HandleBar'),
    );
    expect(scene.mounts[ISLAND_MOUNTS.coasterSafetyBar]).toBe(
      scene.getObjectByName('SM_Coaster_SafetyBar'),
    );
    expect(scene.getObjectByName('SK_Poppy_HandsMount')?.parent?.name).toBe('SK_Poppy');
    expect(scene.getObjectByName('SM_Coaster_SafetyBar')?.parent?.name).toBe('SM_CoasterCar');

    // 所有网格节点遵循 SM_ / SK_ 命名规范（含描边子网格）
    scene.traverse((object: Object3D) => {
      const mesh = object as Mesh;
      if (mesh.isMesh === true) {
        expect(mesh.name, `mesh without SM_/SK_ prefix`).toMatch(/^(SM_|SK_)/);
      }
    });
    // 角色带 Inverted Hull 描边
    expect(scene.getObjectByName('SK_Poppy_Body_Outline')).toBeDefined();
    expect(scene.getObjectByName('SK_GoldenPuppy_Body_Outline')).toBeDefined();
    expect(scene.getObjectByName('SM_TrafficLight_Housing_Outline')).toBeDefined();

    const stats: IslandSliceStats = scene.getStats();
    // 打印真实统计，便于在验证报告中引用
    console.log(`[IslandSliceScene] ${JSON.stringify(stats)}`);
    expect(stats.lightCount).toBe(2);
    expect(stats.triangles).toBeGreaterThan(0);
    expect(stats.triangles).toBeLessThan(250000);
    expect(stats.drawCalls).toBeLessThanOrEqual(120);
    expect(stats.grassInstances).toBe(42000);
    expect(stats.grassInstances).toBeLessThanOrEqual(60000);
    expect(stats.meshCount).toBeGreaterThan(50);
    expect(stats.drawCalls).toBe(stats.meshCount);

    scene.dispose();
    expect(scene.children).toHaveLength(0);
  });

  it('updates environment animations and applies quality degradation', () => {
    const scene = new IslandSliceScene();
    expect(scene.sky).not.toBeNull();
    expect(scene.water).not.toBeNull();
    expect(scene.grass).not.toBeNull();
    scene.update(1.5);
    expect(scene.sky?.cloudUniforms.uTime.value).toBe(1.5);
    expect(scene.water?.waterUniforms.uTime.value).toBe(1.5);

    const quality = new QualityManager({ devicePixelRatio: 2, initialTier: 'High' });
    const initial = quality.getState();
    scene.applyQuality(initial);
    expect(scene.grass?.count).toBe(60000);
    expect(scene.sunLight.castShadow).toBe(true);
    const initialFar = scene.sunLight.shadow.camera.far;

    // 模拟降级：草密度降低、阴影距离减半、关闭阴影
    scene.applyQuality({
      ...initial,
      grassDensityScale: 0.35,
      shadowDistanceM: initial.shadowDistanceM * 0.5,
      shadowsEnabled: false,
    });
    expect(scene.grass?.count).toBe(Math.floor(60000 * 0.35));
    expect(scene.sunLight.castShadow).toBe(false);
    expect(scene.sunLight.shadow.camera.far).toBeLessThan(initialFar);
    scene.dispose();
  });

  it('can be built without environment objects and with a custom grass count', () => {
    const scene = new IslandSliceScene({
      includeEnvironment: false,
      grassMaxInstances: 100,
    });
    expect(scene.sky).toBeNull();
    expect(scene.water).toBeNull();
    expect(scene.grass).toBeNull();
    const stats = scene.getStats();
    expect(stats.grassInstances).toBe(0);
    expect(stats.triangles).toBeLessThan(100000);
    expect(stats.lightCount).toBe(2);
    scene.dispose();
  });
});
