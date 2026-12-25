# raw_models/ —— 用户 AI 生成主角/载具模型投放区（热替换）

把 AI 图生 3D（Tripo3D / Meshy / 腾讯混元 3D 等）导出的 `.glb` 直接放进本目录，然后在**仓库根目录**执行一条命令：

```bash
pnpm run assets:build
```

管线会**自动**完成清洗并热替换到 `apps/web-prototype/public/assets/models/`，Three.js 场景（R06）无需改任何代码：

| 放置的文件（本目录） | 角色 / 载具 | 面数预算 | 目标尺寸 | 输出（`apps/web-prototype/public/assets/models/`） |
| --- | --- | --- | --- | --- |
| `SK_Poppy.glb` | 波比（白青小机器人） | ≤ 14,000 tris（建议 10k–14k） | 高约 1.35 m | `SK_Poppy.glb` |
| `SK_GoldenPuppy.glb` | 红领巾小金毛 | ≤ 8,000 tris（建议 5k–8k） | 高约 0.68 m | `SK_GoldenPuppy.glb` |
| `SM_Buggy.glb` | 鸟山明风复古越野车 | ≤ 14,000 tris（建议 10k–14k） | 长 2.8–3.2 m、宽 1.8–2.0 m、高 1.8–2.1 m | `SM_Buggy.glb` |

> 只替换其中一个也可以：有 `raw_models/XXX.glb` 的走「用户 AI 模型清洗」，没有的继续用 Blender 精雕替身（零阻塞兜底）。

## 当前生成物是什么？

- **目前仓库默认状态：三个模型全部是 Blender 4.5.3 程序化生成的「精雕多部件替身」**（波比：分块头盔/护目镜双眼/耳罩发光环/天线/胸甲能量灯/背包能量环仪表/机械手/大脚掌；小金毛：分层毛簇/垂耳/立体口鼻/红领巾结与飘带/卷尾；越野车：粗花纹胎×4+备胎/防滚架/挡风玻璃/座椅/方向盘/轮毂/保险杠/行李架油桶工具箱）。
  它们是本次验收的正式资产，不是占位白盒：多材质 PBR 槽 + 512px 做旧磨损贴图 + 倒角/平滑法线。
- **脚本每次运行时都会自动打印来源**（`[HERO] SK_Poppy ← Blender 精雕替身（raw_models/SK_Poppy.glb 不存在…）` 或 `← 用户 AI 模型 raw: …`），并写入：
  - `assets/blend/hero_build_summary.json`（本次每个模型的来源 / 减面前后面数 / 尺寸 / 挂点 / 材质）
  - `assets/asset_build_report.json`（整条 `assets:build` 的步骤、GLB 校验表、总体积/总面数）
- 把 `raw_models/SK_Poppy.glb` 等放入后重跑 `pnpm run assets:build`，下次构建会打印 `← 用户 AI 模型 raw: …`，即已热替换成功。

## 管线自动做了什么

`tools/blender/process_hero_models.py`（由 `tools/asset-pipeline/build-all-assets.mjs` 调用）在检测到用户 `.glb` 后：

1. 导入 GLB、删除相机/灯光/骨骼，合并所有网格为单网格并应用变换（保留材质槽与 UV）。
2. 三角化 → 超过预算时用 **Decimate（Collapse，保留 UV/材质）** 自动减面到预算内（例：13,304 → ≤8,000）。
3. 等比缩放到目标高度（车按车长 3.05 m 缩放，宽度上限 2.1 m），X/Z 居中、**脚底/轮底落在 y=0**。
4. 正面统一朝 **Three +Z**（Blender -Y）；材质名统一规范为 `M_*`（原贴图/颜色保留）。
5. 注入标准挂点 Empty 并重命名根节点：
   - `SK_Poppy`（根）+ `SK_Poppy_HandsMount`（Three `[0, 0.95, 0.25]`，胸前双手持物处）
   - `SK_GoldenPuppy`（根）+ `SK_GoldenPuppy_MouthMount`（Three `[0, 0.48, 0.34]`）+ `SK_GoldenPuppy_TailPivot`（Three `[0, 0.43, -0.265]`）
   - `SM_Buggy`（根）+ `SM_Buggy_HeadlightMount`（Three `[0, 0.76, 1.455]`）
6. 以 `export_yup=True, export_apply=True, export_extras=True, export_materials='EXPORT', export_texcoords=True, export_normals=True` 导出到 `apps/web-prototype/public/assets/models/<同名>.glb`，并保存 `assets/blend/hero_models.blend` 便于 Eevee 参考渲染。
7. 导出后由 `tools/asset-pipeline/validate-route2-glb.mjs` 校验：面数预算、根名、挂点、包围盒尺寸、`minY≈0`、无默认 Cube、材质 `M_*` 前缀；不通过则 `assets:build` 非零退出并在报告里列出原因。

## 对用户 AI 模型的格式要求（建议）

- **格式**：glTF 2.0 二进制 `.glb`（内嵌贴图；PBR Metallic-Roughness 节点材质；Tripo3D/Meshy/混元默认导出即可）。
- **朝向**：导出时保持「正面/车头朝 +Z，Y 向上」。绝大多数图生 3D 工具的 glTF 默认如此。
  若发现减面/替换后模型背对镜头，可用环境变量修正朝向（绕竖直轴旋转，单位度），无需改代码：

  ```bash
  HERO_YAW="SK_Poppy=180,SM_Buggy=180" pnpm run assets:build
  ```
- **面数**：可以高于预算（管线会自动减面，但大幅减面会损失细节，建议导出时选 10k–20k 档位）。
- **贴图**：建议单张 ≤1024px（≤2048 也可，但会撑大 GLB；主角单文件建议 < 6 MB）。贴图会被保留并内嵌进输出 GLB。
- **尺寸/原点**：不需要手动调整——保持模型直立、Z 轴朝上导出即可；缩放、居中、落底由管线完成。
- 文件名必须与上表完全一致（`SK_Poppy.glb` / `SK_GoldenPuppy.glb` / `SM_Buggy.glb`），大小写敏感。
- 小金毛的 `TailPivot` 只注入空节点，用户模型是整体网格时不拆分尾巴（摇尾动画由 R06/R08 自行决定）；Blender 替身版尾巴网格已挂在 `SK_GoldenPuppy_TailPivot` 下，直接旋转该 Empty 即可摇尾。

## 替换后怎么看到新模型

1. `pnpm run assets:build` 成功后，产物已写入 `apps/web-prototype/public/assets/models/`（Vite 静态资源目录）。
2. 重新加载/刷新正在运行的 Web 原型页面（或重启 `pnpm --filter web-prototype dev`），Three.js 场景加载同名 GLB 即显示新模型；无需改场景代码、无需改挂点路径（挂点名保持不变）。

## 其他说明 / 已知限制

- **未使用 gltf-transform / Meshopt / KTX2 压缩**：本机未安装 `gltf-transform`，管线不联网安装、不阻塞构建；减面用 Blender Decimate 完成，做旧贴图用 512px PNG 内嵌（单文件 0.3–1.7 MB，远小于 6 MB 建议值）。旧 T08 校验器 `tools/asset-pipeline/validate-glb.mjs` 原样保留（KTX2/5k 规则不适用于路线2）。
- **R02/R03 脚本尚不存在时**：`assets:build` 会打印 `SKIP tools/blender/build_xxx.py not found yet`，不视为失败；等 `build_coastal_island.py`、`build_landmarks.py`、`build_foliage.py`、`build_props.py` 出现后自动纳入同一构建并校验其路线2 预算（Viaduct≤12k、Train≤14k、Lighthouse≤6k、Cottage≤10k、CoasterTrack≤14k、CoastalTree≤3.5k、GrassClump≤64、TrafficLight≤4k、StreetCrossing≤5k、Apple/CollectibleApple≤1.5k、coastal_island 可见地形≤60k / COL_Terrain 8–15k 提示）。
- 只校验、不重建：`node tools/asset-pipeline/build-all-assets.mjs --validate-only`（或单独 `node tools/asset-pipeline/validate-route2-glb.mjs`）。
- 只自验 hero（不跑 R02/R03、只校验三个主角/载具 GLB）：`node tools/asset-pipeline/build-all-assets.mjs --hero-only`。
- 失败判定：R02/R03/R04 的 Blender 步骤统一用 `--background --python-exit-code 1 --python <script>` 启动；同时实时捕获子进程输出，扫描未加日志前缀的 `Traceback (most recent call last):` + 异常行（或列首 `Error:`），并检查该步骤关键 GLB 产物是否存在；任一项触发即记为失败并在结束时非零退出。子脚本带 `[R02]`/`[R03]` 前缀的诊断日志不会误报。
- 手动指定源文件/只跑某一个（调试用）：

  ```bash
  /Applications/Blender.app/Contents/MacOS/Blender --background --python tools/blender/process_hero_models.py -- \
    --raw SK_Poppy=~/Downloads/my_poppy.glb --only SK_Poppy \
    --out-dir apps/web-prototype/public/assets/models --blend assets/blend/hero_models.blend
  ```
- 文件归属：本目录只读输入（除本 README 与 `.gitkeep`）；`assets:build` 不修改 `raw_models/` 中的用户文件。
