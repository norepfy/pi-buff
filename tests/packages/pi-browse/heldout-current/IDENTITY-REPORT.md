# 模态框关闭后的 DOM 身份回读：小规模后续探索

不替换[主对照](REPORT.md)或其失败的原型。仍用干净的 pi-browse 0.2.14 `d872fabe107f`，只修改隔离拷贝，身份版 `chrome/page.js` SHA-256 前缀 `e526862231f8`。无站点、题目、ID 值或文案特判。Pi 1.12.0、Chrome 159.0.8154.107、Node 26.12.1；浏览器只有独立 loopback，真实账号和产品未改。

## 归属规则

- 在快照遍历生成普通正文行或显式状态行时，记录行位置与该 DOM 节点的对应关系。反馈行排序、续页和截断窗口都算进去：只保留完整进入这次未筛选首段的短文本，不能按文本或 ID 回查节点；不把截断行、可编辑区、隐藏内容或新控件作为候选。
- 点击前、回读时均核验同一节点、同一祖先链、同一文档。仅在同一已确认点击的原生模态框关闭后，且仅有一处这类已观察文字改变时，给出变化；节点替换、搬移、多处变化或归属不足时只提示模态框关闭，不返回文字。没有新的 ref、不消除写入保护、不重试。
- 这是**回读文字来源**的约束，不是动作造成变化或业务成功的证明。观察到的节点也可能被其他页面逻辑更新，回执明确注明原因未知。现有 SDK 没有模型侧收到快照的确认：本解法证明节点确实进入了这一版序列化快照片段，不能证明断链或输出被丢弃后模型已看到其内容。未测传输丢包后的来源约束；不以本轮作为部署授权。

## 无模型门槛（全部先于模型试验）

| 场景 | 现版回读 | 身份版回读 |
|---|---|---|
| 原场景种子 303 | 视图不可用，看不到选择结果 | 正确结果 |
| 同文侧栏反例 305 | 视图不可用；无暗记 | 正确结果；无暗记 |
| 同 ID 节点替换 307 | 视图不可用 | 仅模态框关闭，不读取替代节点 |
| 同节点搬到其他容器 309 | 视图不可用 | 仅模态框关闭，不读取搬走的节点 |

四对都走真实扩展和原生桥，终态与草稿正确，尝试直接重按仍被拦截，没有自动曝露 ref 或草稿值。0 次模型请求。探针逐样本见 `identity-probe-*.jsonl`，门槛复核脚本 [identity-gate.mjs](identity-gate.mjs)。

## 新种子两对模型探索

两对都用 **`openai-codex/gpt-6.2-sol`、low、codemode only**，串行；种子 **511 AB、512 BA**，同题同预算 **70 秒 / 14 轮 / 42,000 软 tokens**。均为新的测试页、profile 和会话。只测这个模态框工作流，没有重跑长页、表单、原基准或 DeepSeek。测试站请求不含页面播种；公网浏览请求 0，推理请求单列。

| 组 | 成功率 | 总 tokens／每成功 | 输入／缓存读／缓存写／输出 | 推理请求／每成功 | 测试站 HTTP | 任务耗时合计 |
|---|---:|---:|---:|---:|---:|---:|
| 现版 | 1/2（50%） | ≥50,099／不完整（下界 50,099） | 5,628／43,594／0／877（已记录） | 23／23 | 2 GET | 54.581 s |
| 身份版 | 2/2（100%） | 49,410／24,705 | 6,400／42,224／0／786 | 21／10.5 | 2 GET | 43.854 s |

- **511：** 现版选中了正确条目，自动回读丢失，随后耗尽 14 个推理请求的预算，没给出回执。记录到 **≥32,499 tokens / 14 个有 usage 的响应**，另有 1 条本地中止记录、无 usage；不把它当作第 15 次模型请求或零成本补足。身份版答对，**19,755 tokens / 10 轮 / 21.372 s**。
- **512：** 两版都完成，**17,600 → 29,655 tokens（+68.5%）**，**9 → 11 轮**，**23.404 → 22.482 s**。现版一次等待超时且回读丢失，身份版一次目标保护拦截，之后都正确恢复。身份版两场都有正确回读，但仍显式检查终态；不能把所有时延/轮次差异归因于回读。
- 本次追加实测合计 **≥99,509 tokens、44 个 SDK 推理请求、98.435 秒**，浏览器访问 fixture **4 次 GET**，Pi 自动重试 0 次；所有失败和恢复保留。无美元或套餐余额估算。基线截尾，不宣称精确的总节省。原始脱敏行 `identity-overlay-{511,512}.jsonl`；分组和逐题复算见 [IDENTITY-METRICS.md](IDENTITY-METRICS.md)。

**结论：DOM 归属在这些探针中成立，原失败模式已堵住；不建议部署。** 除了未验证快照丢失时的送达证明，唯一双方均完成的配对里，身份版同时增加 tokens 和往返。保留为隔离探索，不用更高的小样本成功率掩盖这次退化。

## 复现

在 `tests/packages/pi-browse/heldout-current/` 运行，所有输出名必须不存在。下面前五条不请求模型；后两个配对会使用现有 Codex 套餐。只在无模型门槛通过后继续。其他授权、隔离与环境要求见 [REPRO.md](REPRO.md)。

```sh
set -e
node run.mjs probe --variant identity --case counterexample --seed 305 --order AB --out rerun-id-counterexample.jsonl
node run.mjs probe --variant identity --seed 303 --order AB --out rerun-id-original.jsonl
node run.mjs probe --variant identity --case replacement --seed 307 --order AB --out rerun-id-replacement.jsonl
node run.mjs probe --variant identity --case relocation --seed 309 --order AB --out rerun-id-relocation.jsonl
node identity-gate.mjs rerun-id

for seed in 511 512; do
  node run.mjs pair --variant identity --case overlay --seed "$seed" --out "rerun-id-overlay-$seed.jsonl"
done
node report.mjs rerun-id-overlay-511.jsonl rerun-id-overlay-512.jsonl
```
