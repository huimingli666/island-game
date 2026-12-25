# 《光之积木岛》路线 2（Blender + Three.js）视觉验收与回归报告

> 日期：2026-12-25 · 范围：R01–R09（R10 双视口 S01–S08 全套留待后续）  
> 环境：macOS · Chrome headless + **SwiftShader 软件渲染** · 视口 1280×720 · Blender 4.5.3 LTS（Eevee 16 samples）  
> **数据诚信说明**：本报告中的 FPS、DrawCall、Tris 均来自 1280×720 headless Chrome + SwiftShader 的短时实测；**不是** iPad 第 9 代 Safari / 骁龙 7 系安卓平板真机持续 15 分钟结论。真机帧率与温控标记为 **待真机验证**。Blender 静帧为离线参考图，不冒充 Three.js 实机画面。

## 1. 交付结论

R01–R09 已完成并通过本机自检；`packages/core` 源码零改动；全量单元测试、typecheck、build、GLB 校验、Playwright 实机冒烟全部通过；四张 1280×720 实机截图与 Blender 参考图已落盘；七项反敷衍门禁当前全部 **PASS**。

## 2. R01–R09 状态表

| 任务 | 状态 | 关键产物 / 证据 |
| :--- | :--- | :--- |
| R01 PolyHaven CC0 HDRI / PBR | ✅ 完成 | `tools/asset-pipeline/fetch-cc0-assets.mjs`；`assets/raw_cc0/`（81MB 原始 4K HDR + 6 套 2K PBR + `LICENSES.md`）；运行时 `public/assets/skybox/shinkai_sky.hdr` 5.2MB、18 张 `pbr_*.jpg`；原始 6 套：`leafy_grass` / `muddy_tracks` / `coast_land_rocks_01` / `rustic_stone_wall` / `clay_roof_tiles_02` / `coast_sand_01`；HDRI：`kloofendal_48d_partly_cloudy_puresky` |
| R02 Blender 海岸地形 / 土路 / 高度图 / 锚点 | ✅ 完成 | `tools/blender/build_coastal_island.py`；`assets/blend/coastal_island.blend`；`public/assets/models/coastal_island.glb`（`SM_Island_Coastal` 52,000 tris + `COL_Terrain` 13,000 tris，1.6MB）；`shore_height.png` 512；`terrain_baked_{albedo,normal,rough}.jpg` 2048；两份 `island_anchors.json`（74 点土路、6 采集、8 点滑草、10 点过山车闭环、26 树、相机 hero） |
| R03 Blender 地标 / 植被 / 道具 | ✅ 完成 | `build_landmarks.py`：`SM_Viaduct` 10,804、`SM_SteamTrain` 11,928（`Mount_Smoke`）、`SM_Lighthouse` 5,000、`SM_Cottage` 7,982、`SM_CoasterTrack` 模块 2,158×9 段、`SM_CoasterCar` 2,068；`build_foliage.py`：`SM_CoastalTree` 1,926（分叉树干 + 128 叶簇卡片）、`SM_GrassClump` 58；`build_props.py`：`SM_TrafficLight` 3,952（3 独立灯节点）、`SM_StreetCrossing` 3,928、`SM_CollectibleApple` 1,052 |
| R04 主角 / 载具清洗管线 | ✅ 完成 | `tools/blender/process_hero_models.py`、`tools/asset-pipeline/build-all-assets.mjs`、`validate-route2-glb.mjs`、`raw_models/README.md`；`SK_Poppy` 12,458 tris / 178 nodes、`SK_GoldenPuppy` 7,492 / 91、`SM_Buggy` 13,304 / 214；`assets/blend/hero_models.blend` + `hero_build_summary.json`；见 §5 `raw_models` 来源 |
| R05 HDRI IBL / 水体 / 植被 / 后期 | ✅ 完成 | 新增 `HdriEnvironment.ts`、`PostPipeline.ts`；改 `StylizedWater.ts`（真实 `shore_height` 贴岸水深 + 双浪线白沫）、`GrassField.ts`（真实草簇 + 默认草叶双路径）、`SunsetController.ts`（HDRI 夜间曝光）、`EngineHost.ts`（postPipeline + 整帧 info 累计）；旧 `render/`、`env/sunset/materials` 19+ 测试全绿 |
| R06 `BlenderIslandScene` + `COL_Terrain` 物理 | ✅ 完成 | 新增 `src/scene/BlenderIslandScene.ts`，异步加载全部 GLB、材质按颜色烘顶点色合并 matte/metal/gloss/emissive 桶（英雄从 178/91/214 节点降到 ≤5 DC）、InstancedMesh 树（2 DC）与三层草（3 DC）、真实 `COL_Terrain` Rapier trimesh、HDRI 失败回退 SkyDome+PMREM、树/草过滤、`debug.teleport` 用 `shore_height.png` 双线性 `heightAt`；`App.vue` 完整接线（失败回退旧 `IslandSliceScene` 保留） |
| R07 概念图机位 / 蒸汽火车冒烟 / 滑草 FPV / 过山车 | ✅ 完成 | 开屏 `camera_hero` 机位与 54° 越肩 Orbit Follow；`SteamTrainController.ts`（沿桥 `x∈[-1.5,39.5]` 往返 2.6m/s、轮底 y=12.42、`Mount_Smoke` 120 粒子对象池、零每帧 GC）；`GrassSlideController` 用 anchors 滑道（8 点）并触发 FPV；新增 Blender `tools/blender/build_fpv_mounts.py` → `SM_FpvMounts.glb`（草坡金属车把 + 白手套/青绿袖口/橙腕环 + 发光仪表 + 过山车安全压杆），滑草/过山车 FPV 均有精雕前景；`RailVehicle` 适配锚点 9 段闭环（`createTrackGeometry:false` 不出旧蓝管，`fpvSeatOffsetY:1.32` 解决车厢遮挡）；`SM_Market_Apple` 真正 Blender 苹果保留 |
| R08 玩法 / UI / 单测零回归 + 性能预算 | ✅ 完成 | 见 §4；typecheck、core 14/86、web 38/293、build、GLB 校验、零 console.error/pageerror/404 全绿；`packages/core` 源码未改；实测最大 70 DC / 241,239 Tris / 草 10,318 实例；冒烟验证键盘移动+越肩跟随、滑草触发、过山车乘坐/退出、采集点 Digging、红绿灯/小屋/扫描目标（`SK_GoldenPuppy`、`SM_Market_Apple`）节点存在 |
| R09 参考图 + 4 实机图 + 7 项门禁 | ✅ 完成 | 本文件 + `docs/metrics/route2_screenshots/`（`blender_ref_hero.png` + `01–04`）；七项门禁逐项 PASS（§3）；`tools/blender/render_reference.py` 可复现参考图 |

## 3. 七项反敷衍视觉门禁（逐项 PASS/FAIL）

| # | 旧瑕疵 / 红线 | 结论 | 证据（对照截图见 §7） |
| :--- | :--- | :--- | :--- |
| 1 | 十字蓝灰直马路（`SM_Road_EW/NS`） | **PASS** | 新场景无任何旧道路对象；74 点自然弯曲泥土路 + 小段嵌入式街口（`SM_StreetCrossing` 压暗下沉、非十字直路）；`01_hero_postcard.png` 左侧土路、`02_island_overview.png` 全岛弯道 |
| 2 | 孤立半球绿鸡蛋壳 / 平地圆盘大饼岛 | **PASS** | 220m×220m `SM_Island_Coastal` 52,000 tris：西南高草坡（14–22m）、东北岩石峭壁、半月湾、沙滩、灯塔海岬；无 `SM_EmeraldHill_Slope` / `SM_Island_Base`；`02_island_overview.png` 完整海岸轮廓、起伏山脊与悬崖 |
| 3 | 方形海水边界 / 无贴岸白浪 | **PASS** | 4600m `StylizedWater` 以真实 512 `shore_height.png` 驱动水深/岸线，贴岸泡沫 + 两道浪线（`shoreWidthM=6.2`），海平面延展至地平线；`02_island_overview.png` 无方形边界、`04_viaduct_train_closeup.png` 湾内蓝色海水 + 岸缘白沫/浪纹 |
| 4 | 棒棒糖树 / 简笔画白球剪纸云 | **PASS** | 树为 Blender 分叉树干 + 128 叶簇 alpha 卡片（`SM_CoastalTree.glb` 1,926 tris，10 棵 InstancedMesh 合批）；天空为 PolyHaven 真 HDRI `kloofendal_48d_partly_cloudy_puresky`（`rotationY=2.75` 对齐云团/太阳光晕）；无 `M_CardCloud` / 球冠树；`01_hero_postcard.png`、`04_viaduct_train_closeup.png` 积云与层叠树冠 |
| 5 | 旧白盒 / 空中单蓝管 / 未完成感 | **PASS** | 共 15 个真实 GLB（8.12MB / 153,946 tris，0 error 0 warn）；场景无旧 `SM_Road/SM_Home/SM_Market_Apple` 白盒；波比（178 节点）→5 DC、金毛（91）→3 DC、越野车（214）→4 DC；过山车为 9 段双轨/枕木/落地钢架 + 独立车厢（`SM_CoasterTrack` 2,158×9 + `SM_CoasterCar` 2,068），旧 Tube 蓝管已通过 `createTrackGeometry:false` 禁用；滑草前景为 Blender 车把/手套/仪表 + 过山车压杆（`SM_FpvMounts.glb`）；`03_slide_fpv.png` 可见握把、白手套、青绿袖口、橙腕环、发光仪表；另见 `/tmp/r06_rail.png` 过山车 FPV 安全压杆与双轨钢架 |
| 6 | 悬浮穿模 / 材质糊成一团 / 过曝 / 无阴影 | **PASS** | 角色/车/树/草均由 `shore_height`/锚点贴地（实机 `player.grounded=true`；车轮底/脚底 y=0）；Poppy/Puppy/Buggy/Cottage 真实 2048 PCFSoft 太阳阴影（`01_hero_postcard.png` 可见波比/越野车/金毛/树/小屋地面投影，`sky` 背景与 IBL 分离：`backgroundIntensity 0.95` / `environmentIntensity 0.10`，避免 HDRI 与主光双重过曝）；草地/水体/岩石/金属/烤漆采用 PBR 贴图或分桶顶点色+金属/粗糙度差异；`01–04` 无过曝糊白 |
| 7 | `console.error` / `pageerror` / 404 / 预算红线 | **PASS** | 最终四视角采集与控制台/网络监听：`console.error=0`、`pageerror=0`、HTTP 4xx/失败请求=0；PerfHud 实测最大 **DC 70 / Tris 241,239**（红线 120 / 250k），草实例 **10,318**（红线 60k），`Degrade 0`；详见 §6 |

## 4. 自动化与回归测试结果

| 项目 | 命令 | 结果 |
| :--- | :--- | :--- |
| 全仓 typecheck | `pnpm -r typecheck` | ✅ 3/3 workspace 成功：`packages/core tsc`、`packages/content validate-content`（nodes=10 / configs=5 / goldenCases=10 / guardrails=ok）、`apps/web-prototype vue-tsc` 全通过 |
| core 单测 | `pnpm --filter core test` | ✅ **14 files / 86 tests** 全通过（3.08s）；源码零改动（仅测试生成的 `node_modules/.vite` 缓存） |
| web 单测 | `pnpm --filter web-prototype test` | ✅ **38 files / 293 tests** 全通过（11.96s），含 `render/`、`environment/`、`gameplay/`、`ui/`、`scene/AssetLoader` 等 |
| Web 构建 | `pnpm --filter web-prototype build` | ✅ 退出码 0（6.83s；仅原有 chunk >500k 提示） |
| 资产预算校验 | `node tools/asset-pipeline/build-all-assets.mjs --validate-only` | ✅ **15 个 GLB · 8.12MB · 153,946 tris · 状态全部 OK**；写 `assets/asset_build_report.json`；`SM_FpvMounts` 4,836/8,000 tris |
| 旧资产校验器 | `node tools/asset-pipeline/validate-glb.mjs --self-test` | ✅ 旧 T08 自检全部通过（未改旧校验器） |
| 实机冒烟（Playwright） | headless Chrome + SwiftShader，`/?e2e=1` | ✅ 开屏 ready、`freeCamera` hero、零错误；滑草 `triggerInteract` → `mode=slide`、`phase=sliding`、`speed=1.67`、车把挂到 `SM_FpvForeground`；过山车 `mode=rail` → 退出回 `onFoot`；采集点 `Digging`；`w` 键移动→ `freeCamera=null`、越肩 Orbit 生效、玩家位移、`grounded=true` |

> 说明：仓库旧 E2E 脚本 T17 绑定旧 `IslandSliceScene` 世界坐标/节点（如旧 `SM_Home`/十字路），本任务未将其作为新世界验收依据；新世界采用上述 Playwright 冒烟 + 单测组合验证。R10 的 S01–S08 双视口正式套件不在 R01–R09 范围。

## 5. `raw_models/` 来源与一键热替换

- **当前状态**：`raw_models/` 目前只有 `README.md` 与 `.gitkeep`，**没有用户提供的 AI 模型**。因此 R04 三个英雄资产全部由 `tools/blender/process_hero_models.py` 在本机 Blender 4.5.3 生成的**精雕多部件替身**（`source_kind = blender-standin`）：`SK_Poppy.glb`（12,458 tris / 176 部件 / 12 材质 / 2 张 512 磨损 PNG）、`SK_GoldenPuppy.glb`（7,492 / 88 部件 / 10 材质）、`SM_Buggy.glb`（13,304 / 212 部件 / 15 材质 / 2 张 512 漆面磨损 PNG）；`assets/blend/hero_build_summary.json` 记录 provenance。
- **后续热替换**：把合规同名 `SK_Poppy.glb` / `SK_GoldenPuppy.glb` / `SM_Buggy.glb` 放入 `raw_models/`，执行：
  ```bash
  pnpm run assets:build
  # 朝向不一致时可加：HERO_YAW="SK_Poppy=180,SM_Buggy=90" pnpm run assets:build
  pnpm --filter web-prototype build
  ```
  管线会清洗/减面/补挂点并替换 `public/assets/models/` 同名 GLB，随后重建 Web 产物即可热替换；无需改 Three.js 场景代码（节点名/挂点契约不变）。R07 新增的 `SM_FpvMounts.glb` 已登记到同一 `build-all-assets.mjs` 步骤与 `validate-route2-glb.mjs` 预算（≤8,000 tris）。

## 6. 实机性能指标（headless Chrome + SwiftShader，1280×720）

| 视角 | DrawCall（含阴影+后期） | Triangles（整帧累计） | 草实例 | FPS p50 / p5（软件渲染） | 备注 |
| :--- | ---: | ---: | ---: | :--- | :--- |
| 开屏 hero（`camera_hero`，54°） | 61 | 236,507 | 10,318 | 0.9–6.7 / 0.3–0.9 | 首采样 p50 6.7，HUD 截图 0.9（软件渲染波动） |
| 全岛俯瞰 | 70 | 241,239 | 10,318 | 1.0 / 0.3 | 最大 Tris 视角 |
| 石桥/火车近景 | 42 | 191,523 | 10,318 | 1.1 / 0.3 | 阴影 casters 仅有 Poppy/Puppy/Buggy/Cottage |
| 滑草 FPV | 55 | 191,835 | 10,318 | 1.4 / 0.8 | 前景挂件增加 4 DC |

- 预算：**DC 70 / 120**、**Tris 241,239 / 250,000**、**草 10,318 / 60,000**、运行时 `public/assets` **31MB / 60MB**，`.blend`+raw 原始 114MB 不计入运行时分片；`Degrade 0`。
- 场景自身（不含阴影/后期/阴影 pass）`getStats`：45 DC / 205,532 tris / 45 mesh / 2 lights / 10,318 grass。
- **FPS 说明**：SwiftShader 软件渲染下 p50 ≈ 0.9–1.4 FPS（首采样最高 6.7），仅证明渲染循环/非零 FPS；**真机平板（iPad 9 / 骁龙 7 系）性能与 15 分钟稳定性：待真机验证**。

## 7. 截图与参考图清单

均位于 `docs/metrics/route2_screenshots/`：

| 文件 | 说明 | 关键观察 |
| :--- | :--- | :--- |
| `blender_ref_hero.png` | Blender 4.5.3 Eevee 16 samples，同 `camera_hero` 机位，4K HDRI 世界 + 太阳 + PBR 地形/地标/角色 | 构图/材质/光照参考基准（离线静帧，非实机） |
| `01_hero_postcard.png` | Three.js 实机开屏 1280×720 | 起伏草坡 + 弯曲土路 + 越野车 + 波比 + 金毛 + 多拱石桥/蒸汽火车 + 白灯塔 + 真实积云天空同框；草不遮主角；角色/车/树/小屋有太阳阴影；小屋在右缘 |
| `02_island_overview.png` | Three.js 实机高空俯瞰 1280×720（`setCameraPose [-62,44,58]→[2,3,-10]`） | 半月湾海岸、峭壁、沙滩、海岬、弯道、树群、过山车双轨、无方形海面/无圆盘岛 |
| `03_slide_fpv.png` | 滑草 FPV 实机 1280×720（锚点滑草起点，触发交互后） | Blender 车把 + 白手套 + 青绿袖口/橙腕环 + 发光仪表在画面下缘；草坡草叶、石桥/火车/灯塔海湾在前方，无遮挡/无穿插 |
| `04_viaduct_train_closeup.png` | 石桥 + 蒸汽火车 + 灯塔近景 1280×720 | 多拱石桥、双轨火车车窗发光/轮轨落位、烟囱白烟、白灯塔；湾内蓝海 + 岸缘白浪/浪纹 |

（另：过山车 FPV 冒烟截图保存在本机 `/tmp/r06_rail.png`，用于 R07 交互冒烟验证，不列入四张正式交付图。）

## 8. 6 项主观评分（内部参考，非 R10 最终评审）

> 评分基于上述 4 张实机图与 Blender 参考图；**不替代** R10 的 S01–S08 双视口正式评审，也不代表真机体验。

| 维度 | 分数（0–5） | 简评 |
| :--- | :---: | :--- |
| 角色精细度 | 4 | 波比分块盔甲/护目镜/胸灯/背包能量环、金毛分层毛簇/红领巾、越野车防滚架/粗胎/圆灯均来自 Blender 精雕；合并桶丢失了 R04 内嵌磨损贴图的细节采样，近景金属/烤漆层次仍可辨 |
| 景观层次 | 4.5 | 前景草坡→中景土路/小屋/街口/过山车→远景石桥/灯塔/海湾/海岬，纵深清晰；中远景草密度低于前景为性能取舍 |
| 材质差异 | 4 | 地形 2048 PBR（albedo/normal/rough）+ 真实 HDRI IBL + 金属/亮面/哑光/自发光分桶 + 水体贴岸泡沫，差异明确；角色使用顶点色近似材质（无运行时磨损贴图） |
| 光影氛围 | 4 | 2048 PCFSoft 太阳阴影、低环境光比例保住阴影对比、ACES + 轻 Bloom 暖调；天空为真实 HDRI，黄昏/入夜联动已接入 `SunsetController` 但未出正式 S08 双视口图 |
| 镜头构图 | 4.5 | 开屏 1:1 `camera_hero` 越肩取景，波比居中、越野车左中、金毛右下、石桥/火车/灯塔中远景、小屋右缘，贴近概念图；俯瞰与近景机位可复现 |
| 风格一致性 | 4.5 | 全场景统一高饱和海滨动画电影风，真实资产驱动、无旧白盒/十字路/绿鸡蛋壳/棒棒糖树/白球云残留 |

## 9. 已知限制与待办（如实记录）

1. **真机验证待做**：iPad 第 9 代 Safari、骁龙 7 系安卓平板 15 分钟帧率/温控/内存为 `待真机验证`；当前只有 Mac + SwiftShader 软件渲染数据。
2. **R10 S01–S08 全套未做**：本任务仅按要求交付 4 张实机图 + Blender 参考图；S02 波比近景、S03 金毛近景、S04 小屋街口近景、S08 日落/入夜静帧，以及 1024×768 第二视口尚未正式截取归档。
3. **R04 替换资产仍是 Blender 替身**：`raw_models/` 未提供用户 AI 模型；替换后需重跑 `pnpm run assets:build` 与 Web 构建；若替换模型朝向不同用 `HERO_YAW` 修正。
4. **材质保真**：合并桶按 `material.color`/emissive 烘顶点色，Poppy/Buggy 内嵌的 512 磨损贴图（`wear_poppy_*`/`wear_buggy_*`）未作为运行时贴图采样，属轻量化的已知取舍。
5. **旧 E2E T17**：依赖旧 `IslandSliceScene` 坐标/节点，未在新世界重跑；新世界通过 38 文件 293 单测 + Playwright 冒烟验证。
6. **石桥拱下暗三角**：近景可见石桥拱底三角面法线/明暗分段（来自 R03 几何/材质），不影响轮廓与门禁，后续可在 R10 前精修拱底法线或统一石材粗糙度。
7. **时间/资源**：headless SwiftShader 下 FPS 很低、交互模拟时间被 `maxDeltaMs` 限速；截图中的 `progressM` 较小属软件渲染限速，真机需复测滑草/过山车全程体验。

## 10. 复现命令

```bash
# 参考图（Blender Eevee，1280×720）
/Applications/Blender.app/Contents/MacOS/Blender --background --python tools/blender/render_reference.py

# 资产校验 / FPV 挂件重建
node tools/asset-pipeline/build-all-assets.mjs --validate-only
/Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup --python tools/blender/build_fpv_mounts.py

# 全量检查
pnpm -r typecheck
pnpm -r test
pnpm --filter web-prototype build

# 实机预览（示例）
pnpm --filter web-prototype exec vite preview --host 127.0.0.1 --port 4182 --strictPort
# Playwright 访问 http://127.0.0.1:4182/?e2e=1
```
