# T16 · Rapier `DynamicRayCastVehicleController` 轮式载具预研报告

- **任务**：Phase A / T16（独立 Spike，不阻塞主线验收）
- **输入规格**：`phase_a_dev_plan.md` 第 2 节护栏 + T16 任务卡；TDD V1.1 第 3 章相关段落；GDD V1.3「平板优先极简触控与防卡死规范」
- **实现位置**：`apps/web-prototype/src/spikes/vehicle/`（隔离目录，不修改主线任何模块）
- **实测日期**：2026-12-24（Asia/Shanghai）
- **版本**：Rapier `@dimforge/rapier3d-compat@0.21.0`；Three.js `three@^0.170.0`；Vite 6.4.6
- **状态**：实现完成，全部单测/集成测试/类型检查/隔离构建通过；浏览器端到端验证通过（headless Chrome + SwiftShader 软件渲染）；**真机平板、蓝牙手柄、儿童试玩未测（表中标 `null`）**

---

## 0. 结论先行（TL;DR）

1. **是否纳入 V1.0：不建议将本 Spike 合入 V1.0 主线 / 首屏 / 主线验收。建议保留为独立 Spike 与技术基线（POC），待 V1.0 轮式载具正式立项后再决定是否采用。**
   - 依据：plan T16 禁止事项（"严禁将该 Spike 代码直接合入主线正式验收路径，除非第 8 周后另行立项"）与 TDD V1.1 范围（V0.5 仅做 Spike，越野车/消防车/拖拉机属 V1.0/V2.0/V3.0）；且当前缺失真机平板性能、蓝牙手柄、儿童试玩三类关键数据（均 `null`），不满足把载具纳入验收的量化门禁。
   - 隔离已实测确认：`vite build` 产物（`/tmp/island-vehicle-build`）中 `mountVehicleSpike / __vehicleSpike / vspike-root / T16 · 独立 Spike / vehicleRecovery / vehicleConfig` 等字符串均 **0 命中**；仅 Rapier 库自带的 `DynamicRayCastVehicleController` 类名出现 1 次（来自主线既有 Rapier 依赖，与本 Spike 无关）。
2. **技术可行性结论：可行，达到"可支撑原型/儿童向 Arcade 载具"的水平，但依赖 3 项必须保留的辅助设计。**
   - 实测支持：60Hz 物理步 `step()`（遥测 + `updateVehicle`/位姿覆盖 + `world.step`）在 headless Chrome（SwiftShader）下平均 **0.065–0.070 ms**、P95 **0.1–0.2 ms**、最大 **0.3–2.3 ms**（含偶发 GC 毛刺），占 60fps 帧预算（16.67ms）不足 0.5%。
   - 平地巡航（60Hz，6s）：四轮触地率 **100%**，垂直抖动峰峰值 **2.66 mm**、二阶差分 RMS **0.014 mm**，横向漂移 **0.000 mm**，末速 **10.56 m/s**。
   - 恢复链路按规格精确触发：倾角 >65° 持续 **1.500 s** 触发自动扶正，扶正 **0.600 s**，冷却 **0.800 s**，结束倾角 **0°**、四轮触地；侧翻/卡死 **4.000 s** 触发泡泡救援，回弹 **0.600 s**，最近安全点落点误差 **0.000 m**，结束倾角 **0°**（卡死场景 0.02°）。
3. **必须保留的 3 项辅助设计（不是"可选项"）**：
   - **滞空姿态辅助 `airAssist`**：未加辅助时，射线悬挂在跳台处"前轮先离地、后轮推尾"会让车头俯冲并在空中持续低头（Node 实测俯仰角从 +15° 掉到 −65°，落地栽头翻滚）；加入滞空 PD 回正后，赛道实测最大倾角 19.45°–34.1°，三种步长下均四轮着地、末倾角 0.22°–0.24°。
   - **自动扶正 + 泡泡救援状态机**（`vehicleRecovery.ts`，纯逻辑、可 1:1 翻译 C#）。
   - **固定 60Hz 物理步 + 渲染插值**：30Hz 下跳台滞空结果对出发前的静置状态敏感（同一脚本静置 0.3s：滞空 0.30s、11s 末 z=52.13；不静置：滞空 0.80s、z=72.66；60/120Hz 均正常直立落地且无救援事件）。30Hz 不作为推荐档位，仅保留为步长独立性对照档。
4. **不能据此宣称的内容**：真机平板帧率/发热/内存、蓝牙手柄手感、触控真机体验、儿童"上手 1 分钟 / 不吓人"感受、Unity WheelCollider 的对比性能数据。以上均未测，见 §5.7 与 §8 人工补测清单。

---

## 1. 目标与范围

### 1.1 目标
- 在隔离目录/隔离页面内，用原生 Three.js + Rapier 0.21 `DynamicRayCastVehicleController` 搭建可独立驾驶的白盒复古越野车测试台；
- 验证四轮射线悬挂过坡、坡顶凸起、跳台滞空与落地、转向阻尼与制动；
- 实现并验证：倾角 >65° 持续 1.5s 自动扶正、侧翻/卡死持续 4s 泡泡救援回最近安全点（0.6s 平滑回弹）；
- 产出真实可复现的量化数据（步耗时、抖动、触地率、悬挂行程、步长稳定性、恢复时序）与明确 V1.0 结论。

### 1.2 非目标 / 边界
- 不修改 `App.vue`、`main.ts`、`index.html`、`vite.config.ts`、`package.json`、`pnpm-lock.yaml`、`tsconfig*`、`packages/**`、`src/ui/**`、`src/audio/**`、`src/render/**`、`src/scene/**`、`src/gameplay/**`、`src/physics/**`、`src/camera/**`、`src/input/**`、`src/spikes/voice/**`、`tests/**`；
- 不新增 npm 依赖；不改主线相机（`OrbitFollowCamera`）、场景、物理封装；
- 不做正式载具美术/音效/手柄/多人；
- 渲染锁定 `WebGLRenderer`；不引入 R3F/TresJS。

---

## 2. 架构与实现

### 2.1 文件清单（均在允许边界内）

| 文件（绝对路径） | 职责 |
|---|---|
| `/Users/lihuiming/李慧明/益智游戏/apps/web-prototype/src/spikes/vehicle/vehicleRecovery.ts` | **纯逻辑**恢复状态机：倾角/卡死计时、迟滞防抖、自动扶正/泡泡救援阶段与进度、事件、最近安全点选择、缓动/倾角工具（零 Three.js / 零 Rapier / 零 DOM） |
| `.../vehicleRecovery.test.ts` | 24 条单测：65° 阈值、1.5s/4s/0.6s 时序、60°–65° 迟滞、松油门/移动清零、卡死死区、跌出边界、扶正失败由救援接管、救援优先于扶正、reset、大步长限幅、非法输入、**30/60/120Hz 独立性**、安全点选择 |
| `.../vehicleConfig.ts` | 全部可调参数集中配置（底盘、四轮悬挂、动力/制动/转向、电子限速、滞空辅助、边界、恢复、相机） |
| `.../terrain.ts` | 测试地形纯数据（与渲染/碰撞共用同一份）：平地、上坡、坡顶平台、凸起、跳台、落地区、卡死测试墙、4 个安全点 |
| `.../vehiclePhysics.ts` | Rapier 物理层：World + 静态地形碰撞体 + 底盘刚体 + `DynamicRayCastVehicleController` 四轮 + 位姿覆盖（自动扶正/救援）+ 滞空辅助 + 遥测 + 前后步插值快照；**不依赖 Three.js/DOM**，可在 Node 单测 |
| `.../vehiclePhysics.test.ts` | 12 条 Rapier 集成测试（Node + 真实 WASM 步进）：静置、驾驶/转向/手刹/倒车、过坡/凸起/跳台/落地、自动扶正、侧翻救援、卡死救援、30/60/120Hz 稳定性与步耗时、reset/dispose/插值/步长切换 |
| `.../vehicleMetrics.ts` | 步耗时（总/`world.step`/控制）、触地率、悬挂行程、峰值速度/倾角、渲染帧抖动记录与汇总（p95 等） |
| `.../followCameraRig.ts` | **独立**阻尼跟随相机数学（`1 - exp(-rate*dt)` 指数平滑、yaw 最短角、位置/注视点分别平滑、地面下限钳制）；零 Three.js 依赖，可在 Node 固定步长验证 |
| `.../followCameraRig.test.ts` | 4 条单测：yaw 提取、snap/静止无抖动、30/60/144fps 滞后与二阶差分抖动、地面下限 |
| `.../vehicleScene.ts` | Three.js 渲染层：WebGLRenderer、灯光/阴影、天空/云/山丘、地形网格、白盒复古越野车（约 30 个基础几何体 + 4 轮）、安全点环与标签、柔和泡泡与星屑、相机应用 |
| `.../mountVehicleSpike.ts` | 对外 `mountVehicleSpike(container)`：构建 DOM/HUD/按钮、键盘+触控输入、固定步循环与渲染插值、生命周期/dispose、`window.__vehicleSpike` 调试与基准 API |
| `.../vehicleBenchmark.ts` | 浏览器内量化基准（真实步进与计时）：平地/赛道 30-60-120Hz、自动扶正/侧翻救援/卡死救援时序、固定渲染步长相机跟随 |
| `.../index.ts` | 公共入口：导出 `mountVehicleSpike`、类型、物理/恢复/基准模块 |
| `.../dev.ts` + `.../dev.html` | 独立开发验证页（仅 Vite dev 可访问，不进入 `vite build` 入口；用于本次 Playwright 验证）。主控接入请用 `index.ts` 的 `mountVehicleSpike`，不要依赖 dev 页 |
| `.../tsconfig.vehicle.json` | 仅用于对 Spike 目录做隔离类型检查（`vue-tsc --noEmit -p src/spikes/vehicle/tsconfig.vehicle.json`） |

### 2.2 数据流

```
键盘/触控/调试输入 ──► VehiclePhysics.setInput()
                          │
                   固定步循环（默认 60Hz，可切 30/120）
                          ▼
   ┌──────────────── VehiclePhysics.step(dt=stepSec) ────────────────┐
   │ 1. 读步前遥测：倾角/速度/角速度/位置/触地 → VehicleRecovery.update │
   │ 2. 事件：autoRightStarted → 捕获起止位姿；rescueStarted → 捕获安全点 │
   │ 3. 阶段分支：                                                      │
   │    • driving/cooldown → 转向平滑 + 动力/制动 + updateVehicle(dt)    │
   │      + 滞空辅助（四轮离地且速度≥1m/s 时 PD 回正力矩冲量）           │
   │    • autoRighting → slerp(起→目标直立) + 抬升弧 + 归零速度         │
   │    • bubbleRescuing → 缓动位置/朝向 + 弹起弧 + 归零速度            │
   │ 4. world.step()（计时）→ 读步后遥测 → 写指标、插值快照             │
   └──────────────────────────────────────────────────────────────────┘
                          │
              getInterpolatedPose(alpha)
                          ▼
   VehicleScene.renderFrame(pose, telemetry, frameDt)
     ├─ 车体/四轮（悬挂长度、转向、滚动）
     ├─ 泡泡视觉（仅 bubbleRescuing：鼓起→收拢、星屑旋转、柔和粉彩）
     ├─ FollowCameraRig.update(pose, frameDt) → camera.position/lookAt
     └─ renderer.render()
                          ▼
   HUD（~14Hz）：速度、倾角、倾角/失控计时、4 轮触地+悬挂条、步耗时、步长/阶段、最近安全点、救援横幅
```

### 2.3 恢复状态机（`vehicleRecovery.ts`）

- 阶段：`driving → autoRighting → cooldown → driving`；`driving/autoRighting → bubbleRescuing → cooldown → driving`。
- 计时（秒，按 `dt` 累加，仅在 `driving/autoRighting` 累计；救援/冷却期间冻结）：
  - **倾角计时**：`tilt > 65°` 累计；`60° ≤ tilt ≤ 65°` 保持（迟滞死区）；`tilt < 60°` 清零；≥ 1.5s 且 `autoRightEnabled` → `autoRighting`。
  - **失控计时**：`outOfBounds || tilt > 65° || (driveIntent && speed < 0.25 && angularSpeed < 0.6)` 累计；未倾斜时 `speed ≥ 0.5` 或松开油门且不在死区 → 清零；`speed ∈ [0.25, 0.5)` 且仍给油 → 死区保持；≥ 4.0s → `bubbleRescuing`（救援优先于同一步的自动扶正）。
  - 触发原因：`outOfBounds` > `rollover`（当前倾角 >65°）> `stuck`。
- 自动扶正：触发时捕获起点位姿、向下射线求地面高度、用当前车头水平朝向（车头接近竖直时退回最近稳定 yaw）计算目标直立四元数与目标位置；0.6s 内用 `easeInOutCubic` 对位置/朝向插值，叠加 `sin(πt) × 0.35m` 抬升弧，每步归零线速度/角速度。结束时清倾角计时（不清失控计时——若仍失控则累计满 4s 交由泡泡救援），进入 0.8s 冷却。
- 泡泡救援：按 3D 距离选最近安全点（平局取小下标）；捕获起点位姿 → 目标安全点（地面高度 + 静态质心高 + 0.02m，朝向安全点 yaw）；0.6s 内位置/朝向 `easeInOutCubic` 插值，叠加 `sin(πt) × 1.1m` 回弹弧；每步归零速度；结束时清空全部计时并进入 0.8s 冷却。
- 手动 `reset()`：立即回到 `driving`，清空计时/事件/进度/安全点索引。
- 单步 `dt` 上限 0.1s（防切后台后一步跳过整段计时）；非有限输入不推进。
- 事件：`autoRightStarted / autoRightFinished / rescueStarted{reason,safePointIndex} / rescueFinished / cooldownFinished / reset`，均带 `atSec`（恢复时钟）。

### 2.4 测试地形与安全点

沿 +Z 方向（车头 +Z、上 +Y、右 +X）：

| 元素 | 位置/尺寸 | 说明 |
|---|---|---|
| 大地面 | x∈[-60,60], z∈[-50,90], 顶面 y=0 | 草地绿；左侧 x≈-25 为无障碍平地测试车道 |
| 减速带 ×2 | z=5.5（r=0.16m）、z=7.4（r=0.14m），轴向 X，长 8.4m | 圆柱上半露出地面，观察悬挂压缩/回弹 |
| 上坡 | z 9.8 → 22，y −0.06 → 2.0m，宽 9m | 坡度约 9.8°；低端略埋入地面消除接缝 |
| 坡顶平台 | z 22 → 30，顶面 y=2.0m，宽 9m | 含 3 个凸起：z=24.1(r=0.16)、25.3(r=0.12)、26.5(r=0.16) |
| 跳台 | z 29.8 → 34.6，y 1.94 → 3.15m，宽 7m | 坡度约 14.2°；下方为 y=0 地面，落地区 z≈38–50 |
| 卡死测试墙 | x∈[13,19], y∈[0,3.2], z∈[12.8,13.6] | 垂直墙；顶住并持续给油 4s 验证卡死救援 |
| 安全点 SP0 | (0, 0, 0) yaw 0 | 起点/重置点 |
| 安全点 SP1 | (0, 2.0, 28.4) yaw 0 | 坡顶平台 |
| 安全点 SP2 | (0, 0, 45) yaw 0 | 跳台落地区 |
| 安全点 SP3 | (16, 0, 7) yaw 0 | 卡死测试墙前 |

### 2.5 关键参数（`vehicleConfig.ts`，报告与代码同源）

| 分组 | 参数与取值 |
|---|---|
| 底盘 | 半尺寸 (0.86, 0.32, 1.6)m；质量 180kg；linearDamping 0.06；angularDamping 0.55；CCD 开；friction 0.45；restitution 0.05；不能休眠 |
| 四轮悬挂 | 连接点 (±0.84, −0.06, +1.12/−1.12)；方向 (0,−1,0)；axle (−1,0,0)；restLength 0.30m；半径 0.34m；maxTravel 0.26m；stiffness 34；compression 2.4；relaxation 3.0；maxForce 100000N；frictionSlip 2.15；sideFrictionStiffness 0.9；驱动偏置 前 0.42 / 后 0.58 |
| 动力/转向/制动 | engineForceMax 600（每轮再乘偏置与限速系数）；reverseForceMax 400；maxSpeed 12.0 m/s；reverseMax 4.5 m/s；brakeForce 4.8；handbrakeForce 7.0；idleBrake 0.35；maxSteer 0.5 rad；steerRate 9.0/s；steerReturnRate 12.0/s；速度转向衰减 0.55（参考 11 m/s）；反向输入在 |speed|<0.7 m/s 时转为倒车 |
| 滞空辅助 | 启用；torquePerRad 900 N·m/rad；angularDamping 260 N·m·s/rad；yaw 阻尼比例 0.25；minSpeed 1.0 m/s；仅四轮全部离地且非位姿覆盖阶段生效 |
| 恢复 | tiltEnter 65°；tiltExit 60°；tiltSustain 1.5s；rescueSustain 4.0s；stuckSpeed 0.25 m/s；stuckAngular 0.6 rad/s；moveExit 0.5 m/s；autoRight 0.6s / 抬升 0.35m；rescue 0.6s / 回弹 1.1m；cooldown 0.8s；maxStep 0.1s |
| 相机 | FOV 55°；后偏 8.2m、高 4.1m；前视 1.6m、视高 1.0m；yaw 速率 3.2；位置速率 5.5；注视点速率 7.5；离地最低 1.1m |
| 边界 | killY −6m；|x|>58；z<−48 或 z>88 |

坐标/API 说明：Rapier 0.21 的 `controller.indexForwardAxis` getter 默认返回 `0`，而 d.ts 中 setter 被错误声明为 `setIndexForwardAxis`（实测赋值可用、调用报错）。本实现**不依赖该属性**：车轮前向由 `axle × direction = (−1,0,0)×(0,−1,0) = +Z` 决定，引擎力/前向速度/转向符号均已实测验证；升级 Rapier 后需回归该项。

---

## 3. 实测环境（真实记录）

| 项 | 值 |
|---|---|
| 日期 | 2026-12-24（Asia/Shanghai） |
| 机器 | Intel Core i7-9750H（6 核 / 12 线程），16 GB 内存 |
| 操作系统 | macOS 15.8（Build 24H23） |
| 浏览器 | Google Chrome **159.0.8154.113**（Playwright `channel: 'chrome'`，**headless**） |
| 启动参数 | `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist --disable-gpu-sandbox` |
| WebGL | WebGL 2.0；`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`；vendor `Google Inc. (Google)` |
| 视口 / DPR | 1152×720，DPR 1 |
| 渲染负载（HUD 观测） | 157 draw calls，3,646 triangles；方向光阴影 1024² |
| 实时渲染帧率（headless SwiftShader） | **≈5.25 fps**（平地巡航 2.67s 仿真内 14 帧） |
| 页面入口 | `http://127.0.0.1:5178/src/spikes/vehicle/dev.html`（Vite dev） |

> **重要声明**：以上浏览器数据全部来自 **headless Chrome 的 SwiftShader 软件渲染**（无硬件 GPU 加速）。物理步耗时与固定渲染步长仿真数据可用于**横向比较与回归基线**；实时渲染帧率（≈5.25fps）与"实时帧抖动"**不代表真机/桌面硬件 GPU**。真机平板（iPad 9 / 骁龙 7 系）与桌面独显/核显均未测（`null`）。本文不做任何真机性能推断。

---

## 4. 实测数据

### 4.1 物理步耗时（浏览器内基准，真实计时）

口径：`step()` 全流程 = 遥测读取 + `VehicleRecovery.update` + 控制/`updateVehicle`（或位姿覆盖）+ `world.step()`；`world.step` 单独计时；`control` = 控制/位姿覆盖部分。每次场景先预热（落地 1s + 静置），再清零指标后连续运行。冷启动首步 WASM/JIT 耗时另见注。

**表 4-1a 平地巡航 6s（无障碍车道 x=−25，全油门直线）**

| 步长 | 步数 | step 平均 (ms) | step P95 (ms) | step 最大 (ms) | `world.step` 平均 | `world.step` P95 | `world.step` 最大 | 控制部分平均 |
|---|---|---|---|---|---|---|---|---|
| 30 Hz | 180 | 0.1083 | 0.2 | 1.5 | 0.0667 | 0.2 | 1.2 | 0.0078 |
| 60 Hz | 360 | **0.0647** | **0.1** | **0.3** | 0.0367 | 0.1 | 0.2 | 0.0108 |
| 120 Hz | 720 | 0.0592 | 0.1 | 1.0 | 0.0336 | 0.1 | 1.0 | 0.0097 |

**表 4-1b 整条赛道 11s（起点 → 减速带 → 上坡 → 坡顶凸起 → 跳台 → 落地直行）**

| 步长 | 步数 | step 平均 (ms) | step P95 (ms) | step 最大 (ms) | `world.step` 平均 | `world.step` P95 | `world.step` 最大 |
|---|---|---|---|---|---|---|---|
| 30 Hz | 330 | 0.1124 | 0.2 | 2.3 | 0.0709 | 0.2 | 2.1 |
| 60 Hz | 660 | **0.0700** | **0.2** | **2.1** | 0.0362 | 0.1 | 0.3 |
| 120 Hz | 1320 | 0.0639 | 0.1 | 1.4 | 0.0335 | 0.1 | 1.0 |

- 口径说明：计时为 `performance.now()` 包裹，分辨率受浏览器限制（0.1ms 档）；最大值包含偶发 JS GC/调度毛刺（1–2.3ms），P95 更能代表稳态。
- **冷启动**：测试页首帧观测到首个物理步约 **144.5 ms**（WASM 编译/JIT 一次成本）。挂载层在初始化时预热 36 步并清零指标，因此 HUD 首次显示为 avg **0.146 ms** / max **0.8 ms**，不含冷启动毛刺。真机冷启动时间需补测。
- 与 Node 交叉核对（`vitest`，非报告主数据）：60Hz 赛道 `step` 平均 0.122 ms / P95 0.296 ms / max 6.56 ms（含 GC 抖动），数量级与浏览器一致。

### 4.2 平地巡航稳定性、抖动、触地率与悬挂行程

**表 4-2a 抖动与稳定性（浏览器基准，6s，全油门直线，统计窗口为起步 0.5s 之后）**

| 步长 | 平均速度 (m/s) | 6s 末 z (m) | 末倾角 (°) | 垂直抖动峰峰值 (mm) | 垂直二阶差分 RMS (mm) | 横向偏移 (mm) | 四轮同时触地率 | 各轮触地率 |
|---|---|---|---|---|---|---|---|---|
| 30 Hz | 8.60 | 10.23 | 0.18 | 2.20 | 0.028 | 0.000 | 100% | 100% / 100% / 100% / 100% |
| 60 Hz | 8.58 | 10.03 | 0.18 | 2.66 | 0.014 | 0.000 | 100% | 100% / 100% / 100% / 100% |
| 120 Hz | 8.57 | 9.93 | 0.18 | 2.65 | 0.004 | 0.000 | 100% | 100% / 100% / 100% / 100% |

- 定义：垂直抖动峰峰值 = 统计窗口内 `max(y)−min(y)`；二阶差分 RMS = `sqrt(mean((y[i+1]−2y[i]+y[i−1])²))`，反映高频抖动；横向偏移 = `max|x−mean(x)|`（车头 yaw 恒 0，x 期望不变）。
- 三档步长末速差 < 0.03 m/s、6s 位移差 < 0.3 m（< 3%），平地稳态与步长无关。

**表 4-2b 平地悬挂行程（m，4 轮：左前 / 右前 / 左后 / 右后；标称静置长度 0.232 m，最大值受 maxTravel 限幅 0.300 m）**

| 步长 | 最小值 (FL/FR/RL/RR) | 最大值 (FL/FR/RL/RR) | 平均值 (FL/FR/RL/RR) |
|---|---|---|---|
| 30 Hz | 0.2401 / 0.2401 / 0.1984 / 0.1984 | 0.2826 / 0.2826 / 0.2800 / 0.2800 | 0.2469 / 0.2469 / 0.2275 / 0.2275 |
| 60 Hz | 0.2357 / 0.2357 / 0.1917 / 0.1917 | 0.2808 / 0.2808 / 0.2800 / 0.2800 | 0.2425 / 0.2425 / 0.2232 / 0.2232 |
| 120 Hz | 0.2335 / 0.2335 / 0.1885 / 0.1885 | 0.2802 / 0.2802 / 0.2800 / 0.2800 | 0.2403 / 0.2403 / 0.2210 / 0.2210 |

- 静置（Node 60Hz，2s 落地）：质心高度 0.632 m，四轮悬挂长度 0.232 m，单轮静载力 441 N（= 180×9.81/4，说明静载平衡正确）；加速时后悬压缩至 0.188–0.192m、前悬接近伸张，符合后驱偏置的载荷转移。

### 4.3 整条赛道：过坡 / 凸起 / 跳台 / 落地与步长稳定性

**表 4-3 赛道 11s 全油门（浏览器基准，出发前静置 0.3s；均无救援/自动扶正事件）**

| 步长 | 11s 末 z (m) | 最大速度 (m/s) | 最大倾角 (°) | 滞空时长 (s) | 四轮同触地率 | 各轮触地率 FL/FR/RL/RR | 悬挂最小 (m) FL/FR/RL/RR | 悬挂最大 (m) | 末倾角 (°) | 末触地轮数 |
|---|---|---|---|---|---|---|---|---|---|---|
| 30 Hz | 52.13 | 10.10 | 34.10 | 0.30 | 74.24% | 84.24 / 88.79 / 83.64 / 84.24% | 0.0892 / 0.0400 / 0.0712 / 0.0707 | 0.30（四轮） | 0.24 | 4 |
| 60 Hz | 72.62 | 10.24 | 19.45 | 0.82 | 81.06% | 86.67 / 86.52 / 87.12 / 87.58% | 0.0400（四轮） | 0.30（四轮） | 0.22 | 4 |
| 120 Hz | 69.78 | 10.09 | 23.88 | 0.70 | 80.61% | 87.95 / 88.03 / 87.58 / 86.36% | 0.0686 / 0.0671 / 0.0400 / 0.0400 | 0.30（四轮） | 0.24 | 4 |

- 赛道含两次滞空段（减速带/凸起造成的短暂离地 + 跳台 0.65–0.82s 滞空），因此四轮同触地率低于平地；四轮各自触地率 83.6%–88.8%，无单轮持续悬空。
- 悬挂行程覆盖 [0.040, 0.300] m（受 maxSuspensionTravel 0.26m 限幅）：平地压缩约 0.19–0.28m，跳台离地伸张至 0.30m，落地压缩触底 0.04m。落地冲击压缩到极限（0.04m），未出现底盘触地（末/落地后质心高度 0.63m）。
- **30Hz 敏感性（如实记录，确定性可复现）**：同一 11s 脚本，若出发前不等待 0.3s 静置（Node 测试口径），30/60/120Hz 的 11s 末 z 分别为 **72.66 / 63.21 / 64.17 m**，滞空 **0.80 / 0.73 / 0.65 s**，最大倾角 **28.3 / 22.2 / 28.6°**；三档均直立落地、无救援事件。可见：
  - 30Hz 的跳台离地时刻/姿态对初始悬挂微状态敏感（滞空 0.30s vs 0.80s、末位移相差约 20m），属于确定性动力学分岔，不是随机抖动；
  - 60Hz 与 120Hz 结果更接近（11s 末位移差 0.9–2.8m，< 4%；触地率差 0.45 个百分点）；
  - 因此本 Spike 推荐 **60Hz 固定步**（默认），120Hz 可选，30Hz 仅作步长独立性对照，不建议作为发布档位。

### 4.4 自动扶正与泡泡救援（真实物理步时序）

**表 4-4a 浏览器内基准（60Hz，`forceFlip` 翻转 180° 并抬高 0.6m，精确记录翻转时刻）**

| 场景 | 触发延迟 (s) | 阶段时长 (s) | 冷却 (s) | 安全点 / 原因 | 结束倾角 (°) | 结束触地轮数 | 结束高度 y (m) | 落点误差 (m) | 泡泡可见步数 |
|---|---|---|---|---|---|---|---|---|---|
| 自动扶正（默认开启） | **1.500** | **0.600** | 0.800 | — | 0.00 | 4 | 0.632 | — | — |
| 泡泡救援·侧翻（关闭自动扶正） | **4.000** | **0.600** | 0.800 | SP3「卡死测试墙前」/ rollover | 0.00 | 4 | 0.63（结束时 0.68→落稳 0.63） | **0.000** | 36 步（= 0.6s） |
| 泡泡救援·卡死（真实 W 顶墙，基准脚本） | 自给油起 **4.783**（含驶向墙约 0.78s） | **0.600** | — | SP3 / stuck | 0.02 | — | — | **0.000** | — |

**表 4-4b 浏览器端到端（真实键盘/按钮，headless Chrome SwiftShader；墙钟时间受 ≈5fps 软件渲染影响，时序取物理仿真时钟）**

| 场景 | 操作方式 | 观测结果 |
|---|---|---|
| 自动扶正 | 真实键盘 `F` → 翻转 180° | 翻转后 phase=driving、tilt=180°；约 1.5s 后进入 `autoRighting`，中途 snap：tilt=139.6°、progress=0.39、抬升中 y=0.67、横幅「🛠 正在自动扶正…」；结束：tilt=0°、y=0.632、4 轮触地、phase=driving（基准精确测得触发 1.500s / 时长 0.600s / 冷却 0.800s；E2E 从按键后快照起算显示 1.333s 为快照采样延迟，非时序偏差） |
| 关闭自动扶正 | 点击 HUD 按钮「自动扶正：开」 | 按钮文案变为「自动扶正：关」、`aria-pressed=false`、`autoRightEnabled=false` |
| 泡泡救援·侧翻 | 按钮关闭自动扶正 → 传送 (16,0,10) → `forceFlip` | 触发 **4.000s**、时长 **0.600s**、冷却 0.800s；`reason=rollover`、`safePointIndex=3`；中途 `bubbleVisible=true`、banner「🫧 泡泡救援中：正在轻轻回到「卡死测试墙前」…」、HUD phase=泡泡救援；结束位置 **(16.00, 0.63, 7.00)**，落点误差 **0.000 m**，tilt=0°，4 轮触地；结束后 `bubbleVisible=false` |
| 泡泡救援·卡死 | 真实键盘 `W` 从 (16,0,10) 顶住测试墙 | 给油后 **4.65s**（仿真时钟；≈0.65s 驶到墙 + 4.0s 卡死计时）触发；`reason=stuck`、`safePointIndex=3`、`bubbleVisible=true`、banner 同上；救援 0.600s；结束位置 **(16.00, 0.63, 7.00)**，tilt=0°；墙钟触发耗时 10.59s（SwiftShader 低帧率下的实时播放，非物理耗时） |
| 重置按钮 | 行驶后点击「↺ 重新开始」 | 位置 (0, 0.63, 0)、速度 0、tilt 0°、simTime 0.2s（已推进 0.2s 静置）、phase=driving |
| 重置快捷键 | `R` | 位置回到 (0, 0.63, 0)，速度 0，simTime 0.2s |

- 说明：侧翻救援与卡死救援共用同一状态机；默认开启自动扶正时，侧翻会在 1.5s 后被扶正（2.1s 完成），4s 救援主要覆盖"扶正无效/被卡住/跌出边界"与"顶墙卡死"等场景（状态机在扶正后保留失控计时，若仍失控则满 4s 由救援接管；测试 `vehicleRecovery.test.ts` 已覆盖该路径，Node 物理测试亦复现）。
- 泡泡视觉：半透明粉彩球（基础 opacity 0.26→0.44 随鼓起变化，最大半径约 2.05m×1.3）、白色柔光环、6 个粉彩星屑环绕；文案「🫧 泡泡救援中：正在轻轻回到「…」…」，无红色/警报音。**"是否不吓人"未经儿童试玩验证**。

### 4.5 相机独立阻尼跟随（固定渲染步长仿真）

口径：60Hz 物理 + 渲染帧率 30/60/144fps；平地车道 6s 全油门；`FollowCameraRig` 使用 `1 − exp(−rate·dt)`；相机偏移二阶差分 = (camPos−carPos) 的三帧二阶差分；理想刚性跟随机位 = 车后 8.2m、高 4.1m（按车头 yaw）。

**表 4-5 浏览器内基准（`vehicleBenchmark.ts` camera 分项，真实物理 + 纯数学相机）**

| 渲染帧率 | 帧数 | 相机偏移二阶差分 RMS (mm) | 偏移二阶差分最大 (mm) | 相机世界坐标二阶差分 RMS (mm) | 加速/行驶段最大水平滞后 (m) | 末帧水平滞后 (m) | 末速 (m/s) |
|---|---|---|---|---|---|---|---|
| 30 fps | 180 | 0.210 | 0.450 | 2.240 | 1.747 | 1.7466 | 10.56 |
| 60 fps | 360 | 0.055 | 0.125 | 0.569 | 1.830 | 1.8304 | 10.56 |
| 144 fps | 864 | 0.070 | 0.290 | 0.100 | 1.881 | 1.8806 | 10.56 |

- 滞后定义：当前相机水平位置与"按当前车头 yaw 的理想车后 8.2m 位置"的水平距离。10.56 m/s 匀速稳态滞后 ≈ v / positionFollowRate ≈ 1.82 m，是**指数平滑的固有速度滞后**（等效相机随速度略微拉远），三档帧率间最大差 **0.13 m**（约 7%），不存在"低帧率明显更飘"的帧率依赖问题。
- Node 相机单测（`followCameraRig.test.ts`）：0→10m/s 加速 3s 再匀速 2s，30/60/144fps 的加速末滞后 1.556 / 1.631 / 1.676 m，稳态滞后 1.657 / 1.736 / 1.784 m，偏移二阶差分 RMS 0.038 / 0.010 / 0.002 mm；车头原地 90° 阶跃转向后 1.5s，三档残余 yaw 误差均为 **0.0129 rad（0.74°）**、状态差 < 0.001 rad。
- 相机实现独立于主线 `OrbitFollowCamera`（未导入/未修改），含 yaw 最短角平滑、位置/注视点分别平滑、地面下限 1.1m；跟随物理层**插值后位姿**（先物理后渲染），避免 60Hz 物理 vs 显示器刷新率的抖动。
- 注意：headless SwiftShader 下实测渲染仅 ≈5.25fps，其"实时帧抖动"（二阶差分 0.12–0.17m）主要是低帧率大步长与截屏采样造成，**不作为抖动结论**；上表固定步长仿真才是可比较口径。

### 4.6 浏览器端到端交互验证（Playwright + 系统 Chrome）

环境：Playwright 1.66.1，`channel: 'chrome'`（系统 Chrome 159，未下载浏览器），headless；页面 `dev.html`。

| 验证项 | 操作 | 结果 |
|---|---|---|
| 页面加载 | `goto` → `waitForFunction(isReady)` | `data-ready="true"`；canvas 1152×720（HUD/title/controls 均存在）；初始 phase=driving、4 轮触地、倾角 0°、y=0.632、步长 60Hz、HUD 步耗时 avg 0.146 / max 0.800 ms；渲染 157 calls / 3,646 tris |
| 前进 | 真实键盘 `W` 1.75s 仿真 | z=6.77m、x=0.00、速度 4.02 m/s、倾角 2.51°、4 轮触地（经过 2 个减速带） |
| 重置键 | 真实键盘 `R` | 位置 (0, 0.63, 0)、速度 0、simTime 0.2s |
| 右转 | 真实键盘 `W` 加速到 4.99 m/s 后按住 `D` 0.7s | yaw 0° → **−27.9°**，x 0 → **−1.30m**（从车后视角向右），倾角 2.8°，4 轮触地 |
| 手刹 | 真实键盘 `Space` 1.4s | 速度 4.99 → **0.084 m/s**，倾角 2.73° |
| 自动扶正 | 真实键盘 `F`；HUD 按钮 | 见 §4.4b（触发横幅、中途扶正、最终 0°/4 轮触地/驾驶中） |
| 泡泡救援（侧翻/卡死） | 见 §4.4b | 触发 4.000s / 0.600s；落点 (16,0.63,7)；卡死 4.65s（给油起） |
| 重置按钮 | 点击「↺ 重新开始」 | 回到起点，速度 0，phase=driving |
| 步长选择 | 页面 `<select>` 120 → 30 → 60 | 快照 `stepHz` 120/30/60，HUD 显示「60 Hz」 |
| 卸载 dispose | `window.__vehicleSpike.dispose()` | 根节点/画布/样式表均移除（`hasRoot=false, hasCanvas=false, hasStyle=false`），`window.__vehicleSpike === undefined`，容器子节点数 0 |
| 错误监控 | 全程监听 | `pageErrors: []`；`consoleErrors: []`；`failedRequests: []`；仅 4 条 SwiftShader 警告「GPU stall due to ReadPixels」（截屏导致，非应用错误） |
| 基准运行 | `runVehicleBenchmark()`（页面内同步执行） | 预热 13.9ms；输出见 §4.1–4.5（原始 JSON 已在验证后清理，数据见本报告） |

### 4.7 真机 / 手柄字段（如实标 `null`）

| 指标 | 值 | 原因 |
|---|---|---|
| iPad 第 9 代 Safari：帧率 / 物理步耗时 / 热降频 / 内存 | `null` | 本次仅 headless Chrome + SwiftShader 软件渲染，未连接真机 |
| 骁龙 7 系安卓平板：同上 | `null` | 未测 |
| 桌面硬件 GPU（非 SwiftShader）帧率与步耗时 | `null` | 未在硬件 GPU 下运行浏览器 |
| 蓝牙手柄：配对、摇杆死区/映射、扳机手刹 | `null` | 未实现也未测（当前仅键盘 + 屏幕触控按钮） |
| 触控多点操作真机体验 | `null` | 触控按钮已实现但未在真机触摸屏验证 |
| 儿童试玩（1 分钟上手率、泡泡是否不吓人、自动扶正是否困惑） | `null` | 未组织试玩 |

---

## 5. 与 Unity `WheelCollider`（路径 U）射线悬挂对比

> 说明：Rapier 列为**本 Spike 实测**；Unity 列为**文档/经验定性对比，本次未在 Unity 中实测**，故不列 Unity 性能数值。

| 维度 | Rapier 0.21 `DynamicRayCastVehicleController`（本 Spike 实测） | Unity `WheelCollider`（路径 U 规格，未实测） | 迁移/风险提示 |
|---|---|---|---|
| 模型 | 单射线 + 弹簧阻尼（每轮 `suspensionStiffness / Compression / Relaxation / maxTravel / maxForce / radius / direction / axle`） | 单射线 + 弹簧阻尼（`suspensionDistance`、`spring`、`damper`、`targetPosition`、`radius`、`center`） | 概念同源，参数可映射；单位/量纲不同，数值不能照搬，需重新调参 |
| 驱动/制动/转向 | 逐轮 `engineForce`（N）/`brake`（冲量限幅）/`steering`（rad）；本 Spike 4WD 偏后驱 + 电子限速 + 反向输入转刹车 | `motorTorque`（N·m）/`brakeTorque`（N·m）/`steerAngle`（°） | 力 vs 扭矩需按轮半径换算；转向角速度/回正/限速需自写 |
| 遥测 | `wheelIsInContact / suspensionLength / suspensionForce / contactPoint / contactNormal / forwardImpulse / sideImpulse / rotation` + `currentVehicleSpeed` | `GetGroundHit`（point/normal/force）、`rpm`、`GetWorldPose`、滑移/侧滑（forward/side friction curve） | Rapier 遥测足够 HUD、落地判定与救援；Unity 侧向滑移/轮胎曲线更成熟 |
| 抗侧翻/滞空 | **无内置**；本 Spike 自研 `airAssist`（滞空 PD）+ 自动扶正 + 泡泡救援。未加 `airAssist` 时跳台落地翻滚（Node 实测俯仰 −65° 栽头）；加入后赛道最大倾角 19–34°，三档步长均直立落地 | **无内置**；通常自写防倾杆/空中姿态控制/防翻逻辑 | 两边都需要游戏层辅助；这是 Arcade 儿童载具的**必需项**，不是 Rapier 独有缺陷 |
| 稳定性/抖动（实测仅 Rapier） | 平地 60Hz：垂直抖动峰峰 2.66mm、二阶差分 0.014mm、横向偏移 0；4 轮触地 100%；30/60/120Hz 平地速度/位移一致；30Hz 跳台结果对初始静置敏感（见 §4.3） | `null`（未测） | 不可据此推断 Unity 手感；Unity 需做同等脚本化测试 |
| 物理步耗时（实测仅 Rapier） | 60Hz：平地 avg 0.065ms / P95 0.1 / max 0.3；赛道 avg 0.070 / P95 0.2 / max 2.1（含 GC 毛刺）；占 16.67ms 帧预算 < 0.5% | `null`（未测） | 软件渲染/真机/Unity 均需补测；Rapier 数值说明 CPU 侧不是瓶颈（本场景） |
| API 坑 | `indexForwardAxis` getter 默认 0；d.ts setter 命名异常 `setIndexForwardAxis`（赋值可用、调用报错）；前向实际由 `axle × direction` 决定（已实测并封装规避）；`addForce/addTorque` 会跨步累积（本实现用 `applyTorqueImpulse`） | Inspector 可视化调参更友好；需注意局部轴、center、sprung/unsprung mass | 升级 Rapier 0.21→更高版本需回归前向/轴定义；迁移 Unity 时物理胶水层需重写（参数 JSON 可复用） |
| 可迁移性 | `vehicleRecovery.ts` / `followCameraRig.ts` 为纯数学逻辑，可 1:1 移植 C#；恢复阈值/相机/载具参数可导出为 JSON；`vehiclePhysics.ts` 胶水层需重写 | — | 与 TDD "参数与逻辑复用、胶水层丢弃重建"一致 |
| 当前结论 | **可行**：足以支撑 Phase B 立项后的原型与儿童向 Arcade 载具（前提：60Hz + airAssist + 救援 + 人工补测） | 未验证 | V1.0 是否采用 Rapier 或迁 Unity，应结合第 8 周引擎决策门（真机性能、团队产能、渠道）综合判断；本 Spike 不构成迁 Unity 的硬触发证据 |

**手感定性（基于脚本化驾驶与 SwiftShader 实时按键，主观、未经儿童试玩）**：
- 起步平顺：1.75s 内经两个减速带达到 4.02 m/s；平地全油门约 2.5–3s 达 8–9 m/s，极速约 10.6 m/s（≈38 km/h），限速平滑无顿挫；
- 转向：0.7s 转角 27.9°（约 40°/s），车身倾角 <3°，松开后 0.33s 内回正且无摆动；转向符号与屏幕方向一致（`D`/右 → 世界 −X）；
- 制动：从 ~5 m/s 手刹 1.4s 内停稳；从 ~10 m/s 约 1.0–1.3s（`handbrakeForce=7.0`），无甩尾；
- 悬挂：减速带处后轮短暂离地（2/4 触地）、悬挂 0.232→0.300m 伸张、落地压缩至 0.19m，视觉车轮随悬架上下移动；坡顶凸起与跳台落地均无穿地/翻车（有 `airAssist`）；
- 倒车：1.5s 可达约 −2.8 m/s，倒车限速 4.5 m/s；
- 注意：SwiftShader 实时渲染 5.25fps 下视觉观感不流畅，**不代表真机**。

---

## 6. 关键发现、风险与限制

| 编号 | 发现 / 风险 | 影响 | 建议 / 现状 |
|---|---|---|---|
| R1 | **跳台离地俯冲**：原始射线悬挂在跳台"前轮先离地、后轮仍驱动/推尾"时产生低头角速度，空中无回正力矩导致栽头翻滚（Node 实测俯仰由 +15° 掉至 −65°，落地后倾角 180° 并触发自动扶正） | 高：儿童向载具"跳台翻车"体验差，且会频繁触发救援 | 已加 `airAssist`（仅四轮离地且速度≥1m/s 时 PD 回正 + 角阻尼），赛道实测最大倾角 19–34°、落地直立；参数仍需真机/试玩调优 |
| R2 | **30Hz 跳台结果分岔**：静置 0.3s 时 30Hz 滞空 0.30s/11s 末 z=52.13；不静置时 0.80s/z=72.66；60/120Hz 一致（速度差 <0.03m/s，位移差 <4%） | 中：低端机若被迫降到 30Hz，跳台落点不可复现 | 默认 60Hz；渲染插值；若真机帧率不足，优先降画质而非降物理步长；30Hz 仅作对照 |
| R3 | **Rapier 0.21 API 怪异**：`indexForwardAxis` getter 默认 0、setter 声明为 `setIndexForwardAxis`（不可调用），前向实际由 `axle × direction` 决定 | 中：照文档设置前向可能踩坑 | 已不依赖该属性并实测前向/转向/倒车符号；升级 Rapier 版本时回归 `vehiclePhysics.test.ts` |
| R4 | **真机性能/内存/发热未知**：本报告仅 headless Chrome + SwiftShader（≈5.25fps）；Node 与浏览器步耗时仅说明 CPU 侧开销小（<0.5% 帧预算），不覆盖 GPU、iPad Safari WASM 限制、内存与长时运行 | 高：TDD 性能门禁要求中端平板 ≥45fps、连续 15 分钟无降频卡死 | 列入人工补测（§8）；在补测通过前不得宣称真机就绪 |
| R5 | **救援/扶正依赖位姿覆盖**：自动扶正/泡泡救援在物理步内直接 `setTranslation/setRotation` 并归零速度，不做碰撞扫掠；若安全点被占用或周围有动态障碍可能穿模 | 中：当前测试地形安全点空旷，未验证动态障碍/狭窄空间 | 正式版需安全点占用检查、射线/碰撞校验；安全点需由关卡数据配置（JSON） |
| R6 | **参数未落到 `packages/content`**：按边界未修改 packages/content，参数集中在 `vehicleConfig.ts` | 低：与护栏"参数配置化"有差距（Spike 允许） | 立项后按同名分组导出 JSON 到 content，并同步参数表 |
| R7 | **交互/手柄/触控未真机验证**：仅键盘 + 鼠标点击（含触控按钮 DOM），未测真机多点触控与蓝牙手柄；无音效；无"唯一技能键（喇叭）"等正式载具功能 | 中：GDD 要求平板单手易用、手柄映射 | 列入人工补测；正式版需接入 InputManager/手柄映射与音频 |
| R8 | **儿童向文案/视觉未经儿童验证**：泡泡"是否不吓人"、自动扶正是否让孩子困惑（车自己转回来）仅内部主观判断 | 中：GDD 验收含 10 名儿童试玩 | 列入人工补测；必要时把自动扶正改为"更快触发 + 更明显反馈"或可关闭 |
| R9 | **同屏多载具/长时稳定性未测**：仅单载具；未测 10 分钟以上连续运行内存/GC 曲线、同屏 2 车（V1.0 上限）| 中 | 列入人工补测；`world.removeVehicleController + world.free` 已做清理，但仍需长时泄漏测试 |
| R10 | **渲染仅白盒**：157 draw calls / 3,646 tris 含阴影；未做 IK 车轮贴地、轮胎印、粒子、LOD | 低：Spike 白盒定位 | 正式版替换为 Blender GLB 并做 LOD/合批；本 Spike 未触碰主线渲染 |

---

## 7. 是否建议 V1.0 纳入（明确结论）

**结论：保留为独立 Spike；不纳入 V1.0 主线的首屏、路由验收或性能门禁（即不"合入主线验收路径"）。**

细分决策：

| 问题 | 结论 | 依据 |
|---|---|---|
| 能否/是否应直接合入 V1.0 主线验收？ | **否** | plan T16 禁止事项 + TDD 范围（V1.0 才规划越野车）；且真机/手柄/儿童试玩均为 `null`，数据不足以支撑"量产就绪"结论 |
| Rapier 射线悬挂技术是否可行？ | **可行（原型/原型级 Arcade 载具）** | 实测：步耗时 <0.1ms 均值、平地 100% 四轮触地且抖动 <3mm、自动扶正 1.5+0.6s 与救援 4.0+0.6s 精确、落点误差 0m；代价是必须搭配 `airAssist` + 恢复状态机（已实现） |
| V1.0 立项轮式载具时是否采用本方案？ | **建议作为基线，先补测再定** | 若 V1.0 立项载具（越野车/消防车/拖拉机）：以本 Spike 为基线（60Hz 固定步 + 渲染插值 + airAssist + autoRight/bubble rescue + 独立阻尼相机），**先完成 §8 人工补测**（真机帧率/发热/内存、手柄、10 名儿童 1 分钟上手率 ≥85%、复杂地形试玩），再决定是继续 Path W（Three.js + Rapier）还是 Path U（Unity WheelCollider 重建胶水层）。本报告不构成"必须迁 Unity"或"必须用 Rapier"的硬触发证据 |
| 是否因本 Spike 触发引擎决策门（转 Unity）？ | **否（无证据）** | 本项目范围内 Rapier CPU 开销小、功能满足；风险集中在未测真机与内容化工作，不足以触发 TDD 的硬降级条件 |

---

## 8. 人工补测清单（立项 / 合入前必须完成）

- [ ] **iPad 第 9 代 Safari**：挂载 Spike 页，记录 60Hz 与 30Hz 下 FPS、`step()/world.step` 耗时（可读 `__vehicleSpike.getMetrics()`）、WASM 冷启动耗时、内存、连续 15 分钟发热/降频。
- [ ] **骁龙 7 系安卓平板（Chrome）**：同上；确认触控按钮多点触控（同时按油门+转向）不丢事件、不触发页面缩放/滚动。
- [ ] **桌面硬件 GPU（Chrome/Edge/Safari）**：确认 60fps、相机跟随无可见抖动、阴影/绘制调用可接受。
- [ ] **蓝牙手柄**：接入主线输入体系，验证左摇杆转向/扳机油门、手刹键映射、死区与断连恢复（本 Spike 未实现手柄，字段 `null`）。
- [ ] **10 名 6–10 岁儿童试玩**：① 无口头指导下 1 分钟内能否独立起步/转向/刹车；② 翻车自动扶正是否造成困惑或恐惧；③ 泡泡救援的视觉/文案是否"轻柔不吓人"；④ 跳台/坡道是否愿意重复玩；记录上手率、救援触发次数、主观反馈。
- [ ] **长时稳定性**：连续 10–15 分钟驾驶循环 + 多次救援/重置，记录内存与 GC 毛刺（当前仅测 6–11s 场景；`step` 偶发 max 2.3ms）。
- [ ] **同屏 2 车**：两套 VehiclePhysics/控制器并行，确认步耗时与渲染仍在预算内。
- [ ] **复杂地形与碰撞**：陡坡、侧坡、台阶、动态障碍、狭窄缝隙下的卡死判定（当前仅 9.8° 长坡、14.2° 跳台、凸起、垂直墙）；验证"卡死"不会误触发（如故意停车不踩油门、坡道起步溜车）与安全点被占/被堵时的处理。
- [ ] **救援鲁棒性**：安全点被占用/遮挡、跌出地图外、连续翻转、低帧率下多次触发；验证 4s 内不会重复触发、冷却 0.8s 后状态干净。
- [ ] **参数与内容化**：把 `vehicleConfig.ts` / `terrain.ts` 的载具与关卡参数迁入 `packages/content/*.json` 并补充 golden/校验；接入主线输入、相机配置与音频。
- [ ] **正式美术替换**：GLB 载具 + LOD + 描边，替换白盒；评测渲染开销。
- [ ] **Rapier 升级回归**：若升级 `@dimforge/rapier3d-compat`，重跑 `vehiclePhysics.test.ts` 并复核前向轴/轴定义。

---

## 9. 主控接入说明

### 9.1 入口导出
从上表目录 `index.ts` 导入：
```ts
import { mountVehicleSpike, type VehicleSpikeHandle } from './spikes/vehicle';
// 返回：{ dispose(): void; reset(): void; ready: Promise<boolean> }
```
- 挂载容器需有确定尺寸（建议路由页 `width:100vw; height:100vh`；若容器 `clientHeight < 200` 会自动按 `100vh` 处理）。
- 挂载为同步返回句柄，Rapier WASM + WebGL 场景异步就绪（`ready` 解析为 `true/false`；失败时页面显示错误提示文案，不抛出未捕获异常）。
- 调试/自动化接口挂在 `window.__vehicleSpike`（`getSnapshot / getEnvironment / runBenchmark / reset / forceFlip / placeAt / setAutoRightEnabled / setStepRateHz / setInput / getFrameJitter / dispose` 等），仅用于开发验证，**不建议正式版暴露**。

### 9.2 App.vue 懒加载路由方式（由主控实施；本次未修改 App.vue）
```vue
<!-- 示例：/spike/vehicle 懒加载（Vue 3 + Vite 动态 import 自动分包，不进入首屏） -->
<script setup lang="ts">
import { onBeforeUnmount, ref, watch, type Component } from 'vue';
import { useRoute } from 'vue-router'; // 若项目未用 vue-router，可用 window.location.pathname 判定

const route = useRoute();
const spikeView = ref<Component | null>(null);
const containerEl = ref<HTMLElement | null>(null);
let handle: { dispose(): void; reset(): void } | null = null;

watch(
  () => route.path,
  async (path) => {
    handle?.dispose();
    handle = null;
    spikeView.value = null;
    if (path === '/spike/vehicle') {
      spikeView.value = defineAsyncComponent(() => import('./spikes/vehicle')); // 或下方 onMounted 直接 mount
    }
  },
  { immediate: true },
);
</script>
```
若不用子组件包装，可在路由进入时直接：
```ts
const mod = await import('./spikes/vehicle');          // Vite 自动拆出独立 chunk
handle = mod.mountVehicleSpike(containerEl.value!);
await handle.ready;
// 离开路由/卸载时：
handle.dispose();                                      // 必须调用
```
- **注意**：`watch` 示例中的 `defineAsyncComponent(() => import('./spikes/vehicle'))` 要求导出默认组件；本 Spike 只导出挂载函数，**推荐用 `onMounted/路由变化 + 动态 import + mountVehicleSpike` 的写法**，不要直接当 Vue 组件渲染。若主控希望包装为 Vue 组件，可在 `App.vue` 或独立壳组件中 `onMounted(() => mountVehicleSpike(el))`、`onBeforeUnmount(() => handle.dispose())`，本 Spike 无需改动。
- **首屏隔离**：`/spike/vehicle` 使用动态 `import('./spikes/vehicle')` 后，Vite 会把本 Spike 打成独立异步 chunk（内含 Three.js 场景、Rapier WASM 初始化、基准脚本），不进入 `index.html` 首屏依赖；`dev.html`/`dev.ts` 仅为本地 Vite dev 验证页，不是 build 入口，也不应被 App 引用。
- `dispose()` 清理清单：取消 RAF；移除 keydown/keyup/blur/pointerup/pointercancel/resize 监听与按钮/下拉监听；断开 ResizeObserver；`world.removeVehicleController(controller)` + `world.free()`；释放全部 Three.js 几何体/材质/纹理与 WebGLRenderer；移除根 DOM 与注入的 `<style>`；删除 `window.__vehicleSpike`。`reset()` 复位车体到起点、清空计时/事件/指标/HUD/相机对齐（不销毁资源）。
- 调试页（仅 dev）：`pnpm --filter web-prototype exec vite --host 127.0.0.1 --port 5178` → `http://127.0.0.1:5178/src/spikes/vehicle/dev.html`。

### 9.3 确认不进入主线首屏（实测）
- 构建命令：`pnpm --filter web-prototype exec vite build --outDir /tmp/island-vehicle-build --emptyOutDir`（未使用会清空 `dist` 的默认 build）。
- 结果：`✓ 83 modules transformed`、`✓ built in 9.18s`；产物仅 `index.html` + `assets/index-*.css` + `assets/index-*.js`（5,069.85 kB / gzip 1,848.66 kB，体积告警为既有依赖，与本 Spike 无关）。
- 在产物 JS 中检索 `mountVehicleSpike`、`__vehicleSpike`、`vspike-root`、`T16 · 独立 Spike`、`Rapier 轮式载具预研`、`vehicleRecovery`、`vehicleConfig`、`spikes/vehicle`、`dev.html` 均 **0 命中**；仅 `DynamicRayCastVehicleController` 命中 1 次（Rapier 类名，来自主线现有物理库）。

---

## 10. 验证命令与输出摘要（本次真实执行）

| 命令 | 结果摘要 |
|---|---|
| `pnpm --filter web-prototype typecheck`（`vue-tsc --noEmit -p tsconfig.json`） | **退出码 0**，无错误（全项目通过；另以 `vue-tsc --noEmit -p src/spikes/vehicle/tsconfig.vehicle.json` 验证 Spike 目录隔离类型检查通过） |
| `pnpm --filter web-prototype test`（`vitest run`） | **37 个测试文件 / 290 条测试全部通过**；其中 Spike 新增 3 个文件 / 40 条：`vehicleRecovery.test.ts` 24、`vehiclePhysics.test.ts` 12、`followCameraRig.test.ts` 4 |
| `pnpm --filter web-prototype exec vite build --outDir /tmp/island-vehicle-build --emptyOutDir` | **成功**（83 modules，9.18s）；产物中 Spike 代码检索 0 命中（见 §9.3） |
| Playwright E2E（系统 Chrome 159 headless + SwiftShader，1152×720，`dev.html`） | 加载/驾驶/转向/手刹/自动扶正/泡泡救援（侧翻+卡死）/重置(按钮+R)/步长切换/dispose 全部通过；`pageErrors=[]`、`consoleErrors=[]`、`failedRequests=[]`；仅 4 条 SwiftShader ReadPixels 警告 |
| 浏览器内基准 `runVehicleBenchmark()` | 见 §4.1–4.5（输出 JSON 原文已按清理要求删除；所有数值已抄录在上表，可复跑复现） |

**测试覆盖要点**：
- `vehicleRecovery.test.ts`：65° 严格大于判定、1.5s/0.6s/0.8s/4.0s 精确到步、死区保持与跌破 60° 清零、松开油门清零、速度 0.25–0.5 死区、卡死与移动边界、跌出边界、扶正失败由救援接管（4.8s 接管）、救援优先于扶正、reset 中途取消、`dt` 限幅、非法输入、30/60/120Hz 触发/完成/冷却时间差 ≤ 1 步。
- `vehiclePhysics.test.ts`：Node 中真实 Rapier 步进验证静置（441N/轮）、驾驶/转向符号/手刹/倒车、完整赛道、自动扶正位姿与抬升、侧翻与卡死救援、三档步长与步耗时、reset/dispose/插值/四元数工具。
- `followCameraRig.test.ts`：帧率无关性（30/60/144fps）、转向 90° 阶跃收敛、地面下限。

---

## 11. 诚实声明与数据口径

- 本报告所有数值均为 **2026-12-24 在本机执行真实代码**所得；浏览器数据来自 **headless Chrome + SwiftShader 软件渲染**，不是真机/硬件 GPU 数据；真机、蓝牙手柄、触控真机、儿童试玩字段一律为 `null` 并说明原因，**无任何编造或估算替数**。
- "物理步耗时"包含 JS 侧遥测读取与恢复状态机计算；浏览器 `performance.now()` 有 0.1ms 级量化，且最大值含偶发 GC/调度毛刺；最大值的参考意义弱于平均值与 P95。
- "平地巡航"使用 x=−25 的无障碍草地车道（不在主线赛道中，仅用于抖动/步耗时测量）；"赛道"使用起点至落地区的 11s 全油门脚本（含减速带、9.8° 上坡、坡顶 3 个凸起、14.2° 跳台），不含转向。
- 排除了 WASM/JIT 冷启动首步（≈144.5ms）：挂载层预热 36 步并清零指标；冷启动时间本身未纳入真机结论，列入补测。
- 泡泡救援"轻柔不吓人"、自动扶正"是否困惑"、载具"好玩/好上手"为未验证的产品假设，需 §8 儿童试玩确认。
- 本 Spike 为独立预研代码，按 plan 要求不进入主线首屏/验收；如后续立项，请遵循 §7 的决策条件与 §8 的补测门槛。
