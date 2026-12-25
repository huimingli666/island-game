# Golden 跨语言测试用例约定

本目录存放 **TypeScript（Phase A / 路径 W）** 与 **C#（Phase B / 路径 U）** 共用的输入—输出 JSON 用例。
文件名、字段名与枚举值均为跨语言契约的一部分，任何一侧都不得单方面改名。

## 文件所有权

| 文件 | 负责方 | 说明 |
| :--- | :--- | :--- |
| `learning_seed.json` | T02 | 学习服务 Golden 种子用例（本题库首批 10 条节点内容的判定契约）。 |
| `learning_cases.json` | T03 | 学习引擎完整用例（命中、失误、二次兜底、双档差异、模糊匹配、跨天复习调度，≥12 条）。 |
| `state_cases.json` | T04 | 状态机边界值、装备豁免、嵌套 `SuppressScope`、14 天日志清理。 |

- 下游任务只向本目录 **新增** 用例文件，不覆盖 `learning_seed.json`；如发现种子契约需修订，须在交接说明中显式标注。
- 种子用例可由 `packages/core` 的测试直接读取并逐条断言，也可被 C# 侧测试原样读取。

## 命名对照（1:1）

TS 使用 `camelCase` 方法名，C# 使用 `PascalCase`，JSON 字段名保持完全一致：

| JSON / TS | C# |
| :--- | :--- |
| `ILearningService.buildNext` | `ILearningService.BuildNext` |
| `ILearningService.submitAnswer` | `ILearningService.SubmitAnswer` |
| `ILearningService.peekHint` | `ILearningService.PeekHint` |
| `QuestionInstance.acceptKeywords` | `QuestionInstance.AcceptKeywords` |
| `JudgeResult.matchedKeyword` | `JudgeResult.MatchedKeyword` |

## 文本归一化与模糊匹配

1. **归一化**：`trim()` → 转小写 → 连续空白折叠为单个空格（`/\s+/g` → `' '`）。不做去音调 / 去空格 / 繁简转换，音近词变体直接写在 `acceptKeywords` 中。
2. **相似度**：按 Unicode 码点切分后计算 Levenshtein 编辑距离：

   `similarity(a, b) = 1 - distance(a, b) / max(len(a), len(b))`

   两边均为空串时相似度为 `1`；仅一边为空串时为 `0`。比较阈值与断言期望值时允许 `1e-6` 误差。
3. **关键词匹配**：对 `acceptKeywords` 中每个词计算相似度，取最高者；若最高相似度相同，取 `acceptKeywords` 中靠前的词。
   最高相似度 `>= fuzzyThreshold` 判为命中，`matchedKeyword` 为该关键词；否则未命中，`matchedKeyword = null`。

## 作答载荷与判定优先级

`AnswerPayload` 优先级固定为：**`selectedValues` > `text` > `choiceIndex`**。

- `selectedValues`（`drag_tray`）：对所有面额求和，与数值答案 `params.answer` 比较；
  相等判为命中（`matchedKeyword = null`、`similarity = 1`），否则未命中。
- `text`（语音 / 扫描 / 点选文本）：走上方关键词模糊匹配。
- `choiceIndex`：取 `question.choices[choiceIndex]` 作为 `text` 再走关键词匹配；下标越界视为未命中。

## 参数占位符与数值答案

`LearningNodeTierConfig.promptText` 与顶层 `acceptKeywords` 可包含 `{param}` 占位符。
`QuestionGenerator.buildNext()` 采样后应 **先把占位符替换为具体值**，再写入返回的 `QuestionInstance`（因此 Golden 用例中的 `promptText` / `acceptKeywords` 不含花括号）。
`question.params` 保留本次采样的原始参数，并额外写入派生答案 `answer`。

| `tier.mode` | `params.answer` 计算式 |
| :--- | :--- |
| `exact_payment` | `price * qty`（正好付款的硬币总额） |
| `make_change_from_50` | `paidAmount - price * qty`（找零金额） |
| `count_to_choices` | `count`（计数结果） |

判定全部为 **零红叉、零扣分**，不产生任何锁关或扣分状态。

## 提示阶梯

- `peekHint(question, missCount)`：`missCount <= 1` 返回 `glow_target`；`missCount >= 2` 返回 `dog_fetch_demo`。
- `submitAnswer()` 未命中时，累计 `missCount = question.attemptCount + 1`，
  `JudgeResult.hint` 按同一规则给出下一步提示（第 1 次失败 → `glow_target`，第 2 次失败 → `dog_fetch_demo`）；命中时 `hint = null`。
- 命中时 `JudgeResult.reward` 必须原样取自 `LearningNode.reward`，未命中时为 `null`。

## 用例结构

`learning_seed.json` 由 `packages/content/schemas/golden_seed.schema.json` 校验：

- `operation`：`submitAnswer` 或 `peekHint`。
- `question`：完整 `QuestionInstance`（含 `tier`、`uiComponent`、`params`）。
- `input`：`submitAnswer` 的 `AnswerPayload`，或 `peekHint` 的 `{ "missCount": n }`。
- `expected`：`submitAnswer` 为 `{ correct, matchedKeyword, similarity?, hint, missCount, reward }`；
  `peekHint` 为 `{ hint }`。缺失的 `similarity` 字段表示该用例不约束相似度精确值，只约束命中与否。

## 校验命令

```bash
pnpm --filter @island/content validate   # 校验所有题库 JSON、调参 JSON 与本目录种子用例
```

## 下游用例文件（T03 / T04）

### `learning_cases.json`（T03）

顶层为 `{ schemaVersion: 1, contract, normalization, cases: [...] }`，`operation` 支持：

| operation | input | expected |
| :--- | :--- | :--- |
| `buildNext` | `{ nodeId, tier, seed }` | `{ question }`：与 `QuestionGenerator`（mulberry32 `SeededRandom` + JSON 参数采样顺序）完全一致 |
| `submitAnswer` | `AnswerPayload` | 与 `learning_seed.json` 相同（可省略 `similarity` 表示只断言命中与阈值关系） |
| `peekHint` | `{ missCount }` | `{ hint, narrowedChoices }`：`glow_target` 时返回缩小后的选项范围，`dog_fetch_demo` 时为 `null` |
| `hesitation` | `{ hesitationThresholdMs, elapsedMsSequence }` | `{ triggeredAtIndexes, actions }`：累计犹豫达到阈值触发提示并清零计时 |
| `reviewSchedule` | `{ steps: [{ nodeId, outcome, dayIndex }] }` | `{ snapshot, dueAtDay7, dueAtDay8, dueAtDay9 }` |
| `fuzzyMatch` | `{ text, acceptKeywords, fuzzyThreshold }` | `{ matched, matchedKeyword, similarity? }` |

### `state_cases.json`（T04）

顶层为 `{ schemaVersion: 1, contract, cases: [...] }`，`operation` 支持：

| operation | 说明 |
| :--- | :--- |
| `evalWaterSafety` | 边界水深与 `hasDivingGear` 豁免：断言状态名、枚举值、移速倍率 |
| `safetyMachine` | 状态机逐步 `update`，断言 `detectedState / currentState / speedMultiplier / rescueTriggered` |
| `suppressScope` | 嵌套 `enter/exit`：断言每步激活状态、状态变化通知序列、最终计数 |
| `life` | 隐藏值更新 / 静默作用域 / 满格恢复：只断言语义 `mood` 与 `directive`，不含百分比 |
| `encounter` | 冷却计时、静默期间挂起与解除后立即触发（`randomInts` 由确定性 `IRandom` 消费） |
| `capsule` | 解锁表与召唤校验（未解锁拒绝、期望点不可用自动平移到最近合法点） |
| `diary` | 当日学习 / 安全习惯连续次数 / 快照引用，以及最近 14 天保留清理 |
