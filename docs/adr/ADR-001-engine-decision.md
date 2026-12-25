# ADR-001 · Phase A 引擎决策记录（Three.js 路径 W vs Unity 6 路径 U）

| 项目 | 内容 |
| :--- | :--- |
| 文档编号 | ADR-001 |
| 状态 | **未签发（Pending Manual Verification）** — 当前证据不足以满足 TDD V1.1 §8 的客观签发条件，待人工真机压测/儿童试玩/业务确认/燃尽图/团队盘点回填后，由制作人、主程、TA 三方评审签发 |
| 决策依据 | `tech_design_v1_1.html` 第 8 章（4 条硬性触发条件 + 100 分加权表 + 判定规则）、第 5 章（性能/加载/降级）、`gdd_v1_3.html` 第 7 章（护眼/家长信任） |
| 输入数据 | `docs/metrics/gate-metrics.json`、`docs/metrics/perf_report.md`、`docs/metrics/playtest_summary.md`（模板，未实测）、`docs/spikes/sherpa_onnx_wasm_report.md`、`docs/spikes/rapier_vehicle_report.md` |
| 记录日期 | 2026-12-24（Asia/Shanghai） |
| 阶段 | Phase A 收口 / W8 决策门准备（T17、T18） |
| 关联任务 | T15（语音 Spike）、T16（载具 Spike）、T17（E2E 冒烟 + 加载预算 + gate-metrics）、T18（儿童试玩汇总 + ADR-001） |

> **诚实声明（先读）**：本 ADR 中所有 `null` 均表示**未实测/未访谈/未回填**，不是 0，也不代表“通过”。真机（iPad 第 9 代 Safari、骁龙 7 系安卓平板 Chrome）性能与内存、10 名 6–10 岁儿童试玩、家长访谈、业务/发行渠道访谈、Sprint 燃尽图与团队盘点均**尚未开展**；本 ADR **不编造**任何此类数据，也**不跳过规则主观钦定路径 W 或路径 U**。当前唯一由 T17 实测可判定的维度是「加载体验」。

---

## 0. 结论先行

1. **当前不满足客观签发条件**：4 条硬性触发条件中无一条被证实成立，也无一条被证实不成立（`hardTriggerHit = null`，`hardTriggerStatus.overall = pendingManualVerification`）；7 维度中仅「加载体验（10 分）」可判定，其余 90 分（真机性能 25、内存 15、FPV 防晕与手感 15、开发速度 15、目标渠道 10、团队技能 10）待人工回填。
2. **当前可判定分数：7.0 / 100**（仅加载体验 1 个维度：切片 5.16MiB ≤40MB、Slow 4G 首屏 10.61s 落在 10–15s「良」档 → 70% × 10 = 7.0；其余 90 分**不计 0、不计满分**，未做“按已测项归一化”的误导性折算）。**因此当前无法判定总分 ≥70（路径 W）或 <70（路径 U）**。
3. **Provisional 倾向（仅供评审参考，不是签发结论）**：已可测的加载/包体/懒加载隔离维度满足路径 W 的门槛且余量充足（5.16MiB vs ≤60MB 红线；10.61s ≤15s；Spike 首屏零加载；两个技术 Spike 均可独立运行）；但**真机性能/内存是路径 W 的最大未知项**，儿童防晕与手感是 FPV 设计的关键未知项，业务渠道独占与否直接决定硬触发 HT4。按 TDD 规则，**必须补测回填后再签发**。
4. **条件化签发规则**（TDD V1.1 §8，原样执行）：
   - **任一硬触发 HT1–HT4 成立** → 直接选择**路径 U**（迁移 Unity 6 LTS），不再计分；
   - 4 条硬触发均“已验证未命中”且加权总分 **≥70** → 签发**路径 W**（Three.js 生产版）；
   - 4 条硬触发均“已验证未命中”但加权总分 **<70** → 签发**路径 U**；
   - 当前（硬触发未验证 + 90 分待回填）→ **暂不签发**；不启动路径 U 迁移（避免基于未证实触发条件浪费 M3 的 3–4 周迁移），可继续引擎无关工作（见 §5）。
   - 数学门槛：以当前可判定 7.0 分计，剩余 90 分需回填后拿到 **≥63.0 分（即待定部分平均 ≥70%）** 才能达到总分 70；若加载维度因上线未开 gzip 而降至「差」（≤3 分），剩余 90 分需 **≥67.0 分（74.4%）**。

---

## 1. 4 条硬性触发条件检查表（TDD V1.1 §8）

> 判定规则：任一成立 → 直接路径 U，不再计分。当前**无一条**被证实成立，也**无一条**被证实不成立；一律 `pendingManualVerification` / `hit = null`，不得写成“未触发”。

| 编号 | 硬性触发条件（原文口径） | 当前证据（实测/可推断） | 是否触发 | 待人工验证项 |
| :--- | :--- | :--- | :--- | :--- |
| **HT1** | iPad 第 9 代 Safari 切片帧率**持续 < 40fps**，且执行降级优化后无实质改善 | 真机未测：`gate-metrics.json` `fpsP50=null`、`fpsP5=null`。仅 headless Chrome 159 + SwiftShader 代理：drawCalls 9–45（预算 ≤120）、triangles 82k–89k（预算 ≤250k）、geometries 77–82、textures 4，均为 V0.5 白盒占位资产；SwiftShader 约 2fps 软件渲染**不能外推** iPad GPU 帧率。TDD 降级顺序（① 关 DoF → ② 降阴影 → ③ pixelRatio 1.0→0.8）未在真机做前后对比。 | **`null`（待人工实测回填）** | iPad 9 Safari 15 分钟连续漫游 rAF 帧时 p50/p5；降级前/后每档帧率；是否“持续”<40fps 且有/无实质改善。 |
| **HT2** | 单标签页运行内存 **> 1.2GB**，或连续 **15 分钟**漫游出现页面崩溃/重载 | 真机未测：`peakMemoryMB=null`；15 分钟连续漫游未开展。仅 headless 短会话 `performance.memory`：`usedJSHeapSize=27.82MB`、`totalJSHeapSize=40.36MB`、limit 4192MB（Chromium JS 堆，**不是**进程原生内存/GPU 显存，且时长/环境不可比）。T17 冒烟全程无崩溃/重载，但墙钟 39.8s、模拟约 78s，**不构成** 15 分钟连续漫游证据。 | **`null`（待人工实测回填）** | iPad Xcode Instruments / Android Chrome DevTools 采样峰值内存 MB；15 分钟连续漫游崩溃/重载计数；5 次往返泄漏检查。 |
| **HT3** | 按 V0.5 实测密度推算，V1.0 全岛经分块流式加载后，**单区 chunk 仍 > 150MB** | 可测部分：V0.5 整包原始 **5.16MiB**（5,415,318B；gzip 1.86MiB），远小于 150MB；但资产为程序化白盒占位（几何体 + 4 张纹理，无正式 KTX2(Basis)+Meshopt GLB、无 Blender 正式模型与贴图），**无法**按 V0.5 实测密度推算 V1.0 单区 chunk。TDD 资产预算（主角 ≤14k tris、小金毛 ≤8k、常规道具 ≤5k、贴图 ≤1024/2048）尚未在正式资产上验收。 | **`null`（待人工实测/资产接入后推算）** | 正式美术资产接入 + Blender→GLB（KTX2+Meshopt）管线实测后，按 V0.5 密度推算 V1.0 分块后单区 chunk 体积。 |
| **HT4** | 业务与发行确定以 **App Store / 应用商店完整商业版**为主，且必须完整落地 **V3.0 全开放世界** | 无业务/发行访谈书面记录。TDD 双轨策略假设网页/微信/PWA 为主传播核心，路径 W 以 PWA + Capacitor 壳上架商店；GDD V1.3 含 V3.0 路线图，但“是否商店独占 + 是否必须 V3.0 全开放世界”属业务决策，文档假设不能替代业务确认。 | **`null`（待业务/发行访谈确认）** | 制作人 + 业务 + 发行三方访谈记录并签字（渠道优先级、商店独占性、V3.0 范围与时间承诺）。 |

**汇总**：`hardTriggerHit = null`；`trueCount = null`；`overall = pendingManualVerification`。**禁止**将“未测得触发”写成“未触发（false）”。

---

## 2. 7 维度加权评分表（满分 100；≥70 路径 W，<70 路径 U）

### 2.1 评分口径

- 权重与档位照抄 TDD V1.1 §8：优 = 满分、良 = 70%、差 = ≤30%；“差”按 30% 上限计（即 ≤0.30 × 权重），本表不把缺失数据计入任何档位。
- **可判定**：数据来源已实测且足以对照档位描述；**待回填**：数据来源缺失/未实测，分数记 `pending`，不计 0、不计满分。
- 多指标维度（加载体验）按**较严项**定档，并在备注写明分项依据。

### 2.2 逐项评分

| # | 维度 | 权重 | 数据来源（TDD） | 当前证据（实测/可推断，带口径） | 档位 | 当前可判定分数 | 待回填项 |
| :--- | :--- | ---: | :--- | :--- | :--- | :--- | :--- |
| 1 | 真机性能 | 25 | 真机采样报告 | **未测**。`fpsP50=null`、`fpsP5=null`。仅有 non-real-device 代理：headless Chrome+SwiftShader drawCalls 9–45、triangles 82k–89k（均低于 TDD 预算，但白盒占位）；V0.5 竖切片可稳定运行、T17 冒烟全程无报错/崩溃（39.8s 墙钟、约 78s 模拟时间）。 | 待回填 | **pending / 25** | iPad 9 Safari 与骁龙 7 系安卓 Chrome 真机 15 分钟连续漫游 p50/p5 fps、降级前后对比、发热/卡顿；对照档位：优 p50≥55 & p5≥45；良 p50 45–54；差 p50 40–44 或明显发热（持续 <40fps 另触发 HT1）。 |
| 2 | 内存稳定性 | 15 | Instruments / DevTools | **未测**。`peakMemoryMB=null`；15 分钟漫游与 5 次往返泄漏未做。仅 headless `performance.memory`：usedJSHeapSize 27.82MB（JS 堆，非原生峰值）。 | 待回填 | **pending / 15** | 真机峰值内存 MB、5 次往返零泄漏、15 分钟稳定性；对照：优 ≤800MB；良 800MB–1.0GB；差接近 1.0–1.2GB（>1.2GB 另触发 HT2）。 |
| 3 | 加载体验 | 10 | Playwright 限速 | **已实测（非真机，Playwright + CDP Slow 4G）**：① 切片/构建产物原始 **5.16MiB**（5,415,318B；gzip 1.86MiB；入口原始 5.05MiB）→ ≤40MB 达「优」；② Slow 4G（1.6Mbps/750Kbps/150ms RTT，禁缓存；vite preview 实际 gzip）首屏可交互 **10.61s**（10,607ms；墙钟 10,777ms；真实点击验证可点击）→ 落在 **10–15s「良」**（差 0.61s 到 ≤10s 满分线）；③ 无压缩最坏情况 27.71s（>15s，判「差」）——生产若不开 gzip/brotli 将直接落入差档，属**部署前置条件**；④ Spike 首屏零加载已实测隔离。 | **良（70%）** | **7.0 / 10**（可判定；当前唯一可判维度） | 上线 CDN/网关 `Content-Encoding: gzip/br` 配置核验；正式美术资产接入后重测包体与首屏；真机 4G 复核。 |
| 4 | FPV 防晕与手感 | 15 | W8 儿童试玩记录 | **未测**。`nauseaCount=null`、`testerCount=null`；`playtest_summary.md` 为未执行模板。功能面已验证（T17 冒烟）：滑草/过山车均进入防晕 FPV 第一视角（`view.mode='first'`）、结束恢复第三人称；但 **防晕/手感/趣味度必须由儿童试玩判定**，不可由 headless 推断。 | 待回填 | **pending / 15** | 10 名 6–10 岁儿童试玩：眩晕人数（无/轻微/明显）、1 分钟自主上手、ScannerEye/DragTray 理解完成率、FPV 1–5 评分、家长访谈；对照：优 0 眩晕且 1min 自主上手；良 ≤1 人轻微不适且调参可解；差 ≥2 人明显不适。 |
| 5 | 开发速度 | 15 | Sprint 燃尽图 | **缺基线**：`weeklyVelocityPoints=null`。可观察事实：Phase A 范围内 T01–T16 已合流（主控报告 typecheck/test/build 通过）；T15/T16 两个 Spike 交付报告；T17 冒烟/加载/文档与 T18 模板/ADR 本次交付；T17 暴露的 2 类主线缺陷（ScannerEye 卡片首屏溢出、DragTray demo 路径 diaryTag）由主控当日修复并复测通过。**但“是否按时”需 Sprint 燃尽图/排期基线**，不能仅凭范围完整判「优」。 | 待回填 | **pending / 15** | 主控/PM 回填 `weeklyVelocityPoints`（任务点口径）与计划 vs 实际燃尽图；对照：优 按时完成全部切片+2 Spike；良 核心切片完成、延后 1 项；差 严重延期。 |
| 6 | 目标渠道匹配 | 10 | 业务与发行访谈 | **未访谈**。无书面记录；TDD 双轨策略假设“网页/微信/PWA 为主传播核心”，路径 W 采用 PWA + Capacitor 壳；但业务是否“商店独占 + V3.0 全开放世界”未确认（即 HT4 未验证）。 | 待回填 | **pending / 10** | 制作人/业务/发行访谈：渠道优先级、商店独占性、V3.0 全开放世界必要性、付费模式；对照：优 网页/微信/PWA 为主；良 Web 与商店各半；差 明确商店独占。 |
| 7 | 团队技能匹配 | 10 | 团队盘点 | **无正式团队盘点**。可观察事实：现有前端团队已用原生 Three.js 0.170 + Vue 3 + Rapier 0.21 完成 V0.5 竖切片、物理/相机/滑草/过山车、UI 微交互与 2 个独立 Spike，并建立 Vitest + Playwright E2E 基线；未见 WebGL 人才缺口阻塞原型。**但**正式人力配置、Unity 6/C# 能力、TA/物理/动画外援情况未提供，不能替代团队盘点打分。 | 待回填 | **pending / 10** | 制作人/主程团队盘点：前端/图形人数与技能矩阵、Unity/C# 储备、TA/物理外援需求；对照：优 现有前端/图形团队可满速推进；良 需少量外援补强物理/TA；差 短期难补齐 WebGL 人才。 |
| — | **合计** | **100** | — | 仅维度 3 可判定；其余 90 分待回填（未按 0/满分补齐） | — | **可判定 7.0 / 100；待回填 90 分** | — |

### 2.3 当前可判定总分与签发判定

| 项 | 值 |
| :--- | :--- |
| 当前可判定分数 / 满分 | **7.0 / 100**（仅「加载体验」可判定：良 70% × 10 = 7.0） |
| 待回填分数 | **90 分**（真机性能 25、内存 15、FPV 防晕与手感 15、开发速度 15、目标渠道 10、团队技能 10） |
| 当前能否判定 ≥70 / <70 | **不能**（信息不足；不得以 7.0/10 已测项归一化为 70 分，也不得默认其余维度满分或 0 分） |
| 硬触发检查 | 4 条均 `pendingManualVerification`，`hardTriggerHit = null` |
| **最终结论** | **当前证据不足以满足客观签发条件；暂不签发最终引擎决策（既不签发路径 W，也不签发路径 U）。** 待人工补测回填后按 §2.4 条件规则正式签发。 |
| Provisional 倾向（非签发） | 已测维度与管理事实**偏向路径 W 可行**（包体/加载/隔离达标有余量；V0.5 原生 Three.js 竖切片与 2 个 Spike 已跑通；双轨资产可复用），但**未消除真机性能/内存/儿童防晕/业务渠道四个关键不确定性**，故不构成签发依据。若真机出现持续 <40fps 且降级无改善、内存超限/崩溃，或业务确认为商店独占 + V3.0 全开放世界，应立即按规则转路径 U。 |

### 2.4 回填后的条件化规则（评审现场直接套用）

| 回填结果 | 决策 |
| :--- | :--- |
| HT1 / HT2 / HT3 / HT4 任一 `hit = true`（经真机/资产推算/业务访谈证实） | **路径 U**（迁移 Unity 6 LTS），停止计分 |
| 4 条硬触发均经证实 `hit = false`，且 7 维度加权总分 **≥70** | **路径 W**（Three.js 生产版） |
| 4 条硬触发均经证实 `hit = false`，且总分 **<70** | **路径 U**（迁移 Unity 6 LTS） |
| 仍有关键维度/硬触发未验证（当前状态） | **不签发**；不启动 U 迁移，继续引擎无关工作与补测（§5） |

> 达到 70 分的门槛换算：当前 7.0 分，剩余 90 分需回填 **≥63.0 分（70%）**；若加载维度因未启用压缩降至差（3.0 分），剩余 90 分需 **≥67.0 分（74.4%）**。任何维度按档位取值（优 100%、良 70%、差 ≤30%）计算，不允许“缺测按满分/0 分”。

---

## 3. 技术 Spike 结论引用

### 3.1 T15 · `sherpa-onnx` WASM 端侧语音关键词识别（`docs/spikes/sherpa_onnx_wasm_report.md`）

- **结论：暂不建议直接进 V1.0；先完成“真实模型本地接入 + iPad 第 9 代 Safari 真机实测”后再复评。**
- 关键事实：本机无 `sherpa-onnx` 运行时与中英文 KWS 模型（未新增依赖、未从 CDN 拉取），真实体积/冷启动/内存/命中率均 `null`；桌面 Chrome 159 实测 `MediaStreamTrackProcessor` 在 Worker 中不可用、`MediaStreamTrack` 不可 transfer，自动降级为 **AudioWorklet → MessagePort 直连 Worker**；Safari 兼容性未知；已交付隔离 `/spike/voice` demo 验证了 Worker 推理、≤5s 内存 RingBuffer、推理即清零、零落盘零上传、权限/无设备/不支持/Worker 不可用降级、“听示范点选跟读”兜底与懒加载隔离。
- 与本 ADR 的关系：V0.5 验收以“听示范点选跟读”兜底为准（TDD 第 7 章），语音**不是**引擎决策驱动项；无论 W/U，端侧 KWS 均需单独真机验证与家长同意。T17 已实测验证 `/spike/voice` 的 chunk（voice JS 29KB、CSS 5.4KB、worker 16KB，gzip 后合计 ~16KB）**不在主线首屏加载**，仅直达路由时加载。
- Phase B 条件（若 V1.0 要纳入）：接入真实本地模型 → 记录模型体积/冷启动/内存/命中率 → iPad Safari 实测 AudioWorklet/MessagePort/后台切换 → 家长同意与隐私合规 → 再决定是否进 V1.0；否则保留“听示范点选”兜底。

### 3.2 T16 · Rapier `DynamicRayCastVehicleController` 轮式载具（`docs/spikes/rapier_vehicle_report.md`）

- **结论：不建议将本 Spike 合入 V1.0 主线 / 首屏 / 主线验收；保留为独立 Spike 与技术基线（POC），待 V1.0 轮式载具正式立项后再决定是否采用。**
- 技术可行性：达到“可支撑原型/儿童向 Arcade 载具”水平——60Hz 物理步 `step()` 平均 **0.065–0.070ms**、P95 0.1–0.2ms（headless Chrome+SwiftShader）；平地巡航四轮触地率 100%、垂直抖动峰峰值 2.66mm；必须保留 3 项辅助设计：滞空姿态辅助 `airAssist`（否则跳台栽头）、自动扶正（>65° 持续 1.5s）+ 4s 卡死泡泡救援（回弹 0.6s）、固定 60Hz 物理步 + 渲染插值（30Hz 对静置状态敏感，不作推荐档）；
- 缺失数据（`null`，待人工补测）：真机平板帧率/发热/内存、蓝牙手柄手感、触控真机体验、儿童“上手 1 分钟 / 不吓人”感受、Unity `WheelCollider` 对比性能。
- 与本 ADR 的关系：V0.5 主线不含载具（V1.0 越野车/消防车/拖拉机属后续版本），因此不构成当前引擎决策的硬条件；若后续载具/开放世界权重上升，Unity 原生 `WheelCollider`/物理生态是路径 U 的加分项，Web 路径需继续自研射线悬挂与恢复状态机。T17 已实测 `/spike/vehicle` chunk（73.7KB，gzip 24KB）**不在主线首屏加载**，仅直达路由时加载。
- Phase B 条件（若后续立项）：真机平板性能 + 蓝牙手柄 + 触控 + 儿童试玩数据补齐；在 V1.0 载具正式立项评审中单独决定是否采用/重写；不得直接合入主线验收路径。

---

## 4. 备选权衡：路径 W vs 路径 U

| 维度 | 路径 W：Three.js 生产版（V1.0：M3–M5） | 路径 U：迁移 Unity 6 LTS（迁移 M3 + V1.0：M3–M6） |
| :--- | :--- | :--- |
| 核心做法 | 现有 TS+Three.js 原型演进：海岛按功能区 chunk 分块流式加载 + 邻区预取；同屏载具 ≤2 台；画质较 PC 低一档；PWA + Capacitor 打包 iOS/Android 壳上架；持续观察 WebGPU 渐进启用 | 迁移期 M3（约 3–4 周）：`packages/core` 1:1 翻译 C# 并跑通全部 `tests/golden`；批量导入 FBX（或 glTFast 载入 GLB）；重写 Toon-PBR Shader Graph；Cinemachine 3 + 自研射线悬挂重建相机/载具；V1.0 顺延至 M3–M6 |
| 已有证据/优势 | V0.5 竖切片在真实构建产物可跑通全流程（T17：5/5 E2E 通过、39.8s 墙钟、零报错）；包体 5.16MiB、Slow 4G 10.61s、Spike 首屏零加载；`packages/core` 纯 TS + Golden 用例 + Blender→GLB 管线已就位；前端团队现有技能可直接满速（待团队盘点确认）；PWA 即点即玩/微信传播；Capacitor 可上架；Blender 源资产与 JSON 题库 100% 复用 | 原生商店体验、成熟渲染管线与移动端 DrawCall/内存管控、Addressables 分包、原生 IAP/推送/性能工具；后续 V3.0 全开放世界与载具（WheelCollider）上限更高；若业务确认为商店独占 + V3.0 全开放世界（HT4），U 更契合 |
| 风险/代价 | 真机（尤其 iPad 9 Safari）帧率/内存未验证 → HT1/HT2 风险；WebGL 移动端性能/发热；iOS Safari 存储可能被清理（已有恢复码/`storage.persist()` 对策）；PWA/Capacitor 的商店体验与原生功能受限；需自研载具物理与开放世界流式加载；需拆分 5.25MB 入口 JS 并保证生产压缩 | M3 3–4 周迁移成本 + V1.0 整体顺延 ~1 个月；需 Unity/C#/Shader Graph/Cinemachine 能力（团队盘点缺失）；Toon-PBR Hybrid 在 URP 需重写；Web 即点即玩/微信传播需另做 WebGL 导出（包体/性能另议）；迁移期双轨维护成本；golden 1:1 必须 100% 对齐 |
| 可逆性 | 资产（Blender .glb/FBX）、题库 JSON、Golden 用例、状态机设计均按跨语言 1:1 约定保留，后续转 U 复用率 90%–100%；若真机不达标可及时切换 | 迁移后在 U 内继续 V1.0；若需回 Web，需重新维护 TS/Three.js 分支，成本高 |
| 触发/选择条件 | 4 条硬触发均未命中且加权总分 ≥70 | 任一硬触发成立，或硬触发均未命中但总分 <70 |
| 当前评估 | **未签发**；已测维度正向（加载 7.0/10 良，其余待回填）；provisional 倾向可继续验证 W | **未签发**；尚未出现已证实的硬触发；但 HT1/HT2/HT3/HT4 均未排除 |

**权衡要点：**
- 引擎决策的核心不是“哪个引擎更好”，而是**在 iPad 第 9 代 Safari 上 Three.js 能否稳定 ≥45–55fps 且内存 ≤1.0GB、15 分钟不崩**（HT1/HT2），以及**业务是否必须商店独占 + V3.0 全开放世界**（HT4）。这两类数据当前都缺失，因此不能提前锁定 W；同时在无硬触发证据时启动 U 迁移会浪费 3–4 周且丢失 Web 传播窗口，因此也不提前锁定 U。
- 加载维度已可判定为「良」（7.0/10）：5.16MiB 远低于 40MB 优档线，但 Slow 4G 首屏 10.61s 略高于 10s 优档线；且 5.25MB 单入口 JS 在无 gzip 时首屏 27.71s（>15s 差档），**生产部署必须启用 gzip/brotli**，否则加载维度直接掉到差档（≤3 分）并增加总分压力。
- 两个 Spike 均按“隔离懒加载、不进首屏”交付，且 T17 已实测验证隔离；它们不影响当前引擎路径判定，但 T15 的 Safari 音频采集不确定性与 T16 的 Web 端载具自研成本应计入路径 W 的中长期风险。

---

## 5. Phase B M3 立即行动项

> 原则：先完成**签发必需的人工补测与合规/资源项**；在引擎决策未签发前，只推进引擎无关或低后悔成本的工作；不提前投入路径 U 迁移或路径 W 的大规模正式美术/性能优化。

### 5.1 必须先做的人工补测（阻塞 ADR 正式签发）

| # | 行动 | 负责 | 产出/回填 | 阻塞关系 |
| :--- | :--- | :--- | :--- | :--- |
| M1 | **真机压测**：iPad 第 9 代 Safari（记录 iPadOS/Safari 版本）+ 骁龙 7 系安卓平板 Chrome；15 分钟连续漫游、rAF p50/p5、降级顺序（DoF→阴影→pixelRatio）每档前后帧率、发热、崩溃/重载 | 主程/QA（真机） | `gate-metrics.json` `device/fpsP50/fpsP5/hardTriggerStatus.HT1`；`perf_report.md` 真机章节 | 阻塞 HT1、维度 1 |
| M2 | **内存与稳定性**：Xcode Instruments / Chrome DevTools remote 采峰值内存 MB、5 次往返泄漏、15 分钟崩溃/重载计数 | 主程/QA | `peakMemoryMB`、HT2 | 阻塞 HT2、维度 2 |
| M3 | **10 名 6–10 岁儿童试玩 + 家长访谈**：按 `docs/metrics/playtest_summary.md` 执行（自主上手、眩晕、ScannerEye/DragTray 理解完成率、FPV 手感、家长反馈） | 产品/用户研究 + 主程 | `playtest_summary.md` 回填、`gate-metrics.json` `nauseaCount/testerCount`、ADR 维度 4 | 阻塞维度 4；影响防晕/上手迭代 |
| M4 | **业务/发行访谈**：渠道优先级（网页/微信/PWA vs 商店）、是否商店独占、V3.0 全开放世界必要性与时间 | 制作人/业务 | 访谈记录；HT4、维度 6 | 阻塞 HT4、维度 6 |
| M5 | **Sprint 燃尽图/velocity 与团队盘点**：回填 `weeklyVelocityPoints`、团队技能矩阵（含 Unity/C# 储备） | 主控/PM/制作人 | `weeklyVelocityPoints`、ADR 维度 5/7 | 阻塞维度 5、7 |
| M6 | **生产压缩与部署核验**：确认 CDN/Nginx 对 `.js/.css/.html` 启用 gzip（推荐 brotli）+ immutable cache；复跑 Slow 4G 首屏；必要时评估入口 JS 拆分/独立 WASM | 主控/运维 | 生产配置截图/响应头；重跑 T17 | 非阻塞签发，但影响加载维度是否掉差档 |
| M7 | **正式资产接入后重测**：Blender 正式 GLB（KTX2+Meshopt）替换白盒后，重测包体、单区 chunk 推算（HT3）、drawCalls/triangles、首屏 4G | 美术/TA/主程 | 更新 `gate-metrics.json`、`perf_report.md`、HT3 | 阻塞 HT3 |

### 5.2 合规与资源项（与引擎选择解耦，立即启动）

- **法务/版号/软著/未成年人保护**：按 TDD 第 7 章，即使以网页/H5/PWA 面向公众发布，国内商业化运营同样需法务专项评估游戏版号、软著、未成年人防沉迷与实名认证；上线前准备隐私政策、家长同意流程（麦克风仅家长同意后开启）。
- **儿童隐私**：零第三方广告/统计 SDK；不收集姓名/手机号/定位；T15 语音仅内存 RingBuffer、零落盘零上传（若进 V1.0 需真实模型 + Safari 真机 + 家长同意门）。
- **资产生产**：Blender 正式 `.blend`/`.glb` 资产按命名与面数预算（波比 ≤14k、小金毛 ≤8k、道具 ≤5k tris；贴图 ≤1024/2048、KTX2）+ NLA 动画（idle/walk/slide/cheer）+ 曲线点列导出；替换白盒零代码改动。
- **QA 基线**：保留 `pnpm test:e2e`（T17 5 条用例）作为回归门禁；把真机 15 分钟漫游、儿童试玩脚本纳入 Phase B 验收清单；每次发版校验 `Content-Encoding` 与包体预算。

### 5.3 若签发路径 W（Three.js 生产版）— M3 立即启动

1. 海岛按功能区 chunk 分块流式加载 + 邻区预取；同屏载具 ≤2 台；建立单区 chunk 体积与首屏预算门禁（≤60MB 红线、目标 ≤40MB）。
2. PWA + Capacitor 壳打包 iOS/Android；用真机验证触控、热更新/版本策略、Safari 存储清理兜底（恢复码/`storage.persist()`）。
3. 性能预算与动态降级落地（DoF → 阴影 → pixelRatio 1.0→0.8）；真机性能回归（p50/p5、内存、15 分钟稳定性）。
4. 图形演进：Toon-PBR 正式资产接入 + 合批/LOD；评估入口 JS 拆分（three/rapier/vue）与独立 WASM；CDN brotli/immutable。
5. 载具/语音等 Spike 仅在正式立项后按各自条件（真机/手柄/儿童/真实模型）决定是否纳入，**不得**直接合入 V1.0 主线验收。

### 5.4 若签发路径 U（仅当硬触发成立或总分 <70）— M3 立即启动

1. 冻结 Web 侧新增功能，保留 T17 E2E 作为行为对照基线；`packages/core` 按 TS camelCase ↔ C# PascalCase 1:1 翻译为 C#，并跑通全部 `tests/golden` 用例（100% 对齐）。
2. Blender 资产按同源命名规范批量导出 FBX（或 glTFast 载入 GLB）；用 Shader Graph 重写 Toon-PBR Hybrid；Cinemachine 3 + 自研射线悬挂重建相机/载具；接入 T16 载具 Spike 验证过的辅助设计（airAssist、自动扶正/泡泡救援、固定步长+插值）。
3. 迁移完成后重新采集真机性能/内存/加载指标，更新 gate-metrics 与 ADR。

---

## 6. 风险登记

| ID | 风险 | 可能性 | 影响 | 现有缓解/证据 | 待办 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| R1 | iPad 9 Safari 真机帧率不足（<40fps）或发热降频 → 触发 HT1 | 中 | 高（直接转 U） | 白盒 drawCalls 9–45 / tris 82k–89k 低于预算；降级顺序已设计；无真机数据 | M1 真机压测 + 降级前后对比 |
| R2 | 真机峰值内存 >1.2GB 或 15 分钟崩溃/重载 → 触发 HT2 | 中 | 高（直接转 U） | headless JS 堆 27.82MB 仅代理；无真机内存/长时间数据 | M2 内存与 15 分钟漫游 |
| R3 | 正式美术资产使包体/单区 chunk 膨胀 → 触发 HT3 或加载掉档 | 中 | 中 | 当前 5.16MiB 白盒；资产管线/面数/贴图预算已定义但未接入 | M7 正式资产接入后推算；M6 压缩 |
| R4 | 生产部署未启用 gzip/brotli → Slow 4G 首屏 27.71s 掉入差档 | 中 | 中 | T17 已实测 gzip 10.61s vs 无压缩 27.71s；vite preview 默认 gzip | M6 生产响应头核验 + CI 检查 |
| R5 | 入口 JS 单 chunk 5.25MB（gzip 1.90MB）导致 4G 首屏 10.61s 未达 ≤10s 优档 | 高（已存在） | 低–中 | ≤15s 目标已达标；Spike 已隔离 | 评估拆分/独立 WASM/brotli；不冒险改动 |
| R6 | 儿童 FPV 眩晕 ≥2 人或上手困难 → 防晕维度差、需迭代 | 中 | 中–高 | FPV 容器/视角切换功能已验证；无儿童数据 | M3 儿童试玩；若 `nauseaCount≥2` 调 FPV 参数/降速/默认第三人称 |
| R7 | T15 语音在 iPad Safari 不兼容/模型体积大 → 无法进 V1.0 | 中 | 低（有兜底） | `MediaStreamTrackProcessor` Worker 不可用已降级 AudioWorklet+MessagePort；V0.5 以听示范点选兜底 | 真实模型本地接入 + Safari 真机验证；否则保留兜底 |
| R8 | 载具（Rapier 射线悬挂）自研成本/手感风险 | 中 | 中（V1.0+） | T16 技术可行（0.065–0.070ms/step）、辅助设计已验证；真机/手柄/儿童未测 | 载具立项时单独评审；不直接合入主线 |
| R9 | 版号/未成年人保护/隐私合规未完成 | 中 | 高（阻断上线） | 零广告/零统计 SDK、本地加密存档、家长门/护眼已实现 | 法务专项评估；隐私政策/家长同意 |
| R10 | 引擎决策延迟导致 Phase B 排期不确定性 | 高（当前状态） | 中 | 已列出引擎无关工作可先行；条件化签发规则明确 | 尽快完成 M1–M5；评审会签发 |
| R11 | 团队 Unity/C#/TA 能力未知，若转 U 出现技能缺口 | 未知 | 高（若转 U） | 前端 Three.js 团队已交付 V0.5 + 2 Spike；无正式盘点 | M5 团队盘点；若转 U 提前补外援/培训 |
| R12 | 真机浏览器能力差异（Safari 存储清理/音频/WebGL 扩展） | 中 | 中 | 恢复码导出/导入、`storage.persist()` 兜底；AudioWorklet 降级路径已实现 | 真机 Safari 专项测试（存储/音频/后台恢复） |

---

## 7. 签发与后续更新

- **当前签发状态：未签发（Pending Manual Verification）。** 本 ADR 仅完成客观证据整理、硬触发逐项检查与 7 维度加权表框架；不包含最终路径 W/U 结论。
- **正式签发条件**：① `gate-metrics.json` 必填字段全部回填（无 `null`）；② 4 条硬触发均有明确 `true/false` 证据；③ 7 维度加权总分按规则计算；④ 制作人、主程、TA 三方评审签字（TDD V1.1 §8“W8 末”）。
- **签发后更新方式**：在本文档追加“签发记录”（日期、参会人、回填数据版本、硬触发结果、各维度分数、总分、最终路径 W/U），并同步 `gate-metrics.json` 的 `hardTriggerHit`；本 ADR 作为 Phase B 唯一立项依据归档。
- **复评触发**：若真机数据/儿童试玩出现显著变化（如降级优化后帧率提升 >10fps、内存下降 >200MB、FPV 参数大改、业务渠道变更），重新打开评审。

---

## 8. 参考与数据来源

- `docs/metrics/gate-metrics.json`（当前 `device/fpsP50/fpsP5/peakMemoryMB/nauseaCount/testerCount/weeklyVelocityPoints/hardTriggerHit = null`；`initialDownloadMB=5.16`、`firstPlayableSec4G=10.61` 为 headless + CDP Slow 4G 实测；`headlessSwiftShader` 为非真机代理数据）
- `docs/metrics/perf_report.md`（T17 测试环境、构建产物、4G 实测、渲染/内存、发现的问题、真机补测清单）
- `docs/metrics/playtest_summary.md`（10 名儿童试玩模板，未实测，全部字段待回填）
- `docs/spikes/sherpa_onnx_wasm_report.md`（T15：暂不建议直接进 V1.0；真实模型 + iPad Safari 真机实测后再复评）
- `docs/spikes/rapier_vehicle_report.md`（T16：不建议合入 V1.0 主线/验收；保留 Spike；技术可行但缺真机/手柄/儿童数据）
- `tech_design_v1_1.html` 第 5、7、8 章；`gdd_v1_3.html` 第 7 章；`phase_a_dev_plan.md` 第 2 节护栏与 T17/T18 任务卡

---

### 附：本 ADR 交付检查清单

- [x] 4 条硬性触发条件逐项检查（含证据/状态；未把未测写成未触发）
- [x] 7 维度加权表（权重、可测证据、分数/待回填状态、不静默补齐总分）
- [x] 当前可判定分数与待回填分数分列；明确“暂不签发 + 条件化规则”
- [x] 引用 `gate-metrics.json` 与两份 Spike 报告结论
- [x] 备选权衡（路径 W vs U 对比表）
- [x] Phase B M3 立即行动项（人工补测、合规/资源、W/U 分支启动项）
- [x] 风险登记
- [ ] 真机数据回填（待人工）
- [ ] 10 名儿童试玩/家长访谈回填（待人工）
- [ ] 业务渠道确认（待人工）
- [ ] 三方评审签字（待人工）
