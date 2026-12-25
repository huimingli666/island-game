/**
 * 算术家长门纯逻辑（T14）：
 * - 随机两位数算术题（加法 / 减法，两个操作数都是两位数，结果非负）；
 * - 答错累计 3 次锁定 30 秒（倒计时），锁定期间即使答对也不放行；
 * - 锁定到期后自动换新题、清空错误次数；
 * - 随机数与时间全部注入，便于单测与 fake timers 验证。
 */

export interface ParentalGateChallenge {
  left: number;
  right: number;
  operator: '+' | '-';
  answer: number;
  /** 仅用于显示，如 "37 + 48 = ?"。 */
  prompt: string;
}

export type ParentalGateStatus = 'idle' | 'unlocked' | 'locked';

export interface ParentalGateSubmitResult {
  correct: boolean;
  status: ParentalGateStatus;
  attemptsLeft: number;
  lockRemainingMs: number;
  justLocked: boolean;
  justUnlocked: boolean;
  challenge: ParentalGateChallenge;
}

export interface ParentalGateOptions {
  /** 返回 [0,1) 的随机数；默认 Math.random。 */
  random?: () => number;
  /** 当前时间（毫秒）；默认 Date.now。 */
  nowMs?: () => number;
  /** 连续答错多少次后锁定（默认 3）。 */
  maxAttempts?: number;
  /** 锁定持续时间（默认 30000ms）。 */
  lockDurationMs?: number;
  /** 操作数下界（默认 11，保证两位数）。 */
  minOperand?: number;
  /** 操作数上界（默认 89）。 */
  maxOperand?: number;
}

export const DEFAULT_GATE_MAX_ATTEMPTS = 3;
export const DEFAULT_GATE_LOCK_MS = 30_000;
const DEFAULT_MIN_OPERAND = 11;
const DEFAULT_MAX_OPERAND = 89;

function randInt(random: () => number, min: number, max: number): number {
  const value = random();
  const normalized = Number.isFinite(value) ? Math.min(0.999999999, Math.max(0, value)) : 0;
  return min + Math.floor(normalized * (max - min + 1));
}

export class ParentalGate {
  private readonly random: () => number;
  private readonly nowMs: () => number;
  private readonly maxAttempts: number;
  private readonly lockDurationMs: number;
  private readonly minOperand: number;
  private readonly maxOperand: number;

  private currentChallenge: ParentalGateChallenge;
  private failedAttempts = 0;
  private unlockedFlag = false;
  private lockedUntilMs: number | null = null;

  constructor(options: ParentalGateOptions = {}) {
    this.random = options.random ?? Math.random;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_GATE_MAX_ATTEMPTS));
    this.lockDurationMs = Math.max(0, Math.floor(options.lockDurationMs ?? DEFAULT_GATE_LOCK_MS));
    this.minOperand = Math.max(10, Math.floor(options.minOperand ?? DEFAULT_MIN_OPERAND));
    this.maxOperand = Math.max(this.minOperand, Math.floor(options.maxOperand ?? DEFAULT_MAX_OPERAND));
    this.currentChallenge = this.generateChallenge();
  }

  get challenge(): ParentalGateChallenge {
    return { ...this.currentChallenge };
  }

  get maxAttemptsCount(): number {
    return this.maxAttempts;
  }

  get lockDuration(): number {
    return this.lockDurationMs;
  }

  /** 已累计答错次数（锁定期间为 0）。 */
  get failedCount(): number {
    return this.failedAttempts;
  }

  isUnlocked(): boolean {
    return this.unlockedFlag;
  }

  /** 动态状态：锁定期间为 locked，解锁后为 unlocked，否则 idle。 */
  get status(): ParentalGateStatus {
    if (this.unlockedFlag) return 'unlocked';
    if (this.isLocked()) return 'locked';
    return 'idle';
  }

  isLocked(atMs?: number): boolean {
    if (this.lockedUntilMs === null) return false;
    const now = atMs ?? this.nowMs();
    if (now >= this.lockedUntilMs) {
      // 锁定到期：查询状态时即换新题、清空错误次数。
      this.settleLockExpiry(now);
      return false;
    }
    return true;
  }

  /** 剩余锁定毫秒数（未锁定返回 0）。 */
  remainingLockMs(atMs?: number): number {
    if (this.lockedUntilMs === null) return 0;
    return Math.max(0, this.lockedUntilMs - (atMs ?? this.nowMs()));
  }

  attemptsLeft(): number {
    return Math.max(0, this.maxAttempts - this.failedAttempts);
  }

  /**
   * 提交家长的回答。锁定期间一律返回 locked（不消耗次数、不换题）。
   * 答对 → 解锁；答错 → 累计，达到上限则锁定 lockDurationMs。
   */
  submit(answer: number, atMs?: number): ParentalGateSubmitResult {
    const now = atMs ?? this.nowMs();
    this.settleLockExpiry(now);

    if (this.isLocked(now)) {
      return this.result(false, 'locked', now, { justLocked: false, justUnlocked: false });
    }
    if (this.unlockedFlag) {
      return this.result(true, 'unlocked', now, { justLocked: false, justUnlocked: false });
    }

    const correct = Number.isInteger(answer) && answer === this.currentChallenge.answer;
    if (correct) {
      this.failedAttempts = 0;
      this.unlockedFlag = true;
      return this.result(true, 'unlocked', now, { justLocked: false, justUnlocked: true });
    }

    this.failedAttempts += 1;
    if (this.failedAttempts >= this.maxAttempts) {
      this.failedAttempts = 0;
      this.lockedUntilMs = now + this.lockDurationMs;
      if (this.lockDurationMs <= 0) {
        // 锁定时间为 0 时视为立即到期并换题。
        this.lockedUntilMs = null;
        this.currentChallenge = this.generateChallenge();
        return this.result(false, 'idle', now, { justLocked: false, justUnlocked: false });
      }
      return this.result(false, 'locked', now, { justLocked: true, justUnlocked: false });
    }
    return this.result(false, 'idle', now, { justLocked: false, justUnlocked: false });
  }

  /** 锁定到期后换一道新题（未锁定时也可手动换题，重置错误次数）。 */
  regenerate(atMs?: number): void {
    const now = atMs ?? this.nowMs();
    this.settleLockExpiry(now);
    if (this.isLocked(now)) return;
    this.currentChallenge = this.generateChallenge();
    this.failedAttempts = 0;
    this.unlockedFlag = false;
  }

  /** 关闭家长门后重新上锁：下一次打开需要重新答题。 */
  relock(atMs?: number): void {
    const now = atMs ?? this.nowMs();
    this.unlockedFlag = false;
    this.failedAttempts = 0;
    if (!this.isLocked(now)) {
      this.lockedUntilMs = null;
      this.currentChallenge = this.generateChallenge();
    }
  }

  /** 剩余锁定秒数（向上取整）。 */
  remainingLockSeconds(atMs?: number): number {
    return Math.ceil(this.remainingLockMs(atMs) / 1000);
  }

  // ---------------- 内部 ----------------

  private settleLockExpiry(now: number): void {
    if (this.lockedUntilMs !== null && now >= this.lockedUntilMs) {
      this.lockedUntilMs = null;
      this.failedAttempts = 0;
      this.currentChallenge = this.generateChallenge();
    }
  }

  private result(
    correct: boolean,
    status: ParentalGateStatus,
    now: number,
    flags: { justLocked: boolean; justUnlocked: boolean },
  ): ParentalGateSubmitResult {
    return {
      correct,
      status,
      attemptsLeft: status === 'locked' ? 0 : this.attemptsLeft(),
      lockRemainingMs: this.remainingLockMs(now),
      justLocked: flags.justLocked,
      justUnlocked: flags.justUnlocked,
      challenge: { ...this.currentChallenge },
    };
  }

  private generateChallenge(): ParentalGateChallenge {
    const first = randInt(this.random, this.minOperand, this.maxOperand);
    const second = randInt(this.random, this.minOperand, this.maxOperand);
    const operator: '+' | '-' = randInt(this.random, 0, 9) < 7 ? '+' : '-';
    if (operator === '+') {
      return {
        left: first,
        right: second,
        operator,
        answer: first + second,
        prompt: `${first} + ${second} = ?`,
      };
    }
    // 减法：保证被减数 ≥ 减数（结果非负），两个操作数仍是两位数。
    const minuend = Math.max(first, second);
    const subtrahend = Math.min(first, second);
    return {
      left: minuend,
      right: subtrahend,
      operator,
      answer: minuend - subtrahend,
      prompt: `${minuend} − ${subtrahend} = ?`,
    };
  }
}

/** 格式化锁定倒计时（秒，向上取整）。 */
export function formatGateLockSeconds(remainingMs: number): number {
  return Math.max(0, Math.ceil(remainingMs / 1000));
}
