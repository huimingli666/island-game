import { describe, expect, it } from 'vitest';
import { CapsuleService, type CapsuleSpot } from '../../src/states/CapsuleService';

const flatSpot: CapsuleSpot = { x: 1, z: 2, flatAndEmpty: true };
const blockedSpot: CapsuleSpot = { x: 0, z: 0, flatAndEmpty: false };

describe('CapsuleService', () => {
  it('maintains a sorted unlock table', () => {
    const service = new CapsuleService(['submarine', '', 'bubble_car']);
    expect(service.getUnlockedCapsules()).toEqual(['bubble_car', 'submarine']);
    expect(service.isUnlocked('bubble_car')).toBe(true);
    expect(service.isUnlocked('unknown')).toBe(false);
    expect(service.unlock('excavator')).toBe(true);
    expect(service.unlock('excavator')).toBe(false);
    expect(service.getUnlockedCapsules()).toEqual([
      'bubble_car',
      'excavator',
      'submarine',
    ]);
    expect(() => service.unlock('')).toThrow();
    expect(() => service.unlock('   ')).toThrow();
    expect(() => service.unlock(123 as unknown as string)).toThrow();
  });

  it('rejects summoning locked capsules before checking spots', () => {
    const service = new CapsuleService();
    expect(
      service.validateSummon({
        capsuleId: 'submarine',
        desiredSpot: flatSpot,
      }),
    ).toEqual({ allowed: false, reason: 'not_unlocked', spot: null, displaced: false });
  });

  it('allows summoning on a valid desired spot and returns a copy', () => {
    const service = new CapsuleService(['submarine']);
    const plan = service.validateSummon({ capsuleId: 'submarine', desiredSpot: flatSpot });
    expect(plan).toEqual({
      allowed: true,
      reason: null,
      spot: flatSpot,
      displaced: false,
    });
    expect(plan.spot).not.toBe(flatSpot);
  });

  it('relocates to the nearest valid search result when the desired spot is blocked', () => {
    const service = new CapsuleService(['submarine']);
    const plan = service.validateSummon({
      capsuleId: 'submarine',
      desiredSpot: blockedSpot,
      searchResults: [blockedSpot, flatSpot, { x: 5, z: 5, flatAndEmpty: true }],
    });
    expect(plan).toEqual({
      allowed: true,
      reason: null,
      spot: flatSpot,
      displaced: true,
    });
    expect(plan.spot).not.toBe(flatSpot);
  });

  it('denies summoning when no flat spot is available', () => {
    const service = new CapsuleService(['submarine']);
    expect(
      service.validateSummon({
        capsuleId: 'submarine',
        desiredSpot: blockedSpot,
      }),
    ).toEqual({ allowed: false, reason: 'no_valid_spot', spot: null, displaced: false });
    expect(
      service.validateSummon({
        capsuleId: 'submarine',
        desiredSpot: blockedSpot,
        searchResults: [blockedSpot],
      }),
    ).toEqual({ allowed: false, reason: 'no_valid_spot', spot: null, displaced: false });
  });
});
