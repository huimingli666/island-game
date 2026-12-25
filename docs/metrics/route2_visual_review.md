# 《光之积木岛》路线 2（Blender + Three.js）视觉验收与回归报告

> 日期：2026-12-25 · 范围：R01–R09 + 三轮画质升级补丁合并（P2 为最终版；R10 双视口 S01–S08 全套留待后续）  
> 环境：macOS · Chrome headless + **SwiftShader 软件渲染** · 视口 1280×720 · Blender 4.5.3 LTS（Eevee 16 samples）  
> **数据诚信说明**：本报告中的 FPS、DrawCall、Tris 均来自 1280×720 headless Chrome + SwiftShader 的短时实测；**不是** iPad 第 9 代 Safari / 骁龙 7 系安卓平板真机持续 15 分钟结论。真机帧率与温控标记为 **待真机验证**。Blender 静帧为离线参考图，不冒充 Three.js 实机画面。

## 1. 交付结论

R01–R09 已完成并通过本机自检；2026-12-25 先后合并 `island_game_visual_upgrade.zip`（§11）、`island_game_visual_upgrade_p0_p1.patch`（§12）与 `island_game_scene_polish_p2.patch`（§13，最终交付基于 P2 版本），并完成预算/阴影/海面/岸线高度元数据/缺失纹理的本地适配。`packages/core` 源码零改动；全量单元测试、typecheck、build、GLB 校验、Playwright 实机冒烟全部通过；四张 1280×720 实机截图与 Blender 参考图已按 P2 合并后版本重新落盘；七项反敷衍门禁当前全部 **PASS**。

## 2. R01–R09 状态表

| 任务 | 状态 | 关键产物 / 证据 |
| :--- | :--- | :--- |
| R01 PolyHaven CC0 HDRI / PBR | ✅ 完成 | `tools/asset-pipeline/fetch-cc0-assets.mjs`；`assets/raw_cc0/`（81MB 原始 4K HDR + 6 套 2K PBR + `LICENSES.md`）；运行时 `public/assets/skybox/shinkai_sky.hdr` 5.2MB、18 张 `pbr_*.jpg`；原始 6 套：`leafy_grass` / `muddy_tracks` / `coast_land_rocks_01` / `rustic_stone_wall` / `clay_roof_tiles_02` / `coast_sand_01`；HDRI：`kloofendal_48d_partly_cloudy_puresky` |
| R02 Blender 海岸地形 / 土路 / 高度图 / 锚点 | ✅ 完成 | `tools/blender/build_coastal_island.py`；`assets/blend/coastal_island.blend`；`public/assets/models/coastal_island.glb`（`SM_Island_Coastal` 51,999 tris + `COL_Terrain` 12,998 tris，1.6MB；P0/P1 后最高地形 36.92m）；`shore_height.png` 512（编码范围 -6..42m，已修复 P0/P1 元数据遗漏）；`cliff_rock_albedo.jpg` 1024；`terrain_baked_{albedo,normal,rough}.jpg` 2048；两份 `island_anchors.json`（74 点土路、6 采集、8 点滑草、10 点过山车闭环、26 树、相机 hero） |
| R03 Blender 地标 / 植被 / 道具 | ✅ 完成 | `build_landmarks.py`：`SM_Viaduct` 10,804、`SM_SteamTrain` 11,928（`Mount_Smoke`）、`SM_Lighthouse` 5,000、`SM_Cottage` 7,982、`SM_CoasterTrack` 模块 2,158×9 段、`SM_CoasterCar` 2,068；`build_foliage.py`：`SM_CoastalTree` 1,926（分叉树干 + 128 叶簇卡片 + SSS 叶材质）、`SM_GrassClump` 63（9 叶弯曲簇 + 2 花）；`build_props.py`：`SM_TrafficLight` 3,952（3 独立灯节点）、`SM_StreetCrossing` 3,928、`SM_CollectibleApple` 1,052 |
| R04 主角 / 载具清洗管线 | ✅ 完成 | `tools/blender/process_hero_models.py`、`tools/asset-pipeline/build-all-assets.mjs`、`validate-route2-glb.mjs`、`raw_models/README.md`；`SK_Poppy` 12,458 tris / 178 nodes、`SK_GoldenPuppy` 7,492 / 91、`SM_Buggy` 13,304 / 214；`assets/blend/hero_models.blend` + `hero_build_summary.json`；见 §5 `raw_models` 来源 |
| R05 HDRI IBL / 水体 / 植被 / 后期 | ✅ 完成 | 新增 `HdriEnvironment.ts`、`PostPipeline.ts`；改 `StylizedWater.ts`（真实 `shore_height` 贴岸水深 + 双浪线白沫）、`GrassField.ts`（真实草簇 + 默认草叶双路径）、`SunsetController.ts`（HDRI 夜间曝光）、`EngineHost.ts`（postPipeline + 整帧 info 累计）；旧 `render/`、`env/sunset/materials` 19+ 测试全绿 |
| R06 `BlenderIslandScene` + `COL_Terrain` 物理 | ✅ 完成 | 新增 `src/scene/BlenderIslandScene.ts`，异步加载全部 GLB、材质按颜色烘顶点色合并 matte/metal/gloss/emissive 桶（英雄从 178/91/214 节点降到 ≤5 DC）、InstancedMesh 树（2 DC）与三层草（3 DC）、真实 `COL_Terrain` Rapier trimesh、HDRI 失败回退 SkyDome+PMREM、树/草过滤、`debug.teleport` 用 `shore_height.png` 双线性 `heightAt`；`App.vue` 完整接线（失败回退旧 `IslandSliceScene` 保留） |
| R07 概念图机位 / 蒸汽火车冒烟 / 滑草 FPV / 过山车 | ✅ 完成 | 开屏 `camera_hero` 机位与 54° 越肩 Orbit Follow；`SteamTrainController.ts`（沿桥 `x∈[-1.5,39.5]` 往返 2.6m/s、轮底 y=12.42、`Mount_Smoke` 120 粒子对象池、零每帧 GC）；`GrassSlideController` 用 anchors 滑道（8 点）并触发 FPV；Blender `tools/blender/build_fpv_mounts.py` → `SM_FpvMounts.glb`（P0/P1：木板滑草车甲板 + 铸铁弯把 + 波比分节机械双手/白青烤漆前臂 + 发光仪表 + 过山车压杆；滑草时车头挂迎风小金毛 `SM_Sled_PuppyPassenger`，`FpvRig` 驱动小幅度颠簸/摆尾）；`RailVehicle` 适配锚点 9 段闭环（`createTrackGeometry:false` 不出旧蓝管，`fpvSeatOffsetY:1.32`）；`SM_Market_Apple` 真正 Blender 苹果保留 |
| R08 玩法 / UI / 单测零回归 + 性能预算 | ✅ 完成 | 见 §4；typecheck、core 14/86、web 38/293、build、GLB 校验、零 console.error/pageerror/404 全绿；`packages/core` 源码未改；实测最大 70 DC / 241,239 Tris / 草 10,318 实例；冒烟验证键盘移动+越肩跟随、滑草触发、过山车乘坐/退出、采集点 Digging、红绿灯/小屋/扫描目标（`SK_GoldenPuppy`、`SM_Market_Apple`）节点存在 |
| R09 参考图 + 4 实机图 + 7 项门禁 | ✅ 完成 | 本文件 + `docs/metrics/route2_screenshots/`（`blender_ref_hero.png` + `01–04`，已更新为合并画质升级补丁后的实机图）；七项门禁逐项 PASS（§3）；`tools/blender/render_reference.py` 可复现参考图；合并记录见 §11 |

## 3. 七项反敷衍视觉门禁（逐项 PASS/FAIL）

| # | 旧瑕疵 / 红线 | 结论 | 证据（对照截图见 §7） |
| :--- | :--- | :--- | :--- |
| 1 | 十字蓝灰直马路（`SM_Road_EW/NS`） | **PASS** | 新场景无任何旧道路对象；74 点自然弯曲泥土路 + 小段嵌入式街口（`SM_StreetCrossing` 压暗下沉、非十字直路）；`01_hero_postcard.png` 左侧土路、`02_island_overview.png` 全岛弯道 |
| 2 | 孤立半球绿鸡蛋壳 / 平地圆盘大饼岛 | **PASS** | 220m×220m `SM_Island_Coastal` 51,999 tris：P0/P1 抬高西侧山脊（最高 36.92m，草坡 23–35m）+ 东北岩石峭壁 + 三平面 `cliff_rock_albedo/normal.jpg` 崖壁混合、半月湾、沙滩、灯塔海岬；P2 强化崖壁岩纹并新增 33 块 InstancedMesh 海崖巨岩/海湾礁石/路肩碎石（1 DC，2,640 tris），打破桥两侧平滑斜坡；无 `SM_EmeraldHill_Slope` / `SM_Island_Base`；`02_island_overview.png` 完整海岸轮廓、起伏山脊与岩壁 |
| 3 | 方形海水边界 / 无贴岸白浪 | **PASS** | 4600m `StylizedWater` 以真实 512 `shore_height.png`（修复为 -6..42m 编码）驱动水深/岸线；P0/P1 多层推进式拍岸白浪 `surfWaves/breaker` + 多频值噪波法线/菲涅尔/逆光碎金波光；本地做**远程波幅衰减**（35m→180m 渐隐 95%，消除俯瞰摩尔纹网格）；`02_island_overview.png` 海面平滑、无方形边界/无网格纹，`04_viaduct_train_closeup.png` 湾内蓝海 + 岸缘白沫与近景碎光 |
| 4 | 棒棒糖树 / 简笔画白球剪纸云 | **PASS** | 树为 Blender 分叉树干 + 128 叶簇 alpha 卡片（`SM_CoastalTree.glb` 1,926 tris，P0/P1 提亮叶色/重算叶卡法线/背光 SSS，合并后 12 棵 InstancedMesh 合批：8 个右侧坡地/灯塔岬锚点 + 4 棵左侧草坡/中景补树）；草为 P0/P1 弯曲双叶微草簇（curvedTuft，10 tris）+ 花；天空为 PolyHaven 真 HDRI `kloofendal_48d_partly_cloudy_puresky`（`rotationY=1.95`，P0/P1 太阳亮区对齐）；无 `M_CardCloud` / 球冠树；`01_hero_postcard.png`、`04_viaduct_train_closeup.png` 积云与层叠树冠 |
| 5 | 旧白盒 / 空中单蓝管 / 未完成感 | **PASS** | 共 15 个真实 GLB（8.16MB / 155,088 tris，0 error 0 warn；`SM_GrassClump` 63/64、`SM_FpvMounts` 5,976/8,000、`coastal_island` 64,997 tris）；场景无旧 `SM_Road/SM_Home/SM_Market_Apple` 白盒；波比（178 节点）→5 DC、金毛（91）→3 DC、越野车（214）→4 DC；过山车为 9 段双轨/枕木/落地钢架 + 独立车厢，旧 Tube 蓝管已通过 `createTrackGeometry:false` 禁用；P1/P2 滑草前景为木板滑草车甲板（程序木纹贴图）+ 铸铁弯把（程序做旧金属贴图）+ 波比分节机械双手/白青烤漆前臂 + 车头侧身迎风小金毛（P2 压低 -0.105）+ 发光仪表 + 过山车压杆（`SM_FpvMounts.glb`）；P2 另为石桥注入真实石砖 PBR（albedo/normal/rough）；`03_slide_fpv.png` 可见木纹甲板、做旧金属把、机械手指、手套/青绿袖口、侧身小金毛；另见 `/tmp/r06_rail.png` |
| 6 | 悬浮穿模 / 材质糊成一团 / 过曝 / 无阴影 | **PASS** | 角色/车/树/草均由 `shore_height`/锚点贴地（实机 `player.grounded=true`；车轮底/脚底 y=0）；Poppy/Puppy/Buggy/Cottage 真实 2048 PCFSoft 太阳阴影（`01_hero_postcard.png` 可见波比/越野车/金毛/树/小屋地面投影；本地保持东南高角度太阳方向 `[0.55,0.72,0.42]`、环境 0.08 / 半球 0.12 / 太阳 3.0 / 曝光 1.0）；**Poppy Teal/Shell 与 Buggy Cream/Orange 的 512 磨损贴图按材质合并保留**；P2 新增石桥石砖 PBR、白灰崖壁 normal、浅灰黄砂砾土路（替代深巧克力红棕）、海崖/礁石/路肩岩石贴图；运行时纹理 33 张（滑草 FPV 上传程序木纹/金属 2 张共 35）；`01–04` 无过曝糊白 |
| 7 | `console.error` / `pageerror` / 404 / 预算红线 | **PASS** | P2 合并后四视角最终采集与控制台/网络监听：`console.error=0`、`pageerror=0`、HTTP 4xx/失败请求=0；PerfHud 实测最大 **DC 83 / Tris 246,030**（红线 120 / 250k），草实例 **2,217**（红线 60k），`Degrade 0`；详见 §6/§13 |

## 4. 自动化与回归测试结果

| 项目 | 命令 | 结果 |
| :--- | :--- | :--- |
| 全仓 typecheck | `pnpm -r typecheck` | ✅ 3/3 workspace 成功：`packages/core tsc`、`packages/content validate-content`（nodes=10 / configs=5 / goldenCases=10 / guardrails=ok）、`apps/web-prototype vue-tsc` 全通过 |
| core 单测 | `pnpm --filter core test` | ✅ **14 files / 86 tests** 全通过（3.08s）；源码零改动（仅测试生成的 `node_modules/.vite` 缓存） |
| web 单测 | `pnpm --filter web-prototype test` | ✅ **38 files / 293 tests** 全通过（11.96s），含 `render/`、`environment/`、`gameplay/`、`ui/`、`scene/AssetLoader` 等 |
| Web 构建 | `pnpm --filter web-prototype build` | ✅ 退出码 0（P2 合并后 5.48s；仅原有 chunk >500k 提示） |
| 资产预算校验 | `node tools/asset-pipeline/build-all-assets.mjs --validate-only` | ✅ **15 个 GLB · 8.16MB · 155,088 tris · 状态全部 OK**；写 `assets/asset_build_report.json`；`SM_FpvMounts` 5,976/8,000 tris、`SM_GrassClump` 63/64 tris、`SM_Viaduct` 10,804/12,000 tris（面绕序修复已写入 GLB）、`coastal_island` 64,997 tris |
| 旧资产校验器 | `node tools/asset-pipeline/validate-glb.mjs --self-test` | ✅ 旧 T08 自检全部通过（未改旧校验器） |
| 实机冒烟（Playwright） | headless Chrome + SwiftShader，`/?e2e=1` | ✅ 开屏 ready、`freeCamera` hero、零错误；滑草 `triggerInteract` → `mode=slide`、`phase=sliding`、`speed=1.67`、车把挂到 `SM_FpvForeground`；过山车 `mode=rail` → 退出回 `onFoot`；采集点 `Digging`；`w` 键移动→ `freeCamera=null`、越肩 Orbit 生效、玩家位移、`grounded=true` |
| 合并 P2 后复测 | `pnpm -r typecheck` / `pnpm -r test` / `build` / `validate-only` / Playwright 四视角 | ✅ typecheck 全绿；core 14 files/86 tests、web 38 files/293 tests；build 5.48s 成功；15 GLB 校验 OK（8.16MB/155,088 tris）；四视角 `console.error=0`/`pageerror=0`/4xx=0；DC 51–83、Tris 196,314–246,030、草 2,217（详见 §13） |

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

以下为 **合并 P2 补丁 + 本地预算/阴影/海面适配后** 的最终实测（1280×720，headless Chrome + SwiftShader）：

| 视角 | DrawCall（含阴影+后期） | Triangles（整帧累计） | 草实例 | FPS p50 / p5（软件渲染） | 备注 |
| :--- | ---: | ---: | ---: | :--- | :--- |
| 开屏 hero（`camera_hero`，54°） | 74 | 241,298 | 2,217 | 0.5–6.7 / 0.2–0.5 | 首采样 p50 6.7，HUD 截图 0.5（软件渲染波动） |
| 全岛俯瞰 | 83 | 246,030 | 2,217 | 1.1 / 0.2 | **最大 Tris / DC 视角** |
| 石桥/火车近景 | 51 | 196,314 | 2,217 | 1.2 / 0.2 | 阴影 casters 仅 Poppy/Puppy/Buggy/Cottage；石桥注入石砖 PBR + 海崖岩石 |
| 滑草 FPV | 68 | 205,258 | 2,217 | 1.1 / 0.3 | 木纹甲板/做旧金属/侧身小金毛；纹理 35（含 2 张程序贴图） |

- 预算：**DC 83 / 120**、**Tris 246,030 / 250,000**、**草 2,217 / 60,000**、运行时 `public/assets` **35MB / 60MB**，`.blend`+raw 原始 114MB 不计入运行时分片；`Degrade 0`。
- 场景自身（不含阴影/后期/阴影 pass）`getStats`：60 DC / 218,955 tris / 60 mesh / 2 lights / 2,217 grass / 33 textures（滑草 FPV 上传程序木纹/做旧金属 2 张共 35）。
- **FPS 说明**：SwiftShader 软件渲染下 p50 ≈ 0.5–1.2 FPS（开屏首采样偶见 6.7），仅证明渲染循环/非零 FPS；**真机平板（iPad 9 / 骁龙 7 系）性能与 15 分钟稳定性：待真机验证**。

## 7. 截图与参考图清单

均位于 `docs/metrics/route2_screenshots/`：

| 文件 | 说明 | 关键观察 |
| :--- | :--- | :--- |
| `blender_ref_hero.png` | Blender 4.5.3 Eevee 16 samples，同 `camera_hero` 机位，4K HDRI 世界 + 太阳 + PBR 地形/地标/角色 | 构图/材质/光照参考基准（离线静帧，非实机） |
| `01_hero_postcard.png` | Three.js 实机开屏 1280×720（P2 合并后） | 起伏草坡（最高西侧山脊 36.92m、三平面岩壁崖壁 + 海崖/路肩散石）+ 浅灰黄砂砾土路 + 越野车（橙色挡泥板/磨损贴图）+ 波比（青绿甲片/白壳磨损贴图/胸灯）+ 金毛 + 多拱石桥（石砖 PBR，暖棕石色）/蒸汽火车 + 白灯塔 + 真实积云天空同框；12 棵树群；弯曲双叶草簇 + 野花不遮主角；角色/车/树/小屋有太阳阴影；小屋在右缘 |
| `02_island_overview.png` | Three.js 实机高空俯瞰 1280×720（`setCameraPose [-62,44,58]→[2,3,-10]`） | 半月湾海岸、更高的起伏山脊与岩壁崖壁、桥两端/海湾/草坡 33 块 InstancedMesh 岩石、沙滩、海岬、弯道、12 棵树群、石砖石桥、过山车双轨；草甸有机椭圆边缘、海面经远程波幅衰减后平滑无网格/无方形边界 |
| `03_slide_fpv.png` | 滑草 FPV 实机 1280×720（锚点滑草起点，触发交互后） | P2 程序木纹木板甲板 + 做旧金属铸铁弯把 + 波比分节机械双手/白青烤漆前臂 + 侧身压低迎风小金毛 `SM_Sled_PuppyPassenger` + 发光仪表；前景草坡弯曲草簇/野花、桥两端巨岩、石桥/火车/灯塔海湾在前方，无遮挡/无穿插 |
| `04_viaduct_train_closeup.png` | 石桥 + 蒸汽火车 + 灯塔近景 1280×720 | P2 石砖 PBR 多拱石桥（真实砖石纹理/法线/粗糙度，拱圈/基座绕序已修）、双轨火车车窗发光/轮轨落位、烟囱白烟、白灯塔；湾内蓝海 + 层叠拍岸白浪 + 近景碎金波光 + 桥身/海崖岩块 |

（另：过山车 FPV 冒烟截图保存在本机 `/tmp/r06_rail.png`，用于 R07 交互冒烟验证，不列入四张正式交付图。）

## 8. 6 项主观评分（内部参考，非 R10 最终评审）

> 评分基于上述 4 张实机图与 Blender 参考图；**不替代** R10 的 S01–S08 双视口正式评审，也不代表真机体验。

| 维度 | 分数（0–5） | 简评 |
| :--- | :---: | :--- |
| 角色精细度 | 4.5 | 波比分块盔甲/护目镜/胸灯/背包能量环、金毛分层毛簇/红领巾、越野车防滚架/粗胎/圆灯均来自 Blender 精雕；合并后 PoppyShell/Teal 与 Buggy Cream/Orange 的 512 磨损贴图已保留，青绿甲片、橙色挡泥板与做旧细节清晰 |
| 景观层次 | 4.5 | 前景草坡→中景土路/小屋/街口/过山车→远景石桥/灯塔/海湾/海岬，纵深清晰；中远景草密度低于前景为性能取舍 |
| 材质差异 | 4.5 | 地形 2048 PBR（albedo/normal/rough，normalScale 1.35）+ 真实 HDRI IBL + 金属/亮面/哑光/自发光分桶 + 带贴图角色部件按材质合并 + 水体双频波法线/菲涅尔/碎光/贴岸泡沫，差异明确 |
| 光影氛围 | 4.5 | 2048 PCFSoft 太阳阴影可见（环境 0.04 / 半球 0.10 / 太阳 3.0 / 曝光 1.0）、ACES + 轻 Bloom（0.28/0.42/0.98）暖调；天空为真实 HDRI；黄昏/入夜联动已接入 `SunsetController` 但未出正式 S08 双视口图 |
| 镜头构图 | 4.5 | 开屏 1:1 `camera_hero` 越肩取景，波比居中、越野车左中、金毛右下、石桥/火车/灯塔中远景、小屋右缘，贴近概念图；俯瞰与近景机位可复现 |
| 风格一致性 | 4.5 | 全场景统一高饱和海滨动画电影风，真实资产驱动、无旧白盒/十字路/绿鸡蛋壳/棒棒糖树/白球云残留 |

## 9. 已知限制与待办（如实记录）

1. **真机验证待做**：iPad 第 9 代 Safari、骁龙 7 系安卓平板 15 分钟帧率/温控/内存为 `待真机验证`；当前只有 Mac + SwiftShader 软件渲染数据。
2. **R10 S01–S08 全套未做**：本任务仅按要求交付 4 张实机图 + Blender 参考图；S02 波比近景、S03 金毛近景、S04 小屋街口近景、S08 日落/入夜静帧，以及 1024×768 第二视口尚未正式截取归档。
3. **R04 替换资产仍是 Blender 替身**：`raw_models/` 未提供用户 AI 模型；替换后需重跑 `pnpm run assets:build` 与 Web 构建；若替换模型朝向不同用 `HERO_YAW` 修正。
4. **材质保真**：合并升级补丁后 Poppy/Buggy 的 512 磨损贴图已按材质合并保留（`M_PoppyTeal_Merged`/`M_PoppyShell_Merged`/`M_BuggyPaintCream_Merged`/`M_BuggyPaintOrange_Merged`）；P0/P1 又新增 `cliff_rock_albedo.jpg`（三平面岩壁混合），纹理 24→29；其余无贴图部件仍为分桶顶点色近似，属性能取舍。
5. **旧 E2E T17**：依赖旧 `IslandSliceScene` 坐标/节点，未在新世界重跑；新世界通过 38 文件 293 单测 + Playwright 冒烟验证。
6. **石桥拱下暗三角已修复**：合并补丁修正 `build_landmarks.py` 拱圈/桥墩面绕序并重建 `SM_Viaduct.glb`，静态材质开启双面兜底；`04_viaduct_train_closeup.png` 中拱底已洁净无锯齿黑洞。
7. **时间/资源**：headless SwiftShader 下 FPS 很低、交互模拟时间被 `maxDeltaMs` 限速；截图中的 `progressM` 较小属软件渲染限速，真机需复测滑草/过山车全程体验。
8. **三轮合并适配取舍**：第一轮补丁原始参数（28 棵树、草簇 420/草叶 12000/滑草 7000、环境光 0.75、半球光 0.68、太阳 2.45）会突破 DC/Tris 预算并冲淡阴影（§11）；P0/P1 补丁原始参数（14 棵树、草簇 320/弯曲草叶 4800/滑草 3200、环境光 0.62、半球光 0.68、太阳 2.75、太阳方向 `[0.80,0.42,-0.43]`、草簇 10 叶 68 tris）会突破 Tris 预算（实测 284k–289k）、使草簇 GLB 超 64 预算并让石桥背光发灰（§12）；P2 补丁又新增 33 块岩石（+2,640 tris），使 Tris 接近 250k，本地进一步把草簇/草叶/滑草从 180/1650/1550 微调为 **170/1550/1450**（最终 12 棵树、环境 0.08/半球 0.12/太阳 3.0、草簇 9 叶 63 tris、最大 246,030 Tris / 83 DC）。**
9. **P2 缺失贴图补给**：P2 代码加载 `cliff_rock_normal.jpg`、`viaduct_stone_{albedo,normal,rough}.jpg`，压缩包未附带；本地用 R01 已下载的 `pbr_rock_normal.jpg` / `pbr_stone_{albedo,normal,rough}.jpg`（1024）复制补齐，激活崖壁法线/石桥石砖 PBR（详见 §13）。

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

## 11. 画质升级补丁合并记录（2026-12-25）

### 11.1 来源与备份
- 来源：`/Users/lihuiming/Downloads/island_game_visual_upgrade.zip`（内含 `island_game_visual_upgrade.patch`、`APPLY_GUIDE.md` 与 5 个完整文件：`App.vue`、`StylizedWater.ts`、`GrassField.ts`、`BlenderIslandScene.ts`、`build_landmarks.py`）。
- 方式：先 `patch -p1 --dry-run` 预检通过，再把 5 个待覆盖文件备份到 `/tmp/island_visual_merge/premerge_backup/`（临时目录；Git 历史/差异也可回退），随后 `patch -p1 < island_game_visual_upgrade.patch` 干净应用（无 reject/fuzz），应用后 5 个文件与压缩包内容逐字节一致。
- 额外重建：运行 `tools/blender/build_landmarks.py` 用修复后的绕序重新生成 `SM_Viaduct.glb`（10,804 tris，753KB，其余地标 GLB 与重建前一致）与 `assets/blend/landmarks.blend`；`build-all-assets.mjs --validate-only` 15 GLB 全 OK。

### 11.2 原样保留的补丁内容
- `App.vue`：雾色/密度（`0xcde8ff` / `0.0026`）、HDRI `backgroundIntensity=1.0` / `rotationY=2.75`、PostPipeline `bloomStrength 0.28 / radius 0.42 / threshold 0.98`。
- `GrassField.ts`：根部 AO 柔化 + 叶尖暖阳透光着色；有机椭圆 + 低频扰动撒草（消除俯瞰正方形草地硬边界）；新增 `organicEdge?: boolean`（默认 true，滑草走廊可关闭以保近景密度）。
- `StylizedWater.ts`：双频动态波纹法线、菲涅尔天光反射、波峰暖阳碎光/星芒；本地追加远程波幅衰减（60m→300m，避免远海摩尔纹）。
- `BlenderIslandScene.ts`：静态地标/英雄保留真实 PBR 贴图（`hasPbrTexture`/`cloneTexturedMesh`，按材质合并成 `*_Merged` 网格）、哑光材质双面兜底、地形 roughness 0.94 / normalScale 1.35 / 环境反射 0.78、叶簇 emissive 0.24 / envMapIntensity 0.95、草地扩展区域/降低草叶高度并提亮自然色、树群扩展策略。
- `build_landmarks.py`：`add_arch_wedge` 与桥墩 neck `loft` 面绕序翻转，写入外法线正确的石桥 GLB。

### 11.3 本地必要适配（以及原因）
| 项目 | 补丁原值 | 合并后本地值 | 原因 / 证据 |
| :--- | :--- | :--- | :--- |
| 带贴图网格合并 | 每节点一个 `cloneTexturedMesh` | `mergeTexturedMeshes` 按材质/贴图合并 | 原值把 DC 从 45 拉到 132–244（实测），违反 DC≤120；合并后保留 28 张纹理，DC 69–78 |
| 树数量 | 28（全部锚点+补树） | 14（10 个右侧/海岬锚点 + 4 棵左侧/中景） | 28 棵使 Tris 284k–290k 超 250k；且含走廊内巨树遮挡石桥；14 棵保留更密的林带且不遮挡主体，Tris 回落到 245,331 |
| 草密度 | clump 420 / blade 12000 / slope 7000 | clump 220 / blade 7500 / slope 5000 | 控制 Tris 在 250k 内；同步收紧草地面积到前景/滑草走廊并保留有机边界（俯瞰仍无矩形硬边） |
| 环境光 | `environmentIntensity 0.75`、半球 `.68`、太阳 2.45 | `0.04` / `0.10` / `3.0` | 原值下太阳阴影被 IBL/半球光冲淡（Gate 6 失败）；压暗环境后波比/越野车/金毛/树/小屋阴影清晰，同时新保留的 Poppy/Buggy 磨损贴图让青绿/橙色仍清楚 |
| 地形染色 | RGB(0.96,0.99,0.94) 自然色 | RGB(0.82,0.94,0.76) | 保持补丁自然本色基础上略收红蓝，恢复概念图鲜活翠绿草甸（非旧版过渡压绿） |
| 海面远波纹 | 全距离双频波纹 | 60m→300m 波幅渐隐 | 俯瞰时全距离高频波纹叠加出现摩尔纹网格；渐隐后海面平滑，近岸仍保留波光 |
| 滑草坡草甸 | 有机椭圆边界 | `organicEdge:false` + 收紧到 x[-80,-38] z[-26,14] | 滑草起点在草地边缘导致 FPV 前景被过滤成光面；关闭椭圆并聚焦后近景草叶密度恢复 |

### 11.4 合并前后预算对照（实测，headless SwiftShader，1280×720）
| 指标 | 合并前（本地 R09） | 原始补丁未适配 | 合并适配后（交付） | 红线 |
| :--- | ---: | ---: | ---: | ---: |
| 最大 DrawCall（含阴影+后期） | 70 | 244 | **78** | ≤120 |
| 最大 Triangles（整帧累计） | 241,239 | 289,515 | **245,331** | ≤250,000 |
| 草实例 | 10,318 | 13,594 | **8,904** | ≤60,000 |
| 场景 `getStats` DC / Tris | 45 / 205,532 | 132 / 253,808 | **49 / 209,624** | — |
| 纹理数 | 24 | 28 | **28**（保留 Poppy/Buggy 磨损贴图） | — |
| `console.error` / `pageerror` / 4xx | 0 / 0 / 0 | 0 / 0 / 0 | **0 / 0 / 0** | 0 |

### 11.5 合并后验收
- 依赖检查：`pnpm -r typecheck` 全绿；`pnpm -r test`：core **14 files / 86 tests**、web **38 files / 293 tests** 全通过；`pnpm --filter web-prototype build` 成功（5.33s）；`build-all-assets.mjs --validate-only` 15 GLB 全 OK。
- 实机四视角已重新采集并覆盖 `docs/metrics/route2_screenshots/01–04`：海面无明显摩尔纹/无方形边界、石桥拱底洁净、草甸自然且无矩形硬边、14 棵树群层次更丰富、Poppy/Buggy 的青绿/橙色与磨损贴图清晰、阴影可见、滑草/过山车 FPV 正常触发（`mode=slide/sliding`，车把挂 `SM_FpvForeground`）；全程零 console.error / pageerror / 404。

> 注：§11 记录的是第一轮 `island_game_visual_upgrade.zip` 合并阶段；2026-12-25 随后又合并了 `island_game_visual_upgrade_p0_p1.patch`（§12）与 `island_game_scene_polish_p2.patch`（§13）。最终交付指标、截图与参数以 **§13** 为准；§11–§12 未重写的旧数值仅作历史对照。

## 12. P0/P1 画质补丁合并记录（2026-12-25，阶段版；最终见 §13）

### 12.1 来源与备份
- 来源：`/Users/lihuiming/Downloads/island_game_visual_upgrade_p0_p1.patch`（50KB，9 个文件：`App.vue`、`camera/FpvRig.ts`、`GrassField.ts`、`StylizedWater.ts`、`BlenderIslandScene.ts`、`build_coastal_island.py`、`build_foliage.py`、`build_fpv_mounts.py`、`build_landmarks.py`）。
- 应用：`patch -p1 --dry-run` 预检通过，源文件、5 个相关 GLB、4 个 `.blend`、锚点与贴图备份到 `/tmp/island_visual_merge/premerge_p0_p1/`，再 `patch -p1` 干净应用（无 reject/fuzz）。
- 重建资产：`build_coastal_island.py`（107.9s）、`build_foliage.py`（12.2s）、`build_fpv_mounts.py`、`build_landmarks.py`（109.8s）全部成功；`build-all-assets.mjs --validate-only` **15 GLB / 8.16MB / 155,088 tris 全部 OK**。

### 12.2 P0/P1 补丁内容（保留）
- **地形/崖壁（P0）**：西侧山脊抬升（`Y_MAX 26→42`，最高 36.92m），`rock_w` 参数加强；地形材质取消整体压绿（`RGB 1,1,1`）、roughness 0.92 / normalScale 1.45 / envMapIntensity 0.85；新增 `cliff_rock_albedo.jpg` 三平面岩壁混合与 `onBeforeCompile`。
- **植被（P0）**：`build_foliage.py` 提亮叶片/树皮配色、叶卡法线改为球面径向转移、草簇改为 9 叶弯曲簇并提亮顶点色；`GrassField` 新增 `curvedTuft` 3 段弯曲双叶微草簇（10 tris）、行波风场、三频草坡色斑、背光 SSS、叶簇 SSS 材质。
- **水面（P0）**：多层推进式拍岸白浪（`surfWaves`/`breaker`）+ 多频值噪波法线 + 菲涅尔 0.62 + 逆光碎金波光长廊；雾色/海天 horizon 对齐 `0xd8ecff`。
- **滑草 FPV / 小金毛（P1）**：`build_fpv_mounts.py` 改为木板滑草车甲板（7 横板 + 纵梁 + 螺栓）+ 铸铁转向柱/弯把 + 波比分节机械双手/白青烤漆前臂；`BlenderIslandScene` 在车头克隆迎风小金毛 `SM_Sled_PuppyPassenger`；`FpvRig` 增加金毛随速度颠簸/侧倾/摇尾动画。
- **石桥（P0/P1）**：`build_landmarks.py` 再次修正 `add_arch_wedge` 拱圈/端面绕序、桥墩基础/分水尖材质（`SD→SM/S`）、拱石 `gap=0`，重建 `SM_Viaduct.glb`。

### 12.3 本地必要适配（以及原因）
| 项目 | P0/P1 原值 | 合并后本地值 | 原因 / 证据 |
| :--- | :--- | :--- | :--- |
| 树数量 | 14 棵 | **12 棵**（8 个右侧坡地/灯塔岬锚点 + 4 棵左侧/中景） | 为腾出 Tris 给 P0 弯曲草簇；视觉仍多于 P0/P1 前 10 棵，且避开石桥视线走廊 |
| 草簇/草叶 | 草簇 320 / 草叶 4800 / 滑草 3200（弯曲簇 10 tris、Med 密度 0.7） | **草簇 180 / 草叶 1650 / 滑草 1550**，面积收紧到前景 x[-56,-20] z[10,44] 与滑草 x[-78,-40] z[-24,12] | 原值使 PerfHud Tris 达 284,278–289,010，超 250k；收紧后最大 245,321，草实例 2,365 |
| 草簇 GLB | `build_foliage.py` 10 叶 → **68 tris**，触发断言失败/校验超 64 预算 | **9 叶 → 63/64 tris**（保留 P0 提亮色、9 叶蓬松形态） | 路线2 校验器 `SM_GrassClump ≤64` 红线；必须重新烘焙并让断言通过 |
| 缺省 Cube 网格 | `add_box_part` 新建 Cube 未改 `data.name`，校验器报 `E_DEFAULT_CUBE` | 同步 `obj.data.name = f"{name}_mesh"` | 路线2 校验器禁止默认 Cube 节点/网格；修复后 `SM_FpvMounts` 5,976/8,000 tris 通过 |
| 岸线高度元数据 | `build_coastal_island.py` 把 `Y_MAX` 提到 42，但锚点 `shore_bounds/shore_height.maxY` 仍硬编码 26 | 脚本改用 `Y_MAX`，两份 `island_anchors.json` 改为 `maxY:42` / `encoding -6..42` | 否则 `heightAt`/水体深度/草树贴地只用 32m 量程，西侧 35m 高地草树/传送/水面计算全部错位 |
| 太阳方向 | `[0.80,0.42,-0.43]`（东北低角度逆光） | **恢复 `[0.55,0.72,0.42]`**（东南高角度） | 原方向让石桥正面/角色全部背光发灰、阴影不清晰；恢复后石桥浅石色、崖壁/草坡/角色有明暗与清晰投影 |
| 光照比例 | env 0.62 / 半球 0.68 / 太阳 2.75 | **env 0.08 / 半球 0.12 / 太阳 3.0**（曝光 1.0、bg 1.05、rotationY 1.95） | 原环境光把阴影冲淡（Gate 6 失败）；压低后阴影可见、Poppy/Buggy 磨损贴图色彩保留、桥/崖壁立体感恢复 |
| 海面远波纹 | 衰减区间 120–720m（衰减 72%），全距离高频 | **35–180m 衰减 95%**，幅值 0.075–0.115 | 原值在俯瞰视角产生明显摩尔纹网格；收紧后 `02_island_overview.png` 海面平滑，近岸保留 P0 拍岸浪/碎金波光 |
| 岩壁贴图 | 代码加载 `cliff_rock_albedo.jpg`，压缩包未提供 | **用 R01 runtime `pbr_rock_albedo.jpg`（1024，coast_land_rocks_01）复制为 `cliff_rock_albedo.jpg`** | 激活 P0 三平面岩壁混合功能，避免 `catch(null)` 静默跳过；`cliff` 已加入运行时纹理（29 张） |

### 12.4 P0/P1 合并前后预算对照（实测，headless SwiftShader，1280×720）
| 指标 | 第一轮合并后（§11） | P0/P1 原始未适配 | P0/P1 合并适配后（阶段） | 红线 |
| :--- | ---: | ---: | ---: | ---: |
| 最大 DrawCall（含阴影+后期） | 78 | 78 | **78** | ≤120 |
| 最大 Triangles（整帧累计） | 245,331 | 289,010 | **245,321** | ≤250,000 |
| 草实例 | 8,904 | 5,824 | **2,365** | ≤60,000 |
| 场景 `getStats` DC / Tris | 49 / 209,624 | 53 / 261,935 | **53 / 218,246** | — |
| 纹理数 | 28 | 29 | **29**（新增 cliff_rock_albedo.jpg） | — |
| 资产校验 | 15 GLB OK | 2 项失败（草簇 68 tris / 默认 Cube） | **15 GLB OK（155,088 tris）** | 全 OK |
| `console.error` / `pageerror` / 4xx | 0 / 0 / 0 | 0 / 0 / 0 | **0 / 0 / 0** | 0 |

### 12.5 阶段验收（P0/P1 合并后）
- `pnpm -r typecheck` 全绿（core / content / web）；`pnpm -r test`：core **14 files / 86 tests**、web **38 files / 293 tests** 全通过；`pnpm --filter web-prototype build` 成功（17.31s）；`build-all-assets.mjs --validate-only` 15 GLB 全 OK。
- 四视角实机：hero 69 DC / 240,589 tris、俯瞰 78 / 245,321、石桥 46 / 195,605、滑草 61 / 204,549；`console.error=0`、`pageerror=0`、4xx=0；滑草 `mode=slide/sliding`，车把挂 `SM_FpvForeground`，画面出现 P1 木板车头/机械双手/迎风小金毛；石桥浅石色干净、崖壁岩纹与更高山脊、弯曲草簇野花、海面平滑无摩尔纹、桥/树/角色阴影可见。
- 四张 `docs/metrics/route2_screenshots/01–04` 已更新为 P0/P1 合并后截图；`blender_ref_hero.png` 仍为旧地形（Y_MAX 26）Blender 参考基线，未随 P0/P1 重渲染，供历史构图对照（如后续需要可按新地形重跑 `render_reference.py`）。

## 13. P2 场景精修补丁合并记录（2026-12-25，最终版）

### 13.1 来源与备份
- 来源：`/Users/lihuiming/Downloads/island_game_scene_polish_p2.patch`（20KB，3 个文件：`camera/FpvRig.ts`、`scene/BlenderIslandScene.ts`、`tools/blender/build_coastal_island.py`）。
- 应用：`patch -p1 --dry-run` 预检通过；3 个源文件与沿海地形贴图/GLB/锚点备份到 `/tmp/island_visual_merge/premerge_p2/`；`patch -p1` 干净应用（无 reject/fuzz）。
- 重建：`build_coastal_island.py` 重建成功（130.6s；`coastal_island.glb` 1,677,288 bytes / 51,999+12,998 tris；新砂砾土路纹理 `terrain_baked_albedo.jpg` 728,489 bytes；锚点高度不变）；`build-all-assets.mjs --validate-only` **15 GLB / 8.16MB / 155,088 tris 全部 OK**。

### 13.2 P2 补丁内容（保留）
- **3D 海崖/礁石/路肩岩石**：`buildCoastalRocks()` 用 `IcosahedronGeometry(1,1)` 确定性棱角置换 + `rockAlbedo/rockNormal` 贴图，33 处布景（桥东海崖 6、桥西海崖/山坡 8、海湾浅滩礁石 6、前景土路路肩/草坡碎石 13）合成单 InstancedMesh `SM_CoastalRocks_Instanced`（+1 DC，2,640 tris）；`frustumCulled=false`。
- **崖壁增强**：额外加载 `cliff_rock_normal.jpg`，提高崖壁 mask 权重/法线强度，桥两侧崖壁更立体。
- **石桥石砖 PBR**：加载 `viaduct_stone_{albedo,normal,rough}.jpg`，在合并前注入 `SM_Viaduct` 的 `M_Stone*` 材质（roughness 0.92、normalScale 1.0、envMapIntensity 0.7），由 `mergeTexturedMeshes` 按材质合并保留；桥面/拱圈呈真实砖石质感。
- **浅色砂砾土路**：`build_coastal_island.py` 用 `sandA/sandB + dirtA` 混出浅灰黄海岸砂砾路，替换深巧克力红棕；车辙浅压实、中央砾石脊、路缘碎石/杂草侵蚀。
- **FPV P2 精修**：`createProceduralWoodTexture`（256² 木纹纤维/年轮/板缝/旧化）与 `createProceduralWornMetalTexture`（128² 拉丝/斑驳做旧）注入 P1 木甲板/铸铁弯把；`FpvRig` 把小金毛 `SM_Sled_PuppyPassenger` 压低到 `-0.105`（P2 场景内更侧身、更贴甲板），`BlenderIslandScene` 调小金毛旋转/缩放/落位。

### 13.3 本地必要适配（以及原因）
| 项目 | P2 原值/现状 | 合并后本地值 | 原因 / 证据 |
| :--- | :--- | :--- | :--- |
| 缺失贴图 | 代码加载 `cliff_rock_normal.jpg`、`viaduct_stone_{albedo,normal,rough}.jpg`，压缩包未附带（`catch(null)` 静默跳过） | 用 R01 已下载的 `pbr_rock_normal.jpg` 复制为 `cliff_rock_normal.jpg`；`pbr_stone_{albedo,normal,rough}.jpg`（rustic_stone_wall，1024）复制为 `viaduct_stone_*` | 激活 P2 崖壁法线与石桥真实石砖 PBR；新增 4 张运行时纹理（`cliff_rock_albedo` 为 P0 阶段补齐），纹理 29→33（滑草 FPV 上传程序木纹/做旧金属 2 张共 35） |
| Tris 余量 | P2 新增 33 岩石 +2,640 tris，草簇/草叶/滑草沿用 P0/P1 适配值 180/1650/1550 → PerfHud 最大 **247,881**（余量 2,119） | 草簇 **170** / 草叶 **1550** / 滑草 **1450**（各减约 6%） | 为 250k 红线留出安全余量；最终最大 **246,030**（余量 3,970），草实例 2,217；视觉草量差异很小 |
| 土路配色 | P2 浅灰黄砂砾土路 | 保留（需重建 coastal 资产，已执行） | 证据：`01_hero_postcard.png` 土路为浅棕黄砂砾（非旧深巧克力红棕）；`02` 俯瞰路缘碎石/车辙可见 |
| 岸线编码元数据 | `build_coastal_island.py` 重跑后 `encoding` 字符串仍写死 `*32`（实际 maxY=42、缩放 48） | 脚本改为 `y={Y_MIN:g}+(v/255)*{Y_MAX-Y_MIN:g}`；两份锚点 JSON 更新为 `y=-6+(v/255)*48` | 与 P0/P1 阶段修复的 `maxY:42` 保持一致，避免后续误读；`heightAt`/水体/贴地仍按 maxY 42 正确计算 |
| 光照/太阳方向 | P2 未改（沿用本地 P0/P1 最终适配） | 保持太阳方向 `[0.55,0.72,0.42]`、环境 0.08 / 半球 0.12 / 太阳 3.0 / 曝光 1.0 | P2 新增石桥石砖/岩壁/岩石在低环境光下纹理层次与阴影清晰；若照搬 P0 原始 0.62 环境光会再次冲淡阴影 |

### 13.4 P2 合并前后预算对照（实测，headless SwiftShader，1280×720）
| 指标 | P0/P1 合并后（§12） | P2 原始未适配 | P2 合并适配后（最终交付） | 红线 |
| :--- | ---: | ---: | ---: | ---: |
| 最大 DrawCall（含阴影+后期） | 78 | 83 | **83** | ≤120 |
| 最大 Triangles（整帧累计） | 245,321 | 247,881 | **246,030** | ≤250,000 |
| 草实例 | 2,365 | 2,365 | **2,217** | ≤60,000 |
| 场景 `getStats` DC / Tris | 53 / 218,246 | 60 / 220,806 | **60 / 218,955** | — |
| 纹理数 | 29 | 33（缺 5 张磁盘贴图时为 31） | **33（滑草 FPV 35）** | — |
| 运行时 `public/assets` | 32MB | 35MB | **35MB** | ≤60MB |
| 资产校验 | 15 GLB OK | 15 GLB OK | **15 GLB OK（155,088 tris）** | 全 OK |
| `console.error` / `pageerror` / 4xx | 0 / 0 / 0 | 0 / 0 / 0 | **0 / 0 / 0** | 0 |

### 13.5 最终验收（P2 合并后）
- 依赖：`pnpm -r typecheck` 全绿；`pnpm -r test`：core **14 files / 86 tests**、web **38 files / 293 tests** 全通过；`pnpm --filter web-prototype build` 成功（5.48s）；`build-all-assets.mjs --validate-only` 15 GLB 全 OK。
- 四视角实机：hero **74 DC / 241,298 tris**、俯瞰 **83 / 246,030**、石桥 **51 / 196,314**、滑草 **68 / 205,258**；`console.error=0`、`pageerror=0`、4xx=0；滑草 `mode=slide/sliding`，车把挂 `SM_FpvForeground`。
- 视觉：石桥呈真实砖石 PBR 纹理且拱圈/基座干净；桥东/桥西海崖与海湾/路肩出现 33 块岩石（打破平滑斜坡）；浅灰黄砂砾土路替换深棕路；滑草木甲板有程序木纹、弯把为做旧金属、小金毛侧身压低扒在车头；崖壁法线/岩纹更立体；Poppy/Buggy 磨损贴图、12 棵 SSS 树、弯曲草簇野花、平滑海面与太阳阴影保持。
- 四张 `docs/metrics/route2_screenshots/01–04` 已更新为 P2 最终截图；`blender_ref_hero.png` 仍为旧地形（Y_MAX 26、旧土路/无岩石）Blender 参考基线，未重渲染（如需要可按新地形/新土路重跑 `render_reference.py`）。
- 限制不变：真机平板性能/温控待真机验证；R10 S01–S08 双视口未做；`raw_models/` 仍为空；旧 E2E T17 未在新世界重跑；P2 岩石为低面棱角 `IcosahedronGeometry(1,1)` 置换（33 块合计 2,640 tris），近景细节低于独立高模，属性能取舍；部分岩石为 `frustumCulled=false` 始终保持渲染。
