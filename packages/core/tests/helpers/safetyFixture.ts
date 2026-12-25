import {
  parseSafetyThresholds,
  type SafetyThresholdsConfig,
} from '../../src/states/safetyConfig';
import { loadContentJson } from './repoFiles';

let cached: Promise<SafetyThresholdsConfig> | null = null;

/** 读取真实 packages/content/config/safety_thresholds.json 并解析为类型化配置。 */
export function loadSafetyThresholds(): Promise<SafetyThresholdsConfig> {
  if (!cached) {
    cached = loadContentJson<unknown>('config/safety_thresholds.json').then((raw) =>
      parseSafetyThresholds(raw),
    );
  }
  return cached;
}
