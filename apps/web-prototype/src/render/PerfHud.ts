/**
 * 性能浮窗（T06 + 视觉急救）：
 * 展示 FPS p50 / p5、renderer.info.render.calls、三角形数、几何体/贴图数量与当前降级级别。
 * 正式入口默认启用，固定在右上角 HUD 下方、可点击折叠/展开，不遮挡主画面与弹窗；
 * 无 DOM 环境（单元测试）下仍可计算统计数据。
 */

export interface RenderInfoLike {
  render: {
    calls: number;
    triangles: number;
  };
  memory: {
    geometries: number;
    textures: number;
  };
}

export interface PerfHudQualityInfo {
  degradeStepIndex: number;
  lastDegradeStepId: string | null;
}

export interface PerfHudStats {
  fpsP50: number;
  fpsP5: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  degradeLevel: number;
  degradeStepId: string | null;
  sampleCount: number;
}

export interface PerfHudOptions {
  /** 挂载容器；缺省挂到 document.body。 */
  container?: HTMLElement | null;
  enabled?: boolean;
  /** 帧率采样窗口（帧数），默认 120。 */
  sampleWindow?: number;
}

const DEFAULT_SAMPLE_WINDOW = 120;

function percentile(sortedAscending: readonly number[], fraction: number): number {
  if (sortedAscending.length === 0) return 0;
  const index = Math.max(
    0,
    Math.min(sortedAscending.length - 1, Math.floor(fraction * (sortedAscending.length - 1))),
  );
  return sortedAscending[index] ?? 0;
}

export class PerfHud {
  private readonly sampleWindow: number;
  private readonly container: HTMLElement | null;
  private frameTimes: number[] = [];
  private latestInfo: RenderInfoLike | null = null;
  private latestQuality: PerfHudQualityInfo = {
    degradeStepIndex: 0,
    lastDegradeStepId: null,
  };
  private element: HTMLElement | null = null;
  private bodyElement: HTMLElement | null = null;
  private headerElement: HTMLElement | null = null;
  private summaryElement: HTMLElement | null = null;
  private expanded = true;
  private clickHandler: (() => void) | null = null;
  private enabledFlag: boolean;

  constructor(options: PerfHudOptions = {}) {
    this.sampleWindow = Math.max(1, Math.floor(options.sampleWindow ?? DEFAULT_SAMPLE_WINDOW));
    this.container = options.container ?? null;
    this.enabledFlag = options.enabled ?? true;
    if (this.enabledFlag) {
      this.ensureElement();
      this.updateText();
    }
  }

  get enabled(): boolean {
    return this.enabledFlag;
  }

  setEnabled(enabled: boolean): void {
    this.enabledFlag = enabled;
    if (enabled) {
      this.ensureElement();
      this.updateText();
    }
    if (this.element) {
      this.element.style.display = enabled ? 'block' : 'none';
    }
  }

  /** 每帧调用（在 renderer.render 之后，以便读取最新的 renderer.info）。 */
  recordFrame(
    frameMs: number,
    info: RenderInfoLike,
    quality: PerfHudQualityInfo,
  ): void {
    if (Number.isFinite(frameMs) && frameMs > 0) {
      this.frameTimes.push(frameMs);
      if (this.frameTimes.length > this.sampleWindow) {
        this.frameTimes.splice(0, this.frameTimes.length - this.sampleWindow);
      }
    }
    this.latestInfo = info;
    this.latestQuality = quality;
    if (this.enabledFlag) {
      this.updateText();
    }
  }

  getStats(): PerfHudStats {
    const fpsSorted = this.frameTimes
      .map((frameMs) => 1000 / frameMs)
      .sort((left, right) => left - right);
    const info = this.latestInfo;
    return {
      fpsP50: percentile(fpsSorted, 0.5),
      fpsP5: percentile(fpsSorted, 0.05),
      drawCalls: info?.render.calls ?? 0,
      triangles: info?.render.triangles ?? 0,
      geometries: info?.memory.geometries ?? 0,
      textures: info?.memory.textures ?? 0,
      degradeLevel: this.latestQuality.degradeStepIndex,
      degradeStepId: this.latestQuality.lastDegradeStepId,
      sampleCount: fpsSorted.length,
    };
  }

  /** 返回浮窗 DOM（无 DOM 环境或未启用时为 null）。 */
  getElement(): HTMLElement | null {
    return this.element;
  }

  dispose(): void {
    if (this.element && this.clickHandler && typeof this.element.removeEventListener === 'function') {
      this.element.removeEventListener('click', this.clickHandler);
    }
    if (this.element?.parentElement) {
      this.element.parentElement.removeChild(this.element);
    }
    this.element = null;
    this.bodyElement = null;
    this.headerElement = null;
    this.summaryElement = null;
    this.clickHandler = null;
    this.frameTimes = [];
    this.latestInfo = null;
  }

  private ensureElement(): void {
    if (this.element) return;
    if (typeof document === 'undefined') return;
    const element = document.createElement('div');
    element.setAttribute('data-island-perf-hud', 'true');
    element.setAttribute('title', '性能监控：点击折叠 / 展开');
    element.style.cssText = [
      'position:fixed',
      'top:64px',
      'right:12px',
      'left:auto',
      'z-index:9',
      'min-width:172px',
      'max-width:294px',
      'padding:7px 10px 8px',
      'border-radius:12px',
      'background:rgba(255,255,255,0.82)',
      'color:#0d0d0d',
      'border:1px solid rgba(13,13,13,0.08)',
      'box-shadow:0 4px 14px rgba(31,60,90,0.12)',
      'backdrop-filter:blur(8px)',
      'font:11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace',
      'pointer-events:auto',
      'cursor:pointer',
      'user-select:none',
      'white-space:pre',
      'text-align:left',
    ].join(';');
    const parent = this.container ?? document.body;
    parent.appendChild(element);
    this.element = element;

    // 真实 DOM 才构建可折叠结构；单元测试的 FakeElement 只支持 textContent/styles。
    if (typeof (element as HTMLElement).appendChild === 'function') {
      const header = document.createElement('div');
      header.setAttribute('data-island-perf-header', 'true');
      header.textContent = '性能 ▾';
      header.style.cssText = 'font:600 10px/1.3 system-ui,sans-serif;color:#5c6b7a;letter-spacing:0.04em;margin-bottom:3px;';
      const body = document.createElement('div');
      body.setAttribute('data-island-perf-body', 'true');
      body.style.cssText = 'white-space:pre;';
      element.appendChild(header);
      element.appendChild(body);
      this.headerElement = header;
      this.bodyElement = body;
      this.clickHandler = () => {
        this.setExpanded(!this.expanded);
      };
      if (typeof element.addEventListener === 'function') {
        element.addEventListener('click', this.clickHandler);
      }
    }
  }

  /** 折叠/展开性能面板（默认展开，点击面板任意位置切换）。 */
  setExpanded(expanded: boolean): void {
    this.expanded = expanded;
    if (this.headerElement) {
      this.headerElement.textContent = expanded ? '性能 ▾' : '性能 ▸';
    }
    if (this.bodyElement) {
      this.bodyElement.style.display = expanded ? 'block' : 'none';
    }
    if (this.summaryElement && this.summaryElement.parentElement) {
      this.summaryElement.parentElement.removeChild(this.summaryElement);
    }
    this.summaryElement = null;
    if (!expanded && this.element && this.bodyElement) {
      const stats = this.getStats();
      const summary = document.createElement('div');
      summary.setAttribute('data-island-perf-summary', 'true');
      summary.textContent = `FPS ${stats.fpsP50.toFixed(1)} · DC ${stats.drawCalls} · Tris ${stats.triangles}`;
      summary.style.cssText = 'white-space:nowrap;';
      this.element.appendChild(summary);
      this.summaryElement = summary;
    } else if (expanded) {
      this.updateText();
    }
  }

  private updateText(): void {
    if (!this.element) return;
    const stats = this.getStats();
    const degradeLabel =
      stats.degradeStepId !== null
        ? `${stats.degradeLevel} (${stats.degradeStepId})`
        : String(stats.degradeLevel);
    const text =
      `FPS p50 ${stats.fpsP50.toFixed(1)} / p5 ${stats.fpsP5.toFixed(1)}\n` +
      `DC ${stats.drawCalls} | Tris ${stats.triangles} | Geo ${stats.geometries} | Tex ${stats.textures}\n` +
      `Degrade ${degradeLabel}`;
    if (this.bodyElement) {
      this.bodyElement.textContent = text;
      if (this.summaryElement) {
        this.summaryElement.textContent = `FPS ${stats.fpsP50.toFixed(1)} · DC ${stats.drawCalls} · Tris ${stats.triangles}`;
      }
    } else {
      this.element.textContent = text;
    }
  }
}
