/**
 * T16 Rapier 轮式载具 Spike 公共入口。
 * 主控接入：在 App.vue 以懒加载方式导入 mountVehicleSpike，并在容器卸载时调用 handle.dispose()。
 */
export {
  mountVehicleSpike,
  type VehicleSpikeHandle,
  type VehicleSpikeDebug,
  type SpikeSnapshot,
} from './mountVehicleSpike';
export { VEHICLE_TUNING, STEP_RATE_OPTIONS_HZ, DEFAULT_STEP_RATE_HZ, computeRestCenterHeight } from './vehicleConfig';
export { TERRAIN, makeRamp } from './terrain';
export {
  VehiclePhysics,
  initRapierVehicle,
  quatFromYaw,
  quatRotateVec,
  quatSlerp,
  type VehicleTelemetry,
  type VehicleInput,
  type VehiclePose,
} from './vehiclePhysics';
export { VehicleMetrics } from './vehicleMetrics';
export {
  VehicleRecovery,
  DEFAULT_RECOVERY_CONFIG,
  pickNearestSafePointIndex,
  tiltDegFromUpY,
  easeInOutCubic,
  type RecoveryEvent,
  type RecoveryPhase,
  type RecoverySnapshot,
  type SafePoint,
  type VehicleRecoveryConfig,
} from './vehicleRecovery';
export { runVehicleBenchmark, type BenchmarkReport, type BenchmarkEnvironment } from './vehicleBenchmark';
export { VehicleScene } from './vehicleScene';
