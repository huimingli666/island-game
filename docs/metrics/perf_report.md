# T17 · 性能与加载验收报告（`perf_report.md`）

> 任务：Phase A / T17（M5 / W7 / 轨 Q）—— Playwright 60 秒自动漫游冒烟 + 加载预算/4G 首屏 + `gate-metrics.json`
> 输入规格：`tech_design_v1_1.html` 第 5 章（性能/加载/降级）与第 8 章（硬触发条件、100 分加权表、`gate-metrics.json` 示例）、`gdd_v1_3.html` 第 7 章（护眼/家长信任）
> 实测日期：2026-12-24（Asia/Shanghai）
> 关联产物：`docs/metrics/gate-metrics.json`、`docs/metrics/playtest_summary.md`、`docs/adr/ADR-001-engine-decision.md`、`tests/e2e/artifacts/*`
> **非真机声明**：本报告所有实测数字均来自本机 **macOS 15.8 + 系统 Google Chrome 159 headless + SwiftShader 软件 WebGL（1280×720）** 与 **CDP 网络限速**；iPad 第 9 代 Safari、骁龙 7 系安卓平板、10 名儿童试玩均**未测**，对应字段在 `gate-metrics.json` 中显式 `null`（待人工实测回填），本报告不编造任何真机帧率/内存/儿童数据。

---

## 0. 结论先行

| 验收项 | 目标 | 实测（2026-12-24） | 结论 |
| :--- | :--- | :--- | :--- |
| `pnpm test:e2e` | 全绿、零 `console.error` / `pageerror` | **5/5 通过**（2.3m）；console.error=0、pageerror=0、失败请求=0、HTTP≥400=0 | ✅ 达标 |
| 60s 自动漫游主流程 | 墙钟 ≤60s | **39.82s**（含存档写入 + 刷新恢复；测试耗时 41.2s） | ✅ 达标 |
| 切片/构建产物总大小 | ≤60MB | **5,415,318 B = 5.16 MiB**（gzip 1,949,309 B = 1.86 MiB） | ✅ 达标 |
| 4G 首屏可交互 | ≤15s（TDD：≤10s 满分 / 10–15s 良） | 标准 Slow 4G + preview 实际 gzip：**10.61s**（浏览器计时 10,607ms；墙钟 10,777ms） | ✅ ≤15s 达标；未达 ≤10s 满分线（见 §5） |
| 无压缩最坏情况（风险对照） | — | Slow 4G 无 gzip：**27.71s**、wire 5.29MB | ⚠️ 生产必须开启 gzip/brotli（见 §5.3） |
| 懒加载隔离 | main 首屏不加载 voice/vehicle Spike chunk | main 仅请求入口 CSS + JS；`/spike/voice`、`/spike/vehicle` 直达并按需加载各自 chunk | ✅ 达标 |
| 真机性能/内存/15 分钟漫游 | iPad 9 Safari / 骁龙 7 系 | **未测**（`fpsP50/fpsP5/peakMemoryMB=null`） | ⏳ 待人工实测回填 |
| 10 名儿童试玩 | 自主上手/眩晕/理解完成率 | **未开展**（`nauseaCount/testerCount=null`） | ⏳ 待人工试玩回填 |

---

## 1. 测试环境与口径

| 项目 | 值 |
| :--- | :--- |
| 主机 | macOS 15.8（24H23），arm64 |
| 浏览器 | 系统 Google Chrome **159.0.8154.113**（`channel: 'chrome'`，headless）；Playwright **1.66.1** |
| 渲染 | `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`（真实 headless SwiftShader 软件 WebGL） |
| 视口 | 1280×720，DPR 1 |
| 运行时 | Node v24.22.3，pnpm 11.28.5，Vite 6.4.6 |
| 构建产物 | `apps/web-prototype/dist`（`pnpm --filter web-prototype build`，base `/`） |
| 预览服务 | `pnpm --filter web-prototype preview --host 127.0.0.1 --port 4173`（**对文本资源实际返回 `Content-Encoding: gzip`**）；`?e2e=1` 启用 `window.__islandDebug` |
| E2E 配置 | `tests/e2e/playwright.config.ts`：webServer 先 `build` 再 `preview`，`reuseExistingServer: false`，单 worker 串行，系统 Chrome + SwiftShader，`outputDir` 在 `tests/e2e/artifacts/test-results` |
| 4G 限速口径 | **标准 Slow 4G**：下行 1.6 Mbps（200,000 B/s）/ 上行 750 Kbps（93,750 B/s）/ RTT 150ms，CDP `Network.emulateNetworkConditions` + `Network.setCacheDisabled(true)`。选 Slow 4G 而非 Fast 4G 的理由：更保守，且能暴露静态压缩缺失等真实上线风险；TDD 未限定具体 4G profile，本报告固定该口径并同时给出无压缩对照。 |
| 首屏可交互定义 | `window.__islandDebug.getState().ready === true` 且 `[data-testid="touch-scan"]` 可见、未禁用；随后用真实点击 `[data-testid="hud-view-toggle"]`（切第一视角再切回）验证 UI 可点击。 |
| 模拟推进 | headless SwiftShader 下 rAF 约 2fps；游戏内时间由 `__islandDebug.advance(seconds)` 以固定 1/60s 确定性推进（内部仍跑真实 tick/物理/状态机），UI 操作仍走真实 DOM 按钮点击与真实键盘 `KeyW`。 |

> `window.__islandDebug` 仅用于：传送到起点、设置朝向、确定性推进模拟时间、读取状态、刷新前强制 `flushSave`；**不直接写** stars / codex / diary / state。所有奖励与进度均由真实玩法事件产生。

**为什么 headless 下用 `advance()`：** 真实 rAF 约 2fps，过山车一圈约 36.4s 模拟时间；若实时等待，60s 目标无法达成。`advance()` 不改变判定逻辑，仅把“等待真实时钟”换成“同步步进 1/60s”。

---

## 2. 构建产物表（`tests/e2e/artifacts/build-budget.json`）

构建命令：`pnpm --filter web-prototype build`（`✓ 155 modules transformed`、`✓ built in 5.24s`）。
统计口径：`apps/web-prototype/dist` 下全部文件（排除 `.DS_Store`）；gzip 为 `zlib.gzipSync(level 9)` 参考值，实际传输以 preview 实测 wire 字节为准。

| 文件 | 原始字节 | 占整包 | gzip（B） | 说明 |
| :--- | ---: | ---: | ---: | :--- |
| `index.html` | 811 | 0.01% | 544 | 入口 HTML（内联 data favicon） |
| `assets/index-B6ZmkA0l.css` | 39,010 | 0.7% | 7,009（zlib）/ 7,430（preview wire） | 入口样式 |
| `assets/index-8C0qDfAx.js` | 5,250,942 | 97.0% | 1,901,465（zlib）/ 1,905,172（preview wire） | 入口 JS（Vue 3 + Three.js 0.170 + Rapier 0.21 compat(WASM base64) + Howler + 内联题库） |
| `assets/voice-fswA8j7B.js` | 29,218 | 0.5% | 9,522 | 懒加载：`/spike/voice` |
| `assets/voice-BvzZ3Kdr.css` | 5,372 | 0.1% | 1,484 | 懒加载：`/spike/voice` |
| `assets/voice.worker-BBg83eDq.js` | 16,266 | 0.3% | 5,297 | 懒加载：voice Worker |
| `assets/vehicle-DGC0hUp6.js` | 73,699 | 1.4% | 23,988 | 懒加载：`/spike/vehicle` |
| **合计（7 个文件）** | **5,415,318（5.16 MiB）** | 100% | **1,949,309（1.86 MiB，zlib）/ 约 1.93MB wire** | **≤60MB 上限的 8.6%** ✅ |

- main 入口（`index.html` + 入口 JS + 入口 CSS）原始 **5,290,763 B = 5.05 MiB**，gzip 1,909,018 B = 1.82 MiB。
- TDD 第 5 章预算：切片 ≤60MB、4G 可玩 ≤15s；TDD 第 8 章“加载体验”：切片 ≤40MB 且 4G 首屏 ≤10s 为优。当前原始 5.16MiB ≤40MB（优），首屏 10.61s 落在 10–15s（良）。
- 体积告警：入口 JS 5.25MB（Vite `>500kB` 提示）为既有依赖体量（Three.js + Rapier WASM compat 内嵌 base64 + Vue），非 T15/T16 Spike 泄漏。

---

## 3. 首屏请求与懒加载隔离（`build-budget.json`）

**main 路由（`/?e2e=1`）实际请求（Playwright response 事件）：**

| 请求 | 类型 | 状态 | 说明 |
| :--- | :--- | ---: | :--- |
| `/?e2e=1` | document | 200 | HTML |
| `/assets/index-B6ZmkA0l.css` | stylesheet | 200 | 入口 CSS |
| `/assets/index-8C0qDfAx.js` | script | 200 | 入口 JS（唯一 JS） |

- `main` 首屏 **未请求**任何 `voice-*` / `voice.worker-*` / `vehicle-*` chunk；`performance.getEntriesByType('resource')` 同样 0 命中。
- `index.html` 未静态引用任何 Spike chunk；4 个 Spike chunk（voice js/css、voice.worker、vehicle js）独立存在于 dist。
- `/spike/voice` 直达：200；加载 `voice-BvzZ3Kdr.css` + `voice-fswA8j7B.js` + `voice.worker-BBg83eDq.js`（+ 复用入口 chunk），`[data-testid="spike-root"]` 渲染 1 个子节点，零 `console.error`/`pageerror`/失败请求。
- `/spike/vehicle` 直达：200；加载 `vehicle-DGC0hUp6.js`（+ 复用入口 chunk），`spike-root` 渲染 1 个子节点，零报错；**不加载** voice chunk。
- 截图：`tests/e2e/artifacts/loading-01-main-route.png`、`loading-02-voice.png`、`loading-02-vehicle.png`（目视确认非空白，Spike 页正常渲染；`/spike/vehicle` 右上角「返回光之积木岛」链接与右上统计面板有轻微重叠，属 Spike 页样式小瑕疵，不影响主线，见 §8）。

---

## 4. 60 秒自动漫游冒烟（`tests/e2e/smoke.spec.ts`、`smoke-metrics.json`）

**运行方式：** `pnpm test:e2e`（webServer 自动 `build` + `preview`；系统 Chrome headless + SwiftShader；全新 browser context，IndexedDB 为空）。

### 4.1 主流程与断言

| 顺序 | 动作（真实输入/真实 UI） | 关键断言（实测） |
| :--- | :--- | :--- |
| 0 | 打开 `/?e2e=1`，等待 `ready` | 初始 `stars=0`、`codexCount=0`、`learnedNodeIds=[]`、`diaryTags=[]`、`saves.error=null`、canvas 1280×720、`game-ui-root`/`touch-scan` 可见；截图 `smoke-01-opening.png` |
| 1 | 过红绿灯：`teleport(8.5, 4.8)`、`setFacing(π)`；先确认真实周期初始为红灯，再以 `advance(0.25)` 等待真实周期切绿灯（**未使用 `setTrafficColor`**）；真实键盘按住 `KeyW` + `advance(2.6)` 过斑马线 | 玩家 z 由 4.8 → **-5.77**（< -2.7 南侧）；`traffic.rewardCount=1`；`diaryTags` 含「安全过绿灯」；`stars` +1（1） |
| 2 | 扫描苹果：`teleport(-13.2, 9.0)`、`setFacing(0)`；真实点击 `touch-scan` 扫描眼按钮 | `scanner-card` 可见、`data-active-target="SM_Market_Apple"`；3 个标签（汉字/拼音/English）来自 content：`苹果` / `píng guǒ` / `apple`；题面来自 `market_apple_hanzi_01.tier.starter_6_7.promptText`；`codexCount=3`、`stars` 1→4（+3）；卡片位于视口内（bottom=710）；截图 `smoke-03-scan.png`；真实点击 `scanner-close` 关闭 |
| 3 | DragTray：`teleport(-13.2, 8.2)`；真实点击 `touch-capsule` 打开苹果摊零钱包；解析题面 `苹果 5 元一个，买 2 个` → 目标 10；真实点击面额按钮 `coin-5`×2 放入托盘；`drag-tray-sum` = 「一共 10 元」；真实点击 `drag-tray-submit` | `drag-tray-success` 可见；`drag-tray-reward` = 2 颗星（= `market_buy_apple_01.reward.star`）；`stars` 4→6；`diaryTags` 含「学会买东西找零」；`drag-tray-modal` 几何位于视口内；截图 `smoke-04-drag-tray.png`；真实点击 `drag-tray-close` 关闭 |
| 4 | 滑草：`teleport(18.6, -17.3, 9.4)`、`setFacing(0)`；真实点击 `touch-scan` 上下文启动；`advance(2)` 中段截图；`advance(9)` 完成 | 进入 `mode='slide'`、`view.mode='first'`（FPV 防晕第一视角）；2s 时 `progressM>2`、`speed>0`；结束后 `mode='onFoot'`、`view.mode='third'`、位置 ≈ **(26.28, 0.56, -6.90)**（山脚）、`diaryTags` 含「完成山坡滑草」、`stars` 保持 6；截图 `smoke-05-slide-fpv.png` |
| 5 | 过山车：站台 `advance(0.5)` 后真实点击 `touch-scan` 登车；`advance(10)` 中段截图；`advance(45)` 完成 | 登车后 `mode='rail'`、`view.mode='first'`；10s 时 `distanceM>20`；结束后 `mode='onFoot'`、`view.mode='third'`、`lapCount=1`、`stationIndex=0`、`diaryTags` 含「完成过山车一圈」、`stars` 6→7（到站欢呼 +1）；截图 `smoke-06-coaster.png` |
| 6 | 存档：`flushSave()` → `reload()` → 等 `ready` | `flushed=true`；`saves.lastSavedAt≠null`、`error=null`、`pending=false`；`getSaveData().version=1`；刷新后 `stars=7`、`codexCount=3`、3 个 `learnedNodeIds`、7 个 `diaryTags`、`outfit`、`tier` 与刷新前完全一致；玩家位置 (28.4, -7.42) 偏差 <0.6m；HUD `data-stars` / `hud-star-value` = 7；刷新前截图 `smoke-07-saved.png` |

最终状态：`stars=7`、`codexCount=3`、`diaryTags=['安全过绿灯','认识汉字：苹果','拼读拼音：píng guǒ','学会英语单词：apple','学会买东西找零','完成山坡滑草','完成过山车一圈']`、`saves={lastSavedAt:1798115890070, error:null, pending:false, persistent:true}`。

### 4.2 墙钟耗时（`smoke-metrics.json`）

| 阶段 | 累计毫秒（相对 goto 前） | 主要成本 |
| :--- | ---: | :--- |
| opening（ready + 断言 + 截图） | 7,731 | 首屏启动 ~1.3s + 首张 SwiftShader 截图 ~6s |
| traffic-crossed | 8,222 | 真实周期等待 + advance 过街（~0.5s） |
| scan | 14,296 | 点击/断言 + 截图 ~5s |
| drag-tray | 19,855 | 胶囊打开 + 点击硬币 + 提交 + 截图 ~5.5s |
| slide | 24,577 | 启动 + advance + 截图 ~4.5s |
| coaster | 27,990 | 登车 + advance(10/45) + 截图 ~3.4s |
| saved-reloaded | **39,824** | flushSave + 截图 + reload（~7.8s）+ 恢复断言 |

- **墙钟 = 39,824ms < 60,000ms**，断言通过（测试用例总耗时 41.2s，含用例前后收尾）。
- 单张 SwiftShader 全屏截图 ~5–6s（软件渲染等待合成帧），6 张截图约占总耗时 1/3；这是 headless 环境的固有限制，不是游戏逻辑耗时。
- 为控制墙钟：真实点击仍通过浏览器鼠标事件派发，但 `force: true` 跳过 Playwright 在 2fps 下“等待两帧稳定”的 1–2s 空等；`advance()` 替代实时等待（过山车 45s 模拟时间同步步进 <1s）。

### 4.3 负向/零红叉路径（短用例，24.5s）

- 真实 **pointer 拖拽**（pointerdown → pointermove → pointerup，拖入托盘）放入 1 元硬币（starter 题答案 ≥2，必错），点击「放好啦，确认！」。
- 第 1 次未命中：`drag-tray-modal[data-hint="glow_target"]`、`drag-tray-glow-hint` 可见且文案「别着急～看看会发光的硬币…」、`.palette-coin.is-glowing` 数量 >0；`drag-tray-success` 不存在；**不扣星**；面板 HTML 不含 `❌/✕/✖/✗`，无 `wrong`/`error` 类样式；截图 `smoke-08-drag-tray-glow-hint.png`。
- 第 2 次未命中：进入 `data-hint="dog_fetch_demo"`，`drag-tray-demo-banner`（小金毛叼来硬币啦）可见；1.6s 后自动确认（或点“知道啦”）→ `drag-tray-success`、`data-demo="true"`、文案「小金毛帮你把正好的硬币放进托盘啦…」、奖励 2 星；`stars` 仍为题前值 +2（不扣星）；`diaryTags` 含「学会买东西找零」；截图 `smoke-09-drag-tray-demo-success.png`。
- 全程零 `console.error`/`pageerror`/失败请求/红叉。

### 4.4 全程浏览器健康度

| 指标 | 主流程 | 负向 | loading 主链路 | 4G/无压缩 | Spike 路由 |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `console.error` | 0 | 0 | 0 | 0 | 0 |
| `pageerror` | 0 | 0 | 0 | 0 | 0 |
| `requestfailed` | 0 | 0 | 0 | 0 | 0 |
| HTTP ≥ 400 | 0 | 0 | 0 | 0 | 0 |

未做任何“吞错/忽略 favicon”过滤（`index.html` 内联 data favicon，实际无 404）。

### 4.5 截图清单（`tests/e2e/artifacts/`，已逐张目视检查）

| 文件 | 场景 | 目视检查结论 |
| :--- | :--- | :--- |
| `smoke-01-opening.png` | 开局（第三人称，0 星） | 场景正常渲染（角色/小金毛/草浪/海/路），HUD、摇杆与右侧 3 按钮（万能胶囊/跳跃/扫描眼）在视口内，无遮挡、无空白 |
| `smoke-03-scan.png` | 扫描苹果标签卡 | 卡片在左中，汉字「苹果」/拼音「píng guǒ」/English「apple」+ 题面 + 选项 + 请小金毛示范；底部 710px 在 720 内，右侧按钮不被遮挡；顶部 toast「获得 1 颗小星星」与星数 4 |
| `smoke-04-drag-tray.png` | DragTray 成功 | 弹窗居中，题面「苹果 5 元一个，买 2 个…」、托盘 5+5=10 元、成功面板「太棒了，一分不差！」「获得 2 颗星星」，无溢出 |
| `smoke-05-slide-fpv.png` | 滑草 FPV 中段 | 第一人称视角、HUD 显示「第一人称」、星数 6；场景（海/草坡/滑道顶棚）正常渲染，UI 不遮挡中央视线 |
| `smoke-06-coaster.png` | 过山车 FPV 中段 | 第一人称视角、轨道/天空/海面正常渲染，UI 不遮挡中央视线 |
| `smoke-07-saved.png` | 存档前到站（第三人称，7 星） | 站台场景、角色与过山车、toast「过山车到站啦！」、星数 7，HUD 正常 |
| `smoke-08-drag-tray-glow-hint.png` | 第 1 次答错（光晕提示） | 展示 1 元错盘 +「别着急～看看会发光的硬币，它们能帮上忙哦。」+ 2 元/5 元硬币发光，无红叉/错误文案 |
| `smoke-09-drag-tray-demo-success.png` | 小金毛示范通关 | 「小金毛帮你把正好的硬币放进托盘啦，下次你也一定可以！」+ 奖励 2 星，无红叉 |
| `loading-01-main-route.png` | main 首屏 | 正常渲染 |
| `loading-02-voice.png` / `loading-02-vehicle.png` | `/spike/voice`、`/spike/vehicle` 直达 | 页面正常渲染（voice 占位模拟提示可见；vehicle 白盒车与 HUD 可见） |

> 说明：截图使用 `animations: 'disabled'` 仅让 CSS 入场/pop 动画落到终态，避免 2fps 下截到 opacity 0 的中间帧；不改变游戏状态。

---

## 5. 4G 加载实测（`slow4g-load.json`、`slow4g-nogzip.json`）

### 5.1 方法

1. `browser.newContext({ viewport: 1280×720 })` 全新 context；`context.newCDPSession(page)`。
2. `Network.enable` → `Network.setCacheDisabled(true)` → `Network.emulateNetworkConditions({ offline:false, latency:150, downloadThroughput: 200000, uploadThroughput: 93750, connectionType:'cellular4g' })`。
3. `page.goto('/?e2e=1', { waitUntil: 'commit' })`，轮询至 `getState().ready===true` 且 `touch-scan` 可见未禁用；记录 `performance.now()`（浏览器自导航起算）与墙钟。
4. 真实点击 `hud-view-toggle` 切到第一视角、再点回第三人称，验证 UI 可点击。
5. 从 CDP `Network.responseReceived/loadingFinished` 汇总同源请求的 `encodedDataLength`（wire 字节，含 gzip 传输）与 `content-encoding`。

### 5.2 Slow 4G + `vite preview`（实际 gzip 传输）

| 指标 | 实测 |
| :--- | :--- |
| Profile | Slow 4G：1.6 Mbps 下行 / 750 Kbps 上行 / 150ms RTT（200,000 / 93,750 B/s），禁缓存 |
| 请求数 | 3（HTML 1,061 B；CSS 7,430 B，`content-encoding: gzip`；JS 1,905,172 B，`content-encoding: gzip`） |
| Wire 总字节 | **1,913,663 B = 1.83 MiB** |
| 入口 JS 原始/压缩 | 5,250,942 B → wire 1,905,172 B（gzip 压缩率约 63.7%） |
| **首屏可交互（浏览器计时）** | **10,607 ms = 10.61s** ✅（目标 ≤15s；TDD 10–15s 为“良”） |
| 首屏可交互（墙钟） | 10,777 ms |
| 真实点击验证完成（含 2fps 等待） | 14,702 ms（点击切换第一/第三人称均成功） |
| 是否加载 Spike chunk | 否（仅入口 CSS + JS） |
| 报错 | 0 / 0 / 0 / 0 |

- 是否达标：**≤15s 达标**（余量约 4.4s）；**≤10s 满分线未达**（差 0.61s）。本地无节流启动约 1.3–1.5s，因此 4G 主要耗时在下载+解析 1.91MB gzip 的入口 JS + 150ms 级 RTT 往返。
- 是否真机：**否**，为 macOS Chrome headless SwiftShader + CDP 限速；真机 Safari/移动网络的首屏时间需另行补测。

### 5.3 最坏情况对照：不启用 gzip（同一 dist，测试内无压缩静态服务器）

| 指标 | 实测 |
| :--- | :--- |
| Wire 总字节 | **5,291,396 B = 5.05 MiB**（`content-encoding` 为空；入口 JS 5,250,942 B 原样传输） |
| 首屏可交互（浏览器计时） | **27,705 ms = 27.71s**（>15s，未达标） |
| 结论 | 同一构建、同一 Slow 4G 下，开启 gzip 使首屏 27.71s → 10.61s（**-61.7%**），wire 5.29MB → 1.91MB（**-63.8%**）。**生产/预发部署必须启用 gzip（推荐 brotli 11）**；若 CDN/网关未压缩，4G 首屏将超标。 |

---

## 6. headless 渲染与内存（非真机代理数据，`smoke-metrics.json`）

| 状态 | DrawCalls | Triangles | Geometries | Textures |
| :--- | ---: | ---: | ---: | ---: |
| opening 开局 | 45 | 86,482 | 77 | 4 |
| scan 扫描卡打开 | 25 | 85,366 | 77 | 4 |
| dragTray 硬币弹窗 | 25 | 85,366 | 77 | 4 |
| slideFpv 滑草 FPV | 28 | 85,818 | 78 | 4 |
| coaster 过山车 FPV | 31 | 88,782 | 82 | 4 |
| saved 到站存档 | 9 | 87,918 | 82 | 4 |

- 对照 TDD 第 5 章预算：DrawCall ≤120（实测 9–45，达标）、同屏 ≤250k tris（实测 82k–89k，达标）、草浪 ≤60k 片（V0.5 白盒未单独计数，待正式资产复核）。**以上仅 headless 白盒场景**；正式 KTX2/Meshopt 美术资产接入后需重测，且不可外推真机帧率。
- 内存：`performance.memory` 末次采样 `usedJSHeapSize=27.82MB`、`totalJSHeapSize=40.36MB`、`jsHeapSizeLimit=4192MB`（Chromium JS 堆，**不等于**进程原生内存/GPU 显存，且未做 15 分钟连续漫游/往返泄漏采样）。
- 真机 `fpsP50` / `fpsP5` / `peakMemoryMB` **未测 → null**；SwiftShader 约 2fps 仅作定性观察，不写入 gate 指标。
- 时长：主流程实际模拟时间约 8s 过街等待 + 2.6s 过街 + 2s + 9s 滑草 + 10s + 45s 过山车（含停靠）≈ 77s 模拟时间，在 39.8s 墙钟内完成（确定性 advance）；**未做 15 分钟连续真机漫游**。

---

## 7. T17 发现的问题与处理

### 7.1 主线缺陷（由 T17 冒烟暴露，已由主控修复并复测通过；T17 未越界修改主线）

| # | 现象与复现 | 证据 | 主控修复 | T17 复测 |
| :--- | :--- | :--- | :--- | :--- |
| 1 | **ScannerEye 标签卡在 1280×720 首帧底部溢出**：打开苹果扫描卡瞬间 bounding rect 底部 735.6px > 720（溢出约 15.6px）。原因：首帧按 `CARD_HEIGHT=236` 估算高度 + 入场 `scale` 动画，收录反馈（+星/新收录）撑高卡片后 ResizeObserver 重钳制前出现 transient 溢出。 | `smoke.spec.ts` 首次运行断言失败：`扫描标签卡 底部不应溢出视口 Expected <= 721 Received 735.61`；文本实测未收录前卡片高 236 估算、收录后 426.9px。 | `ScannerEyeOverlay.vue`：移除卡片入场 scale 动画（仅 opacity 淡入）`@keyframes`；`CARD_HEIGHT` 236 → 520（未测量前按最大安全高度预留）。 | 复测首帧 `card box immediate {x:276, y:283.1, w:312, h:426.9}`，bottom=710 稳定在视口内，断言通过；截图 `smoke-03-scan.png`。 |
| 2 | **DragTray 小金毛示范（demo）通关后缺少日记标签**：答错 2 次 → 示範通关发 2 星，但 `diaryTags` 为空数组，缺「学会买东西找零」；直接命中路径正常。原因：App 仅在 `LEARNING_EVENTS.rewardGranted` 写 `diaryTag`，而 `LearningService.completeDemo()` 不发该事件；`uiStore.subscribe` 的 codex→diaryTags 同步只覆盖 Scanner 词条（codex），数学节点 `market_buy_apple_01` 不产生 codex 条目。 | 负向用例失败：`Expected value: "学会买东西找零" Received array: []`（此时 `data-demo="true"`、星星已 +2）。 | 第一轮修复（codex→diaryTags）未覆盖数学节点；T17 回报后主控第二轮修复：`App.vue` 监听 GameUiRoot `@drag-tray-complete`，读取 `payload.reward?.diaryTag` 调 `addDiaryTag`（与 rewardGranted 去重）+ `scheduleSave()` + `syncDebug()`。 | 复测通过：demo 通关后 `stars` 题前+2、`diaryTags` 含「学会买东西找零」，截图 `smoke-09-drag-tray-demo-success.png`。 |

> 两处修复后的最终 `pnpm test:e2e`：5/5 通过（见 §9）。

### 7.2 观察项/风险（未阻塞验收，建议后续处理）

1. **无 gzip 部署风险（高）**：同一构建在 Slow 4G 无压缩下 27.71s > 15s（§5.3）。上线前必须验证 CDN/Nginx 对 `.js/.css/.html` 启用 gzip/brotli，并建议在 CI 增加 `Content-Encoding` 检查。
2. **入口 JS 单 chunk 5.25MB（中）**：Rapier compat 将 WASM 以 base64 内嵌在 JS 中、Three.js 全量引入，导致首屏 1.91MB gzip、10.61s（差 0.61s 到 ≤10s 满分）。建议（未在本边界实施，收益未实测）：① 用 `manualChunks` 拆分 three / rapier / vue，或将 Rapier 改为独立 `.wasm` 资产（需 Vite 配置与初始化改造，属主控边界）；② 评估按路由/玩法延迟加载过山车等非首屏模块；③ CDN 开启 Brotli 并 `Cache-Control: immutable`（带 hash 的 assets）；④ 预压缩（`.gz/.br`）随 dist 发布。当前首屏 10.61s 已在 ≤15s 目标内，不建议为 0.61s 牺牲稳定性做冒险改动。
3. **`/spike/vehicle` 返回链接与右上统计面板重叠（低）**：`loading-02-vehicle.png` 中右上「← 返回光之积木岛」遮住统计面板「速度」行一部分；仅 Spike 隔离页，不影响主线，若保留 Spike 页建议调整 `.spike-back` 位置。
4. **滑草结束瞬间第三人称相机贴近角色（低）**：T17 早期探针在滑草终点观察到 orbit 相机 snap 后贴近角色头部（角色占满画面），进入较稳站台视角后恢复；建议真机复核滑草→站台过渡的相机碰撞/弹簧臂参数（`OrbitFollowCamera` 属主线边界，未改）。
5. **白盒资产口径（提示）**：当前 drawCalls/triangles/贴图数（4 张）与 5.16MiB 包体均基于程序化白盒占位；正式美术（KTX2+Meshopt GLB、角色 ≤14k tris、小金毛 ≤8k、道具 ≤5k）接入后必须重跑本报告的字节/渲染统计，才能用于 V1.0 分块推算。
6. **DragTray 过度依赖 `force: true` 的测试说明**：仅跳过 Playwright 2fps 稳定性等待；真实 pointer 拖拽在负向用例覆盖（`coin-1` 真实拖入托盘）。该优化只影响测试耗时，不改变产品行为。

### 7.3 定向优化对比（T17 卡片步骤 4：记录一轮前后对比）

| 优化项 | 前 | 后 | 结论 |
| :--- | :--- | :--- | :--- |
| 传输压缩（同一 dist、同一 Slow 4G，A/B 实测） | 无压缩：wire 5.29MB、首屏 **27.71s** | gzip（vite preview 实际行为）：wire 1.91MB、首屏 **10.61s** | **-61.7% 首屏耗时 / -63.8% 流量**；生产必须启用压缩 |
| 测试侧交互等待（非产品优化，仅记录以说明测量口径） | Playwright 常规 click（2fps 下等两帧稳定，单次 1–2s）；13 步 pointermove 拖拽（16.8s） | `force` 真实点击 + 一步 pointermove 拖拽（~3.2s） | 60s 冒烟墙钟 87.5s → 39.8s，未改变任何产品行为/断言 |
| 主线包体拆分/预加载优化 | 单入口 JS 5.25MB raw / 1.90MB gzip | 未实施（超出 T17 边界） | 建议交主控/Phase B 评估，收益未实测，不写入结论数字 |

---

## 8. 真机补测清单（待人工执行并回填 `gate-metrics.json`）

**设备矩阵**：① iPad 第 9 代（记录 iPadOS/Safari 版本）；② 骁龙 7 系安卓平板（记录型号/Android/Chrome 版本）。环境：安静室温、屏幕亮度 50%、电量 >50%、不充电、Wi-Fi 稳定，另记录是否发热。

- [ ] **15 分钟连续漫游**（过街 → 扫描 → DragTray → 滑草 → 过山车 → 往返 ≥5 次）：记录 rAF 帧时滑动窗口 `p50/p5`（fps）、卡顿次数、是否触发降级（DoF→阴影→pixelRatio）及每档帧率、是否崩溃/重载/白屏。
- [ ] **内存**：iPad 用 Xcode Instruments（Allocations/VM Tracker）或 Safari Web Inspector；安卓用 Chrome DevTools remote；记录峰值内存 MB、5 次往返后是否泄漏；填 `peakMemoryMB`。
- [ ] **真机触控**：左手虚拟摇杆、右手 3 按钮热区 ≥56px、横/竖屏（按 GDD 平板优先，重点横屏；补测竖屏与 1024×600 短屏）、扫描卡是否遮挡视线、拖拽硬币是否跟手。
- [ ] **真机 FPV 防晕**：滑草/过山车第一视角 1 分钟体验、视角切换、是否有眩晕/不适（与儿童试玩合并记录）。
- [ ] **真机加载**：4G/弱网（如有条件）首屏与场景切换耗时；确认部署端 `Content-Encoding: gzip/br`。
- [ ] **10 名 6–10 岁儿童试玩 + 家长访谈**：按 `docs/metrics/playtest_summary.md` 执行，回填 `nauseaCount`、`testerCount`、自主上手耗时、ScannerEye/DragTray 理解完成率、家长反馈。
- [ ] **业务/渠道访谈**：确认是否“商店独占 + V3.0 全开放世界”（硬触发 HT4），回填 ADR-001。
- [ ] **Sprint 燃尽图/velocity**：回填 `weeklyVelocityPoints`。
- [ ] **正式美术资产接入后**：重测 dist 字节、单区 chunk 推算、drawCalls/triangles、首屏 4G。
- [ ] **合规**：法务评估版号/软著/未成年人防沉迷与实名、隐私政策、家长同意；T15 语音若进 V1.0 需真实模型 + Safari 真机验证与家长同意门。

---

## 9. 复现命令与真实输出摘要

```bash
# 根目录一条命令：先 build 再 preview，跑全部 5 条 E2E（约 2.3 分钟）
pnpm test:e2e

# 仅冒烟 / 仅加载预算
pnpm test:e2e smoke
pnpm test:e2e loading

# gate-metrics.json 合法性校验
node -e "JSON.parse(require('fs').readFileSync('docs/metrics/gate-metrics.json','utf8')); console.log('json ok')"
```

**2026-12-24 最终真实输出摘要：**

```text
Running 5 tests using 1 worker
  ✓ 1 loading-budget › 构建产物总大小 ≤ 60MB；main 首屏仅加载入口 chunk（不加载 voice/vehicle Spike）；/spike/* 可直达 (17.7s)
  ✓ 2 loading-budget › 标准 Slow 4G 限速下首屏可交互 ≤ 15s（CDP 真实限速；preview 实际 gzip 传输） (15.6s)
  ✓ 3 loading-budget › 无压缩最坏情况对照：不启用 gzip 时 Slow 4G 首屏 > 15s（证明生产必须开启 gzip/brotli） (29.1s)
  ✓ 4 smoke › 主流程：过红绿灯 → 扫描苹果 → DragTray → 滑草 → 过山车 → 存档刷新恢复 (41.2s)
  ✓ 5 smoke › 负向路径：DragTray 故意答错 1 次→光晕提示、2 次→小金毛示范通关，零红叉零扣星 (24.5s)

  5 passed (2.3m)
```

- 本轮构建产物：`index-8C0qDfAx.js`（5,250,942 B / gzip 1,901,465 B）、`index-B6ZmkA0l.css`（39,010 B / gzip 7,009 B）、`voice-fswA8j7B.js`（29,218 B）、`voice-BvzZ3Kdr.css`（5,372 B）、`voice.worker-BBg83eDq.js`（16,266 B）、`vehicle-DGC0hUp6.js`（73,699 B）、`index.html`（811 B）。
- 完整数据：`tests/e2e/artifacts/{build-budget,slow4g-load,slow4g-nogzip,smoke-metrics}.json`；trace 仅失败时保留于 `tests/e2e/artifacts/test-results/`（本轮无失败，无残留 trace）。
- 本报告相关文件（绝对路径）：
  - `/Users/lihuiming/李慧明/益智游戏/tests/e2e/playwright.config.ts`
  - `/Users/lihuiming/李慧明/益智游戏/tests/e2e/helpers.ts`
  - `/Users/lihuiming/李慧明/益智游戏/tests/e2e/smoke.spec.ts`
  - `/Users/lihuiming/李慧明/益智游戏/tests/e2e/loading-budget.spec.ts`
  - `/Users/lihuiming/李慧明/益智游戏/docs/metrics/gate-metrics.json`
  - `/Users/lihuiming/李慧明/益智游戏/docs/metrics/perf_report.md`
  - `/Users/lihuiming/李慧明/益智游戏/docs/metrics/playtest_summary.md`
  - `/Users/lihuiming/李慧明/益智游戏/docs/adr/ADR-001-engine-decision.md`
  - 截图：`/Users/lihuiming/李慧明/益智游戏/tests/e2e/artifacts/smoke-*.png`、`loading-*.png`
