# 《光之积木岛》Phase A 可执行拆解开发计划（多智能体派单版）

> **文档定位**：面向编码智能体（Coding Agents）直接读取、解析并按任务 ID 并行执行的原子化开发计划。  
> **执行范围**：**Phase A（M1–M2，8 周，V0.5 竖切片）** → **第 8 周引擎决策门（ADR-001）**。  
> **上游基线**：
> - 产品策划案：[gdd_v1_3.html](file:///Users/lihuiming/李慧明/益智游戏/gdd_v1_3.html)（GDD V1.3）
> - 双轨技术方案：[tech_design_v1_1.html](file:///Users/lihuiming/李慧明/益智游戏/tech_design_v1_1.html)（TDD V1.1）
> - 路径 U 迁移附录：[tech_design_v1_0.html](file:///Users/lihuiming/李慧明/益智游戏/tech_design_v1_0.html)（TDD V1.0 · Unity 6 LTS URP）

---

## 1. 执行总览

本计划将 Phase A 拆解为 **6 个阶段（M0–M5）、18 个原子任务（T01–T18）**，通过明确的文件所有权边界支持多智能体并行开发，最终交付：
1. 可在浏览器与中端平板（iPad 第 9 代 Safari / 骁龙 7 系安卓 Chrome）运行的 **V0.5 竖切片**（小屋街口白盒 + 红绿灯 + 翡翠山坡滑草 `FpvRig` + 过山车轨道原型 + `ScannerEye` & `DragTray` + 双槽加密存档 + 家长门简版）。
2. 两份不阻塞主线验收的技术 Spike 评估报告（`sherpa-onnx` WASM 语音、Rapier 轮式载具）。
3. 量化压测报告 `gate-metrics.json` 与 **《引擎决策记录》（`docs/adr/ADR-001-engine-decision.md`）**，明确 Phase B 走 **路径 W（Three.js 生产版）** 还是 **路径 U（迁移 Unity 6）**。

---

## 2. 全局智能体护栏（Global Agent Guardrails）

任何接单执行任务的智能体在动手编码前，**必须**遵守以下硬性规则：

### 2.1 硬性架构红线
1. **`packages/core` 绝对纯净**：必须为纯 TypeScript，**零 Three.js、零 Vue、零 DOM / `window` / `indexedDB` / 浏览器 API 依赖**；一切外部能力只能通过 `packages/core/src/ports/` 中定义的接口（`IClock`、`IRandom`、`IStorage`、`IEventBus`、`IAudioCue`）注入。
2. **锁定原生 Three.js + Vue 3 叠加层**：`apps/web-prototype` 禁止引入 React Three Fiber（R3F）、TresJS 等封装框架；渲染器锁定 `WebGLRenderer`（WebGPU 仅作可选实验开关，不纳入验收）。
3. **禁止超范围与高耗能特性**：严禁实现实时体素挖沙地形、根状真毛发渲染、raymarch 体积云、在线 TTS 以及任何第三方统计/广告 SDK。
4. **内容与参数配置化**：所有相机参数、`FpvRig` 防晕阈值、轨道速度曲线、画质档位与题库内容必须存放在 `packages/content/*.json`，严禁在业务代码中硬编码 magic number 或题目文案。
5. **无资产不阻塞原则**：在 Blender 正式 `.glb` 模型与预录配音交付前，必须使用规范命名的程序化白盒占位网格（严格保留 `SM_` / `SK_` 节点前缀与挂点名称）和占位提示音跑通全部逻辑与验收，确保后续替换零代码改动。

### 2.2 跨语言 1:1 迁移约定（保护路径 U）
- `packages/core` 中所有导出的类名、接口名、枚举名与方法名须按 **TS `camelCase` ↔ C# `PascalCase`** 保持 1:1 对照（与 TDD V1.0 一致）；JSON Schema 字段名完全一致。
- 每完成一个核心状态机或学习引擎模块，必须在 `tests/golden/` 补充跨语言可复用的输入-输出 JSON 测试用例，确保若第 8 周转入 Unity，可 100% 校验 TS 与 C# 行为一致。

### 2.3 统一验证命令约定
所有任务完成后，按任务卡要求运行以下标准命令并附上输出摘要：
```bash
pnpm install
pnpm -r typecheck
pnpm -r test
pnpm --filter web-prototype build
pnpm test:e2e
```

---

## 3. 任务依赖图与多智能体并行编排（DAG）

### 3.1 阶段与依赖关系

```mermaid
flowchart LR
  subgraph M0["M0 串行前置 (W1)"]
    T01["T01 Monorepo 与 CI 骨架"] --> T02["T02 端口接口 + Content Schema + Golden 种子"]
  end

  subgraph M1A["并行轨 A: 纯逻辑与存档 (W1-W4)"]
    T03["T03 学习引擎与单测"]
    T04["T04 状态机与业务服务"]
    T05["T05 双槽 AES-GCM 存档"]
  end

  subgraph M1B["并行轨 B: 渲染与资产管线 (W1-W3)"]
    T06["T06 Three.js 宿主与降级器"]
    T07["T07 Toon-PBR / 草 / 水 / 天空"]
    T08["T08 资产管线与白盒占位场景"]
  end

  subgraph M1C["并行轨 C: 物理与相机 (W2-W4)"]
    T09["T09 Rapier + 角色控制 + 越肩相机"]
  end

  subgraph M2["M2 玩法集成 (W3-W6)"]
    T10["T10 滑草 FpvRig"]
    T11["T11 过山车轨道原型"]
    T12["T12 红绿灯 / 小屋 / 采集点"]
  end

  subgraph M3["M3 UI 与微闭环 (W4-W7)"]
    T13["T13 Vue HUD + ScannerEye + 音频"]
    T14["T14 DragTray + 家长门 + 护眼入夜"]
  end

  subgraph M4["M4 独立 Spike (W5-W6, 不阻塞)"]
    T15["T15 sherpa-onnx WASM Spike"]
    T16["T16 Rapier 轮式载具 Spike"]
  end

  subgraph M5["M5 压测与决策门 (W7-W8)"]
    T17["T17 Playwright 冒烟 + 真机压测"]
    T18["T18 儿童试玩 + ADR-001 决策"]
  end

  T02 --> T03
  T02 --> T04
  T02 --> T05
  T02 --> T06
  T02 --> T08
  T06 --> T07
  T06 --> T09
  T07 --> T08
  T08 --> T10
  T09 --> T10
  T08 --> T11
  T09 --> T11
  T04 --> T12
  T08 --> T12
  T09 --> T12
  T03 --> T13
  T06 --> T13
  T09 --> T13
  T03 --> T14
  T05 --> T14
  T12 --> T14
  T13 --> T14
  T02 --> T15
  T09 --> T16
  T10 --> T17
  T11 --> T17
  T14 --> T17
  T15 --> T18
  T16 --> T18
  T17 --> T18
```

### 3.2 文件所有权矩阵（防止并行智能体合并冲突）

| 并行轨 | 负责任务 | 独占写入目录 | 禁止修改目录 |
| :--- | :--- | :--- | :--- |
| **前置轨** | `T01`, `T02` | 根目录配置、`.github/`、`packages/core/src/ports/`、`packages/content/`、`tests/golden/` | — |
| **轨 A（核心与存档）** | `T03`, `T04`, `T05` | `packages/core/src/learning/`、`packages/core/src/states/`、`apps/web-prototype/src/storage/`、`tests/golden/` | `apps/web-prototype/src/render/`、`src/ui/` |
| **轨 B（渲染与资产）** | `T06`, `T07`, `T08` | `apps/web-prototype/src/render/`、`apps/web-prototype/src/scene/`、`tools/asset-pipeline/`、`apps/web-prototype/public/assets/` | `packages/core/`、`src/ui/` |
| **轨 C（物理与相机）** | `T09`, `T10`, `T11`, `T12` | `apps/web-prototype/src/physics/`、`src/camera/`、`src/gameplay/` | `packages/core/src/learning/`、`src/ui/` |
| **轨 D（UI 与音频）** | `T13`, `T14` | `apps/web-prototype/src/ui/`、`apps/web-prototype/src/audio/` | `packages/core/`、`src/render/` |
| **轨 S（独立 Spike）** | `T15`, `T16` | `apps/web-prototype/src/spikes/`、`docs/spikes/` | 任何主线验收目录 |
| **轨 Q（验收与决策）** | `T17`, `T18` | `tests/e2e/`、`docs/metrics/`、`docs/adr/` | 仅允许在修复阻塞性 bug 时提小改动 PR |

---

## 4. 原子化任务卡（T01–T18）

---

### T01：初始化 pnpm Monorepo 与 CI 骨架
- **阶段 / 周次 / 并行轨 / 依赖**：M0 / W1 / 前置轨 / 无
- **文件边界**：`package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`、`.github/workflows/ci.yml`、`packages/core/package.json`、`packages/content/package.json`、`apps/web-prototype/package.json`、`apps/web-prototype/vite.config.ts`、`apps/web-prototype/index.html`、`apps/web-prototype/src/main.ts`、`apps/web-prototype/src/App.vue`、`tests/e2e/playwright.config.ts`
- **输入规格**：TDD V1.1 第 3 章 & 第 4 章（`pnpm monorepo + TypeScript + Vite + Vue 3 + 原生 Three.js + Vitest + Playwright`）。
- **具体实现步骤**：
  1. 建立 `packages/core`、`packages/content`、`apps/web-prototype`、`tools/asset-pipeline`、`tests/golden`、`tests/e2e` 目录及 `pnpm-workspace.yaml`。
  2. 配置严格模式 `tsconfig.base.json`（`strict: true`、`noUncheckedIndexedAccess: true`），`packages/core` 配置独立 `tsconfig.json` 且不包含 `DOM` lib，从编译器层面杜绝浏览器依赖混入。
  3. 在 `apps/web-prototype` 集成 Vite、Vue 3、原生 `three`（含 `@types/three`）和空白入口页。
  4. 配置根脚本 `typecheck`、`test`（Vitest）、`build`、`test:e2e`（Playwright）。
  5. 编写 `.github/workflows/ci.yml`：PR 触发 `pnpm install --frozen-lockfile` → `typecheck` → `test` → `build`。
- **验收标准（DoD）与验证命令**：
  - `pnpm install && pnpm -r typecheck && pnpm -r test && pnpm --filter web-prototype build` 全部退出码为 0。
  - `packages/core` 尝试引用 `window` 或 `document` 会被 TypeScript 编译报错拦截。
- **禁止事项**：
  - 严禁安装 `three-stdlib` 以外的 R3F / TresJS 等渲染包装框架。
  - 严禁安装任何第三方统计、埋点或广告 SDK。

---

### T02：`packages/core` 端口接口、`packages/content` Schema 与 Golden 种子用例
- **阶段 / 周次 / 并行轨 / 依赖**：M0 / W1 / 前置轨 / 依赖 `T01`
- **文件边界**：`packages/core/src/ports/*.ts`、`packages/core/src/index.ts`、`packages/content/schemas/*.json`、`packages/content/config/*.json`、`packages/content/nodes/*.json`、`tests/golden/README.md`、`tests/golden/learning_seed.json`
- **输入规格**：TDD V1.1 第 4 章 TS 核心接口与 TDD V1.0 `LearningNode v2` Schema（含 `version`、`acceptKeywords`、`fuzzyThreshold`、`hintLadder`、`reward`）。
- **具体实现步骤**：
  1. 定义 5 个端口接口：`IClock`、`IRandom`（支持确定性 seed）、`IStorage`（A/B 槽异步读写）、`IEventBus`（泛型 `emit/on` 返回取消订阅函数）、`IAudioCue`。
  2. 在 `packages/core/src/types/` 定义共享类型：`DifficultyTier`（`starter_6_7` | `advanced_8_10`）、`UiComponentKind`（`scanner` | `drag_tray` | `voice_capsule`）、`QuestionInstance`、`JudgeResult`、`HintAction`、`SafetyState`（`S0_Safe`..`S3_Rescue`）。
  3. 在 `packages/content/nodes/` 编写首批种子题库 JSON（识字/拼音/英语扫描 4 条、集市硬币找零与挖机计数 4 条、塔台英语开口 2 条），符合 `LearningNode v2`。
  4. 在 `packages/content/config/` 编写全局调参 JSON：`camera.json`（FOV 60–70°、回正 1.5s）、`fpv_rig.json`（`maxRollDeg: 8`、阻尼参数）、`quality_tiers.json`（DrawCall ≤120、草 ≤60k）、`track_coaster.json`、`safety_thresholds.json`（0.6 / 0.9 / 1.3m，S2 移速 `0.55`）。
  5. 编写 `tests/golden/learning_seed.json` 跨语言测试样例约定。
- **验收标准（DoD）与验证命令**：
  - `pnpm -r typecheck` 通过，JSON 均通过 Node 语法/Schema 校验脚本检查。
  - `packages/core/package.json` 的 `dependencies` 中不包含 `three`、`vue` 或 `@dimforge/*`。
- **禁止事项**：
  - 严禁把任何题目文本或阈值参数直接写死在 TS 代码中。
  - 严禁破坏 JSON 字段与 TDD V1.0/V1.1 的命名一致性。

---

### T03：实现学习引擎（`LearningService` / `QuestionGenerator` / `HintLadder` / `SoftReviewQueue`）
- **阶段 / 周次 / 并行轨 / 依赖**：M1 / W2–W4 / 轨 A / 依赖 `T02`
- **文件边界**：`packages/core/src/learning/*.ts`、`packages/core/tests/learning/*.test.ts`、`tests/golden/learning_cases.json`
- **输入规格**：GDD V1.3 第 5 章（30 秒零红叉微循环）、TDD V1.1 第 4 章 & 第 7 章（Leitner 3 盒 1/2/4 天、第 1 次 `glow_target`、第 2 次 `dog_fetch_demo`、犹豫 >6s 自动触发提示）。
- **具体实现步骤**：
  1. 实现 `QuestionGenerator`：根据 `LearningNode v2` 与 `DifficultyTier` 结合注入的 `IRandom` 动态生成带参数题目（如随机单价/数量/硬币组合与干扰项），保证确定性可测。
  2. 实现 `HintLadder`：记录未命中次数与犹豫计时，第 1 次返回 `glow_target`（并缩小选项范围），第 2 次返回 `dog_fetch_demo`（小金毛示范引导），全程零红叉、零扣分状态。
  3. 实现 `SoftReviewQueue`（简化 Leitner 3 盒）：Box 1 → +1 天、Box 2 → +2 天、Box 3 → +4 天；一次命中升盒，未命中或走示范退回 Box 1。
  4. 实现 `LearningService`（实现 `ILearningService`），串联出题、判定（含关键词模糊编辑距离辅助函数）、奖励事件发出与复习队列更新。
  5. 编写 Vitest 单测与 `tests/golden/learning_cases.json`（覆盖正常命中、一次失误、二次兜底、双档差异、模糊匹配与跨天复习调度）。
- **验收标准（DoD）与验证命令**：
  - `pnpm --filter @island/core test -- --coverage` 全通过，核心模块行覆盖率 **≥ 80%**。
  - `tests/golden/learning_cases.json` 至少包含 12 条输入-输出用例并全部断言通过。
- **禁止事项**：
  - 严禁在 `HintLadder` 或 `JudgeResult` 中引入扣分、红叉惩罚或锁死关卡逻辑。
  - 严禁直接调用 `Math.random()` 或 `Date.now()`，必须通过 `IRandom` 与 `IClock` 注入。

---

### T04：实现纯逻辑状态机与业务服务（`Life` / `Safety` / `Encounter` / `Capsule` / `Diary`）
- **阶段 / 周次 / 并行轨 / 依赖**：M1 / W2–W4 / 轨 A / 依赖 `T02`
- **文件边界**：`packages/core/src/states/*.ts`、`packages/core/tests/states/*.test.ts`、`tests/golden/state_cases.json`
- **输入规格**：TDD V1.0 第 5 章 & TDD V1.1 第 4 章：
  - `LifeStateMachine`：饱食/精力为隐藏数值（禁止暴露给 UI 画进度条），低于 `30%` 且不在 `SuppressScope` 内时发射拟人表现事件（橙灯/哈欠/叼碗）。
  - `SafetyStateMachine`：`S0_Safe`（`<0.6m`）、`S1_Buoy`（`0.6–0.9m`）、`S2_Warn`（`0.9–1.3m` 且无装备，移速系数 `0.55`）、`S3_Rescue`（`>=1.3m` 且无装备，自动弹回 S0）；`hasDivingGear === true` 豁免 S2/S3。
  - `EncounterDirector`：冷却 `180–300s`，仅在无 `SuppressScope` 时输出奇遇触发指令。
  - `CapsuleService`：维护解锁表与召唤校验；`DiaryService`：聚合当日学习数、安全习惯连续次数与快照引用（保留 ≤14 天）。
- **具体实现步骤**：
  1. 实现引用计数型 `SuppressScope`（支持嵌套进入/退出滑草、过山车、微交互时静默提醒）。
  2. 实现 `LifeStateMachine`、`SafetyStateMachine`、`EncounterDirector`、`CapsuleService`、`DiaryService`。
  3. 从 `packages/content/config/safety_thresholds.json` 读取全部水深与速度系数阈值。
  4. 编写完整单测与 `tests/golden/state_cases.json`（边界值 `0.59/0.60/0.89/0.90/1.29/1.30`、装备豁免、嵌套 `SuppressScope`、14 天日志清理）。
- **验收标准（DoD）与验证命令**：
  - `pnpm --filter @island/core test` 全通过，边界值与装备豁免用例 100% 绿灯。
- **禁止事项**：
  - 严禁向 UI 事件载荷暴露饱食/精力百分比数值用于绘制进度条（仅输出语义状态枚举与表现指令）。

---

### T05：实现 IndexedDB + WebCrypto AES-GCM 双槽位加密存档适配器
- **阶段 / 周次 / 并行轨 / 依赖**：M1 / W3–W4 / 轨 A / 依赖 `T02`
- **文件边界**：`apps/web-prototype/src/storage/*.ts`、`apps/web-prototype/src/storage/*.test.ts`
- **输入规格**：TDD V1.1 第 7 章（`idb-keyval` + WebCrypto AES-GCM、A/B 双槽位原子切换、`navigator.storage.persist()`、家长端导出/输入恢复码）。
- **具体实现步骤**：
  1. 封装实现 `IStorage` 的 `IndexedDbStorage`（A/B 槽 + 当前激活槽索引键 + SHA-256 校验）。
  2. 封装 `AesGcmCipher`（使用浏览器 `crypto.subtle`，随机 12 字节 IV，密钥存独立不可导出 `CryptoKey`）。
  3. 实现 `SaveManager`：写入流程为“加密 → 写备用槽 → 读回校验 → 切换激活槽索引”，任一步失败自动保留上一完整槽位。
  4. 实现 `exportRecoveryCode()` / `importRecoveryCode()`（Base64 校验和字符串），对抗 iOS Safari 自动清理存储风险；并在初始化时尝试调用 `navigator.storage.persist()`。
  5. 编写单测（Mock IndexedDB / 模拟坏档损坏槽 A 自动回退槽 B、恢复码往返一致）。
- **验收标准（DoD）与验证命令**：
  - `pnpm --filter web-prototype test` 全通过；人工破坏 A 槽密文后仍可无报错恢复 B 槽进度。
- **禁止事项**：
  - 严禁把明文进度 JSON 直接写入 `localStorage` 作为主存档。
  - 严禁在存档中加入任何用户姓名、手机号、定位或声纹字段。

---

### T06：搭建原生 Three.js 场景宿主、3 档画质与动态降级器
- **阶段 / 周次 / 并行轨 / 依赖**：M1 / W1–W2 / 轨 B / 依赖 `T02`
- **文件边界**：`apps/web-prototype/src/render/EngineHost.ts`、`apps/web-prototype/src/render/QualityManager.ts`、`apps/web-prototype/src/render/PerfHud.ts`、`apps/web-prototype/src/render/PhotoMode.ts`
- **输入规格**：TDD V1.1 第 5 章 & 表 2（锁定 `WebGLRenderer`、iPad 第 9 代 Safari `≥45fps`、DrawCall `≤120`、同屏 `≤250k tris`、降级顺序：DoF → 阴影 → `pixelRatio` 从 `devicePixelRatio` 钳至 `1.0 → 0.8`）。
- **推荐参考技能**：`/Users/lihuiming/.agents/skills/threejs-scene-setup/SKILL.md`（原生场景/循环/Resize/分辨率预算；API 以仓库 `package.json` 实际 Three.js 版本为准）
- **具体实现步骤**：
  1. 封装 `EngineHost`：初始化 `WebGLRenderer`（`antialias` 按画质档开关、`ACESFilmicToneMapping`、`SRGBColorSpace`）、主循环（固定步长累加器与最大 `dt` 钳制防切后台跳变）、`ResizeObserver` 与完整 `dispose()` 内存释放。
  2. 实现 `QualityManager`：读取 `quality_tiers.json`，实现 `Low / Med / High` 三档及滑动窗口帧时监控；连续 10s 低于 `42fps` 时严格按序执行 ① 关闭 DoF → ② 阴影距离减半 → ③ `pixelRatio` 降至 `1.0` 再至 `0.8`（UI 保持 100% 锐利）。
  3. 集成 `postprocessing`（pmndrs）最小管线，仅在 `PhotoMode.enter()` 时启用轻量 DoF 景深，退出立即关闭释放。
  4. 实现可开关的 `PerfHud`（调试模式下显示 FPS p50/p5、`renderer.info.render.calls`、三角形数、几何体/贴图数与当前降级级别）。
- **验收标准（DoD）与验证命令**：
  - `pnpm --filter web-prototype build` 通过；浏览器打开可渲染 3D 测试场景，调试浮窗正确显示 DrawCall、tris 与 p50/p5 帧率；模拟低帧率可按顺序观察到 3 级降级触发。
- **禁止事项**：
  - 严禁启用 WebGPU 作为默认渲染后端。
  - 严禁日常漫游默认开启 DoF 或全分辨率 SSR。

---

### T07：实现 Hybrid Toon-PBR 着色器、Inverted Hull 描边、草浪、水体与天空
- **阶段 / 周次 / 并行轨 / 依赖**：M1 / W2–W3 / 轨 B / 依赖 `T06`
- **文件边界**：`apps/web-prototype/src/render/materials/*.ts`、`apps/web-prototype/src/render/environment/*.ts`
- **输入规格**：TDD V1.1 第 5 章 GLSL 片段与 GDD V1.3 第 1 章（2 阶 Ramp 漫反射 + 保留 PBR 金属/粗糙高光 + 战损 Mask + Rim 光、Inverted Hull 描边在 LOD1+ 剔除、卡片云、浅深水体焦散、`InstancedMesh` 草浪 ≤60k 片）。
- **推荐参考技能**：`/Users/lihuiming/.agents/skills/threejs-materials-lighting/SKILL.md`、`/Users/lihuiming/.agents/skills/shader-programming/SKILL.md`（GLSL/HLSL 对照、描边、Fresnel Rim、移动端闪烁规避；API 以仓库锁定 Three.js 版本为准）
- **具体实现步骤**：
  1. 实现 `createToonPbrMaterial(params)`：基于 `MeshStandardMaterial.onBeforeCompile` 替换 `#include <lights_fragment_end>`，注入 2 阶柔和 Ramp 漫反射、战损 `wearMask` 混合底漆与粗糙度、以及边缘 Rim 光；保留 `directSpecular` 与 `indirectSpecular` 烤漆金属高光。
  2. 实现 `attachOutlineMesh(mesh, opts)`：创建 `BackSide` 法线外扩 Inverted Hull 子网格，暴露 `setLodLevel(level)` 在 LOD1 及以上隐藏描边。
  3. 实现 `GrassField`：基于 `InstancedMesh` 批量渲染 ≤60k 低面草片，顶点着色器施加正弦风场摆动，支持随 `QualityManager` 动态缩放可见密度系数。
  4. 实现 `StylizedWater`（深度渐透浅青→暗蓝 + 双层平移焦散贴图）与 `SkyDome`（新海诚气质高明度蓝天渐变 + Billboard 卡片云噪声边缘溶解）。
- **验收标准（DoD）与验证命令**：
  - 浏览器展示测试球/金属块/草坡/水面/云穹顶合景，肉眼可见干净 2 阶明暗交界线 + 烤漆高光 + 柔和轮廓光；`PerfHud` 显示草浪 `InstancedMesh` DrawCall 为 1–2 次且总 DrawCall ≤ 40。
- **禁止事项**：
  - 严禁使用 raymarch 体积云或根状真毛发 Shader。
  - 严禁在移动端水体开启全分辨率实时反射渲染目标。

---

### T08：`tools/asset-pipeline` 压缩校验工具与 V0.5 白盒占位场景
- **阶段 / 周次 / 并行轨 / 依赖**：M1 / W2–W3 / 轨 B / 依赖 `T02`、`T07`
- **文件边界**：`tools/asset-pipeline/*`、`apps/web-prototype/src/scene/IslandSliceScene.ts`、`apps/web-prototype/src/scene/placeholders/*.ts`
- **输入规格**：TDD V1.1 第 6 章（`SM_/SK_/T_/M_` 命名、米制 +Y Up、`gltf-transform optimize --compress meshopt --texture-compress ktx2`、单角色波比 ≤14k / 小金毛 ≤8k / 常规 ≤5k tris、贴图 ≤1024px / 主角 ≤2048px 2 的幂次且必为 KTX2）。
- **推荐参考技能**：`/Users/lihuiming/.agents/skills/threejs-gltf-loading/SKILL.md`（GLTFLoader、Meshopt/KTX2 解码器、`AnimationMixer`、`SkeletonUtils` 克隆防共享骨骼；API 以仓库锁定版本为准）
- **具体实现步骤**：
  1. 在 `tools/asset-pipeline/` 编写 `optimize-glb.mjs`（封装 `gltf-transform` Meshopt + KTX2 命令）与 `validate-glb.mjs`（解析 glTF JSON 校验命名规范、面数上限、贴图尺寸及是否遗留未压缩 PNG/JPEG）。
  2. 编写 `docs/asset_spec.md` 记录 Blender 导出设置（米制、+Y Up、NLA Track 命名、曲线导出点列脚本约定及同源 FBX 导出指引）。
  3. 构建 `IslandSliceScene`：在正式 GLB 到位前，使用规范命名的程序化白盒网格拼出完整 V0.5 地形闭环：**阳光小屋门廊 → 带红绿灯与斑马线的街口 → 翡翠山坡滑草道 → 坡脚过山车上下客站台**，并放置 `SK_Poppy`（哑光白青+划痕 Toon-PBR）与 `SK_GoldenPuppy`（红领巾）占位角色及标准化挂点。
  4. 封装 `AssetLoader` 支持 `GLTFLoader + KTX2Loader + MeshoptDecoder` 自动加载正式 GLB，缺失时平滑回退白盒占位。
- **验收标准（DoD）与验证命令**：
  - `node tools/asset-pipeline/validate-glb.mjs --self-test` 通过（能拦截违规命名/超面数/未压缩纹理样例）。
  - 浏览器可完整查看小屋、街口、红绿灯、草坡与站台空间连通，整体总面数远低于 250k，首屏秒开。
- **禁止事项**：
  - 严禁把未压缩的大尺寸 PNG/JPG 模型贴图直接放进 `public/assets/` 主场景。

---

### T09：集成 Rapier WASM、`PlayerController`、多端输入与越肩弹簧臂相机
- **阶段 / 周次 / 并行轨 / 依赖**：M1 / W2–W4 / 轨 C / 依赖 `T06`、`T08`
- **文件边界**：`apps/web-prototype/src/physics/*.ts`、`apps/web-prototype/src/camera/OrbitFollowCamera.ts`、`apps/web-prototype/src/input/InputManager.ts`
- **输入规格**：TDD V1.1 第 3 章 & 第 5 章（`@dimforge/rapier3d-compat`、`KinematicCharacterController`、弹簧臂碰撞防穿墙、移动 1.5s 自动柔和回正、触控虚拟摇杆 + WASD/Space/E + 手柄统一映射）。
- **推荐参考技能**：`/Users/lihuiming/.agents/skills/camera-systems/SKILL.md`（越肩跟随、平滑阻尼、防穿墙通用数学；兼容未来路径 U Cinemachine 3）
- **具体实现步骤**：
  1. 封装 Rapier WASM 异步初始化器（支持固定物理步长 `1/60s`）并从 `IslandSliceScene` 碰撞体生成静态三角网格/盒体碰撞。
  2. 实现 `PlayerController`：驱动波比角色移动、跳跃、贴坡下滑与防卡角滑动；小金毛使用轻量弹簧跟随路径避开障碍。
  3. 实现 `InputManager`：统一抽象 `moveX/moveY`、`lookX/lookY`、`jump`、`interact`、`toggleView`，兼容键鼠、触控虚拟摇杆事件与标准 Gamepad API。
  4. 实现 `OrbitFollowCamera`：读取 `camera.json`，提供弹簧臂距离保持、防穿墙射线回拉、以及连续移动 1.5s 无手动旋转后柔和自动回正至角色背后。
- **验收标准（DoD）与验证命令**：
  - 在小屋街口与翡翠山坡上可流畅奔跑、跳跃、爬坡无穿地/卡死；贴近墙壁镜头自动前收不穿模；PC 键盘与触屏虚拟摇杆均可正常操控。
- **禁止事项**：
  - 严禁在 `render` 循环内每帧 `new THREE.Vector3` 或新建 Rapier 射线对象导致 GC 抖动。

---

### T10：实现统一防晕第一视角容器 `FpvRig` 与山坡滑草体验
- **阶段 / 周次 / 并行轨 / 依赖**：M2 / W3–W6 / 轨 C / 依赖 `T08`、`T09`
- **文件边界**：`apps/web-prototype/src/camera/FpvRig.ts`、`apps/web-prototype/src/gameplay/GrassSlideController.ts`
- **输入规格**：GDD V1.3 第 6 章 & TDD V1.1 第 5 章（固定前景参照物挂点——波比金属双手与木车把、FOV 锁 `60°–70°`、地平线 roll `≤ 8°`、加速度低通阻尼、一键切第三人称、滑草期间激活 `SuppressScope` 静默提醒）。
- **推荐参考技能**：`/Users/lihuiming/.agents/skills/camera-systems/SKILL.md`（第一视角防抖与舒适跟随数学）
- **具体实现步骤**：
  1. 实现通用 `FpvRig`：读取 `fpv_rig.json`，接管前景参照物节点挂载、FOV 钳制（`[60, 70]`）、roll 角钳制（`[-8°, 8°]`）、低通滤波位置/俯仰阻尼与 `toggleThirdPerson()` 平滑过渡。
  2. 实现 `GrassSlideController`：玩家抵达山顶滑草出发点点击交互后，进入 `SuppressScope`、切换至 `FpvRig`（绑定双手车把参照框，小金毛趴于车头随转向微倾）、沿山坡重力加速滑行、左右平滑转向，底部减速停靠并退出释放 `SuppressScope`。
  3. 增加轻微边沿速度线粒子与吃便当后的可选加速增益接口（彩虹尾迹占位粒子）。
- **验收标准（DoD）与验证命令**：
  - 滑草全程 FOV 与 roll 严格落在配置阈值内（单元测试断言校验）；随时点击视角切换按钮可无闪烁切回第三人称并随时退出滑草。
- **禁止事项**：
  - 严禁在滑草过程中叠加剧烈相机震屏或突然拉大 FOV 制造晕动症风险。

---

### T11：实现 Blender 曲线导入器、`CatmullRomCurve3` 轨道与海湾过山车原型
- **阶段 / 周次 / 并行轨 / 依赖**：M2 / W4–W6 / 轨 C / 依赖 `T08`、`T09`
- **文件边界**：`apps/web-prototype/src/gameplay/RailVehicle.ts`、`packages/content/config/track_coaster.json`、`tools/blender/export_curve_points.py`
- **输入规格**：TDD V1.1 第 3 章 & 第 5 章（Blender 曲线导出点列 → `CatmullRomCurve3` 弧长等距采样、重力近似速度公式 `v += (-g*sin(slope) - drag*v)*dt` 钳制上下限、共享 `FpvRig` 安全压杆前景框）。
- **推荐参考技能**：`/Users/lihuiming/.agents/skills/camera-systems/SKILL.md`、`/Users/lihuiming/.agents/skills/threejs-scene-setup/SKILL.md`（车外/第一视角切换与渲染循环节奏）
- **具体实现步骤**：
  1. 编写 `tools/blender/export_curve_points.py` 供美术从 Blender 一键导出有序曲线点列 JSON（`{ closed, points: [[x,y,z]...] }`）。
  2. 在 `packages/content/config/track_coaster.json` 生成一条俯瞰海湾与草坡的闭环测试过山车点列与速度配置（`maxSpeed`、`cruiseSpeed`、`gravityFactor`、`stationStopIndices`）。
  3. 实现 `RailVehicle`：使用 `CatmullRomCurve3.getPointAt(u)` 等距弧长采样、沿坡度更新速度并驱动程序化轨道管状几何体与车厢运动；上车进入 `SuppressScope` 并复用 `FpvRig`（替换参照物为安全压杆）。
  4. 到站自动平稳减速开门，触发一次欢呼音频/星光反馈。
- **验收标准（DoD）与验证命令**：
  - 玩家在站台可上车完成一圈完整起伏过山车体验，下坡加速、上坡自然减速且到站精准停靠；支持一键切换第一/车外视角，无翻滚倒置晕眩。
- **禁止事项**：
  - 严禁使用未经等距弧长归一化的参数 `t` 直接驱动车速，防止陡坡/直道速度突变。

---

### T12：实现红绿灯等待反馈、小屋穿衣/休息交互与 `Gatherable` 四态采集节点
- **阶段 / 周次 / 并行轨 / 依赖**：M2 / W4–W6 / 轨 C / 依赖 `T04`、`T08`、`T09`
- **文件边界**：`apps/web-prototype/src/gameplay/TrafficLightSystem.ts`、`apps/web-prototype/src/gameplay/HomeInteractables.ts`、`apps/web-prototype/src/gameplay/GatherableNode.ts`
- **输入规格**：GDD V1.3 第 6 章 & TDD V1.1 第 5 章（绿灯过斑马线正向鼓励、小屋穿衣/吃饭/休息联动 `LifeStateMachine`、`Gatherable` 四态 `Idle → Digging → Revealed → Collected` 禁用体素地形）。
- **推荐参考技能**：`/Users/lihuiming/.agents/skills/threejs-scene-setup/SKILL.md`（按需查阅场景节点组织与帧更新）
- **具体实现步骤**：
  1. 实现 `TrafficLightSystem`：周期切换红/黄/绿灯并同步斑马线灯光提示；绿灯通过给予小星星与鼓励事件，红灯踏入斑马线由交警占位 NPC 吹哨温和引导退回路边等待（无撞飞/惩罚画面）。
  2. 实现 `HomeInteractables`：门口衣柜（切换晴/雨穿搭，穿对雨鞋踩水坑触发彩虹粒子）、餐桌/休息床（恢复 `LifeStateMachine` 隐藏饱食/精力，发射满格光环事件）。
  3. 实现 `GatherableNode`：严格执行四态状态机，使用贴花坑洼切换 + 粒子飞溅表达“挖出贝壳/小星星”，完成后发射 `ItemCollectedEvent` 并关联 `LearningNodeId`。
- **验收标准（DoD）与验证命令**：
  - 红/绿灯行为均能按预期给出温和引导或正向奖励；在预设采集点交互可观察完整四态切换并触发收集事件。
- **禁止事项**：
  - 严禁引入任何实时体素/网格顶点挖沙变形代码。
  - 严禁闯红灯时产生撞击、掉血或吓人音效。

---

### T13：实现 Vue 3 HUD、`ScannerEye` 点读组件与 Howler.js 音频管理器
- **阶段 / 周次 / 并行轨 / 依赖**：M3 / W4–W6 / 轨 D / 依赖 `T03`、`T06`、`T09`
- **文件边界**：`apps/web-prototype/src/audio/AudioManager.ts`、`apps/web-prototype/src/ui/HudOverlay.vue`、`apps/web-prototype/src/ui/TouchControls.vue`、`apps/web-prototype/src/ui/ScannerEyeOverlay.vue`、`apps/web-prototype/src/ui/HeroMoodHint.vue`
- **输入规格**：GDD V1.3 第 5–6 章（平板优先：左手动态浮动虚拟摇杆、右手 ≤3 个大图标按钮；`ScannerEye` 投影世界坐标弹出带拼音中英双语立体标签；去数值条仅显示拟人化提示）。
- **推荐参考技能**：`/Users/lihuiming/.agents/skills/threejs-scene-setup/SKILL.md`（按需查阅 3D→2D 屏幕坐标投影与 Resize 处理）
- **具体实现步骤**：
  1. 实现 `AudioManager`（封装 Howler.js，实现 `IAudioCue`）：支持首次用户手势解锁音频上下文、BGM/SFX/配音独立音量通道、以及缺少正式配音文件时播放轻柔占位提示音不报错。
  2. 实现 `TouchControls.vue`（左浮动摇杆 + 右侧扫描眼/跳跃/互动 ≤3 大按钮，触控热区 ≥56px）及 `HudOverlay.vue`（顶部极简星星计数 + 视角切换 + 家长门小锁）。
  3. 实现 `ScannerEyeOverlay.vue`：将可扫描 3D 物体坐标投影为屏幕 2D 位置，显示带拼音汉字 + 英文单词卡片 + 朗读按钮，接入 `LearningService` 收录图鉴并奖励星星。
  4. 实现 `HeroMoodHint.vue`：订阅 `LifeStateMachine` 拟人事件，显示波比打哈欠/小金毛叼碗气泡提示。
- **验收标准（DoD）与验证命令**：
  - 平板竖/横屏模拟下所有触控按钮不遮挡中央视线、右手按钮 ≤3 个；点击场景中的路牌/苹果/小金毛占位物可弹出完整拼音+汉字+英文标签并记录至图鉴。
- **禁止事项**：
  - 严禁在 HUD 中渲染饥饿值或体力值进度条。
  - 严禁在 `ScannerEyeOverlay` 中直接硬编码词条文案（必须来自 `LearningService` / `packages/content`）。

---

### T14：实现 `DragTray` 微交互、算术家长门简版与护眼入夜收尾演示
- **阶段 / 周次 / 并行轨 / 依赖**：M3 / W5–W7 / 轨 D / 依赖 `T03`、`T05`、`T12`、`T13`
- **文件边界**：`apps/web-prototype/src/ui/DragTrayModal.vue`、`apps/web-prototype/src/ui/ParentalGateModal.vue`、`apps/web-prototype/src/ui/DiarySummaryModal.vue`、`apps/web-prototype/src/render/SunsetController.ts`
- **输入规格**：GDD V1.3 第 5/7 章 & TDD V1.1 第 7 章（实物硬币找零/积木槽拖拽、6 秒犹豫自动触发 `HintLadder`、0 红叉、两位数算术家长门防错 3 次冷却 30s、恢复码备份/导入、到点日落→星空入夜温和收尾）。
- **推荐参考技能**：`/Users/lihuiming/.agents/skills/threejs-materials-lighting/SKILL.md`（按需查阅 `SunsetController` 日落→入夜光照与 Tone Mapping 平滑过渡）
- **具体实现步骤**：
  1. 实现 `DragTrayModal.vue`：支持 Pointer Events 兼容触控与鼠标拖拽真实面额硬币完成 1 个集市买苹果算数互动；接入 `LearningService.submitAnswer()` 与 6 秒犹豫定时器自动触发 `glow_target` → `dog_fetch_demo`。
  2. 实现 `ParentalGateModal.vue`：随机两位数算术锁（答错 3 次锁定 30s），内设启蒙/进阶档位切换、护眼时长设置（测试支持快速演示按钮）、存档恢复码导出/导入入口。
  3. 实现 `SunsetController.ts`：订阅护眼计时器，到点前 3 分钟平滑过渡天空/主光色温为金色黄昏 → 星空入夜，并弹出 `DiarySummaryModal.vue`（展示当日新学词数、星星与安全习惯，并触发加密存档写入）。
- **验收标准（DoD）与验证命令**：
  - 完成一次故意答错 1 次 → 呼吸光晕提示、答错 2 次 → 小金毛示范通关、零红叉的全流程；验证家长门错 3 次正确冷却 30s；触发演示护眼计时可平滑过渡至日落→入夜并自动存档。
- **禁止事项**：
  - 严禁在到点时粗暴黑屏强退或出现吓人的报错/红叉动画。

---

### T15：[Spike] `sherpa-onnx` WASM 端侧语音关键词识别摸底
- **阶段 / 周次 / 并行轨 / 依赖**：M4 / W5–W6 / 轨 S / 依赖 `T02`（**不阻塞主线验收**）
- **文件边界**：`apps/web-prototype/src/spikes/voice/*`、`docs/spikes/sherpa_onnx_wasm_report.md`
- **输入规格**：TDD V1.1 第 7 章（Web Worker 隔离推理、音频仅存内存 ≤5s RingBuffer 推理即清零、零落盘零上传、始终保留“听示范点选”兜底）。
- **具体实现步骤**：
  1. 在隔离路由 `/spike/voice` 搭建最小 demo：在 Web Worker 中加载精简中/英 `sherpa-onnx` WASM 模型与关键词表（如 `ready / go / apple`）。
  2. 实现内存环形缓冲采集与模糊匹配评分，测试桌面 Chrome 与 iPad Safari 麦克风授权、冷启动耗时、模型下载体积与内存峰值。
  3. 输出评估报告 `docs/spikes/sherpa_onnx_wasm_report.md`（包含体积、耗时、命中率、Safari 兼容性及是否建议纳入 V1.0 的结论）。
- **验收标准（DoD）与验证命令**：
  - `/spike/voice` 可独立运行并支持关闭麦克风降级到点选兜底；报告完整记录量化实测数据，且**主线构建不包含该 WASM 模型的首屏预加载**。
- **禁止事项**：
  - 严禁把任何音频 Blob 写入 IndexedDB、`localStorage` 或发送到外部服务器。

---

### T16：[Spike] Rapier `DynamicRayCastVehicleController` 轮式载具摸底
- **阶段 / 周次 / 并行轨 / 依赖**：M4 / W5–W6 / 轨 S / 依赖 `T09`（**不阻塞主线验收**）
- **文件边界**：`apps/web-prototype/src/spikes/vehicle/*`、`docs/spikes/rapier_vehicle_report.md`
- **输入规格**：TDD V1.1 第 3 章（Rapier `DynamicRayCastVehicleController` 射线悬挂、倾角 `>65°` 1.5s 自动扶正、侧翻/卡死 `4s` 触发泡泡救援）。
- **推荐参考技能**：`/Users/lihuiming/.agents/skills/camera-systems/SKILL.md`（按需查阅车载跟随视角防抖数学）
- **具体实现步骤**：
  1. 在隔离路由 `/spike/vehicle` 创建简化复古越野车白盒模型，测试 4 轮射线悬挂过坡、跳跃落地与转向阻尼。
  2. 实现倾角检测自动扶正与 4 秒卡死泡泡救援回弹逻辑。
  3. 输出评估报告 `docs/spikes/rapier_vehicle_report.md`（记录手感、抖动情况、物理步长耗时及与 Unity 射线悬挂对比结论）。
- **验收标准（DoD）与验证命令**：
  - `/spike/vehicle` 可独立驾驶测试且侧翻可自动扶正/救援；主线首屏包体不受该 Spike 影响。
- **禁止事项**：
  - 严禁将该 Spike 代码直接合入主线正式验收路径，除非第 8 周后另行立项。

---

### T17：Playwright 60 秒自动漫游冒烟与真机 `gate-metrics.json` 压测
- **阶段 / 周次 / 并行轨 / 依赖**：M5 / W7 / 轨 Q / 依赖 `T10`、`T11`、`T14`
- **文件边界**：`tests/e2e/smoke.spec.ts`、`tests/e2e/loading-budget.spec.ts`、`docs/metrics/gate-metrics.json`、`docs/metrics/perf_report.md`
- **输入规格**：TDD V1.1 第 5 章 & 第 8 章（4G 限速首屏可玩 ≤15s、切片 ≤60MB、60s 自动漫游零 console error / 零 pageerror、iPad 第 9 代 Safari 与骁龙 7 系安卓 Chrome 采样 p50/p5 帧率与内存）。
- **推荐参考技能**：`/Users/lihuiming/.agents/skills/web-game-playtest/SKILL.md`（Playwright 真实输入冒烟、截图、状态与浏览器报错校验）
- **具体实现步骤**：
  1. 编写 `tests/e2e/smoke.spec.ts`：启动构建产物 → 拦截监控 `console.error` / `pageerror` → 执行 60s 自动脚本（移动过红绿灯 → 扫描 1 个物体 → 完成 1 次 `DragTray` → 滑草 1 趟 → 过山车 1 圈 → 检查存档写入并刷新验证恢复）。
  2. 编写 `tests/e2e/loading-budget.spec.ts`：统计构建输出首包与资产总字节数（断言 ≤60MB），在 Playwright CDP 4G 节流配置下记录首屏可交互耗时（目标 ≤15s）。
  3. 配合开发者在真机（iPad 第 9 代 Safari 与安卓平板 Chrome）执行 15 分钟连续漫游采样，将真实结果（或标注待人工回填项）填入 `docs/metrics/gate-metrics.json` 与 `perf_report.md`。
  4. 针对实测瓶颈执行一轮定向性能优化（如合批、LOD、贴图降级），记录前后对比。
- **验收标准（DoD）与验证命令**：
  - `pnpm test:e2e` 全绿，零 `console.error` / `pageerror`；`gate-metrics.json` 字段与 TDD V1.1 第 8 章 Schema 完全对齐且为合法 JSON。
- **禁止事项**：
  - 严禁伪造真机（iPad Safari / 安卓）性能数据；未接真机实测的字段必须显式标为 `null` 并注明待真机测试补充。

---

### T18：10 名儿童试玩汇总与《引擎决策记录》（`ADR-001`）
- **阶段 / 周次 / 并行轨 / 依赖**：M5 / W8 / 轨 Q / 依赖 `T15`、`T16`、`T17`
- **文件边界**：`docs/metrics/playtest_summary.md`、`docs/adr/ADR-001-engine-decision.md`
- **输入规格**：TDD V1.1 第 8 章（4 条硬性触发条件 + 100 分加权评分表：`≥70` 选路径 W，`<70` 选路径 U）。
- **具体实现步骤**：
  1. 整理 `docs/metrics/playtest_summary.md` 结构化记录模板与汇总数据（10 名 6–10 岁试玩的自主上手耗时、眩晕人数、`ScannerEye` / `DragTray` 理解完成率、家长访谈反馈）。
  2. 在 `docs/adr/ADR-001-engine-decision.md` 逐项核对 4 条硬性触发条件（iPad `<40fps`、内存 `>1.2GB`/崩溃、推算单区 chunk `>150MB`、明确商店独占且需 V3.0 全开放世界）。
  3. 逐项计算 7 维度加权分（真机性能 25、内存 15、加载 10、防晕手感 15、开发速度 15、渠道匹配 10、团队技能 10），引用 `gate-metrics.json` 与两份 Spike 报告给出明确决策结论（路径 W 或路径 U）及 Phase B 立即行动项。
- **验收标准（DoD）与验证命令**：
  - `ADR-001` 完整覆盖硬触发检查表、加权打分明细、最终结论、备选权衡与 Phase B M3 启动清单。
- **禁止事项**：
  - 严禁跳过客观数据直接主观钦定路径 W 或路径 U。

---

## 5. 多智能体派单模板与交接协议（已集成游戏开发技能）

### 5.1 技能优先级与版本约束
- 本地已装配 6 个精选游戏开发技能至 `/Users/lihuiming/.agents/skills/`。
- **最高优先级**：凡外部技能中的默认做法与本文档第 2 节护栏（原生 Three.js 禁 R3F/TresJS、`packages/core` 零引擎依赖、禁体素挖沙/真毛发/raymarch 云/在线 TTS/第三方 SDK）冲突的，**一律以本文档为准**。
- **版本约束**：部分技能按 Three.js r187 编写；编码时必须先查看仓库 `package.json` 实际锁定的 `three` 版本，以实际安装 API 为准，不要盲目升级或照搬不兼容写法。

### 5.2 任务 → 技能映射速查表

| 任务范围 | 必读/按需参考技能（`SKILL.md` 绝对路径） |
| :--- | :--- |
| `T06` | `/Users/lihuiming/.agents/skills/threejs-scene-setup/SKILL.md` |
| `T07` | `/Users/lihuiming/.agents/skills/threejs-materials-lighting/SKILL.md`、`.../shader-programming/SKILL.md` |
| `T08` | `/Users/lihuiming/.agents/skills/threejs-gltf-loading/SKILL.md` |
| `T09` / `T10` | `/Users/lihuiming/.agents/skills/camera-systems/SKILL.md` |
| `T11` | `/Users/lihuiming/.agents/skills/camera-systems/SKILL.md`、`.../threejs-scene-setup/SKILL.md` |
| `T12` / `T13` | `/Users/lihuiming/.agents/skills/threejs-scene-setup/SKILL.md`（按需） |
| `T14` | `/Users/lihuiming/.agents/skills/threejs-materials-lighting/SKILL.md`（日落光照过渡按需） |
| `T16` | `/Users/lihuiming/.agents/skills/camera-systems/SKILL.md`（车载跟随按需） |
| `T17` | `/Users/lihuiming/.agents/skills/web-game-playtest/SKILL.md` |

### 5.3 通用单任务/组任务派单模板

```markdown
你正在执行《光之积木岛》Phase A 开发任务：**{TASK_ID}**。

1. 先完整阅读 `/Users/lihuiming/李慧明/益智游戏/phase_a_dev_plan.md` 第 2 节「全局智能体护栏」与 `{TASK_ID}` 任务卡；细节参考 `tech_design_v1_1.html` 与 `gdd_v1_3.html`。
2. 动手编码前先阅读对应技能文件：{SKILL_PATHS}。
   - **冲突规则**：外部技能若与 `phase_a_dev_plan.md` 第 2 节护栏冲突（如 R3F、高耗能特效等），一律以 `phase_a_dev_plan.md` 为准。
   - **版本规则**：以仓库 `package.json` 实际锁定的 Three.js 版本 API 为准，不要照搬不兼容的新/旧 API。
3. 严格限定只新建或修改 `{TASK_ID}`「文件边界」列出的路径；如需越界改动，先停下来说明原因并等待确认。
4. 完成后运行任务卡要求的全部验证命令，不得跳过失败项。
5. 最终回复必须包含：
   - 修改/新建文件清单；
   - 运行过的验证命令及真实输出摘要（通过/失败数、覆盖率等）；
   - 给下游任务的接口/挂点交接说明与未决风险。
```

### 5.4 `T06`–`T18` 分组可直接复制提示词

#### 组 1：Three.js 渲染、资产管线与白盒场景（`T06 → T07 → T08`）
```text
请作为《光之积木岛》Phase A 图形与场景工程师，按顺序执行任务 T06、T07、T08。

【必读文档】
1. /Users/lihuiming/李慧明/益智游戏/phase_a_dev_plan.md（第 2 节护栏 + T06、T07、T08 任务卡）
2. /Users/lihuiming/李慧明/益智游戏/tech_design_v1_1.html（第 5、6 章）

【必读参考技能（动手前先读）】
- T06：/Users/lihuiming/.agents/skills/threejs-scene-setup/SKILL.md
- T07：/Users/lihuiming/.agents/skills/threejs-materials-lighting/SKILL.md、/Users/lihuiming/.agents/skills/shader-programming/SKILL.md
- T08：/Users/lihuiming/.agents/skills/threejs-gltf-loading/SKILL.md
（冲突规则：一律以 phase_a_dev_plan.md 第 2 节护栏为准；Three.js API 以仓库 package.json 锁定版本为准。）

【文件边界（严禁越界）】
- 仅修改/新建：apps/web-prototype/src/render/、apps/web-prototype/src/scene/、tools/asset-pipeline/、docs/asset_spec.md
- 禁止修改：packages/core/、apps/web-prototype/src/ui/

【核心红线】
- 锁定原生 Three.js WebGLRenderer，禁止引入 R3F/TresJS、raymarch 体积云、根状真毛发与全分辨率 SSR。
- Hybrid Toon-PBR 基于 onBeforeCompile（2 阶 Ramp + 保留 PBR 烤漆高光 + 战损 Mask + Rim），Inverted Hull 描边在 LOD1+ 剔除，草浪用 InstancedMesh ≤ 60k。
- 无正式 GLB 时，用规范命名（SM_/SK_）程序化白盒完整搭出小屋街口、红绿灯、翡翠山坡、站台、波比与小金毛挂点；AssetLoader 兼容 Meshopt/KTX2 与 AnimationMixer/SkeletonUtils 克隆规范。

【交付与验证】
- 运行：pnpm -r typecheck && pnpm --filter web-prototype build && node tools/asset-pipeline/validate-glb.mjs --self-test
- 汇报文件清单、DrawCall/面数预估、动态降级测试结果及验证命令真实输出。
```

#### 组 2：物理、角色、相机与玩法集成（`T09 → T10 → T11 → T12`）
```text
请作为《光之积木岛》Phase A 玩法与物理工程师，按顺序执行任务 T09、T10、T11、T12。

【必读文档】
1. /Users/lihuiming/李慧明/益智游戏/phase_a_dev_plan.md（第 2 节护栏 + T09–T12 任务卡）
2. /Users/lihuiming/李慧明/益智游戏/tech_design_v1_1.html（第 3、5 章）

【必读参考技能（动手前先读）】
- T09/T10：/Users/lihuiming/.agents/skills/camera-systems/SKILL.md
- T11/T12：/Users/lihuiming/.agents/skills/threejs-scene-setup/SKILL.md（按需）
（冲突规则：一律以 phase_a_dev_plan.md 为准；Three.js API 以仓库锁定版本为准。）

【文件边界（严禁越界）】
- 仅修改/新建：apps/web-prototype/src/physics/、src/camera/、src/input/、src/gameplay/、packages/content/config/track_coaster.json、tools/blender/export_curve_points.py
- 禁止修改：packages/core/src/learning/、apps/web-prototype/src/ui/

【核心红线】
- render 循环内禁止每帧 new Vector3 / 射线对象避免 GC 抖动。
- FpvRig 强制读取 fpv_rig.json，FOV 锁 60°–70°、roll ≤ 8°、固定前景参照物（滑草双手车把 / 过山车安全压杆）、支持一键切第三人称，滑草/过山车期间必须激活 SuppressScope。
- 过山车必须用 CatmullRomCurve3 等距弧长采样；Gatherable 严格四态且禁止体素挖沙；红绿灯违规仅温和引导不罚不吓。

【交付与验证】
- 运行：pnpm -r typecheck && pnpm -r test && pnpm --filter web-prototype build
- 汇报文件清单、FOV/roll/防穿墙与四态测试结果及下游 UI 需订阅的事件清单。
```

#### 组 3：Vue 3 UI 微交互、音频、家长门与护眼入夜（`T13 → T14`）
```text
请作为《光之积木岛》Phase A 前端交互工程师，按顺序执行任务 T13、T14。

【必读文档】
1. /Users/lihuiming/李慧明/益智游戏/phase_a_dev_plan.md（第 2 节护栏 + T13、T14 任务卡）
2. /Users/lihuiming/李慧明/益智游戏/gdd_v1_3.html（第 5、6、7 章）与 tech_design_v1_1.html（第 7 章）

【按需参考技能】
- T13（3D→2D 投影与 Resize）：/Users/lihuiming/.agents/skills/threejs-scene-setup/SKILL.md
- T14（日落→入夜光照与 ToneMapping）：/Users/lihuiming/.agents/skills/threejs-materials-lighting/SKILL.md
（冲突规则：一律以 phase_a_dev_plan.md 为准；Three.js API 以仓库锁定版本为准。）

【文件边界（严禁越界）】
- 仅修改/新建：apps/web-prototype/src/audio/、apps/web-prototype/src/ui/、apps/web-prototype/src/render/SunsetController.ts
- 禁止修改：packages/core/（仅消费其导出接口与事件）

【核心红线】
- 平板优先：左浮动摇杆，右手按钮 ≤ 3 个（热区 ≥ 56px）；严禁渲染饥饿/体力进度条，严禁硬编码词条文案。
- DragTray 严格零红叉/零扣分，6 秒犹豫自动触发 glow_target → dog_fetch_demo；家长门错 3 次冷却 30s 且支持恢复码导出/导入；护眼到点平滑日落→入夜并自动存档，严禁粗暴黑屏强退。

【交付与验证】
- 运行：pnpm -r typecheck && pnpm --filter web-prototype test && pnpm --filter web-prototype build
- 汇报文件清单、触控布局/零红叉流程/家长门与入夜收尾自测结果。
```

#### 组 4：独立 Spike（`T15` / `T16`，可各自独立派发，不阻塞主线）
```text
请作为《光之积木岛》Phase A 技术预研工程师，执行独立 Spike 任务 T15（sherpa-onnx WASM 语音）和/或 T16（Rapier 轮式载具）。

【必读文档】
- /Users/lihuiming/李慧明/益智游戏/phase_a_dev_plan.md（第 2 节护栏 + T15 / T16 任务卡）

【按需参考技能（执行 T16 时阅读）】
- /Users/lihuiming/.agents/skills/camera-systems/SKILL.md（车载跟随视角数学）

【文件边界（严禁越界）】
- 仅修改/新建：apps/web-prototype/src/spikes/、docs/spikes/（使用隔离路由 /spike/voice、/spike/vehicle）
- 严禁修改主线核心目录，严禁将 Spike 模型/资源打入主线首屏预加载。

【核心红线】
- T15：必须在 Web Worker 中运行，音频仅存内存 ≤ 5s RingBuffer 推理即清零，严禁落盘或上传；提供“听示范点选”兜底。
- T16：测试倾角 >65° 1.5s 自动扶正与 4s 泡泡救援，不直接合入主线验收路径。

【交付与验证】
- 运行：pnpm -r typecheck && pnpm --filter web-prototype build
- 分别输出 docs/spikes/sherpa_onnx_wasm_report.md 与 docs/spikes/rapier_vehicle_report.md（量化数据与是否纳入 V1.0 的结论）。
```

#### 组 5：Playwright 冒烟压测与引擎决策门（`T17 → T18`）
```text
请作为《光之积木岛》Phase A 质量与架构评审工程师，按顺序执行任务 T17、T18。

【必读文档】
1. /Users/lihuiming/李慧明/益智游戏/phase_a_dev_plan.md（第 2 节护栏 + T17、T18 任务卡）
2. /Users/lihuiming/李慧明/益智游戏/tech_design_v1_1.html（第 5、8 章硬红线与 100 分加权表）

【必读参考技能（动手前先读）】
- T17：/Users/lihuiming/.agents/skills/web-game-playtest/SKILL.md（Playwright 真实输入冒烟、截图、状态与报错校验）

【文件边界（严禁越界）】
- 仅修改/新建：tests/e2e/、docs/metrics/、docs/adr/ADR-001-engine-decision.md
- 如发现阻塞性主线 bug，仅允许最小化修复并单独说明原因。

【核心红线】
- 严禁伪造真机（iPad 第 9 代 Safari / 骁龙安卓平板）或 10 名儿童试玩数据；未实测字段必须显式填 null 并注明待人工实测回填。
- ADR-001 必须逐项核对 4 条硬性触发条件与 7 维度加权分，不得跳过客观数据直接主观钦定路径 W/U。

【交付与验证】
- 运行：pnpm test:e2e
- 汇报冒烟结果、4G 首屏加载耗时与切片总字节数（目标 ≤ 60MB、≤ 15s）、gate-metrics.json 校验状态与 ADR-001 结论/待补充项。
```

---

## 6. 任务状态追踪表（Checklist）

| 任务 ID | 标题 | 阶段 | 并行轨 | 依赖 | 状态 | 执行智能体 / 分支 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `T01` | 初始化 pnpm Monorepo 与 CI 骨架 | M0 (W1) | 前置 | — | [ ] 待派单 | — |
| `T02` | `core` 端口接口 + Content Schema + Golden 种子 | M0 (W1) | 前置 | `T01` | [ ] 待派单 | — |
| `T03` | 学习引擎（Service/Gen/Hint/Review）+ 单测 | M1 (W2–4) | 轨 A | `T02` | [ ] 待派单 | — |
| `T04` | 状态机与业务服务（Life/Safety/Encounter/Capsule/Diary） | M1 (W2–4) | 轨 A | `T02` | [ ] 待派单 | — |
| `T05` | IndexedDB + AES-GCM 双槽加密存档与恢复码 | M1 (W3–4) | 轨 A | `T02` | [ ] 待派单 | — |
| `T06` | Three.js 场景宿主、3 档画质与动态降级器 | M1 (W1–2) | 轨 B | `T02` | [ ] 待派单 | — |
| `T07` | Hybrid Toon-PBR / 描边 / 草浪 / 水体 / 天空 | M1 (W2–3) | 轨 B | `T06` | [ ] 待派单 | — |
| `T08` | 资产压缩校验管线 + V0.5 白盒占位场景 | M1 (W2–3) | 轨 B | `T02,T07` | [ ] 待派单 | — |
| `T09` | Rapier WASM + `PlayerController` + 越肩相机 | M1 (W2–4) | 轨 C | `T06,T08` | [ ] 待派单 | — |
| `T10` | 防晕第一视角 `FpvRig` + 滑草俯冲体验 | M2 (W3–6) | 轨 C | `T08,T09` | [ ] 待派单 | — |
| `T11` | Blender 曲线导入 + 过山车轨道原型 | M2 (W4–6) | 轨 C | `T08,T09` | [ ] 待派单 | — |
| `T12` | 红绿灯 + 小屋穿衣/休息 + `Gatherable` 四态 | M2 (W4–6) | 轨 C | `T04,T08,T09` | [ ] 待派单 | — |
| `T13` | Vue 3 HUD + `ScannerEye` + Howler 音频 | M3 (W4–6) | 轨 D | `T03,T06,T09` | [ ] 待派单 | — |
| `T14` | `DragTray` + 算术家长门 + 护眼入夜收尾 | M3 (W5–7) | 轨 D | `T03,T05,T12,T13` | [ ] 待派单 | — |
| `T15` | [Spike] `sherpa-onnx` WASM 语音关键词识别 | M4 (W5–6) | 轨 S | `T02` | [ ] 待派单 | — |
| `T16` | [Spike] Rapier `DynamicRayCastVehicleController` | M4 (W5–6) | 轨 S | `T09` | [ ] 待派单 | — |
| `T17` | Playwright 60s 冒烟 + 真机 `gate-metrics.json` | M5 (W7) | 轨 Q | `T10,T11,T14` | [ ] 待派单 | — |
| `T18` | 10 名儿童试玩汇总 + `ADR-001` 引擎决策记录 | M5 (W8) | 轨 Q | `T15,T16,T17` | [ ] 待派单 | — |

---

*推荐首轮启动顺序：先派发 **1 个智能体** 完成 `T01 → T02`；合入主干后即可同时派发 **3 个智能体** 分别认领轨 A（`T03–T05`）、轨 B（`T06–T08`）与 `T15` Spike，最大化并行效率。*
