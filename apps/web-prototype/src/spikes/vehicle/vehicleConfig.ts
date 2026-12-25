/**
 * T16 轮式载具 Spike 参数集中配置。
 *
 * 说明：主线参数按护栏存于 packages/content/*.json；本 Spike 不修改 packages/content，
 * 为保证隔离与可复现，全部可调参数集中在当前文件（报告“参数表”与此一致），
 * 后续若立项迁移，可按同名分组导出为 content JSON。
 */

export const STEP_RATE_OPTIONS_HZ = [30, 60, 120] as const;
export type StepRateHz = (typeof STEP_RATE_OPTIONS_HZ)[number];
export const DEFAULT_STEP_RATE_HZ: StepRateHz = 60;

export const VEHICLE_TUNING = {
  gravity: -9.81,
  /** 底盘（车体原点在底盘几何中心）。 */
  chassis: {
    halfExtents: { x: 0.86, y: 0.32, z: 1.6 },
    mass: 180,
    linearDamping: 0.06,
    angularDamping: 0.55,
    ccdEnabled: true,
    friction: 0.45,
    restitution: 0.05,
  },
  /** 4 轮射线悬挂。轮序：0 左前、1 右前、2 左后、3 右后。 */
  wheels: {
    connection: { x: 0.84, y: -0.06, zFront: 1.12, zRear: -1.12 },
    direction: { x: 0, y: -1, z: 0 },
    /** 车头为 +Z：axle = (-1,0,0) 时 wheelForward = axle × direction = +Z（已实测验证）。 */
    axle: { x: -1, y: 0, z: 0 },
    suspensionRestLength: 0.3,
    radius: 0.34,
    maxSuspensionTravel: 0.26,
    suspensionStiffness: 34,
    suspensionCompression: 2.4,
    suspensionRelaxation: 3.0,
    maxSuspensionForce: 100000,
    frictionSlip: 2.15,
    sideFrictionStiffness: 0.9,
    /** 前/后轮驱动力分配（4WD，偏后驱以贴近越野车手感）。 */
    driveBiasFront: 0.42,
    driveBiasRear: 0.58,
  },
  /** 动力/转向/制动（Arcade 向，面向 6–10 岁儿童：起步柔和、极速可控、转向自动回正）。 */
  drive: {
    engineForceMax: 600,
    reverseForceMax: 400,
    /** 电子限速（油门随速度线性衰减，避免无界加速与高速失稳）。 */
    maxSpeedMps: 12.0,
    reverseMaxSpeedMps: 4.5,
    /** 与当前前进方向相反的输入视为刹车。 */
    brakeForce: 4.8,
    handbrakeForce: 7.0,
    idleBrake: 0.35,
    maxSteerRad: 0.5,
    steerRate: 9.0,
    steerReturnRate: 12.0,
    /** 速度越高转向角越小，避免高速甩尾。 */
    steerSpeedFalloff: 0.55,
    steerFalloffSpeedRef: 11,
    /** 与前进方向相反的输入在 |speed| 小于该值时改为倒车。 */
    reverseEngageSpeed: 0.7,
  },
  /**
   * 滞空姿态辅助（Arcade 防翻）：四轮全部离地时用 PD 力矩把车身姿态缓慢拉回水平
   * （保留 yaw，不改变水平速度），避免射线悬挂“前轮离地、后轮推尾”导致落地栽头。
   */
  airAssist: {
    enabled: true,
    /** 每弧度倾角的回正力矩（N·m/rad）。 */
    torquePerRad: 900,
    /** 角速度阻尼（N·m·s/rad）。 */
    angularDamping: 260,
    /** 水平速度低于该值时不介入（m/s）。 */
    minSpeedMps: 1.0,
    /** yaw 轴角速度阻尼系数（相对值，轻阻尼避免空中转向发木）。 */
    yawDampingScale: 0.25,
  },
  /** 世界边界/失控判定。 */
  bounds: {
    killY: -6,
    maxX: 58,
    minZ: -48,
    maxZ: 88,
  },
  /** 自动扶正/泡泡救援（与 vehicleRecovery.ts 默认值一致，集中在此便于 HUD/报告引用）。 */
  recovery: {
    tiltEnterDeg: 65,
    tiltExitDeg: 60,
    tiltSustainSec: 1.5,
    rescueSustainSec: 4.0,
    stuckSpeedThreshold: 0.25,
    stuckAngularThreshold: 0.6,
    moveExitSpeedThreshold: 0.5,
    autoRightDurationSec: 0.6,
    autoRightLiftM: 0.35,
    rescueDurationSec: 0.6,
    rescueBounceHeightM: 1.1,
    cooldownSec: 0.8,
    maxStepSec: 0.1,
  },
  /** 相机独立阻尼跟随（不与主线 OrbitFollowCamera 共用）。 */
  camera: {
    fovDeg: 55,
    near: 0.1,
    far: 260,
    /** 相机相对车体的后上方偏移（跟随平滑后的车头 yaw）。 */
    offsetBackM: 8.2,
    offsetHeightM: 4.1,
    lookAheadM: 1.6,
    lookHeightM: 1.0,
    /** 指数平滑速率：1 - exp(-rate * dt)，与帧率无关。 */
    yawFollowRate: 3.2,
    positionFollowRate: 5.5,
    lookFollowRate: 7.5,
    minHeightAboveGroundM: 1.1,
  },
} as const;

/**
 * 由车轮几何推导出的静止质心离地高度：
 * 车轮触地时 h = 轮半径 + 悬架长度 - 连接点局部 y（连接点在质心下方，y 为负）。
 * 悬架静压缩约 0.068m，这里取 0.04m 预估沉降，扶正/救援/重置落点再额外 +0.02m 自然落稳。
 */
export function computeRestCenterHeight(): number {
  const { wheels } = VEHICLE_TUNING;
  return wheels.radius + wheels.suspensionRestLength - wheels.connection.y - 0.04;
}
