/**
 * 胶囊服务（纯逻辑）：维护解锁表并校验召唤请求。
 * 物理层先给出期望投放点；若期望点不平坦/有障碍，则按搜索顺序自动平移到最近合法点
 * （对应 TDD 的 Physics.CheckBox 平坦空地检测与最近合法点平移）。
 */

export interface CapsuleSpot {
  x: number;
  z: number;
  /** 平坦且无遮挡（由物理层检测后传入）。 */
  flatAndEmpty: boolean;
}

export type CapsuleRejectReason = 'not_unlocked' | 'no_valid_spot';

export interface CapsuleSummonRequest {
  capsuleId: string;
  desiredSpot: CapsuleSpot;
  /** 可选备选点列表，按距离由近到远排列。 */
  searchResults?: readonly CapsuleSpot[];
}

export interface CapsuleSummonPlan {
  allowed: boolean;
  reason: CapsuleRejectReason | null;
  spot: CapsuleSpot | null;
  /** 是否因期望点不可用而平移到了备选合法点。 */
  displaced: boolean;
}

export class CapsuleService {
  private readonly unlocked = new Set<string>();

  constructor(initialUnlocked: Iterable<string> = []) {
    for (const capsuleId of initialUnlocked) {
      if (typeof capsuleId === 'string' && capsuleId.length > 0) {
        this.unlocked.add(capsuleId);
      }
    }
  }

  /** 解锁胶囊；已解锁返回 false，新解锁返回 true。 */
  unlock(capsuleId: string): boolean {
    if (typeof capsuleId !== 'string' || capsuleId.trim().length === 0) {
      throw new Error('CapsuleService: capsuleId must be a non-empty string');
    }
    if (this.unlocked.has(capsuleId)) return false;
    this.unlocked.add(capsuleId);
    return true;
  }

  isUnlocked(capsuleId: string): boolean {
    return this.unlocked.has(capsuleId);
  }

  getUnlockedCapsules(): string[] {
    return [...this.unlocked].sort();
  }

  validateSummon(request: CapsuleSummonRequest): CapsuleSummonPlan {
    if (!this.unlocked.has(request.capsuleId)) {
      return { allowed: false, reason: 'not_unlocked', spot: null, displaced: false };
    }
    if (request.desiredSpot.flatAndEmpty) {
      return {
        allowed: true,
        reason: null,
        spot: { ...request.desiredSpot },
        displaced: false,
      };
    }
    const fallback = (request.searchResults ?? []).find((spot) => spot.flatAndEmpty);
    if (fallback) {
      return { allowed: true, reason: null, spot: { ...fallback }, displaced: true };
    }
    return { allowed: false, reason: 'no_valid_spot', spot: null, displaced: false };
  }
}
