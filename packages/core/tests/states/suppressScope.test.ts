import { describe, expect, it } from 'vitest';
import { SuppressScope } from '../../src/states/SuppressScope';

describe('SuppressScope', () => {
  it('is reference-counted across nested sources and same-source re-entry', () => {
    const scope = new SuppressScope();
    const changes: boolean[] = [];
    scope.onChange((active) => changes.push(active));
    expect(scope.isActive()).toBe(false);
    expect(scope.count).toBe(0);

    scope.enter('grass_slide');
    expect(scope.isActive()).toBe(true);
    expect(scope.count).toBe(1);
    expect(scope.countOf('grass_slide')).toBe(1);
    expect(scope.countOf('coaster')).toBe(0);

    scope.enter('grass_slide');
    scope.enter('coaster');
    expect(scope.count).toBe(3);
    expect(scope.countOf('grass_slide')).toBe(2);
    expect(scope.countOf('coaster')).toBe(1);

    scope.exit('grass_slide');
    expect(scope.isActive()).toBe(true);
    scope.exit('grass_slide');
    expect(scope.isActive()).toBe(true);
    scope.exit('coaster');
    expect(scope.isActive()).toBe(false);
    expect(scope.count).toBe(0);
    expect(changes).toEqual([true, false]);
  });

  it('supports the default source and ignores unmatched exits', () => {
    const scope = new SuppressScope();
    scope.enter();
    expect(scope.countOf()).toBe(1);
    scope.exit('unknown');
    expect(scope.isActive()).toBe(true);
    scope.exit();
    expect(scope.isActive()).toBe(false);
    scope.exit();
    scope.exit();
    expect(scope.count).toBe(0);
    expect(scope.countOf()).toBe(0);
  });

  it('notifies only on active-state transitions and allows unsubscribing', () => {
    const scope = new SuppressScope();
    const first: boolean[] = [];
    const second: boolean[] = [];
    const unsubscribeFirst = scope.onChange((active) => first.push(active));
    scope.onChange((active) => second.push(active));
    scope.enter('micro_interaction');
    scope.enter('grass_slide');
    scope.exit('micro_interaction');
    scope.exit('grass_slide');
    expect(first).toEqual([true, false]);
    expect(second).toEqual([true, false]);

    unsubscribeFirst();
    scope.enter('coaster');
    scope.reset();
    expect(first).toEqual([true, false]);
    expect(second).toEqual([true, false, true, false]);
  });

  it('reset clears all nesting and is a no-op when inactive', () => {
    const scope = new SuppressScope();
    const changes: boolean[] = [];
    scope.onChange((active) => changes.push(active));
    scope.reset();
    expect(changes).toEqual([]);
    scope.enter('grass_slide');
    scope.enter('coaster');
    scope.enter('coaster');
    scope.reset();
    expect(scope.isActive()).toBe(false);
    expect(scope.count).toBe(0);
    expect(scope.countOf('coaster')).toBe(0);
    expect(changes).toEqual([true, false]);
  });
});
