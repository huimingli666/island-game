/**
 * T16 实测指标采集器（纯数组/数学，无引擎依赖，可在 Node 与浏览器共用）。
 * - 物理步：step 全流程耗时、world.step 耗时、updateVehicle 耗时、4 轮触地、悬挂行程、速度/倾角峰值；
 * - 渲染帧：相机与渲染车体的二阶差分抖动（仅用于报告“抖动指标”，非严格帧时间分析）。
 */

export interface StepSample {
  /** step() 全流程耗时（ms）：遥测读取 + updateVehicle/位姿覆盖 + world.step。 */
  stepMs: number;
  /** 仅 world.step() 耗时（ms）。 */
  worldStepMs: number;
  /** 控制/updateVehicle/位姿覆盖耗时（ms）。 */
  controlMs: number;
  /** 0..4 触地车轮数。 */
  contactCount: number;
  wheelsInContact: boolean[];
  /** 4 轮悬挂长度（m）。 */
  suspension: number[];
  speedMps: number;
  tiltDeg: number;
}

export interface MetricsSummary {
  steps: number;
  stepMsAvg: number;
  stepMsP95: number;
  stepMsMax: number;
  worldStepMsAvg: number;
  worldStepMsP95: number;
  worldStepMsMax: number;
  controlMsAvg: number;
  controlMsMax: number;
  /** 各轮触地率（0..1）。 */
  wheelContactRate: number[];
  /** 四轮同时触地步数占比（0..1）。 */
  allWheelsContactRate: number;
  avgContactsPerStep: number;
  suspensionMinM: number[];
  suspensionMaxM: number[];
  suspensionMeanM: number[];
  maxSpeedMps: number;
  maxTiltDeg: number;
}

export interface FrameJitterSummary {
  frames: number;
  cameraJitterRmsM: number;
  cameraJitterMaxM: number;
  carJitterRmsM: number;
  carJitterMaxM: number;
}

const MAX_STEPS = 40000;
const MAX_FRAMES = 4000;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function round(value: number, digits = 4): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export class VehicleMetrics {
  private samples: StepSample[] = [];
  private frameCam: [number, number, number][] = [];
  private frameCar: [number, number, number][] = [];
  private camD2: number[] = [];
  private carD2: number[] = [];

  recordStep(sample: StepSample): void {
    this.samples.push(sample);
    if (this.samples.length > MAX_STEPS) this.samples.shift();
  }

  reset(): void {
    this.samples = [];
    this.resetFrames();
  }

  get stepCount(): number {
    return this.samples.length;
  }

  /** 记录一帧渲染：相机世界坐标与渲染车体世界坐标（仅保留最近 3 帧计算二阶差分）。 */
  recordFrame(cameraPos: [number, number, number], carPos: [number, number, number]): void {
    this.frameCam.push(cameraPos);
    this.frameCar.push(carPos);
    if (this.frameCam.length > 3) this.frameCam.shift();
    if (this.frameCar.length > 3) this.frameCar.shift();
    if (this.frameCam.length === 3) {
      this.camD2.push(d2Magnitude(this.frameCam[0]!, this.frameCam[1]!, this.frameCam[2]!));
    }
    if (this.frameCar.length === 3) {
      this.carD2.push(d2Magnitude(this.frameCar[0]!, this.frameCar[1]!, this.frameCar[2]!));
    }
    if (this.camD2.length > MAX_FRAMES) this.camD2.shift();
    if (this.carD2.length > MAX_FRAMES) this.carD2.shift();
  }

  resetFrames(): void {
    this.frameCam = [];
    this.frameCar = [];
    this.camD2 = [];
    this.carD2 = [];
  }

  frameSummary(): FrameJitterSummary {
    return {
      frames: this.camD2.length,
      cameraJitterRmsM: round(rms(this.camD2), 5),
      cameraJitterMaxM: round(maxOf(this.camD2), 5),
      carJitterRmsM: round(rms(this.carD2), 5),
      carJitterMaxM: round(maxOf(this.carD2), 5),
    };
  }

  summary(): MetricsSummary {
    const n = this.samples.length;
    if (n === 0) {
      return {
        steps: 0,
        stepMsAvg: 0,
        stepMsP95: 0,
        stepMsMax: 0,
        worldStepMsAvg: 0,
        worldStepMsP95: 0,
        worldStepMsMax: 0,
        controlMsAvg: 0,
        controlMsMax: 0,
        wheelContactRate: [0, 0, 0, 0],
        allWheelsContactRate: 0,
        avgContactsPerStep: 0,
        suspensionMinM: [0, 0, 0, 0],
        suspensionMaxM: [0, 0, 0, 0],
        suspensionMeanM: [0, 0, 0, 0],
        maxSpeedMps: 0,
        maxTiltDeg: 0,
      };
    }
    const stepMs: number[] = [];
    const worldMs: number[] = [];
    let controlSum = 0;
    let controlMax = 0;
    let contactSum = 0;
    let allContactSteps = 0;
    const wheelContact = [0, 0, 0, 0];
    const suspSum = [0, 0, 0, 0];
    const suspMin = [Infinity, Infinity, Infinity, Infinity];
    const suspMax = [-Infinity, -Infinity, -Infinity, -Infinity];
    let maxSpeed = 0;
    let maxTilt = 0;

    for (const s of this.samples) {
      stepMs.push(s.stepMs);
      worldMs.push(s.worldStepMs);
      controlSum += s.controlMs;
      if (s.controlMs > controlMax) controlMax = s.controlMs;
      contactSum += s.contactCount;
      if (s.contactCount >= 4) allContactSteps += 1;
      if (s.speedMps > maxSpeed) maxSpeed = s.speedMps;
      if (s.tiltDeg > maxTilt) maxTilt = s.tiltDeg;
      for (let i = 0; i < 4; i += 1) {
        if (s.wheelsInContact[i]) wheelContact[i] = (wheelContact[i] ?? 0) + 1;
        const len = s.suspension[i] ?? 0;
        suspSum[i] = (suspSum[i] ?? 0) + len;
        if (len < (suspMin[i] ?? Infinity)) suspMin[i] = len;
        if (len > (suspMax[i] ?? -Infinity)) suspMax[i] = len;
      }
    }
    const sortedStep = [...stepMs].sort((a, b) => a - b);
    const sortedWorld = [...worldMs].sort((a, b) => a - b);
    return {
      steps: n,
      stepMsAvg: round(mean(stepMs), 4),
      stepMsP95: round(percentile(sortedStep, 95), 4),
      stepMsMax: round(maxOf(stepMs), 4),
      worldStepMsAvg: round(mean(worldMs), 4),
      worldStepMsP95: round(percentile(sortedWorld, 95), 4),
      worldStepMsMax: round(maxOf(worldMs), 4),
      controlMsAvg: round(controlSum / n, 4),
      controlMsMax: round(controlMax, 4),
      wheelContactRate: wheelContact.map((count) => round((count ?? 0) / n, 4)),
      allWheelsContactRate: round(allContactSteps / n, 4),
      avgContactsPerStep: round(contactSum / n, 3),
      suspensionMinM: suspMin.map((v) => round(Number.isFinite(v) ? v : 0, 4)),
      suspensionMaxM: suspMax.map((v) => round(Number.isFinite(v) ? v : 0, 4)),
      suspensionMeanM: suspSum.map((v) => round((v ?? 0) / n, 4)),
      maxSpeedMps: round(maxSpeed, 3),
      maxTiltDeg: round(maxTilt, 2),
    };
  }
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function maxOf(values: number[]): number {
  let max = 0;
  for (const v of values) if (v > max) max = v;
  return max;
}

function rms(values: number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v * v;
  return Math.sqrt(sum / values.length);
}

function d2Magnitude(
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
): number {
  const x = c[0] - 2 * b[0] + a[0];
  const y = c[1] - 2 * b[1] + a[1];
  const z = c[2] - 2 * b[2] + a[2];
  return Math.sqrt(x * x + y * y + z * z);
}
