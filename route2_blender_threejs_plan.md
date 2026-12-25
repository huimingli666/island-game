# 《光之积木岛》路线 2 融合终极执行方案（V2.0 · 多智能体派单版）

> **版本说明**：本文件将两份方案深度融合为唯一可执行真源：
> - 吸收 [光之积木岛_3D画质优化改进方案_V1.0.md](file:///Users/lihuiming/Downloads/光之积木岛_3D画质优化改进方案_V1.0.md) 的 **4 层材质铁律、6 大源码暗坑排雷、217k/250k 分项预算、Slow 4G 分级加载、S01–S08 固定镜头验收**；
> - 结合已拍板决策：**① 彻底废掉旧十字直马路与绿鸡蛋壳，用本机 Blender 4.5.3 LTS 重建弯曲海岸泥土路 + 跨海石桥蒸汽火车 + 白灯塔；② 暂无人力阶段，先靠 AI 辅助 + 本机 Blender 4.5 脚本跑出高质量开场样板（先过 Gate-A 样板门禁再铺全岛，同时支持随时放入合规 AI `.glb` 热替换）。**
>
> **本地已确认环境**：`/Applications/Blender.app/Contents/MacOS/Blender`（**Blender 4.5.3 LTS**，所有建模/烘焙/导出必须支持 `--background --python <script.py>` 无头可复现执行）。

---

## 1. 视觉转向宣言、构图基准与 4 层材质铁律

### 1.1 彻底废弃的旧元素（严禁残留）
- ❌ 十字蓝灰直马路（旧 `SM_Road_EW` / `SM_Road_NS`）
- ❌ 孤立半球绿鸡蛋壳山包（旧 `SM_EmeraldHill_Slope`）
- ❌ 平地圆盘大饼岛（旧 `SM_Island_Base` 顶点色）
- ❌ 简笔画白球剪纸云（旧 `M_CardCloud`）与棍子插绿球的棒棒糖树
- ❌ 宽塑料片草叶（`bladeWidth = 0.064` 硬直单面三角片）
- ❌ **全场景无脑套用 `ToonPbrMaterial`**（导致环境与角色材质趋同、接触阴影发灰）

### 1.2 1:1 对标概念图的构图清单
| 画面区域 | 目标内容 | 资产来源 |
| :--- | :--- | :--- |
| **左前景** | 起伏翠绿海岸草坡 + 蜿蜒带车辙的泥土小径 + 停靠的鸟山明风复古越野车 | Blender 雕刻地形（`R02`）+ `SM_Buggy.glb`（`R04`） |
| **中前景（越肩）** | 圆润微战损哑光白青小机器人波比（`1.45m`）+ 红领巾小金毛（`0.68m`，柔和金色毛块无真毛发） | `SK_Poppy.glb` / `SK_GoldenPuppy.glb`（`R04`） |
| **中景** | 海岸礁石峭壁 + 渐透蓝海与贴岸白浪 + **跨海多拱石桥与冒白烟的蒸汽火车** | Blender 地标（`R03`）+ `shore_height.png` 水体（`R05`） |
| **中右 / 坡侧** | 阳光小屋（暖瓦斜顶 + 门廊）+ 双轨枕木支撑的海湾过山车 + 自然衔接土路的红绿灯斑马线 | Blender 地标（`R03`）+ `island_anchors.json`（`R02`） |
| **远景与天穹** | 海岸岬角白灯塔 + **真实 2K/4K 晴空积雨云天空背景与独立匹配 IBL** | Blender 灯塔（`R03`）+ PolyHaven CC0（`R01`） |

### 1.3 强制 4 层材质分工（禁止混用）
| 组别 | 唯一允许材质 | 渲染与美术要求 |
| :--- | :--- | :--- |
| **地形、岩石、建筑、土路、石桥** | 普通 PBR（`MeshStandardMaterial` + 烘焙 AO + Normal + 差异化 Roughness） | **严禁套 Toon Ramp**！陶瓦、木材、石砖、玻璃、泥土必须依靠真实粗糙度区分质感，禁止用高饱和纯色代替材质。 |
| **波比、越野车、蒸汽火车、机械** | **Hybrid Toon-PBR** | 仅漫反射层采用柔和 2 阶 Ramp；保留真实金属/烤漆高光、环境 IBL 与克制边缘微磨损；细描边（深青蓝 `#1b3650`）仅限近景 LOD0，**LOD1+ 关闭**。 |
| **小金毛等生物** | 风格化 PBR + 温和 Fresnel / Rim | 柔和毛色分区、垂耳、眼鼻高光、红领巾布料折痕；**严禁根状真毛发与高密度毛发粒子**。 |
| **水面、草木、天空** | 专用轻量 Shader | 统一光源方向、雾色与 ACES 曝光（**禁止重复 ToneMapping**）；严控透明 Overdraw；远近草叶与空气透视统一雾化。 |

> **合规与人机分工**：严禁将私有 GDD 原图或源码上传至未经授权的外部图生 3D 服务。如开发者后续自行用授权/自制工具生成 `raw_models/{SK_Poppy,SK_GoldenPuppy,SM_Buggy}.glb` 放入仓库，执行 `pnpm run assets:build` 即可一键清洗热替换；在此之前由本机 Blender 4.5.3 脚本产出精雕多部件模型，绝不阻塞流程。

---

## 2. 6 大源码暗坑排雷清单（强制修复项）

以下暗坑均经对现有仓库源码核实，相关任务卡必须彻底根治并写测试/校验拦截：

| 编号 | 暗坑描述 | 强制修复方案 | 负责任务 |
| :--- | :--- | :--- | :--- |
| **P1** | **坐标契约错位**：旧 `SM_Home` 父节点在原点、子网格偏移在 `(-22, 1.9, 10)`，直接挂入底心在原点的 `.glb` 会错位 22 米。 | 新场景 `BlenderIslandScene` 所有模型父节点必须以真实世界坐标放置，`.glb` 内部底心统一归零于 `(0, 0, 0)`；严禁隐藏偏移父级。 | `R04`, `R06` |
| **P2** | **角色身高尺度冲突**：旧占位波比约 `2.6m`，但清单写 `1.35m`，且 `SK_Poppy_HandsMount` 等挂点不会随缩放自动迁移。 | 全链路统一波比目标身高为 **`1.45m`**（小金毛 `0.68m`），同步更新 `PlayerController` 碰撞胶囊、相机眼高/目标点与挂点位置（从正式模型内读取或绑定稳定父契约）。 | `R04`, `R06` |
| **P3** | **抗锯齿与阴影“伪降级”**：`antialias` 为 `WebGLRenderer` 构造期只读项；旧 `QualityManager` 阴影降级仅修改 `shadow.camera.far`，未能缩小覆盖或减少投影成本。 | 不再伪称运行时切换 `antialias`（明确标记为创建期档位项）；阴影降级必须**真实收窄玩家附近正交视锥（left/right/top/bottom）+ 开关次要投影物体 `castShadow` + 调整 `mapSize`**。 | `R05` |
| **P4** | **KTX2 转码器缺失 & 动画只播第 0 条**：`public/assets/basis/` 尚未部署，且 `RealAssetRegistry` 仅播放 `animations[0]`。 | `R01` 自动从 `node_modules/three/examples/jsm/libs/basis/` 拷贝转码文件至 `public/assets/basis/` 并验证实际解码；`R08` 实现 `idle / walk / slide / cheer`（30fps、in-place，无根运动）状态映射。 | `R01`, `R08` |
| **P5** | **天空背景与 IBL 混淆导致过曝/发灰**：普通 JPEG 背景不能当真 HDR 光照，若 HDRI 含强日光又叠加高强度主光会双重过曝。 | 将**视觉天空背景**与**环境反射 IBL** 显式分离管理；接入真 `.hdr` 前先用场景内**白/灰/金属校准球**固定曝光，再调 `environmentIntensity` 与主太阳光比例。 | `R05` |
| **P6** | **Slow 4G 首屏带宽超标**：1.6Mbps 下 15 秒理论总传输仅约 **3MB**（未扣 RTT 与解码），把全套正式美术塞进首屏必然超时。 | 实施 3 级分级加载：**① 首屏可操作（低 LOD + 必要贴图 ≤ 3MB gzip）→ ② 当前区高清资源 → ③ 远景/次要资源流式加载**；独立记录 3 个时间节点，**严禁把回退白盒计为画质验收通过**。 | `R08` |

---

## 3. 两阶段 10 任务依赖图（DAG）与文件所有权

采用**“先死磕开场样板过 Gate-A 门禁，再推进全岛动态与分级加载”**的两阶段推进策略：

```mermaid
flowchart LR
  subgraph P1["阶段一：高质量开场样板闭环 (R01-R06)"]
    R01["R01 CC0 HDRI/PBR + basis/ 转码器部署"]
    R02["R02 Blender 海岸山海 / 弯曲土路 / 高度图"]
    R03["R03 Blender 石桥 / 火车 / 灯塔 / 小屋 / 植被LOD"]
    R04["R04 主角 1.45m / 小金毛 / 越野车 / 滑草把管线"]
    R05["R05 Three.js 4层材质 / IBL分离 / 真降级 / 水草"]
    R06["R06 BlenderIslandScene + 物理碰撞 + 开场构图"]
    GA{{"Gate-A 样板门禁 (S01/S02/S03 ≥ 4/5)"}}
  end

  subgraph P2["阶段二：动态体验、分级加载与 8 镜头终验 (R07-R10)"]
    R07["R07 火车冒烟巡航 + 滑草 FPV + 双轨过山车"]
    R08["R08 Slow 4G 分级加载 + 4动画轨 + 入夜联动"]
    R09["R09 玩法/UI/核心单测零回归 + 预算守卫"]
    R10["R10 Eevee vs Three.js 双视口 S01-S08 终验"]
  end

  R01 --> R02
  R01 --> R03
  R01 --> R05
  R02 --> R04
  R02 --> R05
  R03 --> R04
  R04 --> R06
  R05 --> R06
  R02 --> R06
  R06 --> GA
  GA -- PASS --> R07
  R07 --> R08
  R08 --> R09
  R09 --> R10
```

### 文件所有权矩阵（防并发冲突）
| 并行轨 | 负责任务 | 独占写入目录 | 严禁修改 |
| :--- | :--- | :--- | :--- |
| **轨 A（外部资产与转码）** | `R01` | `tools/asset-pipeline/fetch-cc0-assets.mjs`、`assets/raw_cc0/`、`apps/web-prototype/public/assets/basis/`、`apps/web-prototype/public/assets/skybox/`、`apps/web-prototype/public/assets/textures/` | `packages/core/`、`src/ui/` |
| **轨 B（Blender 地形）** | `R02` | `tools/blender/build_coastal_island.py`、`assets/blend/coastal_island.blend`、`public/assets/models/coastal_island.glb`、`public/assets/textures/shore_height.png`、`packages/content/config/island_anchors.json` | `src/ui/`、`src/render/` |
| **轨 C（Blender 地标植被）** | `R03` | `tools/blender/build_landmarks.py`、`tools/blender/build_foliage.py`、`assets/blend/landmarks.blend`、`public/assets/models/{SM_Viaduct,SM_SteamTrain,SM_Lighthouse,SM_Cottage,SM_CoasterTrack,SM_CoastalTree*,SM_GrassClump*}.glb` | `src/ui/`、`packages/core/` |
| **轨 D（角色机械管线）** | `R04` | `raw_models/README.md`、`tools/blender/process_hero_models.py`、`tools/asset-pipeline/build-all-assets.mjs`、根 `package.json`（仅增补 `assets:build`）、`public/assets/models/{SK_Poppy,SK_GoldenPuppy,SM_Buggy,SM_GrassSled}.glb` | `packages/core/`、`src/ui/` |
| **轨 E（Three.js 渲染底座）** | `R05` | `apps/web-prototype/src/render/` | `packages/core/`、`src/ui/`、`tools/blender/` |
| **轨 F（整景/动态/回归）** | `R06`–`R09` | `apps/web-prototype/src/scene/`、`src/gameplay/`、`src/camera/`、`src/physics/`、`src/App.vue`（装配段）、`src/ui/`（仅锚点微调） | `packages/core/`（保持零改动） |
| **轨 Q（视觉门禁验收）** | `R10` | `tools/blender/render_reference.py`、`docs/metrics/route2_screenshots/`、`docs/metrics/route2_visual_review.md` | 不得修改红线标准 |

---

## 4. 性能预算与画质档位规格

### 4.1 同屏三角面分项预算（Med 最坏主要镜头，严守 `250k` 总上限）
| 类别 | 可见三角面预算 |
| :--- | ---: |
| 波比（`1.45m`）与小金毛（`0.68m`）含近景细节 | 22k |
| 小屋、过山车站台、车厢、火车、越野车、双轨 | 45k |
| 岛屿地形与岩石（不含远海低模） | 35k |
| 树、灌木（含 LOD）与其余植物 | 30k |
| 草浪（`InstancedMesh` 可见实例 ≤ 60k 硬上限） | 60k |
| 水面、天空与云 | 10k |
| 路面细节、灯塔石桥远景与小道具 | 15k |
| **合计 / 安全余量** | **217k / 33k（总上限 250k）** |

- **DrawCall 红线**：正常开场目标 **90–100**，最坏主要镜头 **≤ 120**（统计须包含阴影通道与后处理开销，不可仅数场景节点数）。
- **包体与首屏加载红线**：切片资源总包 `≤ 60MB`；Slow 4G 首屏可操作 `≤ 15s`（理论传输 `≤ 3MB` gzip）。

### 4.2 画质档位真生效规格
| 项目 | Low | Med（目标平板） | High（高配/展示） |
| :--- | :--- | :--- | :--- |
| **渲染像素比** | `0.8` | `1.0`（可压测 `1.25`） | `1.5–2.0`（按 GPU 负载） |
| **主光阴影（真降级）** | 关闭（依赖烘焙 AO/接触阴影） | `1024`，聚焦玩家附近 ±22m 正交范围 | `2048`，范围 ±36m |
| **草木 LOD** | 低密/短距离 | 近中景实例化 + 远景地表颜色承担 | 近景叶簇加密与柔和渐隐 |
| **角色/机械描边** | 关闭 | 仅近景主角 LOD0 开启 | LOD0 开启 |
| **水面 / 天空** | 简版波纹 + 静态天空 | 真实高度图水深 + 双尺度波纹 | 增强反光与局部波纹（不开全屏 SSR） |
| **后处理 / 抗锯齿** | 关后处理（构造期确定 AA） | 极轻选择性辉光（能源核/灯芯），日常禁 DoF | 按需复用 `PhotoMode` 静态观景，行进禁 DoF/运动模糊 |

---

## 5. 10 张原子化任务卡（`R01`–`R10`）

### 通用 Blender 4.5.3 LTS 避坑清单
1. 统一调用：`/Applications/Blender.app/Contents/MacOS/Blender --background --python <script.py>`（支持 `BLENDER_BIN` 环境变量覆盖）。
2. Blender 4.x `Principled BSDF` socket 名称：`'Specular IOR Level'`、`'Coat Weight'`、`'Transmission Weight'`、`'Emission Color'` + `'Emission Strength'`；严禁使用 3.x 旧名。
3. 每个脚本开头必须 `bpy.ops.wm.read_factory_settings(use_empty=True)` 清空默认立方体。
4. 导出 glTF：`export_format='GLB', export_yup=True, export_apply=True, export_texcoords=True, export_normals=True, export_materials='EXPORT', export_extras=True`；统一米制（1 BU = 1m）、底心原点、人物正面朝 `+Z`（Blender `-Y`）。

---

### R01：PolyHaven CC0 资产拉取、许可台账与 `assets/basis/` 转码器部署
- **阶段 / 波次 / 并行轨 / 前置依赖**：阶段一 / 波次 1 / 轨 A / 无
- **独占文件边界**：`tools/asset-pipeline/fetch-cc0-assets.mjs`、`assets/raw_cc0/`、`apps/web-prototype/public/assets/basis/`、`apps/web-prototype/public/assets/skybox/`、`apps/web-prototype/public/assets/textures/`
- **详细技术规格与排雷要点**：
  - **排雷 P4**：自动将 `node_modules/three/examples/jsm/libs/basis/`（`basis_transcoder.js` + `.wasm`）拷贝到 `apps/web-prototype/public/assets/basis/`，确保 `KTX2Loader` 真能解码。
  - 通过 **PolyHaven 公共 CC0 API** 下载晴空积雨云海岸 HDRI（如 `kloofendal_48d_partly_cloudy_puresky` 的 `2k .hdr`，≤ 6MB）及 6 套 1K/2K 无缝 PBR 贴图（草地、车辙泥土、海岸岩石、石砖、陶瓦、暖沙滩），写入许可台账 `assets/raw_cc0/LICENSES.md`。
  - **版权红线**：严禁将私有 GDD 原图/源码提交给外部未授权图生 3D 服务。
- **具体实现步骤**：
  1. 编写 `fetch-cc0-assets.mjs`（支持缓存复用、魔数校验、失败时打印清晰手动 URL 列表）。
  2. 部署 `apps/web-prototype/public/assets/basis/` 并校验 JS/WASM 文件非空。
  3. 同步输出运行时 1024px 优化平铺贴图与 `LICENSES.md`。
- **量化验收标准（DoD）与验证命令**：
  - `node tools/asset-pipeline/fetch-cc0-assets.mjs` 执行成功（或明列离线缺失 URL）。
  - `ls -lh apps/web-prototype/public/assets/basis/basis_transcoder.*` 均存在且非空；`LICENSES.md` 记录全部素材来源与 CC0 许可。
- **视觉反作弊红线**：
  - 严禁用代码画一张蓝色渐变 PNG 冒充真实 HDRI 全景图。

---

### R02：Blender 4.5.3 雕刻起伏海岸地形、弯曲车辙土路、四层烘焙与高度图
- **阶段 / 波次 / 并行轨 / 前置依赖**：阶段一 / 波次 1 / 轨 B / 依赖 `R01`
- **独占文件边界**：`tools/blender/build_coastal_island.py`、`assets/blend/coastal_island.blend`、`apps/web-prototype/public/assets/models/coastal_island.glb`、`apps/web-prototype/public/assets/textures/shore_height.png`、`packages/content/config/island_anchors.json`
- **详细技术规格与排雷要点**：
  - **彻底废除十字直马路与孤立绿鸡蛋壳**，塑造 `220m × 220m` 半月湾海岸山海地形（导出控制 `≤ 35k tris`，远海沉入 `y = -6m`，海平面 `y = 0.0m`）：左（西南）抬升成起伏草坡与观景台（高 `14–22m`），东/北切出岩石峭壁与海岬，中部伸出缓坡沙滩湾。
  - **弯曲带车辙泥土小径**：用 Bezier 曲线沿左山坡自然蜿蜒至阳光小屋、红绿灯斑马线节点、过山车站台与海湾观景点；在地形材质混合中刻画**压实泥土 + 双道车辙微凹 + 碎石边缘**。
  - 按高度、坡度与土路距离场混合 **草皮/泥土/沙滩/岩石** 四层 PBR 贴图，烘焙导出 `2048×2048` 整岛 Albedo + AO + Roughness/Normal。
  - 输出简化碰撞代理 `COL_Terrain`（`8k–15k tris`，`extras: { collider: true }`，与可达视觉面误差 `≤ 0.05m`）。
  - 导出 `shore_height.png`（`512×512` 线性高度图，`[-6m, +26m] → [0, 255]`）与包含 15 个锚点键的 `island_anchors.json`（含 `spawn_poppy`、`spawn_puppy`、`buggy_park`、`cottage_pos`、`traffic_crossing`、`slide_start`、`slide_path_points[]`、`coaster_station`、`coaster_curve_points[]`、`viaduct_start/end`、`train_curve_points[]`、`lighthouse_pos`、`gather_points[]`、`tree_scatter_points[]`、`shore_bounds`）。
- **具体实现步骤**：
  1. 编写参数化可复现脚本 `tools/blender/build_coastal_island.py`。
  2. 生成起伏地形、曲线土路、四层 PBR 烘焙纹理、`COL_Terrain` 与 `shore_height.png`。
  3. 导出 `coastal_island.glb`、`island_anchors.json` 并保存 `coastal_island.blend`。
- **量化验收标准（DoD）与验证命令**：
  - `/Applications/Blender.app/Contents/MacOS/Blender --background --python tools/blender/build_coastal_island.py` 退出码 0。
  - `coastal_island.glb` 非空且可见三角面 `≤ 35k`；`shore_height.png` 为合法 512×512 灰度图；`island_anchors.json` 包含全部 15 个锚点键。
- **视觉反作弊红线**：
  - 严禁生成平面圆盘岛、90° 十字直路或孤立半球馒头山；坡面与海岸必须自然起伏。

---

### R03：Blender 4.5.3 生产核心地标（石桥/蒸汽火车/灯塔/小屋/双轨过山车）与 LOD 植被
- **阶段 / 波次 / 并行轨 / 前置依赖**：阶段一 / 波次 1 / 轨 C / 依赖 `R01`
- **独占文件边界**：`tools/blender/build_landmarks.py`、`tools/blender/build_foliage.py`、`assets/blend/landmarks.blend`、`apps/web-prototype/public/assets/models/{SM_Viaduct,SM_SteamTrain,SM_Lighthouse,SM_Cottage,SM_CoasterTrack,SM_CoastalTree*,SM_GrassClump*}.glb`
- **详细技术规格与排雷要点**：
  1. **`SM_Viaduct.glb`（跨海多拱石桥，≤ 12k tris）**：7–9 座半圆石拱、入水桥墩、石砌护栏、枕木双轨；贴石砖 PBR + 烘焙 AO。
  2. **`SM_SteamTrain.glb`（复古蒸汽火车，≤ 14k tris）**：圆润鸟山明比例机车头（锅炉/烟囱/黄铜仪表/驾驶室窗框/连杆轮）+ 2 节复古车厢；保留烟囱挂点 `Mount_Smoke`。
  3. **`SM_Lighthouse.glb`（海岬白灯塔，≤ 6k tris）**：八角石基座 + 红白锥形塔身 + 玻璃灯笼发光芯 + 环形铁艺栏杆。
  4. **`SM_Cottage.glb`（阳光小屋，≤ 10k tris）**：墙面倒角、石基、陶瓦与檐沟、木门廊与斜撑、窗框百叶、烟囱台阶与花箱；**底心统一归零于 `(0,0,0)`**（消除 P1）。
  5. **`SM_CoasterTrack.glb`（双轨过山车，≤ 14k tris）**：沿 `coaster_curve_points` 生成双轨管 + 连接枕木 + 落地钢架支撑（彻底消除悬空单蓝管）。
  6. **3 类风格化树/灌木（各带近/中 LOD，共享 1K 图集）**：海岛阔叶树、风向偏冠树、小型灌木；弯曲分叉真实树干 + **Alpha Cutout 多层交叉叶片簇卡片**（法线朝外球形化，透光蓬松）。
  7. **3–5 组自然草丛与野花簇（`SM_GrassClump*.glb`，每簇 0.10–0.25m 自然高度为主 + 少量高草点缀）**：尖端收细微弯，供 Three.js 实例化铺展。
- **具体实现步骤**：
  1. 编写 `build_landmarks.py` 与 `build_foliage.py`（用 `bmesh` Bevel、布尔拱洞、阵列修饰器与 `shade_smooth`）。
  2. 为树木生成 `512×512` 透明叶片簇纹理（RGBA Cutout）。
  3. 逐个导出 `.glb` 并保存 `assets/blend/landmarks.blend`。
- **量化验收标准（DoD）与验证命令**：
  - 两个脚本均退出码 0；所有输出 `.glb` 均通过 `tools/asset-pipeline/validate-glb.mjs` 且单资产总面数在预算内。
- **视觉反作弊红线**：
  - 严禁用单球体/圆锥做树冠；严禁无桥墩直板桥或无支架悬空轨道。

---

### R04：主角/载具清洗管线（统一 `1.45m`）与 `pnpm run assets:build` 一键构建
- **阶段 / 波次 / 并行轨 / 前置依赖**：阶段一 / 波次 2 / 轨 D / 依赖 `R02`、`R03`
- **独占文件边界**：`raw_models/README.md`、`tools/blender/process_hero_models.py`、`tools/asset-pipeline/build-all-assets.mjs`、根 `package.json`（仅增补 `assets:build`）、`apps/web-prototype/public/assets/models/{SK_Poppy,SK_GoldenPuppy,SM_Buggy,SM_GrassSled}.glb`
- **详细技术规格与排雷要点**：
  - **排雷 P1 & P2**：强制底心原点 `(0,0,0)`、正脸朝 `+Z`；统一 **`SK_Poppy` 目标高 `1.45m`**（10k–14k tris，2K 合并图集）、**`SK_GoldenPuppy` 目标高 `0.68m`**（5k–8k tris，2K 图集，无真毛发）、**`SM_Buggy`**（10k–14k tris）、**`SM_GrassSled`**（滑草车与金属车把精模，4k–6k tris，精做 FPV 双手贴合）。
  - 自动注入/校验标准挂点：`SK_Poppy_HandsMount`、`SK_GoldenPuppy_MouthMount`、`SM_GrassSled_HandleBar`、`SM_Coaster_SafetyBar`。
  - **零阻塞兜底**：若 `raw_models/` 暂未放合规 AI `.glb`，由 Blender 生成**精雕多部件机械/动物模型**（波比含分块胸甲、肩肘膝机械关节、护目镜面罩、能源核、战损边缘 Mask、背包天线；小金毛含体积感口鼻垂耳、眼鼻高光、红领巾折痕；越野车含管状防滚架、圆灯、座椅、粗花纹大胎）；按既有规范预留 `idle`、`walk`、`slide`、`cheer` 4 条 in-place 30fps NLA 轨道。
  - 集成 `gltf-transform`（Meshopt + KTX2）输出压缩前后体积对比表。
- **具体实现步骤**：
  1. 编写 `process_hero_models.py` 与 `build-all-assets.mjs`，支持一键同时处理 `raw_models/` 覆盖或精雕兜底。
  2. 在根 `package.json` 增添 `"assets:build": "node tools/asset-pipeline/build-all-assets.mjs"`。
  3. 编写 `raw_models/README.md` 说明后续放入合规 `.glb` 重跑命令。
- **量化验收标准（DoD）与验证命令**：
  - `pnpm run assets:build` 退出码 0；4 个 `.glb` 均通过 `validate-glb.mjs` 且 `KTX2` 解码验证无误（合计 LOD0 面数不超预算）。
- **视觉反作弊红线**：
  - 临时兜底模型严禁退回单球/胶囊/方盒拼接；必须有真实倒角、分件机械与烤漆/金属/橡胶材质差异。

---

### R05：Three.js 渲染与真降级底座重构（4 层材质 + IBL 分离 + 贴岸水体）
- **阶段 / 波次 / 并行轨 / 前置依赖**：阶段一 / 波次 2 / 轨 E / 依赖 `R01`、`R02`
- **独占文件边界**：`apps/web-prototype/src/render/environment/HdriEnvironment.ts`、`apps/web-prototype/src/render/environment/StylizedWater.ts`、`apps/web-prototype/src/render/environment/GrassField.ts`、`apps/web-prototype/src/render/materials/MaterialClassifier.ts`、`apps/web-prototype/src/render/QualityManager.ts`、`apps/web-prototype/src/render/EngineHost.ts`
- **详细技术规格与排雷要点**：
  - **排雷 P5（背景与 IBL 分离 + 曝光校准）**：新建 `HdriEnvironment.ts`，用 `RGBELoader` 载入 `shinkai_sky.hdr`（JPEG 背景仅作视觉、绝不误当真 HDR 光照）；提供白/灰/金属校准球调试开关先定 ACES 曝光，避免 HDRI 日光与主方向光双重累加过曝。
  - **4 层材质铁律（`MaterialClassifier.ts`）**：显式按材质类别应用着色——环境/地形/建筑/土路/石桥保持普通 `MeshStandardMaterial` PBR（保留原始纹理/顶点色/蒙皮/alpha/双面属性），仅对波比/载具/火车应用 Hybrid Toon-PBR（LOD1+ 关描边），小金毛使用风格化 PBR + 温和 Fresnel；对 `ToonPbrMaterial` 做阴影亮度 A/B 对比，防止洗淡接触阴影。
  - **真实贴岸水体（`StylizedWater.ts`）**：基于 `R02` 的 `shore_height.png` 与 `shore_bounds` 采样真实水深，呈现浅青透底→湛蓝→深蔚蓝、双尺度波纹法线、紧贴峭壁与沙滩的断续白浪、浅水微焦散，以及与远景统一雾色融为一体的无边界海面（半径 ≥ `2400m`）。
  - **草木距离衰减（`GrassField.ts`）**：加载 `SM_GrassClump*.glb` 实例化，按地形遮罩避开土路/建筑/海水，增加距离雾化衰减与 LOD 淡隐，杜绝远近同样鲜亮高频闪烁。
  - **排雷 P3（真降级修复）**：在 `QualityManager.ts` 与 `EngineHost.ts` 中，注明 `antialias` 为构造期只读选项；阴影降级真实收窄玩家附近正交阴影视锥（`Med ±22m / 1024`, `High ±36m / 2048`）并开关次要物体 `castShadow`。
- **具体实现步骤**：
  1. 实现 `HdriEnvironment.ts` 与 `MaterialClassifier.ts`。
  2. 升级 `StylizedWater.ts`、`GrassField.ts`（兼容现有默认单测参数分支）。
  3. 修复 `QualityManager.ts` 与 `EngineHost.ts` 真阴影降级逻辑（低档关闭高开销后处理，常态仅保留极轻局部辉光）。
- **量化验收标准（DoD）与验证命令**：
  - `pnpm -r typecheck && pnpm --filter web-prototype test` 中所有 `render/` 测试全绿；水体岸线零方形边框。
- **视觉反作弊红线**：
  - 严禁继续用公式近似硬写方形/圆形海岸线；严禁使用强 Bloom、全屏景深或过曝调色掩盖瑕疵。

---

### R06：`BlenderIslandScene` 整景装配、`COL_Terrain` 碰撞与 **Gate-A 开场样板门禁**
- **阶段 / 波次 / 并行轨 / 前置依赖**：阶段一 / 波次 3 / 轨 F / 依赖 `R02`、`R04`、`R05`
- **独占文件边界**：`apps/web-prototype/src/scene/BlenderIslandScene.ts`、`apps/web-prototype/src/scene/index.ts`、`apps/web-prototype/src/physics/PlayerController.ts`（仅同步 `1.45m` 胶囊参数）、`apps/web-prototype/src/camera/OrbitFollowCamera.ts`、`apps/web-prototype/src/App.vue`（装配段）
- **详细技术规格与排雷要点**：
  - **排雷 P1 & P2**：严格按世界坐标摆放每个底心归零的 `.glb`；同步 `PlayerController` 碰撞胶囊、越肩相机眼高与目标点匹配波比 **`1.45m`** 身高。
  - 从 `coastal_island.glb` 提取 `COL_Terrain` 生成 Rapier `trimesh` 静态地形碰撞（隐藏渲染网格），确保波比、小金毛与所有地标严丝合缝贴坡落地。
  - 树群与草丛通过 `InstancedMesh` 合批渲染，确保开场 `DrawCall` 落在 **`90–100`（最坏 ≤ 120）**、`Tris ≤ 250k`。
  - **锁定 1:1 概念图开场越肩机位**（FOV `50–56°` 电影感构图）：波比与小金毛位于前景清晰可读（草丛降低避免遮挡主角）、左前景弯曲泥土路与 `SM_Buggy`、中景蓝海白浪与跨海多拱石桥、远景白灯塔与积雨云天空。
  - **🛑 强制停步点 · Gate-A 样板视觉门禁**：本任务完成后立即截取 `S01 / S02 / S03` 三张 1280×720 Three.js 实机图自查；若主体精细度、材质分层、光影或构图任一项未达到 **≥ 4/5 分**，必须先打回 `R02–R05` 修透，**严禁带着粗糙样板进入阶段二！**
- **具体实现步骤**：
  1. 实现 `BlenderIslandScene.ts`（含挂点暴露、4 层材质分类调用与完整 `dispose()`）。
  2. 切换 `App.vue` 主入口挂载 `BlenderIslandScene`（保留旧 `IslandSliceScene` 仅作纯单测回退）。
  3. 同步 `1.45m` 碰撞与相机参数，截取并审查 `S01 / S02 / S03` 样板图通过 Gate-A。
- **量化验收标准（DoD）与验证命令**：
  - `pnpm -r typecheck && pnpm --filter web-prototype build` 通过；浏览器打开 `/` 无 404 / `console.error`，`S01–S03` 截图人工/智能体复核通过 Gate-A。
- **视觉反作弊红线**：
  - 严禁把旧 `IslandSliceScene` 的十字直路、绿馒头山包或方块小屋混入新场景。

---

### R07：蒸汽火车石桥巡航冒白烟 + 精雕滑草 FPV + 美术双轨过山车
- **阶段 / 波次 / 并行轨 / 前置依赖**：阶段二 / 波次 4 / 轨 F / 依赖 **Gate-A 通过**（`R06`）
- **独占文件边界**：`apps/web-prototype/src/gameplay/SteamTrainController.ts`、`apps/web-prototype/src/gameplay/GrassSlideController.ts`、`apps/web-prototype/src/gameplay/RailVehicle.ts`、`apps/web-prototype/src/App.vue`（动态更新段）
- **详细技术规格与排雷要点**：
  - **`SteamTrainController.ts`**：沿 `island_anchors.json.train_curve_points` 驱动 `SM_SteamTrain` 平稳驶过 `SM_Viaduct` 多拱石桥，在 `Mount_Smoke` 挂点持续发射轻量化白色蒸汽粒子池（零每帧 GC）。
  - **滑草 FPV（S06）**：沿 `slide_path_points` 贴合真实起伏海岸草坡滑向海湾，绑定 `R04` 精雕 `SM_GrassSled` 车把与波比机械双手参照框（**严禁透视穿插或过度模糊**，维持 FOV `60–70°` 防晕限制）。
  - **双轨过山车（S07）**：沿原 `CatmullRom` 曲线绑定 `SM_CoasterTrack`（双轨+枕木+落地支撑）与精雕车厢/安全压杆，不改变站点、速度曲线与 `SuppressScope` 逻辑。
- **具体实现步骤**：
  1. 实现 `SteamTrainController.ts` 与对象池白烟发射器。
  2. 更新 `GrassSlideController.ts` 与 `RailVehicle.ts` 绑定正式 `.glb` 资产与挂点。
- **量化验收标准（DoD）与验证命令**：
  - 火车平稳过桥冒烟零脱轨；滑草与过山车 FPV 清晰无穿插、一键切第三人称顺畅。
- **视觉反作弊红线**：
  - 严禁过山车保留悬空单蓝管；严禁靠剧烈抖屏或拉大畸变广角冒充速度感。

---

### R08：Slow 4G 分级加载、4 动画轨状态映射与日落/入夜 HDRI 联动
- **阶段 / 波次 / 并行轨 / 前置依赖**：阶段二 / 波次 4 / 轨 F / 依赖 `R07`
- **独占文件边界**：`apps/web-prototype/src/scene/StagedAssetLoader.ts`、`apps/web-prototype/src/scene/RealAssetRegistry.ts`、`apps/web-prototype/src/render/SunsetController.ts`、`apps/web-prototype/src/App.vue`（加载与动画段）
- **详细技术规格与排雷要点**：
  - **排雷 P6（Slow 4G 分级加载）**：按 **① 首屏可操作（低 LOD + 必要贴图，目标 ≤ 3MB gzip / ≤ 15s）→ ② 当前区高清模型与图集 → ③ 远景装饰与其余动画** 异步流式加载；在调试日志与性能报告中独立记录三个时间点：`timeToInteractive`、`timeToFormalLowLod`、`timeToFullNearQuality`。
  - **排雷 P4（动画状态映射）**：扩展 `AnimationMixer` 控制器，按玩家状态在 `idle`、`walk`、`slide`、`cheer` 间平滑 crossFade（30fps、in-place，禁止根运动篡改物理位置）。
  - **入夜/日落联动（S08）**：改造 `SunsetController.ts`，同步平滑过渡 HDRI 背景曝光、IBL 强度、主太阳光色温、雾色与灯塔发光芯亮度，保持清晰剪影与暖冷对比。
- **具体实现步骤**：
  1. 实现 `StagedAssetLoader.ts` 并输出 3 个加载里程碑时间戳。
  2. 完善 `idle / walk / slide / cheer` 动画映射与 crossFade。
  3. 升级 `SunsetController.ts` 支持 HDRI 曝光联动。
- **量化验收标准（DoD）与验证命令**：
  - 角色行走/待机/滑行动画正常切换无滑步；Slow 4G 限速下 3 个加载时间均如实打印且无白盒闪烁穿帮；入夜过渡平滑不黑屏。
- **视觉反作弊红线**：
  - 严禁把回退到旧白盒的结果算作“首屏画质就绪”。

---

### R09：玩法、UI 与全量自动化测试零回归 + 分项预算守卫
- **阶段 / 波次 / 并行轨 / 前置依赖**：阶段二 / 波次 5 / 轨 F / 依赖 `R08`
- **独占文件边界**：`apps/web-prototype/src/scene/*.test.ts`、`apps/web-prototype/src/render/*.test.ts`、`apps/web-prototype/src/ui/`（仅锚点坐标微调）
- **详细技术规格与排雷要点**：
  - 对齐 `island_anchors.json` 校验红绿灯等待、小屋穿衣休息、采集点、`ScannerEye` 3D→2D 投影、`DragTray` 集市硬币找零、算术家长门与 AES-GCM 双槽加密存档全部正常。
  - **严守 `packages/core` 零改动**；核查实测 `DrawCall`（常态 90–100、最坏 ≤ 120）、总三角面 `≤ 250k`、草实例 `≤ 60k`、切片资源 `≤ 60MB`。
- **具体实现步骤**：
  1. 逐项回归测试全部核心玩法与 UI 投影锚点。
  2. 补充/更新 `BlenderIslandScene`、`MaterialClassifier`、`StagedAssetLoader` 与真阴影降级单测。
  3. 执行全量检查确认零 `typecheck`、零测试失败、零构建报错。
- **量化验收标准（DoD）与验证命令**：
  - `pnpm -r typecheck && pnpm -r test && pnpm --filter web-prototype build` 全部退出码 0；`git diff packages/core` 为空。
- **视觉反作弊红线**：
  - 严禁通过删除植被、关阴影或注释断言来“凑通过”性能/测试门禁。

---

### R10：Blender Eevee 参考图 vs Three.js 双视口 **S01–S08 固定镜头终验**
- **阶段 / 波次 / 并行轨 / 前置依赖**：阶段二 / 波次 5 / 轨 Q / 依赖 `R09`
- **独占文件边界**：`tools/blender/render_reference.py`、`docs/metrics/route2_screenshots/`、`docs/metrics/route2_visual_review.md`
- **详细技术规格与排雷要点**：
  - 编写 `tools/blender/render_reference.py` 渲染同机位 Eevee 参考图 `blender_ref_hero.png`。
  - 使用 Playwright（系统 Chrome + SwiftShader）在 **双视口（`1280×720` 与 iPad 4:3 `1024×768`）** 固定截取 **S01–S08 全部 8 个关键镜头**，输出 `docs/metrics/route2_visual_review.md` 对照报告。
  - **数据诚信红线**：Mac 短时 FPS、软件渲染截图与 Blender 离线静帧**绝不能冒充真机平板持续 15 分钟测试结论**；iPad 第 9 代 Safari 与骁龙 7 系安卓平板实测项若暂未接机，必须显式标为 `待真机验证`。
- **具体实现步骤**：
  1. 渲染 `blender_ref_hero.png`。
  2. 自动截取双视口 `S01–S08` 实机截图并校验零 `console.error` / 零 404 / 零 `pageerror`。
  3. 逐项填写第 6 节的 8 镜头验收表与 6 项主观评分（每项 `0–5`，`≥ 4` 达标，禁止平均分掩盖单项短板）。
- **量化验收标准（DoD）与验证命令**：
  - 全部 S01–S08 截图与 `blender_ref_hero.png` 落盘，报告完成 6 项逐项打分与 7 项旧瑕疵清零核查。
- **视觉反作弊红线**：
  - 任一单项 `< 4/5` 或存在十字直路/绿馒头/方形海水/白球云/悬浮穿模，**严禁宣布完工，必须退回对应任务整改！**

---

## 6. S01–S08 固定镜头与 6 项主观评分门禁

| 编号 | 关键镜头 | 必查验收要点 |
| :--- | :--- | :--- |
| **S01** | 开场越肩正片 | 波比背壳、小金毛、弯曲土路、越野车、蓝海白浪、跨海多拱石桥火车、白灯塔与积雨云同框；草不遮主角 |
| **S02** | 波比正/侧/背近景 | 连贯圆润机械结构、烤漆/金属/微磨损差异、清晰细描边、零拉伸与阴影失真 |
| **S03** | 小金毛近景 | 可爱立体体积、眼鼻高光、红领巾折痕、四爪紧贴地面无真毛发 |
| **S04** | 阳光小屋与街口 | 墙/瓦/窗/木/石路材质层次分明；门廊台阶与地面自然接触 |
| **S05** | 海岛高/低角度海岸 | 起伏海岸线、岩石悬崖、树群疏密、贴岸白浪与无缝海天（无方形边界） |
| **S06** | 滑草 FPV | 精雕车把与双手接触点清晰合理，草坡俯冲海湾无穿插与过度模糊 |
| **S07** | 过山车 FPV 与侧面 | 双轨/枕木/落地支架/车厢/压杆连贯，无悬空单蓝管 |
| **S08** | 日落 / 入夜静帧 | HDRI 曝光与太阳雾色平滑联动，保留清晰剪影与暖冷层次 |

**6 项主观评审打分（建议每项 `0–5`，必须全部 `≥ 4`，严禁拿平均分掩盖单项短板）**：
`角色精细度` · `景观层次` · `材质差异` · `光影氛围` · `镜头构图` · `风格一致性`

---

## 7. 一键发给其他智能体的「路线 2 · V2.0 总控 Orchestrator 提示词」

直接复制下方整段内容发给支持子智能体编排的编码智能体：

```text
请作为《光之积木岛》路线 2（V2.0 融合终极版）美术与技术重构总控智能体（Orchestrator），严格按照 `/Users/lihuiming/李慧明/益智游戏/route2_blender_threejs_plan.md` 执行 **R01–R10**。

【已拍板战略与环境】
- 工作目录：/Users/lihuiming/李慧明/益智游戏
- 本机 Blender 4.5.3 LTS：/Applications/Blender.app/Contents/MacOS/Blender（全部脚本用 `--background --python <script.py>` 可复现运行）
- 已拍板路线：彻底废掉十字直马路与绿鸡蛋壳，用 Blender 4.5.3 重建 **弯曲海岸泥土路 + 跨海多拱石桥蒸汽火车 + 白灯塔 + 起伏山海**；暂无人力阶段，先靠 AI 辅助 + 本机 Blender 4.5 脚本跑出高质量开场样板（并支持 raw_models/ 随时一键热替换）。
- 必读基线：
  1. /Users/lihuiming/李慧明/益智游戏/route2_blender_threejs_plan.md（重点读第 1–6 节与 Blender 4.5 避坑清单）
  2. /Users/lihuiming/Downloads/光之积木岛_3D画质优化改进方案_V1.0.md（细节对照参考）
  3. /Users/lihuiming/李慧明/益智游戏/gdd_v1_2.html（主视觉概念图构图基准）

【不可违背的 5 条铁律】
1. 严格执行 4 层材质分工：地形/岩石/建筑/土路/石桥用普通 PBR（禁止套 Toon Ramp）；仅波比/越野车/火车用 Hybrid Toon-PBR（描边仅 LOD0）；小金毛用风格化 PBR+温和 Fresnel（禁真毛发）；水/草/天空用统一雾色与曝光的轻量 Shader（禁重复 ToneMapping）。
2. 逐条根治第 2 节的 6 大源码暗坑（P1 底心坐标归零、P2 波比统一 1.45m 同步胶囊与挂点、P3 阴影正交范围+投影集合+mapSize 真降级且不伪称运行时切换 antialias、P4 部署 public/assets/basis/ 转码器与 4 条 in-place 动画轨、P5 天空背景与 IBL 分离并用校准球定曝光、P6 Slow 4G 分级加载并独立记录 3 个时间）。
3. 严禁修改 packages/core/ 逻辑与学习引擎；严禁退回 Three.js 代码拼 Box/Sphere/Cylinder 白盒或把私有原图/源码上传至未授权外部图生 3D 服务。
4. 严守预算：同屏 ≤ 250k tris（分项 ≤ 217k）、草实例 ≤ 60k、常态 DrawCall 90–100（最坏 ≤ 120）、零 console.error / pageerror / 404。
5. 数据诚信：软件渲染截图或 Mac 短时 FPS 不得冒充 iPad 第 9 代 Safari / 骁龙安卓平板持续 15 分钟结论，未测真机字段显式标为待真机验证。

【两阶段调度与强制 Gate-A 门禁】
- 阶段一（高质量开场样板）：并行推进 R01（CC0 HDRI/PBR + LICENSES.md + basis/ 转码器）→ R02（起伏海岸地形/峭壁/弯曲车辙土路/COL_Terrain/shore_height.png/island_anchors.json）与 R03（石桥/蒸汽火车/灯塔/小屋/双轨过山车/3 类 LOD 树灌木/草丛簇）→ 并行推进 R04（1.45m 波比/小金毛/越野车/滑草把 + pnpm run assets:build）与 R05（4 层材质/IBL 分离/贴岸水体/真降级）→ R06（BlenderIslandScene + 物理碰撞 + 1:1 概念图越肩开场）。
- 🛑 Gate-A 强制停步点：R06 完成后立即截取 S01/S02/S03 三张 1280×720 实机图自查。只要仍有十字直路、绿馒头、方形海水、棒棒糖树、白球云、悬浮穿模、材质糊成一团或 6 项评分有任一项 < 4/5，**必须立刻打回 R02–R05 整改重做，严禁直接进入阶段二！**
- 阶段二（过 Gate-A 后）：串行执行 R07（蒸汽火车冒烟巡航 + 精雕滑草 FPV + 双轨过山车）→ R08（Slow 4G 分级加载 + 4 动画轨 + 入夜 HDRI 曝光联动）→ R09（玩法/UI/单测零回归 + 分项预算核验）→ R10（Eevee 参考图 vs Three.js 双视口 1280×720 & 1024×768 截取 S01–S08 全套对比报告）。

【最终交付汇总】
完成后向我汇报：
1. R01–R10 状态表与改动文件清单；
2. 6 大源码暗坑（P1–P6）逐条修复证据；
3. raw_models/ 资产使用情况与后续一键替换重跑命令；
4. 全部测试结果、分项三角面 / DrawCall / 3 个加载时间戳实测值（明确区分软件渲染与待真机验证）；
5. Gate-A 与 S01–S08 截图路径、blender_ref_hero.png 路径及 6 项评分逐项打分结论。
```

---

## 8. 进度追踪表（Checklist）

| 任务 ID | 标题 | 阶段 | 并行轨 | 依赖 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `R01` | CC0 HDRI/PBR + `LICENSES.md` + `assets/basis/` 部署 | 阶段一 | 轨 A | — | [ ] 待执行 |
| `R02` | Blender 起伏海岸 / 弯曲土路 / 四层烘焙 / 高度图 / 锚点 | 阶段一 | 轨 B | `R01` | [ ] 待执行 |
| `R03` | Blender 石桥 / 蒸汽火车 / 灯塔 / 小屋 / 双轨 / 树草 LOD | 阶段一 | 轨 C | `R01` | [ ] 待执行 |
| `R04` | 主角 `1.45m` / 小金毛 / 越野车 / 滑草把 + `assets:build` | 阶段一 | 轨 D | `R02,R03` | [ ] 待执行 |
| `R05` | Three.js 4 层材质 / IBL 分离 / 贴岸水体 / 真阴影降级 | 阶段一 | 轨 E | `R01,R02` | [ ] 待执行 |
| `R06` | `BlenderIslandScene` + `COL_Terrain` + **Gate-A 样板** | 阶段一 | 轨 F | `R02,R04,R05` | [ ] 待执行 |
| `R07` | 火车石桥冒烟巡航 + 精雕滑草 FPV + 双轨过山车 | 阶段二 | 轨 F | `Gate-A PASS` | [ ] 待执行 |
| `R08` | Slow 4G 分级加载 + 4 动画轨 + 入夜 HDRI 曝光联动 | 阶段二 | 轨 F | `R07` | [ ] 待执行 |
| `R09` | 玩法/UI/单测零回归 + `217k/250k` 分项预算守卫 | 阶段二 | 轨 F | `R08` | [ ] 待执行 |
| `R10` | Eevee vs Three.js 双视口 **S01–S08** 终验报告 | 阶段二 | 轨 Q | `R09` | [ ] 待执行 |
