# T15 · `sherpa-onnx` WASM 端侧语音关键词识别 Spike 评估报告

> 任务：T15（Phase A / M4 / W5–W6 / 轨 S / 依赖 T02，不阻塞主线验收）
> 输入规格：TDD V1.1 第 7 章、`phase_a_dev_plan.md` 第 2 节护栏与 T15 任务卡
> 实现位置：`apps/web-prototype/src/spikes/voice/`；本报告：`docs/spikes/sherpa_onnx_wasm_report.md`
> 报告日期：2026-12-24
> 测试环境：macOS（darwin），Node v24.22.3，pnpm 11.28.5，Vite 6.4.6，Vitest 3.2.7，Playwright 1.66.1，系统 Google Chrome 159.0.8154.113（`channel: 'chrome'`，headless）

## 0. 结论先行

**结论：暂不建议直接进 V1.0；先完成“真实模型本地接入 + iPad 第 9 代 Safari 真机实测”后再复评。**

理由：
1. 本机 `node_modules`、pnpm store 与缓存中**没有** `sherpa-onnx` WASM 运行时与中英文 KWS 模型；按护栏未新增 npm 依赖、未从外部 CDN 下载运行时/模型。因此真实模型的**体积、冷启动、内存峰值、关键词命中率**均无实测数据（本报告全部标为 `null（待人工实测回填）`）。
2. 没有 iPad 第 9 代 Safari 真机，**Safari 兼容性、真机麦克风授权与音频采集行为**无实测数据（`null（待人工实测回填）`）。TDD V1.1 第 7 章本就明确：V0.5 验收以“听示范点选跟读”兜底为准，`sherpa-onnx` 仅在 W5–W6 做技术 Spike。
3. 桌面 Chrome 159 实测暴露出关键平台限制：`MediaStreamTrackProcessor` 在 Dedicated Worker 中为 `undefined`，且 `MediaStreamTrack` 不可 transfer（`DataCloneError`）。本实现自动降级为 **AudioWorklet 音频线程采集 → `MessagePort` 直接 transfer 给 Worker**（`worklet-port`），主线程不经手音频采样；该路径在 Safari 上是否可用未知，必须真机实测。
4. 已交付的隔离 demo 完整验证了架构与护栏：Worker 推理、≤5 秒内存 RingBuffer、推理即清零、零落盘零上传、权限拒绝/无设备/不支持/Worker 不可用降级、“听示范点选”兜底与 WebAudio 合成提示音、懒加载隔离、可插拔 runtime adapter。

> 零造假声明：本报告中所有 `null` 项均为**未实测**，标注“待人工实测回填”；当前 demo 的占位模拟检测（能量/过零率演示评分）**不是**语音识别，不产生也不代表任何真实关键词命中率。

---

## 1. 目标与验收口径

| 项目 | 要求 | 本次状态 |
| :--- | :--- | :--- |
| 隔离路由 `/spike/voice` 最小 demo | 在 Web Worker 中加载中/英 KWS 运行时与关键词表（ready / go / apple / takeoff / thanks） | 隔离挂载入口 + 独立验证页已交付；真实运行时/模型缺失，当前为占位模拟并显著标注 |
| 内存环形缓冲 | 16kHz、≤5 秒；按帧写入；满时覆盖最旧；推理后立即 `.fill(0)` 清零 | 已实现并由单测 + 浏览器验证 |
| 零落盘、零上传 | 音频不写 IndexedDB / localStorage，不发外部服务器，无在线 STT/TTS | 已实现并由静态检查 + 浏览器验证 |
| 兜底 | 麦克风拒绝/不支持/模型缺失时仍可完整演示“听示范点选” | 已实现并通过 5 个浏览器降级场景 |
| 懒加载隔离 | WASM/模型不得进入主线首屏预加载 | 主线构建 grep 零命中；Spike 代码/Worker 独立 chunk |
| 量化报告 | 体积、耗时、内存、命中率、桌面 Chrome 麦克风、iPad Safari、Worker 兼容性，逐项注明测法与来源 | 见第 4 节；不可测项显式 `null（待人工实测回填）` |
| 测试与构建 | typecheck / test / build / 浏览器验证 | 见第 8 节（T15 范围内全绿；全包 typecheck/test 受并行任务文件影响，如实记录） |

---

## 2. 真实模型接入现状

- 排查 `apps/web-prototype/node_modules`、根 `node_modules`、根 `.pnpm-store`、`~/.local/share/pnpm`、`~/Library/pnpm`、`~/.cache`：**未发现** `sherpa-onnx` 包、WASM 文件或 KWS 模型。
- `apps/web-prototype/package.json`、`pnpm-lock.yaml`、`vite.config.ts` 未做任何修改，未新增依赖。
- 虽然开发机可访问外网，但按 T15 护栏**没有**从外部 CDN 拉取 WASM/模型，也没有把第三方运行时 vendoring 进仓库；`loadRuntime` 与 worker 中**不存在任何网络请求代码**。
- 可插拔适配器已就位：
  - `VoiceRuntime` 接口（`source`、`isMock`、`keywords`、`detect(window, 16000)`、可选 `simulate`、`dispose`）；
  - `loadRuntime({ preferReal, modelBaseUrl, provider })`：优先尝试注入的真实适配器，缺失/失败自动回退 `MockKeywordRuntime` 并返回明确 `RuntimeStatus`；
  - 人工接入钩子：`globalThis.__SHERPA_ONNX_SPIKE__ = { createRuntime(options) }`（或直接在 `loadRuntime` 接入本地加载器）；
  - 来源守卫：只有 `source === 'sherpa-onnx' && isMock === false` 才显示“真实模型 sherpa-onnx”；适配器若返回 `mock`/`isMock: true` 会被拒绝并回退；真实运行时下“模拟一次命中”按钮禁用，Worker 返回 `SIMULATE_UNSUPPORTED`。
- 当前 `loadRuntime` 返回状态（浏览器实测）：
  - `kind: 'mock-ready'`、`source: 'mock'`、`realModelLoaded: false`；
  - 文案：“未找到本地 sherpa-onnx 运行时与模型（需人工接入）；已回退为占位模拟检测（非真实 sherpa-onnx 识别结果）”。
- 占位评分规则（仅演示，不是语音识别）：对窗口计算 RMS 能量与过零率，通过固定公式产生 5 个关键词的确定性占位分数（0.20–0.55），输出 `source: 'mock'`、`isMock: true`、`note: '占位模拟评分：仅依据能量/过零率的演示，不是真实语音识别结果'`；静音窗口返回未命中；界面“模拟一次命中（占位模拟）”按钮触发 `simulate`，结果固定标注为占位模拟。

---

## 3. 架构

### 3.1 线程与数据流

```text
主线程（UI / 权限 / 消息）                     Dedicated Worker（音轨 / RingBuffer / 推理）
┌──────────────────────────────┐              ┌─────────────────────────────────────────────┐
│ mountVoiceSpike.ts           │  ping/init   │ voice.worker.ts                             │
│  - DOM 渲染与状态机 state.ts │ ───────────▶ │  └ VoiceWorkerCore (workerCore.ts)          │
│  - getUserMedia（仅点击后）  │ ◀─────────── │      ├ loadRuntime → Mock / 真实 sherpa 适配器│
│  - 建立 AudioWorklet 节点    │ ready/result │      ├ AudioRingBuffer (16kHz, ≤5s, 80,000)  │
│  - 转移 MessagePort / 音轨   │              │      ├ 重采样(任意采样率→16kHz)              │
│  - dispose 生命周期          │              │      └ 每 1 秒窗口推理 → 先清零再推理        │
└──────────────┬───────────────┘              └───────────────▲─────────────────────────────┘
               │ AudioWorkletNode.port transfer [port]         │
               │ 或 MediaStreamTrack transfer [track]          │
               ▼                                               │
   ┌───────────────────────────────────────┐                  │
   │ 音频线程 AudioWorklet（worklet-port）  │ ── MessagePort ──┘ 音频帧直达 Worker（主线程不经手）
   │ 或 Worker 内 MediaStreamTrackProcessor │
   │ 或 ScriptProcessor 回退（main-bridge） │
   └───────────────────────────────────────┘
```

### 3.2 三种采集路径（按优先级自动选择）

| 路径 | 采集执行位置 | 音频帧到 Worker 的方式 | 实测状态 |
| :--- | :--- | :--- | :--- |
| `worker-track` | Worker 内 `MediaStreamTrackProcessor` | 主线程把 `MediaStreamTrack` transfer 给 Worker | 已实现并有单测；**桌面 Chrome 159 不可用**：Dedicated Worker 中 `MediaStreamTrackProcessor === undefined`，`postMessage(track, [track])` 报 `DataCloneError`。能力探测自动跳过 |
| `worklet-port` | 音频线程 AudioWorklet（Blob 模块注册） | `AudioWorkletNode.port` 作为 `MessagePort` transfer 给 Worker，音频帧从音频线程直达 Worker | **桌面 Chrome 159 实测激活路径**；主线程只创建节点并传递端口，不经手任何音频采样 |
| `main-bridge` | 音频线程 AudioWorklet / ScriptProcessor | 主线程仅做消息转发（`audio-frame` transfer） | 仅作端口 transfer 失败或缺少 AudioWorklet 时的兼容回退；Chrome 159 测试未触发 |

> 说明：T15 护栏要求“采集与推理在 Web Worker 内完成，主线程只做 UI、权限请求与消息传递”。本实现首选 `worker-track`；在 Chrome 159 默认能力下 Worker 内无法直接取音轨，因此采用“音频线程采集 + MessagePort 直连 Worker”的 `worklet-port`，主线程不处理音频数据；若要求采集代码必须运行在 Worker 全局作用域，则需要支持 `MediaStreamTrackProcessor`/可 transfer 音轨的浏览器，或改用原生/离线推理路径（见第 6 节风险）。

### 3.3 RingBuffer 与清零

- `AudioRingBuffer`（`ringBuffer.ts`）：默认 16,000 Hz × 5 秒 = **80,000 采样 = 320,000 字节**（`Float32Array`）；构造时对超过 5 秒的容量钳制为 5 秒。
- 按帧写入：`writeFrame()` 严格校验帧长（默认 320 采样 = 20ms@16k）；`write()` 支持任意长度，写满后覆盖最旧采样，始终保持最新窗口；`readLatest()` 返回按时间顺序的副本；单测覆盖跨环形边界拼接。
- 推理清零：`runDetection()` 调 `buffer.consumeAll()`（取窗口副本并立刻 `fill(0)` 清零底层存储）→ 计算能量 → `runtime.detect(windowCopy)` → `finally { windowCopy.fill(0) }`；重采样临时数组在写入 RingBuffer 后 `fill(0)`；`clear` / `capture-stop` / `capture-started` / `dispose` 均清零底层存储。
- 帧节奏：Worker 把任意输入采样率（48kHz/44.1kHz 等）线性重采样到 16kHz；累计每 1 秒（16,000 采样）执行一次推理窗口（可配置）。静音窗口也执行推理并清零，但不向 UI 推送结果消息。
- 单测 `ringBuffer.test.ts`（14 项）验证容量、钳制、帧校验、覆盖最旧、跨边界顺序、`consumeAll` 清零、`clear` 后底层每个元素为 0、重采样与能量/过零率；`workerCore.test.ts`（17 项）验证推理后 `allZero`、`bufferSizeAfter = 0`、`clearedAfterInference = true`。

### 3.4 零落盘、零上传

- 代码不使用 `localStorage`、`sessionStorage`、`IndexedDB`、`fetch`、`XMLHttpRequest`、`WebSocket`、`navigator.sendBeacon`；无在线 STT/TTS；“听示范”是 WebAudio 振荡器合成的占位提示音（非在线 TTS、不写文件）。
- 浏览器自动化验证（Chrome 159）：采集与关闭后 `localStorage.length = 0`、`sessionStorage.length = 0`、`indexedDB.databases() = []`、`caches.keys() = []`；全程 0 个外部请求、0 个非 GET 请求；麦克风采集期间 0 个网络请求（全部 94 个请求均为 Vite dev server 的本地 GET 模块加载）。

### 3.5 兜底（始终保留）

- 显著横幅固定显示：**“当前为占位/模拟检测，非真实 sherpa-onnx 识别结果，待人工接入模型实测”**（只要未接入真实模型）。
- “听示范点选”区域始终渲染且可用：每个关键词（ready / go / apple / takeoff / thanks）提供“▶ 听示范”（WebAudio 合成提示音）与“点选 ×”（人工兜底，结果来源标注“听示范点选兜底（人工选择，非语音识别）”，置信度为 `—（人工点选，无语音置信度）`）。
- 降级路径：`getUserMedia` 拒绝（`NotAllowedError`/`SecurityError`）、不支持（无 `navigator.mediaDevices`）、无设备（`NotFoundError`）、采集异常、Worker 初始化失败/运行异常、模型不可用，都会显示温和提示并保留兜底；`state.ts` 中 `fallbackActive` 在销毁前恒为 true，并由 `state.test.ts` 覆盖。
- 关键词与内容节点呼应：`ready` / `go` / `takeoff` → `tower_takeoff_en_01`（`voice_capsule`）；`thanks` → `tower_thanks_en_01`（`voice_capsule`）；`apple` → `market_apple_english_01`（英语单词节点）。

### 3.6 懒加载隔离

- 入口 `src/spikes/voice/index.ts` 仅导出 `mountVoiceSpike` 等；不在 import 时自动创建 DOM/Worker/请求权限。
- Worker 写法：`new Worker(new URL('./voice.worker.ts', import.meta.url), { type: 'module' })`（`workerClient.ts`），Vite 构建生成独立 Worker chunk。
- 主线构建 `pnpm --filter web-prototype exec vite build --outDir /tmp/island-voice-build --emptyOutDir`：产物只有 `index.html`、`index-*.css`、`index-*.js`；在 `assets/*` 中搜索 `T15 语音 Spike`、`voice-spike`、`voice.worker`、`占位模拟检测`、`sherpa-onnx` **零命中**；没有 WASM/模型/Worker chunk。首屏不受 T15 影响。
- 隔离量测构建（`src/spikes/voice/vite.spike.config.ts`，仅构建验证页 `harness.html` 并动态 `import('./index')`）用于测 T15 自身 chunk 体积，见第 4 节。
- 当前主线 `index-*.js` 约 5.07 MB（gzip 1.85 MB），由主线其他并行任务的 Three.js/Rapier 等代码构成，**不含** T15 任何内容；不能把该体积归因于 T15。

---

## 4. 实测数据表

> 测法说明：`Vitest` = `apps/web-prototype/src/spikes/voice/*.test.ts`；`Chrome 自动化` = 系统 Chrome 159.0.8154.113（headless，`--use-fake-device-for-media-stream --use-fake-ui-for-media-stream --autoplay-policy=no-user-gesture-required`，`--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`）访问 `http://127.0.0.1:5177/src/spikes/voice/harness.html`；`隔离构建` = `vite build --config src/spikes/voice/vite.spike.config.ts`，输出到 `/tmp/island-voice-spike-build`，`gzip -9` 计大小；`主线构建` = `vite build --outDir /tmp/island-voice-build --emptyOutDir`。

### 4.1 体积

| 指标 | 数值 | 测法与来源 | 备注 |
| :--- | :--- | :--- | :--- |
| T15 懒加载逻辑 chunk（`voice-*.js`） | 29,243 B 原始 / 9,408 B gzip（Vite 报 9.53 kB gzip） | 隔离构建产物 `stat` + `gzip -9` | 仅 `/spike/voice` 懒加载时下载 |
| T15 Worker chunk（`voice.worker-*.js`） | 16,266 B 原始 / 5,273 B gzip（Vite 报 5.27 kB gzip） | 隔离构建产物 | 独立 Worker chunk，不进入主线 |
| T15 样式 chunk（`voice-*.css`） | 5,372 B 原始 / 1,500 B gzip | 隔离构建产物 | 全部 `.voice-spike` 前缀 |
| 验证页入口 chunk（`harness-*.js`） | 2,450 B 原始 / 1,302 B gzip | 隔离构建产物 | 仅独立验证页使用；主控接入后由 App 的动态 `import()` 替代 |
| T15 懒加载 + Worker + 样式合计（不含验证页入口） | 50,881 B 原始 / 16,181 B gzip | 上三项相加 | 含 UI、状态机、RingBuffer、占位运行时与 Worker；**不含**任何 WASM/模型 |
| 主线构建是否包含 T15 代码/WASM/模型 | **否**（0 个 voice/worker chunk；grep 关键词 0 命中） | 主线构建产物检查 | 首屏不加载 T15 |
| 真实 `sherpa-onnx` WASM 运行时体积（含 glue JS） | `null（待人工实测回填）` | 本机未安装/未下载；无本地文件可测 | 需人工本地接入后测：原始大小、gzip/brotli、首屏是否懒加载 |
| 真实中/英 KWS 模型体积（model.onnx、tokens、keywords 等） | `null（待人工实测回填）` | 本机无模型文件 | 需人工区分“中英双语 3M 级”或“中/英分开”方案并分别记录 |

### 4.2 耗时与内存

| 指标 | 数值 | 测法与来源 | 备注 |
| :--- | :--- | :--- | :--- |
| 占位 harness 挂载完成（导航开始 → `[data-voice-spike]` 出现） | 315 / 402 / 521 ms（3 次，中位 402 ms） | Chrome 自动化 3 次新建 context；Vite dev server 模块编译/加载 | 非生产构建；不含 WASM/模型 |
| 占位运行时就绪（导航开始 → `data-model-state="mock"`） | 364 / 472 / 589 ms（3 次，中位 472 ms） | 同上 | 含 Worker 创建、`init`、mock 运行时加载；**不能**当作真实模型冷启动 |
| 开始采集 → `active`（假麦克风） | 1,008 / 2,240 / 8,106 ms（3 次，中位 2,240 ms） | Chrome 自动化；`getUserMedia` + AudioContext + AudioWorklet 加载 + 端口转移 + `capture-started` | 首次偏慢（8.1s）疑为 headless 假音频设备/AudioContext 首次启动；真实硬件麦克风耗时 `null（待人工实测回填）` |
| 停止采集 → `stopped` | 53 / 80 / 177 ms（3 次，中位 80 ms） | Chrome 自动化 | 含 Playwright 轮询粒度；UI 在调用清理后同步更新，Worker `capture-stopped` 异步确认 |
| 真实模型冷启动耗时（Worker 内加载 WASM + 模型 → 首次可用） | `null（待人工实测回填）` | 无真实运行时/模型 | 需人工在桌面 Chrome 与 iPad 真机分别记录：WASM 编译、模型解析、首次推理 |
| 真实模型内存峰值（Worker + WASM 堆） | `null（待人工实测回填）` | 无真实运行时/模型；自动化未采集 Worker 堆 | 需人工用 DevTools Memory / Safari Web Inspector 采样 |
| RingBuffer 内存上限（设计值） | 320,000 字节（80,000 采样 × 4 B）+ 窗口副本最多 320,000 B | `ringBuffer.ts` 常量 + `ringBuffer.test.ts` 验证；`unsafeBackingView().byteLength === 320000` | 固定上限，不随采集时长增长；推理前窗口副本与 RingBuffer 在推理后均清零 |
| 推理后清零 | **通过**：`clearedAfterInference=true`、`bufferSizeAfter=0`；底层 `isZeroed()===true` | `workerCore.test.ts`；Chrome 自动化 `data-buffer-all-zero="true"`、缓冲状态 `0 / 80000 采样（≤5 秒）· 已清零` | 每次推理、`clear`、`capture-stop`、`dispose` 均验证 |

### 4.3 命中率

| 指标 | 数值 | 测法与来源 | 备注 |
| :--- | :--- | :--- | :--- |
| 真实模型关键词命中率（安静 / 儿童发音 / 噪声环境） | `null（待人工实测回填）` | 无真实模型；占位模拟仅能量/过零率演示评分，**不是语音识别，不统计命中率** | 需人工用真实模型对 ready / go / apple / takeoff / thanks 录制的儿童语音样本（建议每种 ≥20 条，安静/噪声分场景）统计命中率与误触发率 |
| 占位模拟命中率 | 不适用（N/A） | 占位模拟没有语音识别能力，禁止作为命中率上报 | UI 与结果区始终标注“占位模拟（非真实 sherpa-onnx 识别）” |

### 4.4 桌面 Chrome 麦克风行为与平台兼容性

| 指标 | 数值/结果 | 测法与来源 | 备注 |
| :--- | :--- | :--- | :--- |
| 桌面 Chrome 自动化（假麦克风）完整流程 | **通过**：挂载 → mock 就绪 → 听示范提示音 → 点选兜底 → 占位模拟命中 → 开始采集（`active`，采集方式 `worklet-port`）→ 清空缓冲 (`0/80000` 已清零) → 停止采集 (`stopped`) → 兜底仍可用 → `dispose` 移除 DOM | Chrome 自动化（5 个场景共 0 `console.error`、0 `pageerror`） | 假设备 (`--use-fake-device-for-media-stream`) 仅验证采集/消息/清理链路，不代表真实声学效果 |
| 权限拒绝（`NotAllowedError`）降级 | **通过**：`micState=denied`，提示“已切换到听示范点选兜底”，按钮可重试，点选/模拟结果仍可用 | Chrome 自动化（`addInitScript` 模拟拒绝） | 温和提示，无红叉/报错 |
| 无麦克风（`NotFoundError`）降级 | **通过**：`micState=no-device`，提示“已启用听示范点选兜底”，点选可用 | Chrome 自动化 | — |
| 浏览器不支持麦克风（无 `mediaDevices`）降级 | **通过**：`micState=unsupported`，兜底可用 | Chrome 自动化 | — |
| Worker 不可用（构造抛错）降级 | **通过**：`modelState=unavailable`，麦克风按钮禁用，点选兜底可用 | Chrome 自动化（`Worker` 构造抛错） | — |
| HTTP/网络行为 | 0 外部请求、0 非 GET 请求、采集期间 0 请求；无音频上传 | Chrome 自动化 `request` 监听（94 个请求均为本地 Vite dev GET） | — |
| 零落盘 | localStorage / sessionStorage 长度 0；IndexedDB `databases()` 为 `[]`；Cache Storage 为 `[]` | Chrome 自动化 `page.evaluate` | — |
| 桌面 Chrome 真实硬件麦克风（权限弹窗、真实声学、回声/噪声场景） | `null（待人工实测回填）` | 自动化仅用假麦克风；headless 无真实硬件权限弹窗 | 需人工在桌面 Chrome 用真实麦克风走一遍授权/拒绝/回退/关闭 |
| Worker 兼容性（桌面 Chrome 159） | **通过**：module Worker 独立 chunk、消息协议、`dispose` 终止；`MediaStreamTrackProcessor` 在 Worker 中不可用（window 为 function），`MediaStreamTrack` transfer 报 `DataCloneError`；实际走 `worklet-port` | Chrome 自动化 + Worker 探针 | 能力探测自动回退，无报错 |
| Worker 兼容性（Safari / iPad） | `null（待人工实测回填）` | 无 Safari/iPad 环境 | 需真机验证 module Worker、AudioWorklet、`MessagePort` transfer、后台切换与内存回收 |
| iPad 第 9 代 Safari 兼容性（麦克风授权、采集、Worker、内存、页面切换） | `null（待人工实测回填）` | 本机无 iPad/Safari 自动化 | 这是进 V1.0 前必须补齐的关键数据 |

### 4.5 测试与构建结果（T15 范围）

| 检查 | 结果 | 来源 |
| :--- | :--- | :--- |
| T15 单测 | **61 / 61 通过**（5 文件：`ringBuffer.test.ts` 14、`state.test.ts` 15、`runtime.test.ts` 11、`workerCore.test.ts` 17、`protocol.test.ts` 4） | `pnpm --filter web-prototype exec vitest run src/spikes/voice` |
| T15 类型检查 | `src/spikes/voice` 0 个 TypeScript 错误 | `vue-tsc --noEmit -p tsconfig.json` 输出过滤 `spikes/voice` 为空 |
| 主线构建 | **通过**（`built in 5.03s`），产物无 T15 代码/Worker/WASM/模型 | `pnpm --filter web-prototype exec vite build --outDir /tmp/island-voice-build --emptyOutDir` |
| 隔离 Spike 构建 | **通过**（`built in 492ms`），生成逻辑 chunk / Worker chunk / 样式 chunk | `pnpm --filter web-prototype exec vite build --config src/spikes/voice/vite.spike.config.ts` |
| 全包 `pnpm --filter web-prototype typecheck` | 本次执行时（18:34）**未通过**（T15 无关）：`src/audio/AudioManager.ts`、`src/ui/ScannerEyeOverlay.vue`、`src/ui/eyeCareSession.test.ts`、`src/ui/uiState.test.ts` 存在并行任务中的报错；`src/spikes/voice` 无报错 | 主控合并后需复跑；本 Spike 不修改上述文件 |
| 全包 `pnpm --filter web-prototype test` | 本次执行时（18:34）276 项中 274 通过；2 个失败位于 `src/ui/parentalGate.test.ts` 与 `src/ui/uiState.test.ts`（非 T15）；T15 61 项全通过 | 主控合并后需复跑；本 Spike 不修改 `src/ui` |

---

## 5. 是否建议纳入 V1.0

**暂不建议直接纳入 V1.0。** 当前建议：V0.5 继续以“听示范点选跟读”兜底完成验收；T15 代码保持隔离在 `src/spikes/voice/`（不接入主线玩法），待以下人工项补齐后再评估是否进入 V1.0：

1. 人工在本地接入真实 `sherpa-onnx` WASM 运行时与中/英 KWS 模型（建议双语 3M 级或中/英分开评估），记录实际下载体积（原始/gzip）与首屏懒加载策略。
2. 桌面 Chrome 与 iPad 第 9 代 Safari 真机实测：冷启动、内存峰值、儿童发音命中率/误触发率、噪声环境、麦克风权限弹窗与拒绝回退、页面切后台恢复。
3. 确认 Safari 上 `AudioWorklet` + `MediaStreamTrackProcessor` + `MessagePort` transfer 的实际可用路径与耗电表现；若 Safari 仅能走 `main-bridge`（ScriptProcessor）或完全不可用，需重新评估是否值得为语音投入。
4. 隐私合规与家长同意流程确认（麦克风仅在家长同意/用户点击后开启；零上传零落盘文案需与实际实现一致）。

若复评时满足：模型/运行时懒加载体积可接受、iPad Safari 实测可用、儿童关键词命中率达到产品预期且误触发可控、内存与耗电在 iPad 第 9 代预算内，再考虑作为 V1.0 可选功能（且仍保留“听示范点选”兜底）。

---

## 6. 风险

| 风险 | 说明 | 缓解/当前状态 |
| :--- | :--- | :--- |
| 无真实模型数据 | 当前无法证明 `sherpa-onnx` WASM 在目标设备上的体积、冷启动、命中率与内存可接受 | 报告中全部标 null；适配器与接入钩子就绪，待人工本地接入后补测 |
| 采集路径与红线偏差 | Chrome 159 Worker 中无 `MediaStreamTrackProcessor` 且音轨不可 transfer；实际走 AudioWorklet 音频线程 + MessagePort 直连 Worker，采集处理器不在 Worker 全局作用域 | 主线程不经手音频采样；若必须 Worker 内采集需目标浏览器支持或换原生/离线方案 |
| Safari/iPad 未验证 | module Worker、AudioWorklet Blob 模块、MessagePort transfer、麦克风授权与后台回收在 iPad Safari 15/16/17 上均未实测 | 列为进 V1.0 前必测项；未通过则不建议进 V1.0 |
| 模型体积与下载 | 中英双语 KWS 模型 + WASM 运行时可能带来数 MB–数十 MB 增量，且需避免进入首屏 | 目前 `/spike/voice` 独立懒加载；接入真实模型时必须继续本地静态懒加载，不走 CDN |
| 占位模拟被误读为真实结果 | 非真实模型下，能量/过零率评分可能产生“命中”假象 | 显著横幅 + 结果区来源/置信度 + 按钮文案全部标注“占位模拟”；单测与浏览器测试断言来源不为真实模型 |
| AudioWorklet Blob 与 CSP | Blob URL 加载 AudioWorklet 模块可能受严格 CSP 限制；失败会回退 ScriptProcessor（`main-bridge`，主线程转发帧） | 已实现自动回退；正式接入需评估 CSP nonce/静态 worklet 文件方案 |
| 真机音频启动耗时 | headless 假设备“开始采集→active”出现 1.0–8.1s 波动 | 真实硬件与 iPad 真机需人工计时；若真机耗时高需排查 AudioContext 启动/权限交互 |
| 内存/隐私合规 | 真实 WASM 堆内存 + 音频采集涉及未成年人隐私与家长同意 | 零落盘零上传已由自动化验证；合规与家长门流程由主线/法务确认 |
| 主线并行任务报错 | 本次全包 typecheck/test 因 `src/audio`、`src/ui` 并行改动未全绿 | T15 范围内 0 错误/61 测试通过；主控合并后复跑全包命令 |

---

## 7. 人工补测清单（进 V1.0 前必做）

- [ ] **模型接入**：在本地无外网依赖的位置放置 `sherpa-onnx` WASM 运行时与精简中/英 KWS 模型；实现 `VoiceRuntime` 并通过 `__SHERPA_ONNX_SPIKE__` 注入（或接 `loadRuntime`）。
- [ ] **体积**：记录运行时（js/wasm/data）与模型文件原始大小、gzip/brotli 大小；确认 `/spike/voice` 懒加载且主包首屏无 WASM/模型。
- [ ] **冷启动**：桌面 Chrome、iPad 第 9 代 Safari 分别记录 WASM 编译、模型加载、首次推理可用耗时（多次取中位/p95）。
- [ ] **内存峰值**：桌面 Chrome DevTools 与 iPad Safari Web Inspector 记录 Worker/WASM 堆与标签页总内存；对比 1.2GB 红线。
- [ ] **命中率**：用真实模型采集儿童（6–10 岁）朗读 ready / go / apple / takeoff / thanks 的样本（安静 + 环境噪声各 ≥20 条/词），统计命中率、误触发率、拒识率；确认与占位模拟完全区分。
- [ ] **桌面 Chrome 真实麦克风**：真实硬件授权弹窗、允许/拒绝、设备占用、无设备、关闭麦克风后轨道停止与指示灯熄灭。
- [ ] **iPad 第 9 代 Safari 真机**：Safari 版本记录；麦克风授权；Worker module；AudioWorklet Blob；`MessagePort` transfer；`MediaStreamTrackProcessor` 是否可用；切后台/锁屏恢复；关闭后音轨停止；内存与耗电粗测。
- [ ] **降级复核**：真机上分别验证权限拒绝、不支持、模型缺失、Worker 失败时“听示范点选”完整演示。
- [ ] **隐私/合规**：确认零落盘零上传、家长同意门、文案与法务评估。
- [ ] **回填报告**：将第 4 节所有 `null（待人工实测回填）` 替换为实测值、测法、设备/系统版本与日期，并更新第 5 节结论。

---

## 8. 复现命令与文件清单

### 8.1 复现命令

```bash
# 1) T15 单测
pnpm --filter web-prototype exec vitest run src/spikes/voice

# 2) 类型检查（全包；本次另有并行任务文件报错，T15 范围无报错）
pnpm --filter web-prototype typecheck

# 3) 全包测试（本次 274/276，2 个失败在 src/ui 并行任务，T15 61/61）
pnpm --filter web-prototype test

# 4) 主线构建（验证首屏不含 T15）
pnpm --filter web-prototype exec vite build --outDir /tmp/island-voice-build --emptyOutDir
grep -l "T15 语音 Spike\|voice-spike\|voice.worker\|占位模拟检测\|sherpa-onnx" /tmp/island-voice-build/assets/* || echo "spike not in main build"

# 5) 隔离 Spike 构建（量测 T15 chunk 体积）
pnpm --filter web-prototype exec vite build --config src/spikes/voice/vite.spike.config.ts

# 6) 独立验证页
pnpm --filter web-prototype exec vite --port 5177 --strictPort --host 127.0.0.1
# 浏览器打开 http://127.0.0.1:5177/src/spikes/voice/harness.html
```

浏览器自动化验证（临时脚本 `/tmp/voice-spike-verify.mjs`，验证后已清理）：使用根目录 `@playwright/test` 1.66.1 + 系统 Chrome `channel: 'chrome'` headless，依次执行 5 个场景（正常假麦克风全流程 / 权限拒绝 / 无媒体接口 / 无设备 / Worker 不可用）。结果摘要：全部断言通过；`consoleErrors = []`、`pageErrors = []`、`externalRequests = []`、`nonGetRequests = []`；`dispose()` 后 `[data-voice-spike]` 数量 0、容器子节点 0。

### 8.2 交付文件

- `apps/web-prototype/src/spikes/voice/index.ts`：懒加载入口（导出 `mountVoiceSpike` 与类型）
- `apps/web-prototype/src/spikes/voice/mountVoiceSpike.ts`：独立挂载视图、权限/采集生命周期、Worker 消息桥接、`dispose`
- `apps/web-prototype/src/spikes/voice/voiceSpike.css`：`.voice-spike` 前缀样式（白底 OpenAI 风格）
- `apps/web-prototype/src/spikes/voice/voice.worker.ts`：Worker 入口
- `apps/web-prototype/src/spikes/voice/workerCore.ts`：Worker 纯逻辑内核（RingBuffer、采集路径、推理、清零、dispose）
- `apps/web-prototype/src/spikes/voice/ringBuffer.ts`：环形缓冲、重采样、能量/过零率
- `apps/web-prototype/src/spikes/voice/protocol.ts`：主线程 ↔ Worker 消息协议与类型守卫
- `apps/web-prototype/src/spikes/voice/runtime.ts`：`VoiceRuntime` 接口、`loadRuntime`、`MockKeywordRuntime`、来源守卫
- `apps/web-prototype/src/spikes/voice/state.ts`：状态机与展示文案（兜底常开、来源标注）
- `apps/web-prototype/src/spikes/voice/keywords.ts`：关键词表（呼应内容节点）
- `apps/web-prototype/src/spikes/voice/workerClient.ts`：Browser Worker 端口封装（Vite 独立 chunk）
- `apps/web-prototype/src/spikes/voice/microphone.ts`：权限请求、AudioWorklet/ScriptProcessor 采集、端口直连
- `apps/web-prototype/src/spikes/voice/demoTones.ts`：WebAudio 合成占位提示音（非在线 TTS）
- `apps/web-prototype/src/spikes/voice/harness.html` / `harness.ts`：仅验证页（非主线入口）
- `apps/web-prototype/src/spikes/voice/vite.spike.config.ts`：隔离量测构建配置
- `apps/web-prototype/src/spikes/voice/README.md`：主控接入与真实适配器接入说明
- `apps/web-prototype/src/spikes/voice/ringBuffer.test.ts`、`protocol.test.ts`、`runtime.test.ts`、`state.test.ts`、`workerCore.test.ts`：共 61 个单测
- `docs/spikes/sherpa_onnx_wasm_report.md`：本报告

### 8.3 主控接入说明（不改 App.vue）

```ts
// 建议路由 /spike/voice：懒加载；离开路由时 dispose
const { mountVoiceSpike } = await import('./spikes/voice');
const handle = mountVoiceSpike(container); // container: HTMLElement
// 卸载/离开路由：
handle.dispose();
```

- 导出函数：`mountVoiceSpike(container: HTMLElement, options?: { preferReal?: boolean }): { dispose(): void }`。
- 独立验证页入口（开发期）：`/src/spikes/voice/harness.html`（不参与生产构建；`vite build` 只构建 `index.html`）。
- 已确认：主线 `vite build` 产物不含 `src/spikes/voice` 的任何代码、Worker、WASM 或模型；`/spike/voice` 接入后仍保持独立懒加载 chunk（约 50.9 KB 原始 / 16.2 KB gzip，不含真实运行时/模型）。
