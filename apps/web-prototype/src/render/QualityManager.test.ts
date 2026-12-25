import { describe, expect, it } from 'vitest';
import {
  QUALITY_TIERS_CONFIG,
  QUALITY_TIERS_JSON_TEXT,
  parseQualityConfig,
  type QualityTiersConfig,
} from './qualityConfig';
import { QualityManager, type QualityState } from './QualityManager';

function cloneRaw(): Record<string, unknown> {
  return JSON.parse(QUALITY_TIERS_JSON_TEXT) as Record<string, unknown>;
}

function nested(raw: Record<string, unknown>, ...keys: string[]): Record<string, unknown> {
  let current: Record<string, unknown> = raw;
  for (const key of keys) {
    current = current[key] as Record<string, unknown>;
  }
  return current;
}

function feed(
  manager: QualityManager,
  startMs: number,
  frameMs: number,
  durationMs = 10000,
  intervalMs = 1000,
): void {
  for (let time = startMs; time <= startMs + durationMs; time += intervalMs) {
    manager.recordFrame(frameMs, time);
  }
}

describe('quality_tiers config', () => {
  it('parses the shared content JSON with expected budgets', () => {
    expect(QUALITY_TIERS_CONFIG.version).toBe(1);
    expect(QUALITY_TIERS_CONFIG.defaultTier).toBe('Med');
    expect(QUALITY_TIERS_CONFIG.budgets).toEqual({
      maxDrawCalls: 120,
      maxTriangles: 250000,
      maxGrassInstances: 60000,
      targetFps: 60,
      minTabletFps: 45,
    });
    expect(QUALITY_TIERS_CONFIG.downgrade.lowFpsThreshold).toBe(42);
    expect(QUALITY_TIERS_CONFIG.downgrade.sustainedSec).toBe(10);
    expect(QUALITY_TIERS_CONFIG.downgrade.steps.map((step) => step.action)).toEqual([
      'dof.off',
      'shadow.distance.half',
      'pixelRatio.set',
      'pixelRatio.set',
    ]);
  });

  it('rejects malformed tier and budget definitions', () => {
    expect(() => parseQualityConfig(null)).toThrow(/root must be an object/);
    expect(() => parseQualityConfig([])).toThrow(/root must be an object/);

    const missingTier = cloneRaw();
    delete nested(missingTier, 'tiers').Low;
    expect(() => parseQualityConfig(missingTier)).toThrow(/tiers\.Low must be an object/);

    const badBoolean = cloneRaw();
    nested(badBoolean, 'tiers', 'Med').antialias = 'yes';
    expect(() => parseQualityConfig(badBoolean)).toThrow(/antialias must be a boolean/);

    const badPixelRatio = cloneRaw();
    nested(badPixelRatio, 'tiers', 'Med').pixelRatioCap = 0;
    expect(() => parseQualityConfig(badPixelRatio)).toThrow(/pixelRatioCap/);

    const badGrass = cloneRaw();
    nested(badGrass, 'tiers', 'Med').grassDensityScale = 2;
    expect(() => parseQualityConfig(badGrass)).toThrow(/grassDensityScale/);

    const badShadow = cloneRaw();
    nested(badShadow, 'tiers', 'Med', 'shadows').mapSize = 128;
    expect(() => parseQualityConfig(badShadow)).toThrow(/shadows has invalid/);

    const badDrawCalls = cloneRaw();
    nested(badDrawCalls, 'budgets').maxDrawCalls = 200;
    expect(() => parseQualityConfig(badDrawCalls)).toThrow(/maxDrawCalls/);

    const badGrassBudget = cloneRaw();
    nested(badGrassBudget, 'budgets').maxGrassInstances = 70000;
    expect(() => parseQualityConfig(badGrassBudget)).toThrow(/maxGrassInstances/);
  });

  it('rejects malformed downgrade steps and default tier', () => {
    const noSteps = cloneRaw();
    nested(noSteps, 'downgrade').steps = [];
    expect(() => parseQualityConfig(noSteps)).toThrow(/steps must be a non-empty array/);

    const badAction = cloneRaw();
    (nested(badAction, 'downgrade').steps as Array<Record<string, unknown>>)[0]!.action =
      'raytracing.off';
    expect(() => parseQualityConfig(badAction)).toThrow(/action is unsupported/);

    const missingId = cloneRaw();
    (nested(missingId, 'downgrade').steps as Array<Record<string, unknown>>)[0]!.id = '';
    expect(() => parseQualityConfig(missingId)).toThrow(/id must be a non-empty string/);

    const missingValue = cloneRaw();
    (nested(missingValue, 'downgrade').steps as Array<Record<string, unknown>>)[2] = {
      id: 'pixel_ratio',
      action: 'pixelRatio.set',
    };
    expect(() => parseQualityConfig(missingValue)).toThrow(/pixelRatio\.set requires value/);

    const badDefault = cloneRaw();
    badDefault.defaultTier = 'Ultra';
    expect(() => parseQualityConfig(badDefault)).toThrow(/defaultTier/);

    const badWindow = cloneRaw();
    nested(badWindow, 'downgrade').sampleWindowSec = 0;
    expect(() => parseQualityConfig(badWindow)).toThrow(/sampleWindowSec/);

    const badVersion = cloneRaw();
    badVersion.version = '1';
    expect(() => parseQualityConfig(badVersion)).toThrow(/version must be a finite number/);
  });
});

describe('QualityManager', () => {
  it('starts with the default Med tier and respects devicePixelRatio caps', () => {
    const manager = new QualityManager({ devicePixelRatio: 2 });
    const state = manager.getState();
    expect(state.tier).toBe('Med');
    expect(state.degradeStepIndex).toBe(0);
    expect(state.lastDegradeStepId).toBeNull();
    expect(state.pixelRatio).toBe(1);
    expect(state.antialias).toBe(true);
    expect(state.shadowsEnabled).toBe(true);
    expect(state.shadowMapSize).toBe(1024);
    expect(state.shadowDistanceM).toBe(20);
    expect(state.dofEnabled).toBe(false);
    expect(state.dofAllowed).toBe(true);
    expect(state.grassDensityScale).toBe(0.7);
    expect(state.maxDrawCalls).toBe(120);
    expect(state.maxTriangles).toBe(250000);
    expect(state.maxGrassInstances).toBe(60000);
    expect(state.targetFps).toBe(60);
    expect(state.minTabletFps).toBe(45);
    expect(manager.currentTier).toBe('Med');
    expect(manager.degradeLevel).toBe(0);
  });

  it('switches Low / Med / High tiers and updates pixel ratio', () => {
    const manager = new QualityManager({ devicePixelRatio: 2 });
    manager.setTier('High');
    let state = manager.getState();
    expect(state.pixelRatio).toBe(2);
    expect(state.shadowMapSize).toBe(2048);
    expect(state.shadowDistanceM).toBe(30);
    expect(state.grassDensityScale).toBe(1);

    manager.setTier('Low');
    state = manager.getState();
    expect(state.pixelRatio).toBe(0.8);
    expect(state.antialias).toBe(false);
    expect(state.shadowsEnabled).toBe(false);
    expect(state.shadowMapSize).toBe(512);
    expect(state.shadowDistanceM).toBe(12);
    expect(state.grassDensityScale).toBe(0.35);

    manager.setTier('Low');
    manager.setTier('High');
    manager.setDevicePixelRatio(1);
    expect(manager.getState().pixelRatio).toBe(1);
    manager.setDevicePixelRatio(1.2);
    expect(manager.getState().pixelRatio).toBe(1.2);
    manager.setDevicePixelRatio(1.2);

    expect(() => manager.setTier('Ultra' as never)).toThrow(/unknown tier/);
    expect(() => manager.setDevicePixelRatio(0)).toThrow(RangeError);
    expect(() => manager.setDevicePixelRatio(Number.NaN)).toThrow(RangeError);
    expect(() => new QualityManager({ initialTier: 'Ultra' as never })).toThrow(/unknown tier/);
    expect(() => new QualityManager({ devicePixelRatio: 0 })).toThrow(RangeError);
  });

  it('degrades in strict order after 10s of sustained low FPS', () => {
    const manager = new QualityManager({ devicePixelRatio: 2, initialTier: 'High' });
    const changes: QualityState[] = [];
    const unsubscribe = manager.onChange((state) => changes.push(state));

    // 30ms/帧 ≈ 33.3fps < 42fps，持续 10s
    feed(manager, 0, 30, 10000);
    let state = manager.getState();
    expect(state.degradeStepIndex).toBe(1);
    expect(state.lastDegradeStepId).toBe('disable_dof');
    expect(state.dofAllowed).toBe(false);
    expect(state.dofEnabled).toBe(false);
    expect(state.shadowDistanceM).toBe(30);
    expect(state.pixelRatio).toBe(2);

    feed(manager, 11000, 30, 10000);
    state = manager.getState();
    expect(state.degradeStepIndex).toBe(2);
    expect(state.lastDegradeStepId).toBe('halve_shadow_distance');
    expect(state.shadowDistanceM).toBe(15);
    expect(state.pixelRatio).toBe(2);

    feed(manager, 22000, 30, 10000);
    state = manager.getState();
    expect(state.degradeStepIndex).toBe(3);
    expect(state.lastDegradeStepId).toBe('pixel_ratio_1_0');
    expect(state.pixelRatio).toBe(1);

    feed(manager, 33000, 30, 10000);
    state = manager.getState();
    expect(state.degradeStepIndex).toBe(4);
    expect(state.lastDegradeStepId).toBe('pixel_ratio_0_8');
    expect(state.pixelRatio).toBe(0.8);

    // 所有降级步骤已执行，继续低帧率不会越界
    feed(manager, 44000, 30, 10000);
    state = manager.getState();
    expect(state.degradeStepIndex).toBe(4);
    expect(state.pixelRatio).toBe(0.8);
    expect(changes).toHaveLength(4);
    expect(changes.map((entry) => entry.degradeStepIndex)).toEqual([1, 2, 3, 4]);
    unsubscribe();
  });

  it('requires the full sustained window and uses the sliding-window average', () => {
    const manager = new QualityManager({ devicePixelRatio: 1 });
    feed(manager, 0, 30, 9000);
    expect(manager.degradeLevel).toBe(0);
    expect(manager.getState().dofAllowed).toBe(true);

    // 前半段低帧率 + 后半段高帧率，窗口平均值 >= 42fps，不触发降级
    const mixed = new QualityManager({ devicePixelRatio: 1 });
    for (let time = 0; time <= 5000; time += 1000) mixed.recordFrame(30, time);
    for (let time = 6000; time <= 10000; time += 1000) mixed.recordFrame(10, time);
    expect(mixed.degradeLevel).toBe(0);

    // 稳定高帧率不降级
    const highFps = new QualityManager({ devicePixelRatio: 1 });
    feed(highFps, 0, 16, 20000);
    expect(highFps.degradeLevel).toBe(0);
  });

  it('supports tier reset, window reset, notifications and invalid frame guards', () => {
    const manager = new QualityManager({ devicePixelRatio: 2, initialTier: 'High' });
    const changes: QualityState[] = [];
    const unsubscribe = manager.onChange((state) => changes.push(state));
    feed(manager, 0, 30, 10000);
    expect(manager.degradeLevel).toBe(1);
    expect(changes).toHaveLength(1);
    unsubscribe();

    manager.setTier('High');
    expect(manager.getState()).toMatchObject({
      degradeStepIndex: 0,
      lastDegradeStepId: null,
      dofAllowed: true,
      shadowDistanceM: 30,
      pixelRatio: 2,
    });
    expect(changes).toHaveLength(1);

    expect(manager.recordFrame(0, 1000)).toEqual(manager.getState());
    expect(manager.recordFrame(Number.NaN, 1000)).toEqual(manager.getState());
    expect(() => manager.recordFrame(16, Number.NaN)).toThrow(RangeError);
    manager.resetFrameWindow();
    expect(manager.getState().degradeStepIndex).toBe(0);
  });

  it('applies constructor onChange and notifies on devicePixelRatio changes', () => {
    const seen: QualityState[] = [];
    const manager = new QualityManager({
      devicePixelRatio: 1,
      onChange: (state) => seen.push(state),
    });
    expect(seen).toHaveLength(1);
    manager.setDevicePixelRatio(1.5);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.pixelRatio).toBe(1);
    manager.setTier('High');
    expect(seen).toHaveLength(3);
    expect(seen[2]?.pixelRatio).toBe(1.5);
  });

  it('exposes the resolved config', () => {
    const manager = new QualityManager();
    expect(manager.configRef).toEqual(QUALITY_TIERS_CONFIG as QualityTiersConfig);
  });
});
