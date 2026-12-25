# 《光之积木岛》Phase A 资产规范（Blender → GLB → 双路径）

> 适用版本：GDD V1.3 / TDD V1.1（路径 W 原型）与 TDD V1.0（路径 U Unity 6 LTS 退路）。
> 唯一 DCC 真源是 `.blend` 源文件；同一份源文件既导出 Web 用压缩 `.glb`，也可按相同命名与骨骼规范导出 FBX 供 Unity 使用。

## 1. 单位、坐标与变换

- 统一米制：`1 Blender Unit = 1 m`，场景单位设为 Metric / Meters。
- 导出 glTF 启用 **+Y Up**（Blender Z-up 导出时由导出器自动转换为 Y-up）。
- 所有静态网格与角色在导出前 **Apply Scale / Apply Rotation**（Scale=1, Rotation=0）。
- 物体原点（Origin）置于底面中心或标准挂点；角色脚底中心位于世界原点（Y=0）。
- 面数统计按三角面（tris）计算；同一材质、同一图集的部件尽量合并，避免无意义拆件增加 DrawCall。

## 2. 命名规范（校验器强制拦截）

| 类型 | 前缀 | 规则 / 示例 |
| :--- | :--- | :--- |
| 静态网格 / 机械 / 道具 / 建筑节点 | `SM_` | `SM_Home_Body`、`SM_TrafficLight_Housing`、`SM_CoasterStation_Platform` |
| 角色 / 蒙皮 / 挂点节点 | `SK_` | `SK_Poppy`、`SK_Poppy_Body`、`SK_GoldenPuppy`、`SK_Poppy_HandsMount` |
| 材质 | `M_` | `M_Poppy_WhiteCyan`、`M_GoldenPuppy_Scarf` |
| 贴图 / 图像 | `T_` | `T_Poppy_Atlas`、`T_Prop_Crate_Albedo` |

- 携带网格的节点必须命名为 `SM_`（静态网格）或 `SK_`（含 `JOINTS_0` 或 `skin` 的蒙皮网格）；蒙皮节点误用 `SM_` 或静态节点误用 `SK_` 均会被拦截。
- 骨骼 / 空节点可保留骨架层级名称，但推荐挂点与可寻址节点统一使用 `SM_` / `SK_` 前缀。
- 所有材质必须 `M_` 开头；所有图像必须 `T_` 开头。
- 节点 / 挂点名称是跨任务契约，禁止随意改名。Phase A 白盒与正式资产共用以下挂点：
  - `SK_Poppy_HandsMount`（滑草第一视角双手参照，对应 `content/config/fpv_rig.json.grassSlideHands`）
  - `SM_GrassSled_HandleBar`（滑草车把，对应 `grassSlideBar`）
  - `SM_Coaster_SafetyBar`（过山车安全压杆，对应 `coasterSafetyBar`）
  - `SK_GoldenPuppy_MouthMount`（小金毛叼碗 / 示范挂点）

## 3. 面数预算与贴图规范

### 3.1 面数（tris）

| 资产类别 | 上限 | 说明 |
| :--- | :--- | :--- |
| 波比（`SK_Poppy*`） | ≤ 14,000 tris | 单角色整体（含机械双臂） |
| 小金毛（`SK_GoldenPuppy*`） | ≤ 8,000 tris | 单角色整体（含红领巾） |
| 常规道具 / 建筑部件（其他 `SM_*`） | ≤ 5,000 tris | 单个网格节点 |

校验器按节点名称归类（含 `Poppy` → 14k，含 `GoldenPuppy` / `Puppy` → 8k，其余 → 5k）并逐节点拦截。

### 3.2 贴图

- **全部贴图必须为 KTX2（Basis Universal）**，通过 `KHR_texture_basisu` 扩展引用；禁止在正式资产中遗留未压缩 PNG / JPEG / WebP。
- 尺寸必须为 **2 的幂次**。
- 常规贴图 ≤ **1024 px**；主角图集（名称含 `Poppy` / `GoldenPuppy` / `Puppy`，如 `T_Poppy_Atlas`）≤ **2048 px**。
- 颜色贴图使用 sRGB；法线 / 粗糙度 / AO / Mask 使用线性空间。
- 动画与纹理均不得使用第三方在线服务；所有资源随切片离线打包。

## 4. Blender 动画与 NLA Track 规范

- 所有骨骼动画拆入独立 **NLA Track**，Track 名称严格使用：
  - `idle`（待机呼吸）
  - `walk`（行走 / 小跑）
  - `slide`（滑草 / 俯冲姿态）
  - `cheer`（成功 / 欢呼）
- 每个 Track 只包含该动作的 Action；导出 glTF 时勾选 NLA Tracks / 全部 Action，帧率统一 30fps。
- 循环动作首尾帧姿态一致；角色面朝 Blender 的 -Y（导出后 glTF 朝 +Z 或按引擎约定统一，禁止逐资产随意旋转）。
- 禁止导出根位移（in-place 动画）；移动由玩法控制器驱动。
- 动物不使用根状真毛发 / 毛发粒子；以减面色块 + Fresnel / 2 层轻 Shell 表达柔边。

## 5. 轨道曲线点列导出约定

过山车与滑草路线在 Blender 中用 Bezier 曲线绘制，由 Python 脚本（T11 落地于 `tools/blender/export_curve_points.py`）导出有序点列 JSON，直接喂给 Three.js `CatmullRomCurve3` 与 Unity Splines：

```json
{
  "closed": true,
  "points": [
    [0, 8, 0],
    [10, 7, -6],
    [24, 9, -12]
  ]
}
```

- `points` 为世界坐标（米，+Y Up）的有序数组；`closed: true` 表示首尾闭合。
- 点列按曲线方向排列，禁止在导出后手工重排；速度曲线 / 停靠点等参数写入 `packages/content/config/track_coaster.json`，不写入模型文件。
- 导出前对曲线执行 Apply Scale / Rotation，确保点坐标与场景米制一致。

## 6. 压缩与校验流水线

### 6.1 gltf-transform 优化

```bash
# 脚本封装（推荐）：Meshopt 几何压缩 + KTX2 贴图压缩，并自动校验输出
node tools/asset-pipeline/optimize-glb.mjs art/IslandSlice.glb public/assets/IslandSlice.glb

# 等价的直接调用：
gltf-transform optimize in.glb out.glb --compress meshopt --texture-compress ktx2
```

`optimize-glb.mjs` 依赖 `@gltf-transform/cli`（当前 Phase A 仓库未预装，可在获准修改 `package.json` 后添加，或使用全局安装）；输出后会自动调用 `validate-glb.mjs`。

### 6.2 校验

```bash
# 校验单个 / 多个资产
node tools/asset-pipeline/validate-glb.mjs public/assets/IslandSlice.glb

# 同时要求 Meshopt 压缩
node tools/asset-pipeline/validate-glb.mjs --require-meshopt public/assets/IslandSlice.glb

# 工具自检（CI 必跑）
node tools/asset-pipeline/validate-glb.mjs --self-test
```

校验器为纯 Node 实现（无第三方依赖），解析 GLB 二进制 / glTF JSON，并读取 KTX2 头获取贴图尺寸。拦截项：

1. 网格节点缺失 `SM_` / `SK_` 前缀，或静态 / 蒙皮前缀用错；
2. 材质缺失 `M_`、图像缺失 `T_`；
3. 单节点面数超过 14k / 8k / 5k 预算；
4. 图像为 PNG / JPEG / WebP、纹理未使用 `KHR_texture_basisu` 或未声明该扩展；
5. KTX2 尺寸非 2 的幂次，或超过 1024 / 2048 上限；
6. 开启 `--require-meshopt` 时缺少 `EXT_meshopt_compression`。

## 7. 同源导出 Unity FBX（路径 U 备用）

- `.blend` 源文件与高分辨率原始贴图存放在 **Git LFS**；仓库中同时保留压缩后的冻结贴图与 `.glb`。
- FBX 导出设置：Apply Scalings = FBX Units Scale / All Local，Forward = -Z Forward，Up = Y Up（与 glTF 的 +Y Up 对齐），勾选 Apply Unit、Apply Transform，不烘焙 IK/约束。
- NLA Track 名（`idle` / `walk` / `slide` / `cheer`）与节点/材质/挂点命名保持完全一致，Unity 侧可直接按名映射 Animator State。
- 若时间紧张，也可通过 Unity glTFast 直接载入未二次烘焙的 GLB；目标资产复用率 90%–100%。
- 所有轨道曲线点列 JSON 与 `packages/content/config/*.json` 在两条路径共用同一份数据。

## 8. Phase A 白盒占位约定

正式 GLB 到位前，`apps/web-prototype/src/scene/placeholders/` 使用程序化白盒网格跑通全部逻辑与验收：

- 模块：`HomePlaceholder`（`SM_Home*`）、`StreetIntersectionPlaceholder`（`SM_StreetIntersection*`、`SM_TrafficLight*`、`SM_ZebraCrossing*`）、`HillsidePlaceholder`（`SM_EmeraldHill*`、`SM_GrassSlideTrack*`、`SM_GrassSled*`）、`CoasterStationPlaceholder`（`SM_CoasterStation*`、`SM_CoasterCar*`）、`CharacterPlaceholder`（`SK_Poppy*`、`SK_GoldenPuppy*`）。
- 所有白盒网格节点保留 `SM_` / `SK_` 前缀与标准挂点名称；正式资产替换时保持同名挂点即可零代码迁移。
- `AssetLoader`（`GLTFLoader + KTX2Loader + MeshoptDecoder`）加载正式 GLB 失败时由 `loadWithFallback()` 平滑回退到 `IslandSliceScene` 白盒占位。
