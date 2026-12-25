/**
 * 水域安全状态（TDD V1.0 / V1.1 1:1 枚举）。
 * S0_Safe < 0.6m；S1_Buoy 0.6–0.9m；S2_Warn 0.9–1.3m 且无装备；
 * S3_Rescue >= 1.3m 且无装备；hasDivingGear 豁免 S2 / S3。
 */
export enum SafetyState {
  S0_Safe = 0,
  S1_Buoy = 1,
  S2_Warn = 2,
  S3_Rescue = 3,
}
