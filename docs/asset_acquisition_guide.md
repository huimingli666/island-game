# 《光之积木岛》真实资产获取与即插即用导入指南（路线 A）

> 本项目已内置 **零 404 即插即用资产管线**（`apps/web-prototype/src/scene/RealAssetRegistry.ts` + `public/assets/asset-manifest.json`）。  
> 只要按本清单把真实 `.glb` 模型、4K 新海诚天空盒与无缝 PBR 贴图放入指定目录，并将清单中对应项的 `"enabled"` 改为 **`true`**，刷新页面即可自动替换白盒占位，无需修改业务代码。

---

## 1. 核心资产清单（共 5 个 GLB + 1 张全景天空 + 5 张 PBR 贴图）

### 1.1 3D 模型（放入 `apps/web-prototype/public/assets/models/`）

| 文件名 | manifest ID | 替换/新增 | 目标高度 | 面数上限 | 朝向与原点要求 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `SK_Poppy.glb` | `poppy` | 替换 `SK_Poppy` | `1.35 m` | ≤ 14k tris | 脚底中心在原点，正脸朝 **`+Z`** |
| `SK_GoldenPuppy.glb` | `golden_puppy` | 替换 `SK_GoldenPuppy` | `0.68 m` | ≤ 8k tris | 四爪底面在原点，头朝 **`+Z`** |
| `SM_Home.glb` | `home` | 替换 `SM_Home` | `5.20 m` | ≤ 10k tris | 房屋底面中心在原点，正门朝 **`-Z`** |
| `SM_Buggy.glb` | `buggy` | 新增于观景草径 | `1.90 m` | ≤ 14k tris | 轮底在原点，车头朝 **`+Z`**（鸟山明圆润风） |
| `SM_Tree_Broad.glb` | `tree_broad` | 新增于草径旁 | `4.80 m` | ≤ 4k tris | 树干底部中心在原点 |

> 程序会自动按 `Box3` 把模型等比缩放到 `targetHeightM` 并让脚底自动对齐地面；若模型自带骨骼/关键帧动画（如待机/呼吸/摇尾巴），会自动挂载 `AnimationMixer` 播放第一条动画轨。

### 1.2 4K 新海诚风全景天空盒（放入 `apps/web-prototype/public/assets/skybox/`）

| 文件名 | 用途 | 推荐规格 |
| :--- | :--- | :--- |
| `shinkai_sky.jpg` | 同时驱动 `SkyDome` 全景背景 + `PMREMGenerator.fromEquirectangular` 高精环境反射 IBL | **Equirectangular 2:1 比例**（`4096×2048` 或 `2048×1024`），晴朗蓝天 + 高耸奶油积雨云，JPEG q85 |

启用后程序会自动隐藏默认卡片云，避免双层云重叠。

### 1.3 无缝 PBR 贴图（放入 `apps/web-prototype/public/assets/textures/`）

| 文件名 | manifest key | 作用对象 | 推荐规格 |
| :--- | :--- | :--- | :--- |
| `grass_albedo.jpg` | `grassAlbedo` | 地形草皮反照率（中性亮绿，配合顶点色） | `1024×1024` 无缝平铺 |
| `grass_normal.jpg` | `grassNormal` | 地形草皮法线 | `1024×1024` 线性空间无缝法线 |
| `road_albedo.jpg` | `roadAlbedo` | 东西/南北海岸石板路反照率 | `1024×1024` 无缝平铺 |
| `road_normal.jpg` | `roadNormal` | 道路法线 | `1024×1024` 线性空间无缝法线 |
| `roof_albedo.jpg` | `roofAlbedo` | 阳光小屋暖红陶瓦屋顶 | `1024×1024` 无缝平铺 |

---

## 2. 用现有 GDD 概念图 1 小时生成 5 个核心 `.glb`

最省事的路径：**直接拿 GDD V1.3 概念图裁出主体，交给图生 3D 工具**。

### 步骤 A：图生 3D 工具推荐与参数
- **Tripo3D / Meshy / 腾讯混元 3D** 任选其一，上传白底/干净背景的主体裁剪图：
  1. **波比 (`SK_Poppy`)**：参考提示词 *"cute small weathered matte-white and teal retro robot, rounded Akira Toriyama proportions, glossy visor, subtle paint chips, stylized PBR"*；勾选 **Quad / Smart Low-Poly**，目标面数 **10k–14k tris**。
  2. **小金毛 (`SK_GoldenPuppy`)**：参考提示词 *"cheerful golden retriever puppy wearing red bandana, stylized smooth fur blocks, cute proportions"*；目标面数 **5k–8k tris**。
  3. **复古越野车 (`SM_Buggy`)**：参考提示词 *"chunky rounded Akira Toriyama retro off-road dune buggy, oversized rubber tires, painted metal fenders"*；目标面数 **10k–14k tris**。
  4. **阳光小屋 (`SM_Home`)**：参考提示词 *"cozy coastal cottage with warm terracotta tiled gable roof, cream stucco walls, wooden porch, glowing windows, stylized anime PBR"*；目标面数 **6k–10k tris**。
  5. **海岛阔叶树 (`SM_Tree_Broad`)**：参考提示词 *"stylized fluffy sunlit anime broadleaf tree, layered green foliage clusters, warm bark trunk"*；目标面数 **2k–4k tris**。
- 导出格式统一选 **`.glb`（内嵌贴图，PBR Metallic-Roughness）**。

### 步骤 B：Blender 3 步快速清理（约 5 分钟/个）
1. **米制与原点**：打开 Blender 导入 `.glb` → 选中物体 → 按 `S` 大致缩放到目标高度 → `Object → Set Origin → Origin to 3D Cursor`（把 3D 游标放在脚底/底面中心）→ 归零到世界 `(0, 0, 0)`。
2. **朝向与变换**：旋转角色/载具使其正面朝 **`-Y`（Blender 导出 glTF +Y Up 后即为 Three.js `+Z`）** → 按 `Ctrl+A` → **Apply All Transforms（Scale/Rotation）**。
3. **减面（若超预算）**：加 `Decimate` 修改器把面数压到上表上限以内 → `File → Export → glTF 2.0 (.glb)`。

---

## 3. 免费 CC0 天空盒与贴图检索词

- **PolyHaven（CC0，免费可商用）**
  - 全景天空（选 HDRI → 下载 Tone-mapped JPG/EXR，如 `kloofendal_48d_partly_cloudy_puresky` 或检索 `clear blue sky cumulus clouds`）。
  - 地表贴图检索：`grass`, `meadow`, `cobblestone`, `asphalt`, `roof_tiles`。
- **AmbientCG（CC0）**
  - 检索：`Grass004`、`Ground037`、`PavingStones`、`RoofingTiles`。下载 `1K-JPG` 即可，提取 `Color` → `*_albedo.jpg`、`NormalGL` → `*_normal.jpg`（注意用 **NormalGL** 而非 NormalDX！）。
- **AI 生成 4K 天空盒**
  - 可用 Skybox AI（Blockade Labs）或支持 Equirectangular 的生图工具，提示词：
    *"Makoto Shinkai anime movie sky, luminous vibrant azure blue zenith, towering fluffy white cumulus clouds with warm cream highlights and soft cool blue undersides, bright coastal daylight, seamless 360 equirectangular panorama, no ground objects, no buildings"*

---

## 4. 一键压缩、校验与启用生效

将文件放入对应目录后，在仓库根目录执行：

```bash
# 1. 对每个 GLB 执行 Meshopt 几何压缩 + KTX2 贴图压缩（可选，也可先直接放入未压缩 GLB 预览效果）
node tools/asset-pipeline/optimize-glb.mjs \
  raw/SK_Poppy.glb \
  apps/web-prototype/public/assets/models/SK_Poppy.glb

# 2. 校验命名、面数上限与贴图规范
node tools/asset-pipeline/validate-glb.mjs \
  apps/web-prototype/public/assets/models/SK_Poppy.glb
```

最后打开 `apps/web-prototype/public/assets/asset-manifest.json`，将已放入的条目改名为 `"enabled": true`：

```json
{
  "id": "poppy",
  "targetNode": "SK_Poppy",
  "url": "assets/models/SK_Poppy.glb",
  "enabled": true,
  "mode": "replace",
  "targetHeightM": 1.35
}
```

保存后刷新浏览器即可立即看到真实模型、全景天空与 PBR 贴图效果！

---

## 5. 常见问题排查

- **模型背对镜头**：在 `asset-manifest.json` 对应项中把 `"rotationYDeg"` 改为 `180` 即可，无需重导 Blender。
- **地面/草地偏暗或过亮**：确保 `*_albedo.jpg` 是 `Color/BaseColor` 贴图，且法线使用 **OpenGL（`NormalGL`）**。
- **为什么默认全为 `enabled: false`？**：避免还没放文件时浏览器控制台报 404 错误，同时保证 Playwright E2E 冒烟始终全绿。
