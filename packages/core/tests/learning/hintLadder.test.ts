import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HESITATION_THRESHOLD_MS,
  DEFAULT_NARROWED_CHOICE_LIMIT,
  HintLadder,
} from '../../src/learning/HintLadder';
import type { QuestionInstance } from '../../src/types/learning';

function makeQuestion(overrides: Partial<QuestionInstance> = {}): QuestionInstance {
  return {
    nodeId: 'node_a',
    promptText: '找到苹果',
    promptVoiceKey: 'vo_a',
    choices: ['píng guǒ', 'xiāng jiāo', 'xī guā'],
    acceptKeywords: ['píng guǒ'],
    fuzzyThreshold: 0.7,
    attemptCount: 0,
    tier: 'advanced_8_10',
    uiComponent: 'scanner',
    params: {},
    ...overrides,
  };
}

describe('HintLadder', () => {
  it('uses documented defaults and maps miss counts to steps', () => {
    const ladder = new HintLadder();
    expect(ladder.hesitationThreshold).toBe(DEFAULT_HESITATION_THRESHOLD_MS);
    expect(ladder.stepFor(0)).toBe('glow_target');
    expect(ladder.stepFor(1)).toBe('glow_target');
    expect(ladder.stepFor(2)).toBe('dog_fetch_demo');
    expect(ladder.stepFor(9)).toBe('dog_fetch_demo');
    expect(ladder.peekHint(makeQuestion(), 1)).toBe('glow_target');
    expect(ladder.peekHint(makeQuestion(), 2)).toBe('dog_fetch_demo');
  });

  it('narrows choices on glow_target while preserving the correct answer and order', () => {
    const ladder = new HintLadder();
    const question = makeQuestion();
    const evaluation = ladder.evaluate(question, 1);
    expect(evaluation.action).toBe('glow_target');
    expect(evaluation.narrowedChoices).toEqual(['píng guǒ', 'xiāng jiāo']);
    expect(evaluation.trigger).toBe('miss');

    const dogEvaluation = ladder.evaluate(question, 2);
    expect(dogEvaluation.action).toBe('dog_fetch_demo');
    expect(dogEvaluation.narrowedChoices).toBeNull();
  });

  it('keeps all options when they are already within the narrowed limit', () => {
    const ladder = new HintLadder();
    const question = makeQuestion({ choices: ['píng guǒ', 'xiāng jiāo'] });
    expect(ladder.narrowChoices(question)).toEqual(['píng guǒ', 'xiāng jiāo']);
    expect(ladder.narrowChoices(makeQuestion({ choices: [] }))).toEqual([]);
    expect(ladder.narrowChoices(makeQuestion({ choices: ['píng guǒ'] }))).toEqual(['píng guǒ']);
  });

  it('handles choices where every option is accepted or none is recognised', () => {
    const ladder = new HintLadder();
    const allCorrect = makeQuestion({
      choices: ['ready', 'go', 'takeoff'],
      acceptKeywords: ['ready', 'go', 'takeoff'],
      fuzzyThreshold: 0.62,
      uiComponent: 'voice_capsule',
    });
    expect(ladder.narrowChoices(allCorrect)).toEqual(['ready', 'go']);

    const noneCorrect = makeQuestion({
      choices: ['a', 'b', 'c'],
      acceptKeywords: ['zzz'],
      fuzzyThreshold: 0.9,
    });
    expect(ladder.narrowChoices(noneCorrect)).toEqual(['a', 'b']);
  });

  it('honours custom narrowed limits and single-step configurations', () => {
    const wide = new HintLadder({ narrowedChoiceLimit: 3 });
    expect(wide.narrowChoices(makeQuestion())).toEqual(['píng guǒ', 'xiāng jiāo', 'xī guā']);
    expect(DEFAULT_NARROWED_CHOICE_LIMIT).toBe(2);

    const singleStep = new HintLadder({ steps: ['glow_target'] });
    expect(singleStep.stepFor(5)).toBe('glow_target');
    const emptySteps = new HintLadder({ steps: [] });
    expect(emptySteps.stepFor(2)).toBe('dog_fetch_demo');
  });

  it('tracks miss counts with set/record/reset', () => {
    const ladder = new HintLadder();
    expect(ladder.getMissCount('node_a')).toBe(0);
    expect(ladder.recordMiss('node_a')).toBe(1);
    expect(ladder.recordMiss('node_a')).toBe(2);
    expect(ladder.getMissCount('node_a')).toBe(2);
    ladder.setMissCount('node_a', 5);
    expect(ladder.getMissCount('node_a')).toBe(5);
    ladder.setMissCount('node_a', 0);
    expect(ladder.getMissCount('node_a')).toBe(0);
    ladder.recordMiss('node_b');
    ladder.reset('node_b');
    expect(ladder.getMissCount('node_b')).toBe(0);
  });

  it('accumulates hesitation and triggers an automatic hint at the threshold', () => {
    const ladder = new HintLadder({ hesitationThresholdMs: 6000 });
    const question = makeQuestion();
    expect(ladder.getHesitationMs('node_a')).toBe(0);
    expect(ladder.recordElapsed('node_a', 0, question)).toBeNull();
    expect(ladder.recordElapsed('node_a', -100, question)).toBeNull();
    expect(ladder.recordElapsed('node_a', Number.NaN, question)).toBeNull();
    expect(ladder.recordElapsed('node_a', 2000, question)).toBeNull();
    expect(ladder.getHesitationMs('node_a')).toBe(2000);
    expect(ladder.recordElapsed('node_a', 3000, question)).toBeNull();
    expect(ladder.getHesitationMs('node_a')).toBe(5000);

    const triggered = ladder.recordElapsed('node_a', 1000, question);
    expect(triggered).not.toBeNull();
    expect(triggered?.action).toBe('glow_target');
    expect(triggered?.trigger).toBe('hesitation');
    expect(triggered?.narrowedChoices).toEqual(['píng guǒ', 'xiāng jiāo']);
    expect(ladder.getHesitationMs('node_a')).toBe(0);

    const again = ladder.recordElapsed('node_a', 6000, question);
    expect(again?.action).toBe('glow_target');
  });

  it('escalates hesitation to the demo step after two recorded misses', () => {
    const ladder = new HintLadder({ hesitationThresholdMs: 6000 });
    const question = makeQuestion();
    ladder.recordMiss('node_a');
    expect(ladder.recordElapsed('node_a', 6000, question)?.action).toBe('glow_target');
    ladder.recordMiss('node_a');
    const demo = ladder.recordElapsed('node_a', 6000, question);
    expect(demo?.action).toBe('dog_fetch_demo');
    expect(demo?.narrowedChoices).toBeNull();
    expect(ladder.getMissCount('node_a')).toBe(2);
  });

  it('validates configuration', () => {
    expect(() => new HintLadder({ hesitationThresholdMs: 0 })).toThrow(RangeError);
    expect(() => new HintLadder({ narrowedChoiceLimit: 0 })).toThrow(RangeError);
    expect(() => new HintLadder({ narrowedChoiceLimit: 1.5 })).toThrow(RangeError);
  });
});
