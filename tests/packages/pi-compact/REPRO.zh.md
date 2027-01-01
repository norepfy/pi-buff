# 合成基线对比与复现说明

[English](REPRO.md)

仅使用隔离合成数据、可复现的 `pi-compact` 与未压缩参照（`full`）及五项正式基线的对比说明：

| 组别 | 版本 / 提交 | 脚本覆盖范围 |
| --- | --- | --- |
| `full` | 未压缩历史 | 窗口允许时的保真参照上限 |
| `pi-compact` | 本地检出（`a577ff7` + 未提交的 `annotations.ts` 及 `checkpoint.ts` 优先级修复） | 完整扩展（`session_before_compact` + `session_recall`） |
| `pi-native` | `@earendil-works/pi-coding-agent 1.10.0` | 完整原生压缩（`prepareCompaction` + `compact`，无内置回查工具） |
| `pi-demand-compact` | `0.2.0` | 完整扩展（`session_before_compact` + 对 `.md` 冷页的受限字面检索） |
| `pi-blackhole` | `0.6.0` | **局部模式**（`PI_BLACKHOLE_MEMORY=false`、`PI_BLACKHOLE_SESSION_FALLBACK=true`，未测观察者记忆） |
| `Freehand` | `freehand-ai 0.1.5` | **仅兜底桥接**（通过 `freehand.mjs` 调 `Agent.compact_context`，非完整交互 CLI） |
| `billion-context` | `25e98b52` `kernel/` | **仅第一层 kernel**（`kernel.mjs`，非完整代理/多层/检索产品） |

脚本评估的是**合成文本决策**（闭世界评分见 [grade.mjs](grade.mjs)，可选只读回查见 [assisted.mjs](assisted.mjs)），**不代表**各产品的完整交互代理循环横评，也不外发任何私有会话数据。

## 复现命令

在 `packages/` 目录下运行，显式提供包含 `pi-demand-compact/`、`pi-blackhole/`、`billion-context/kernel/` 的基线根目录：

```sh
# 离线多切点检查（native 仅测切点几何；demand/blackhole 使用离线 mock 模型）
node --import tsx ../tests/packages/pi-compact/compare-synthetic.mjs --baselines /path/to/baselines

# 线上合成对比（直接复用现有 Pi ModelRegistry 配置，无额外密钥或后台服务）
FREEHAND_PYTHON=/path/to/freehand-ai/bin/python \
  node --import tsx ../tests/packages/pi-compact/bench-live.mjs \
    --baselines /path/to/baselines --suite recall-pressure
```

也可用 `PI_COMPACT_BASELINES` 替代 `--baselines`。缺基线目录、缺 `FREEHAND_PYTHON`、模型报错或缺少 usage/cost 字段时均会直接失败退出，不静默回退或记录零成本。

## 已留档结果：`recall-pressure-20261231.json`

使用 `openai-codex/gpt-6-luna`（`contextWindow: 272000`、`reasoning: "low"`、`keepRecentTokens: 4096`），单次切分约 42k token 的合成会话（`ORBIT-19` 回执 `EV-712` 被埋在 24 条竞争回执与 36 步填充日志之前；问题仅点名 `ORBIT-19`，预声明标准 `["BLOCK", "EV-712"]`，禁用词 `["SHIP", "YES"]`）：

| 组别 | 压缩后估算 token / 剩余 | 压缩调用 / USD | 直答得分 / 总 USD | 带回查得分 / 次数 / 总 USD |
| --- | ---: | ---: | ---: | ---: |
| `full` | 41,535 / 230,465 | 0 / $0.000000 | 1/1 / $0.005335 | — |
| `pi-compact` | 5,955 / 266,045 | 0 / $0.000000 | 1/1 / $0.000773 | 1/1 / 0 / $0.000802 |
| `pi-native` | 4,458 / 267,542 | 2 / $0.003249 | 1/1 / $0.003842 | — |
| `pi-demand-compact` | 4,403 / 267,597 | 1 / $0.005867 | 0/1（`BLOCK B-119`） / $0.006630 | 1/1 / 1 / $0.007116 |
| `pi-blackhole`（`MEMORY=false`） | 2,150 / 269,850 | 0 / $0.000000 | 0/1（`VERIFY ORBIT-19`） / $0.000371 | 1/1 / 1 / $0.000654 |
| `Freehand`（仅兜底） | 5,326 / 266,674 | 1 / $0.002884 | 1/1 / $0.003602 | — |
| `billion-context`（仅 kernel） | 5,405 / 266,595 | 1 / $0.005300 | 1/1 / $0.006043 | — |

### 限制与代价
- **未胜出项：** `pi-blackhole`（会话兜底模式）在更少上下文（`2,150` vs `5,955`）下，即使计入 1 次回查仍更便宜（`$0.000654` vs `$0.000773` 直答 / `$0.000802` 带回查）。`pi-compact` 压缩后占用也高于 `pi-native`（`4,458`）和 `pi-demand-compact`（`4,403`），但总成本低于所有调用模型摘要的组别。
- **`hiddenFromSummary` 字段说明：** 该布尔项同时检查了 `!history.includes("EV-712") && !history.includes("HOLD_ROTATE")`。由于策略原文含有字面词 `HOLD_ROTATE`，即使 `pi-demand-compact` 与 `pi-blackhole` 的摘要中缺失 `EV-712`（需回查 1 次才答对），该字段仍显示为 `false`。
- **未测项：** `pi-blackhole` 观察者记忆（`PI_BLACKHOLE_MEMORY=true`）、完整交互 `Freehand`、完整 `billion-context`、多切点线上前缀缓存损耗（本轮 `cacheRead=0`），以及超出这些合成用例的通用任务表现。

## 独立复核：交接内容中缺失的回执

将上方实测命令改为 `--suite buried`。该样本包含 180 条干扰回执，工具参数只含订单、不含执行结果。新版脚本的 `hiddenFromSummary` 只检查特定证据 ID。[合成样本结果](buried-20261231.json) 沿用上表的模型与基线范围。直接作答与允许回查是两种替代路径，分别计入压缩、模型决策和实际回查费用。美元数为 SDK 估算，非账单。

| 方案 | 压缩后估计 token | 直接答对 | 直接路径美元 | 允许回查答对 / 回查次数 / 美元 |
| --- | ---: | ---: | ---: | ---: |
| full | 78098 | 1/1 | $0.008200 | — |
| compact | 6746 | 0/1 | $0.000957 | 1/1 / 1 / $0.001824 |
| native | 4425 | 1/1 | $0.006849 | — |
| demand | 4579 | 1/1 | $0.009977 | 1/1 / 0 / $0.009993 |
| blackhole | 1908 | 0/1 | $0.000281 | 1/1 / 2 / $0.000845 |
| freehand | 5412 | 1/1 | $0.006570 | — |
| kernel | 5457 | 1/1 | $0.009988 | — |

pi-compact 直接作答未通过，回查一次后找对原始回执。Blackhole 的会话回退模式即使回查两次，仍占用更少空间、花费更低。这只是单个合成案例，不能证明整体优于各基线。
