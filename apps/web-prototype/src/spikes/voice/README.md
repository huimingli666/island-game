# T15 语音 Spike（`src/spikes/voice/`）

> 当前为**占位/模拟检测**，不是真实 `sherpa-onnx` 识别结果；真实 WASM 运行时与中英文模型待人工接入。
> 评测报告见 [`docs/spikes/sherpa_onnx_wasm_report.md`](../../../../../docs/spikes/sherpa_onnx_wasm_report.md)。

## 主控接入（`/spike/voice` 懒加载）

入口只暴露纯挂载函数，**不会**在 import 时自动创建 DOM、Worker 或请求麦克风权限：

```ts
// App.vue（由主控接入；本 Spike 不修改 App.vue）
const { mountVoiceSpike } = await import('./spikes/voice');
const container = document.getElementById('spike-voice-root')!;
const handle = mountVoiceSpike(container);
// 路由离开或组件卸载时：
handle.dispose();
```

- 导出：`mountVoiceSpike(container: HTMLElement, options?: { preferReal?: boolean }): { dispose(): void }`（`src/spikes/voice/index.ts`）。
- 样式：`voiceSpike.css` 全部以 `.voice-spike` 前缀限定，不会污染主线。
- 懒加载隔离：Worker 通过 `new Worker(new URL('./voice.worker.ts', import.meta.url), { type: 'module' })` 生成独立 chunk；不修改根 `vite.config.ts`、`package.json`、`pnpm-lock.yaml`，不新增依赖。
- `dispose()` 会立即停止音轨、断开并关闭 AudioContext、向 Worker 发送 `capture-stop` + `dispose`、清零 RingBuffer、移除 DOM，并在 150ms 后 `terminate()` Worker。

## 独立验证页

- 开发服务器：`pnpm --filter web-prototype exec vite --port 5177 --strictPort --host 127.0.0.1`
- 访问：`http://127.0.0.1:5177/src/spikes/voice/harness.html`（`harness.html` 不属于主线构建入口）
- 验证脚本会动态 `import('./index')`，模拟主控懒加载方式；`window.__voiceSpikeHandle` 仅用于自动化验证 `dispose()`。

## 命令

```bash
# 单元测试（61 个，RingBuffer / 协议 / 状态机 / 运行时适配器 / Worker 内核）
pnpm --filter web-prototype exec vitest run src/spikes/voice

# 主线构建（应不包含本 Spike 的任何代码、WASM 或模型）
pnpm --filter web-prototype exec vite build --outDir /tmp/island-voice-build --emptyOutDir

# 隔离构建（仅量测本 Spike 懒加载 chunk / Worker chunk 体积）
pnpm --filter web-prototype exec vite build --config src/spikes/voice/vite.spike.config.ts
```

## 真实运行时接入位置

1. 在本地可控位置提供 `sherpa-onnx` WASM 运行时与精简中/英 KWS 模型，静态资源放到本目录（或同源本地路径），**不要从外部 CDN 加载**。
2. 实现 `VoiceRuntime`（`runtime.ts`）：`source: 'sherpa-onnx'`、`isMock: false`，`detect(window, 16000)` 只消费传入的 16kHz 单声道窗口，不保留音频引用。
3. 注入 `SherpaRuntimeProvider`：
   - 通过 `globalThis.__SHERPA_ONNX_SPIKE__ = { createRuntime }`（由本地引导脚本在 `mountVoiceSpike` 前设置），或
   - 在 `runtime.ts` 的 `loadRuntime` 中接入本地加载器。
4. 加载失败或缺失时 `loadRuntime` 自动回退 `MockKeywordRuntime` 并在状态/结果区标注“占位模拟”；真实结果只有在 `source === 'sherpa-onnx' && isMock === false` 时才显示为“真实模型 sherpa-onnx”。

## 护栏对照

| 护栏 | 实现位置 |
| :--- | :--- |
| 推理在 Worker 内 | `voice.worker.ts` + `workerCore.ts`（加载运行时、RingBuffer、占位/真实推理） |
| 采集不经过主线程音频数据 | 首选 `worker-track`（Worker 内 `MediaStreamTrackProcessor`）；桌面 Chrome 159 该 API 在 Worker 中不可用，自动使用 `worklet-port`（AudioWorklet 音频线程 → `MessagePort` 直接 transfer 给 Worker，主线程不经手音频帧） |
| 音频仅存内存 ≤5 秒 RingBuffer | `ringBuffer.ts`：16kHz × 5s = 80,000 采样 = 320,000 字节；写满覆盖最旧；`clear()` 全量 `fill(0)` |
| 推理后立即清零 | `workerCore.ts`：`consumeAll()` 取窗口并立刻清零；推理完成 `windowCopy.fill(0)`；重采样临时缓冲同样 `fill(0)` |
| 零落盘、零上传 | 不使用 `localStorage` / `IndexedDB` / `fetch` / `XHR` / WebSocket / sendBeacon；浏览器自动化确认存储为空、0 外部请求、采集期间 0 请求 |
| 听示范点选兜底常开 | `mountVoiceSpike.ts` + `state.ts`：拒绝/不支持/无设备/Worker 不可用/模型缺失均保持兜底可用；提示音为 WebAudio 振荡器合成，非在线 TTS |
| 不冒充真实模型 | 显著横幅、结果区来源/置信度标注、`runtime.ts` 来源守卫、`state.test.ts` 与 `runtime.test.ts` 断言 |
