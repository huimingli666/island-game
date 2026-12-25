import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerfHud, type RenderInfoLike } from './PerfHud';

const INFO: RenderInfoLike = {
  render: { calls: 42, triangles: 12000 },
  memory: { geometries: 18, textures: 9 },
};

interface FakeElement {
  style: Record<string, string>;
  textContent: string;
  attributes: Record<string, string>;
  parentElement: FakeElement | null;
  setAttribute(name: string, value: string): void;
}

interface FakeDocument {
  body: FakeElement;
  createElement(): FakeElement;
}

function createFakeDocument(): FakeDocument {
  const appended: FakeElement[] = [];
  const body: FakeElement = {
    style: {},
    textContent: '',
    attributes: {},
    parentElement: null,
    setAttribute() {},
    appendChild(element: FakeElement) {
      element.parentElement = body;
      appended.push(element);
    },
    removeChild(element: FakeElement) {
      const index = appended.indexOf(element);
      if (index >= 0) appended.splice(index, 1);
      element.parentElement = null;
    },
  } as FakeElement & { appendChild(el: FakeElement): void; removeChild(el: FakeElement): void };
  return {
    body,
    createElement(): FakeElement {
      return {
        style: {},
        textContent: '',
        attributes: {},
        parentElement: null,
        setAttribute(name: string, value: string) {
          this.attributes[name] = value;
        },
      };
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PerfHud', () => {
  it('computes FPS percentiles, renderer stats and degrade label without DOM', () => {
    const hud = new PerfHud({ enabled: true, sampleWindow: 5 });
    expect(hud.enabled).toBe(true);
    expect(hud.getElement()).toBeNull();
    expect(hud.getStats()).toEqual({
      fpsP50: 0,
      fpsP5: 0,
      drawCalls: 0,
      triangles: 0,
      geometries: 0,
      textures: 0,
      degradeLevel: 0,
      degradeStepId: null,
      sampleCount: 0,
    });

    hud.recordFrame(10, INFO, { degradeStepIndex: 1, lastDegradeStepId: 'disable_dof' });
    hud.recordFrame(20, INFO, { degradeStepIndex: 1, lastDegradeStepId: 'disable_dof' });
    hud.recordFrame(40, INFO, { degradeStepIndex: 1, lastDegradeStepId: 'disable_dof' });
    const stats = hud.getStats();
    expect(stats.sampleCount).toBe(3);
    expect(stats.fpsP50).toBeCloseTo(50, 6);
    expect(stats.fpsP5).toBeCloseTo(25, 6);
    expect(stats.drawCalls).toBe(42);
    expect(stats.triangles).toBe(12000);
    expect(stats.geometries).toBe(18);
    expect(stats.textures).toBe(9);
    expect(stats.degradeLevel).toBe(1);
    expect(stats.degradeStepId).toBe('disable_dof');
  });

  it('trims the sample window and ignores invalid frame times', () => {
    const hud = new PerfHud({ enabled: false, sampleWindow: 3 });
    hud.recordFrame(10, INFO, { degradeStepIndex: 0, lastDegradeStepId: null });
    hud.recordFrame(20, INFO, { degradeStepIndex: 0, lastDegradeStepId: null });
    hud.recordFrame(30, INFO, { degradeStepIndex: 0, lastDegradeStepId: null });
    hud.recordFrame(40, INFO, { degradeStepIndex: 0, lastDegradeStepId: null });
    hud.recordFrame(0, INFO, { degradeStepIndex: 0, lastDegradeStepId: null });
    hud.recordFrame(Number.NaN, INFO, { degradeStepIndex: 0, lastDegradeStepId: null });
    const stats = hud.getStats();
    expect(stats.sampleCount).toBe(3);
    // 保留最后 3 帧：20 / 30 / 40ms → 50 / 33.33 / 25 fps
    expect(stats.fpsP50).toBeCloseTo(1000 / 30, 6);
    expect(stats.fpsP5).toBeCloseTo(25, 6);
    expect(hud.enabled).toBe(false);
  });

  it('creates, updates, hides and removes the DOM overlay when enabled', () => {
    const fakeDocument = createFakeDocument();
    vi.stubGlobal('document', fakeDocument);
    const hud = new PerfHud({ enabled: true });
    const element = hud.getElement();
    expect(element).not.toBeNull();
    expect(fakeDocument.body).toBeDefined();
    expect((fakeDocument.body as unknown as { appendChild?: unknown }).appendChild).toBeTruthy();
    hud.recordFrame(16, INFO, { degradeStepIndex: 0, lastDegradeStepId: null });
    expect(element?.textContent).toContain('FPS p50');
    expect(element?.textContent).toContain('DC 42');
    expect(element?.textContent).toContain('Degrade 0');

    hud.recordFrame(20, INFO, { degradeStepIndex: 2, lastDegradeStepId: 'halve_shadow_distance' });
    expect(element?.textContent).toContain('Degrade 2 (halve_shadow_distance)');

    const overlay = element as unknown as FakeElement;
    hud.setEnabled(false);
    expect(overlay.style.display).toBe('none');
    hud.setEnabled(true);
    expect(overlay.style.display).toBe('block');
    hud.dispose();
    expect(hud.getElement()).toBeNull();
    expect(overlay.parentElement).toBeNull();
  });

  it('can be toggled without a DOM present', () => {
    const hud = new PerfHud({ enabled: false });
    expect(hud.getElement()).toBeNull();
    hud.setEnabled(true);
    expect(hud.enabled).toBe(true);
    hud.recordFrame(16, INFO, { degradeStepIndex: 0, lastDegradeStepId: null });
    expect(hud.getStats().sampleCount).toBe(1);
    hud.dispose();
    expect(hud.getStats().sampleCount).toBe(0);
  });
});
