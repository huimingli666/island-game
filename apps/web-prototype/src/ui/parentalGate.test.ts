import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GATE_LOCK_MS,
  DEFAULT_GATE_MAX_ATTEMPTS,
  ParentalGate,
  formatGateLockSeconds,
  type ParentalGateChallenge,
} from './parentalGate';

/** 构造一个可预测的随机数生成器（按顺序循环返回给定值）。 */
function sequence(values: readonly number[]): () => number {
  let index = 0;
  return () => {
    const value = values[index % values.length] ?? 0;
    index += 1;
    return value;
  };
}

function wrongAnswer(challenge: ParentalGateChallenge): number {
  return challenge.answer + 1;
}

describe('ParentalGate challenge generation', () => {
  it('always generates a two-digit arithmetic challenge', () => {
    for (let seed = 0; seed < 30; seed += 1) {
      const gate = new ParentalGate({ random: sequence([(seed * 0.137) % 0.99, (seed * 0.291) % 0.97, 0.2]) });
      const challenge = gate.challenge;
      expect(challenge.left).toBeGreaterThanOrEqual(11);
      expect(challenge.left).toBeLessThanOrEqual(89);
      expect(challenge.right).toBeGreaterThanOrEqual(11);
      expect(challenge.right).toBeLessThanOrEqual(89);
      expect(['+', '-']).toContain(challenge.operator);
      expect(challenge.answer).toBe(
        challenge.operator === '+' ? challenge.left + challenge.right : challenge.left - challenge.right,
      );
      expect(challenge.answer).toBeGreaterThanOrEqual(0);
      expect(challenge.prompt).toContain(String(challenge.left));
      expect(challenge.prompt).toContain(String(challenge.right));
      expect(challenge.prompt.endsWith('= ?')).toBe(true);
    }
  });

  it('supports subtraction with non-negative two-digit operands', () => {
    // randInt(11,89): 0.9 → 82, 0.1 → 18；operator: 0.9 → 9 → '-'
    const gate = new ParentalGate({ random: sequence([0.9, 0.1, 0.9]) });
    expect(gate.challenge).toMatchObject({ left: 82, right: 18, operator: '-', answer: 64 });
    // 反过来 first < second 时自动交换，保证结果非负
    const swapped = new ParentalGate({ random: sequence([0.1, 0.9, 0.9]) });
    expect(swapped.challenge).toMatchObject({ left: 82, right: 18, operator: '-', answer: 64 });
  });

  it('is deterministic with an injected random sequence and defaults to 3 attempts / 30s lock', () => {
    const first = new ParentalGate({ random: sequence([0.2, 0.5, 0.1]) });
    const second = new ParentalGate({ random: sequence([0.2, 0.5, 0.1]) });
    expect(first.challenge).toEqual(second.challenge);
    expect(DEFAULT_GATE_MAX_ATTEMPTS).toBe(3);
    expect(DEFAULT_GATE_LOCK_MS).toBe(30_000);
    expect(first.maxAttemptsCount).toBe(3);
    expect(first.lockDuration).toBe(30_000);
  });
});

describe('ParentalGate attempt / lock behaviour', () => {
  it('unlocks on the correct answer', () => {
    let now = 1_000;
    const gate = new ParentalGate({
      random: sequence([0.2, 0.4, 0.1]),
      nowMs: () => now,
    });
    const wrong = gate.submit(wrongAnswer(gate.challenge));
    expect(wrong.correct).toBe(false);
    expect(wrong.status).toBe('idle');
    expect(wrong.attemptsLeft).toBe(2);
    expect(wrong.justLocked).toBe(false);

    const right = gate.submit(gate.challenge.answer);
    expect(right.correct).toBe(true);
    expect(right.status).toBe('unlocked');
    expect(right.justUnlocked).toBe(true);
    expect(gate.isUnlocked()).toBe(true);
    expect(gate.status).toBe('unlocked');
    // 已解锁后再次提交保持 unlocked
    const again = gate.submit(0);
    expect(again.correct).toBe(true);
    expect(again.status).toBe('unlocked');
  });

  it('locks for 30 seconds after 3 wrong answers and ignores answers while locked', () => {
    let now = 10_000;
    const gate = new ParentalGate({
      // 第 1 题用前 3 个随机数；锁定到期换新题用后 3 个随机数，保证新题不同。
      random: sequence([0.2, 0.4, 0.1, 0.7, 0.3, 0.1]),
      nowMs: () => now,
    });
    const lockedChallenge = gate.challenge;
    const expectedUnlockAt = now + 30_000;

    const first = gate.submit(wrongAnswer(lockedChallenge));
    expect(first.status).toBe('idle');
    expect(first.attemptsLeft).toBe(2);
    const second = gate.submit(wrongAnswer(lockedChallenge));
    expect(second.status).toBe('idle');
    expect(second.attemptsLeft).toBe(1);
    expect(gate.isLocked()).toBe(false);

    const third = gate.submit(wrongAnswer(lockedChallenge));
    expect(third.correct).toBe(false);
    expect(third.status).toBe('locked');
    expect(third.justLocked).toBe(true);
    expect(third.attemptsLeft).toBe(0);
    expect(third.lockRemainingMs).toBe(30_000);
    expect(gate.isLocked()).toBe(true);
    expect(gate.status).toBe('locked');
    expect(gate.remainingLockMs()).toBe(30_000);
    expect(gate.remainingLockSeconds()).toBe(30);
    expect(formatGateLockSeconds(29_001)).toBe(30);
    expect(formatGateLockSeconds(0)).toBe(0);

    // 锁定期间即使提交正确答案也不放行、不消耗次数
    now += 10_000;
    expect(gate.remainingLockMs()).toBe(20_000);
    expect(gate.remainingLockSeconds()).toBe(20);
    const duringLock = gate.submit(lockedChallenge.answer);
    expect(duringLock.correct).toBe(false);
    expect(duringLock.status).toBe('locked');
    expect(duringLock.justLocked).toBe(false);
    expect(duringLock.lockRemainingMs).toBe(20_000);
    expect(gate.isUnlocked()).toBe(false);
    // 锁定期间不换题
    expect(gate.challenge).toEqual(lockedChallenge);

    // 29.999 秒时仍锁定
    now = expectedUnlockAt - 1;
    expect(gate.isLocked()).toBe(true);
    expect(gate.remainingLockMs()).toBe(1);

    // 满 30 秒后解除锁定并换新题、清空错误次数
    now = expectedUnlockAt;
    expect(gate.isLocked()).toBe(false);
    expect(gate.status).toBe('idle');
    expect(gate.remainingLockMs()).toBe(0);
    expect(gate.failedCount).toBe(0);
    expect(gate.attemptsLeft()).toBe(3);
    expect(gate.challenge).not.toEqual(lockedChallenge);

    // 新题答对即解锁
    const unlocked = gate.submit(gate.challenge.answer);
    expect(unlocked.correct).toBe(true);
    expect(unlocked.status).toBe('unlocked');
    expect(unlocked.justUnlocked).toBe(true);
    expect(gate.isUnlocked()).toBe(true);
  });

  it('uses the injected lock duration and resets attempts via regenerate / relock', () => {
    let now = 0;
    const gate = new ParentalGate({
      random: sequence([0.3, 0.6, 0.05, 0.7, 0.2, 0.05]),
      nowMs: () => now,
      lockDurationMs: 5_000,
    });
    const challenge = gate.challenge;
    gate.submit(wrongAnswer(challenge));
    gate.regenerate();
    expect(gate.failedCount).toBe(0);
    expect(gate.attemptsLeft()).toBe(3);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      gate.submit(wrongAnswer(gate.challenge));
    }
    expect(gate.isLocked()).toBe(true);
    expect(gate.remainingLockMs()).toBe(5_000);
    // 锁定期间 regenerate 不换题
    const lockedChallenge = gate.challenge;
    gate.regenerate();
    expect(gate.challenge).toEqual(lockedChallenge);
    now = 5_000;
    expect(gate.isLocked()).toBe(false);

    gate.relock();
    expect(gate.isUnlocked()).toBe(false);
    expect(gate.failedCount).toBe(0);
    expect(gate.status).toBe('idle');
  });

  it('rejects non-integer / NaN answers and relocks after unlock', () => {
    const gate = new ParentalGate({ random: sequence([0.2, 0.4, 0.1]), nowMs: () => 0 });
    const challenge = gate.challenge;
    expect(gate.submit(Number.NaN).correct).toBe(false);
    expect(gate.submit(challenge.answer + 0.5).correct).toBe(false);
    expect(gate.failedCount).toBe(2);
    expect(gate.submit(challenge.answer).correct).toBe(true);
    expect(gate.isUnlocked()).toBe(true);
    gate.relock();
    expect(gate.isUnlocked()).toBe(false);
    expect(gate.failedCount).toBe(0);
    // 重新上锁后换新题
    expect(gate.submit(gate.challenge.answer).status).toBe('unlocked');
  });
});
