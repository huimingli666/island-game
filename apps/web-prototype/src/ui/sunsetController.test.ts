import { describe, expect, it } from 'vitest';
import {
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  PlaneGeometry,
  Points,
  SphereGeometry,
  ShaderMaterial,
  Vector3,
} from 'three';
import {
  SUNSET_OBJECT_NAMES,
  SUNSET_REFERENCE_COLORS,
  SunsetController,
} from '../render/SunsetController';
import { SkyDome } from '../render/environment/SkyDome';
import { StylizedWater } from '../render/environment/StylizedWater';

interface TestScene {
  root: Group;
  sun: DirectionalLight;
  hemisphere: HemisphereLight;
  sky: Mesh<SphereGeometry, ShaderMaterial>;
  water: Mesh<PlaneGeometry, ShaderMaterial>;
}

function createTestScene(): TestScene {
  const root = new Group();
  root.name = 'TestScene';

  const sun = new DirectionalLight(0xfff2d8, 2.4);
  sun.name = 'SM_Light_Sun';
  sun.position.set(35, 48, 26);
  root.add(sun);

  const hemisphere = new HemisphereLight(0xdff2ff, 0x4c7a4a, 1.15);
  hemisphere.name = 'SM_Light_Hemisphere';
  root.add(hemisphere);

  const skyMaterial = new ShaderMaterial({
    uniforms: {
      uTopColor: { value: new Color(0x4f9ef2) },
      uHorizonColor: { value: new Color(0xe2f3ff) },
      uBottomColor: { value: new Color(0xbfdff5) },
      uSunColor: { value: new Color(0xfff2cf) },
      uSunDirection: { value: new Vector3(0.35, 0.55, 0.75) },
    },
  });
  const sky = new Mesh(new SphereGeometry(10, 8, 6), skyMaterial);
  sky.name = 'SM_SkySphere';
  root.add(sky);

  const waterMaterial = new ShaderMaterial({
    uniforms: {
      uShallowColor: { value: new Color(0x72e0d6) },
      uDeepColor: { value: new Color(0x134a7c) },
    },
  });
  const water = new Mesh(new PlaneGeometry(10, 10), waterMaterial);
  water.name = 'SM_Water_Surface';
  root.add(water);

  return { root, sun, hemisphere, sky, water };
}

function skyColor(scene: TestScene, uniform: string): Color {
  return scene.sky.material.uniforms[uniform]!.value as Color;
}

function waterColor(scene: TestScene, uniform: string): Color {
  return scene.water.material.uniforms[uniform]!.value as Color;
}

function luminance(color: Color): number {
  return color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722;
}

describe('SunsetController', () => {
  it('starts in day mode without altering the real scene baseline and creates SM_NightStars', () => {
    const scene = createTestScene();
    const controller = new SunsetController({ root: scene.root });
    expect(controller.isAttached).toBe(true);
    expect(controller.nightFactor).toBe(0);
    const state = controller.state;
    expect(state.phase).toBe('day');
    expect(state.transitioning).toBe(false);
    expect(state.nightFactor).toBe(0);
    expect(state.targetNightFactor).toBe(0);
    expect(state.starOpacity).toBe(0);
    expect(state.durationMs).toBe(180_000);

    // 白天基线保持真实场景原值
    expect(scene.sun.intensity).toBeCloseTo(2.4, 6);
    expect(scene.sun.color.getHex()).toBe(0xfff2d8);
    expect(scene.hemisphere.intensity).toBeCloseTo(1.15, 6);
    expect(scene.hemisphere.color.getHex()).toBe(0xdff2ff);
    expect(scene.hemisphere.groundColor.getHex()).toBe(0x4c7a4a);
    expect(skyColor(scene, 'uTopColor').getHex()).toBe(0x4f9ef2);
    expect(skyColor(scene, 'uHorizonColor').getHex()).toBe(0xe2f3ff);
    expect(skyColor(scene, 'uBottomColor').getHex()).toBe(0xbfdff5);
    expect(skyColor(scene, 'uSunColor').getHex()).toBe(0xfff2cf);
    const dayDirection = scene.sky.material.uniforms.uSunDirection!.value as Vector3;
    expect(dayDirection.x).toBeCloseTo(0.35, 6);
    expect(dayDirection.y).toBeCloseTo(0.55, 6);
    expect(dayDirection.z).toBeCloseTo(0.75, 6);
    expect(waterColor(scene, 'uShallowColor').getHex()).toBe(0x72e0d6);
    expect(waterColor(scene, 'uDeepColor').getHex()).toBe(0x134a7c);

    const stars = scene.root.getObjectByName(SUNSET_OBJECT_NAMES.nightStars) as Points | undefined;
    expect(stars).toBeDefined();
    expect(stars?.isPoints).toBe(true);
    expect(stars?.visible).toBe(false);
    expect(controller.getAttachedObjects().stars).toBe(stars);
    expect(controller.getAttachedObjects().sun).toBe(scene.sun);
    expect(controller.getAttachedObjects().hemisphere).toBe(scene.hemisphere);
    expect(controller.getAttachedObjects().sky).toBe(scene.sky);
    expect(controller.getAttachedObjects().water).toBe(scene.water);
    controller.dispose();
  });

  it('smoothly transitions nightFactor 0 → 0.5 (warm golden dusk) → 1 (deep blue starry night)', () => {
    const scene = createTestScene();
    const controller = new SunsetController({ root: scene.root, durationMs: 1000 });
    controller.goToNight();
    expect(controller.state.transitioning).toBe(true);
    expect(controller.state.durationMs).toBe(1000);

    // 25% 进度：缓动值 0.15625，仍处于白天 → 黄昏的前半段
    const first = controller.update(250);
    expect(first).toBeCloseTo(0.15625, 5);
    expect(controller.state.phase).toBe('dusk');
    expect(controller.nightFactor).toBe(first);
    expect(scene.sun.intensity).toBeLessThan(2.4);
    expect(scene.sun.intensity).toBeGreaterThan(1.85);
    // 天空顶部从蓝色开始变暖（sRGB 红通道介于白天蓝与黄昏橙之间）
    const topAtQuarter = skyColor(scene, 'uTopColor').getHex();
    expect(topAtQuarter).not.toBe(0x4f9ef2);
    expect(topAtQuarter).not.toBe(0xf08b52);
    const redAtQuarter = (topAtQuarter >> 16) & 0xff;
    expect(redAtQuarter).toBeGreaterThan(0x4f);
    expect(redAtQuarter).toBeLessThan(0xf0);
    // 星星尚未出现
    const stars = controller.getAttachedObjects().stars!;
    expect(stars.visible).toBe(false);
    expect(controller.state.starOpacity).toBe(0);

    // 50% 进度：暖金黄昏关键帧
    const half = controller.update(250);
    expect(half).toBeCloseTo(0.5, 6);
    expect(controller.state.phase).toBe('dusk');
    expect(controller.state.progress).toBeCloseTo(0.5, 6);
    expect(scene.sun.intensity).toBeCloseTo(1.85, 5);
    expect(scene.sun.color.getHex()).toBe(0xffb266);
    expect(scene.hemisphere.intensity).toBeCloseTo(1.0, 5);
    expect(skyColor(scene, 'uTopColor').getHex()).toBe(0xf08b52);
    expect(skyColor(scene, 'uHorizonColor').getHex()).toBe(0xffd9a0);
    expect(skyColor(scene, 'uBottomColor').getHex()).toBe(0xffbd82);
    expect(skyColor(scene, 'uSunColor').getHex()).toBe(0xffb347);
    const dirAtDusk = scene.sky.material.uniforms.uSunDirection!.value as Vector3;
    expect(dirAtDusk.y).toBeGreaterThan(0.1);
    expect(dirAtDusk.y).toBeLessThan(0.2);
    expect(waterColor(scene, 'uShallowColor').getHex()).toBe(0xf0ad76);
    expect(waterColor(scene, 'uDeepColor').getHex()).toBe(0x3a4c78);

    // 75% 进度：黄昏 → 入夜的后半段，星星开始出现
    const threeQuarter = controller.update(250);
    expect(threeQuarter).toBeGreaterThan(0.5);
    expect(threeQuarter).toBeLessThan(1);
    expect(controller.state.phase).toBe('dusk');
    expect(controller.state.starOpacity).toBeGreaterThan(0);
    expect(stars.visible).toBe(true);
    expect((stars.material as { opacity: number }).opacity).toBeCloseTo(controller.state.starOpacity, 6);

    // 100%：深蓝星空入夜
    const done = controller.update(250);
    expect(done).toBe(1);
    expect(controller.nightFactor).toBe(1);
    expect(controller.state.phase).toBe('night');
    expect(controller.state.transitioning).toBe(false);
    expect(controller.state.targetNightFactor).toBe(1);
    expect(controller.state.progress).toBe(1);
    expect(controller.state.starOpacity).toBe(1);
    expect(stars.visible).toBe(true);

    // 晚上仍有足够月光 / 天光，绝不黑屏
    expect(scene.sun.intensity).toBeGreaterThanOrEqual(0.9);
    expect(scene.hemisphere.intensity).toBeGreaterThanOrEqual(0.8);
    expect(luminance(skyColor(scene, 'uTopColor'))).toBeGreaterThan(0.015);
    expect(luminance(skyColor(scene, 'uHorizonColor'))).toBeGreaterThan(0.04);
    expect(scene.sun.color.getHex()).toBe(0xa9c4ff);
    expect(scene.hemisphere.color.getHex()).toBe(0x7896e6);
    expect(scene.hemisphere.groundColor.getHex()).toBe(0x2c3558);
    expect(skyColor(scene, 'uTopColor').getHex()).toBe(0x122554);
    expect(skyColor(scene, 'uHorizonColor').getHex()).toBe(0x2f4a86);
    expect(skyColor(scene, 'uBottomColor').getHex()).toBe(0x1a2c5a);
    expect(skyColor(scene, 'uSunColor').getHex()).toBe(0xa9c0ff);
    const dirAtNight = scene.sky.material.uniforms.uSunDirection!.value as Vector3;
    expect(dirAtNight.y).toBeGreaterThan(0.35);
    expect(dirAtNight.y).toBeLessThan(0.5);
    expect(waterColor(scene, 'uShallowColor').getHex()).toBe(0x3f65b0);
    expect(waterColor(scene, 'uDeepColor').getHex()).toBe(0x0d1d4a);
    expect(SUNSET_REFERENCE_COLORS.nightSkyTop).toBe(0x122554);

    // 到点后再 update 不会溢出
    expect(controller.update(9999)).toBe(1);
    controller.dispose();
  });

  it('supports goToNight(duration), goToDay, snapTo and setTargetNightFactor with validation', () => {
    const scene = createTestScene();
    const controller = new SunsetController({ root: scene.root, durationMs: 2000 });

    controller.goToNight(400);
    expect(controller.state.durationMs).toBe(400);
    controller.update(400);
    expect(controller.nightFactor).toBe(1);

    // 从夜晚平滑回到白天
    controller.goToDay(200);
    expect(controller.nightFactor).toBe(1);
    controller.update(100);
    expect(controller.nightFactor).toBeGreaterThan(0);
    expect(controller.nightFactor).toBeLessThan(1);
    expect(controller.state.phase).toBe('dusk');
    controller.update(100);
    expect(controller.nightFactor).toBe(0);
    expect(controller.state.phase).toBe('day');
    expect(scene.sun.intensity).toBeCloseTo(2.4, 6);
    expect(scene.sun.color.getHex()).toBe(0xfff2d8);
    expect(skyColor(scene, 'uTopColor').getHex()).toBe(0x4f9ef2);
    expect(waterColor(scene, 'uDeepColor').getHex()).toBe(0x134a7c);
    expect(controller.getAttachedObjects().stars?.visible).toBe(false);

    // duration 0 立即切换
    controller.setTargetNightFactor(0.8, 0);
    expect(controller.nightFactor).toBe(0.8);
    expect(controller.state.transitioning).toBe(false);
    expect(controller.state.phase).toBe('dusk');

    // snapTo + 非法值校验
    controller.snapTo(2);
    expect(controller.nightFactor).toBe(1);
    controller.snapTo(-5);
    expect(controller.nightFactor).toBe(0);
    expect(() => controller.setTargetNightFactor(Number.NaN)).toThrow(RangeError);

    // 反向设置目标（夜晚 → 白天）
    controller.snapTo(1);
    controller.setTargetNightFactor(0, 100);
    controller.update(50);
    expect(controller.nightFactor).toBeLessThan(1);
    expect(controller.nightFactor).toBeGreaterThan(0);
    controller.update(50);
    expect(controller.nightFactor).toBe(0);
    controller.dispose();
  });

  it('ignores non-positive / non-finite deltas while transitioning', () => {
    const scene = createTestScene();
    const controller = new SunsetController({ root: scene.root, durationMs: 100 });
    controller.goToNight(100);
    expect(controller.update(0)).toBe(0);
    expect(controller.update(-50)).toBe(0);
    expect(controller.update(Number.NaN)).toBe(0);
    expect(controller.nightFactor).toBe(0);
    expect(controller.update(50)).toBeCloseTo(0.5, 6);
    controller.dispose();
  });

  it('disposes SM_NightStars, restores the day baseline and becomes a safe no-op', () => {
    const scene = createTestScene();
    const controller = new SunsetController({ root: scene.root, durationMs: 100 });
    const stars = scene.root.getObjectByName(SUNSET_OBJECT_NAMES.nightStars);
    expect(stars).toBeDefined();
    controller.goToNight(100);
    controller.update(100);
    expect(controller.nightFactor).toBe(1);

    controller.dispose();
    expect(scene.root.getObjectByName(SUNSET_OBJECT_NAMES.nightStars)).toBeUndefined();
    expect(controller.isAttached).toBe(false);
    expect(controller.getAttachedObjects().stars).toBeNull();
    // 场景恢复白天基线
    expect(scene.sun.intensity).toBeCloseTo(2.4, 6);
    expect(scene.sun.color.getHex()).toBe(0xfff2d8);
    expect(scene.hemisphere.intensity).toBeCloseTo(1.15, 6);
    expect(skyColor(scene, 'uTopColor').getHex()).toBe(0x4f9ef2);
    expect(skyColor(scene, 'uHorizonColor').getHex()).toBe(0xe2f3ff);
    expect(waterColor(scene, 'uDeepColor').getHex()).toBe(0x134a7c);

    // dispose 后所有方法安全 no-op / 不抛错
    expect(() => {
      controller.dispose();
      controller.update(100);
      controller.goToNight(100);
      controller.snapTo(1);
      controller.goToDay(100);
      controller.setTargetNightFactor(0.5);
      controller.attach(scene.root);
      controller.detach();
    }).not.toThrow();
    expect(controller.isAttached).toBe(false);
  });

  it('can be constructed without a root and attached later; re-attach swaps roots cleanly', () => {
    const first = createTestScene();
    const second = createTestScene();
    const controller = new SunsetController({ durationMs: 100 });
    expect(controller.isAttached).toBe(false);
    expect(controller.state.attached).toBe(false);
    expect(() => controller.update(100)).not.toThrow();

    controller.attach(first.root);
    expect(controller.isAttached).toBe(true);
    // 重复 attach 同一 root 不重复创建星空
    controller.attach(first.root);
    const countStars = (root: Group): number => {
      let count = 0;
      root.traverse((object) => {
        if (object.name === SUNSET_OBJECT_NAMES.nightStars) count += 1;
      });
      return count;
    };
    expect(countStars(first.root)).toBe(1);

    controller.snapTo(1);
    expect(first.root.getObjectByName(SUNSET_OBJECT_NAMES.nightStars)?.visible).toBe(true);
    // 切换到新场景：旧场景恢复白天基线并移除星空
    controller.attach(second.root);
    expect(countStars(first.root)).toBe(0);
    expect(countStars(second.root)).toBe(1);
    expect(first.sun.intensity).toBeCloseTo(2.4, 6);
    expect(first.sun.color.getHex()).toBe(0xfff2d8);
    expect(second.sun.intensity).toBeCloseTo(0.95, 5);
    expect(skyColor(second, 'uTopColor').getHex()).toBe(0x122554);
    controller.dispose();
    controller.dispose();
  });

  it('reads real SkyDome / StylizedWater objects and can skip star creation', () => {
    const root = new Group();
    const sky = new SkyDome({ cloudCount: 2 });
    const water = new StylizedWater({ width: 20, depth: 20 });
    root.add(sky, water);
    const controller = new SunsetController({ root, stars: false, durationMs: 100 });
    expect(controller.getAttachedObjects().sky).toBe(sky.skyMesh);
    expect(controller.getAttachedObjects().water).toBe(water);
    expect(controller.getAttachedObjects().stars).toBeNull();

    controller.goToNight(100);
    controller.update(100);
    expect(sky.skyUniforms.uTopColor.value.getHex()).toBe(0x122554);
    expect(sky.skyUniforms.uHorizonColor.value.getHex()).toBe(0x2f4a86);
    expect(sky.skyUniforms.uBottomColor.value.getHex()).toBe(0x1a2c5a);
    expect(sky.skyUniforms.uSunColor.value.getHex()).toBe(0xa9c0ff);
    expect(sky.skyUniforms.uSunDirection.value.y).toBeGreaterThan(0.35);
    expect(sky.skyUniforms.uSunDirection.value.y).toBeLessThan(0.5);
    expect(water.waterUniforms.uShallowColor.value.getHex()).toBe(0x3f65b0);
    expect(water.waterUniforms.uDeepColor.value.getHex()).toBe(0x0d1d4a);
    expect(root.getObjectByName(SUNSET_OBJECT_NAMES.nightStars)).toBeUndefined();

    // 云层也随入夜变蓝
    expect(sky.cloudUniforms.uCloudColor.value.getHex()).toBe(0x5a6fa8);
    expect(sky.cloudUniforms.uCloudShadowColor.value.getHex()).toBe(0x2d3c6a);
    controller.dispose();
    // 恢复真实 SkyDome 白天基线
    expect(sky.skyUniforms.uTopColor.value.getHex()).toBe(0x4f9ef2);
    expect(sky.cloudUniforms.uCloudColor.value.getHex()).toBe(0xffffff);
    expect(water.waterUniforms.uDeepColor.value.getHex()).toBe(0x134a7c);
  });

  it('supports an initialNightFactor and reuses an existing SM_NightStars without disposing it', () => {
    const scene = createTestScene();
    const preExisting = new Points(new SphereGeometry(1, 4, 2));
    preExisting.name = SUNSET_OBJECT_NAMES.nightStars;
    preExisting.visible = false;
    scene.root.add(preExisting);
    const controller = new SunsetController({ root: scene.root, initialNightFactor: 0.5 });
    expect(controller.nightFactor).toBe(0.5);
    expect(controller.getAttachedObjects().stars).toBe(preExisting);
    controller.goToNight(0);
    expect(preExisting.visible).toBe(true);
    controller.dispose();
    // 外部预先创建的星点不被移除 / 释放
    expect(scene.root.getObjectByName(SUNSET_OBJECT_NAMES.nightStars)).toBe(preExisting);
    preExisting.geometry.dispose();
  });
});
