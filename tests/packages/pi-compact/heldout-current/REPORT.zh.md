# pi-compact 正式版：真实会话留出对照

本页是 npm 正式版对照。**当前本地工作区**另行实测，见[工作区主报告](WORKSPACE.zh.md)。

**结论。** 在 512 近期预算下，pi-compact 的首答更容易带齐证据（3/4 vs 1/4），自主回查也更少、更快；但两边自主都完成 4/4，总 token 接近，且 Demand 略少。在 4096 下，原来的首答优势消失：四对都首答正确、零回查，Demand 四例都更省 token，墙钟时间接近。**这是首答从领先变平、总 token 优势反转，不是正确率反转。** 不能据此宣布任一扩展总体优胜。

## 版本与控制

2026-12-29 UTC 核对 npm `dist-tags.latest`、发布时间、tarball SHA-512 和 npm provenance 声明的源码提交。脚本执行正式 npm 包，不执行本地改动。

| 对照 | 正式版、npm 发布 UTC | provenance 源码 |
|---|---|---|
| Compact | [pi-buff-compact 0.2.10](https://registry.npmjs.org/pi-buff-compact)，2026-12-28 06:36:25 | [pi-buff `9dbb903b275aa72fcaea65d528c74e2173a91e9c`](https://github.com/norepfy/pi-buff/commit/9dbb903b275aa72fcaea65d528c74e2173a91e9c) 的子模块 [`35c1f39eecaf98822159f45f9e6dec2d7e995621`](https://github.com/norepfy/pi-compact/commit/35c1f39eecaf98822159f45f9e6dec2d7e995621) |
| Demand | [pi-demand-compact 0.8.3](https://registry.npmjs.org/pi-demand-compact)，2026-12-28 17:21:32 | [setwhite/pi-extensions `1be7c5cbee8d4a0657b1c92a2ca8421f93f9dc51`](https://github.com/setwhite/pi-extensions/commit/1be7c5cbee8d4a0657b1c92a2ca8421f93f9dc51)，包位于 `packages/pi-demand-compact/` |

本地 `packages/pi-compact` 自报 0.2.10，HEAD／主仓指针 `ddcd429498a6c59e50f3fea0677954eef08b250d`（2026-12-28 21:26:08 +09:00）；相对正式包有新提交和未提交变更，没混入实验。主仓未检出 Demand 子项目。包哈希见 [prepare.sh](prepare.sh)；provenance 是 npm 提供的提交声明，不冒充额外签名审计。

压缩宿主和可信推理 SDK 均为 Pi 1.12.0；隔离 Node 24.22.3，推理宿主 Node 26.12.1。只用 `openai-codex/gpt-6.2-sol`、low、catalog 窗口 500,000。仅 Pi SDK 自带只读凭据存储与正常 Codex OAuth 订阅通道，禁止刷新写回、其他 provider、付费 API 和自动重试。三轮均串行；每轮上限 32 次 SDK 请求、90,000 已计量 token（请求前止损）、每请求输出上限 900、超时 80 秒；每题每臂最多 2 轮工具／3 次回查。

## 样本与切点

4 个近期 pi-buff 会话，各 1 个真实工作前缀；3 种运行方式仍是**同一批 4 对**，不是 12 个独立新样本。样本只来自本机 cwd 精确匹配的 Pi 会话，按最终有效叶走父链，复核 4 个不同会话 ID；这 4 个分支没有旁支或上下文编辑，不能借此判断分支编辑鲁棒性。后续回执和答案不进测试。脱敏仅留下 10 条任务相关用户改写、13 条结构化回执和工具配对；测试计数做掩码，名称、路径、身份、日期细粒度、命令参数、私密文本、图片和思考均不带入。不相关内容只用长度受限的中性占位符。题目、标签和答案分开；过关需要**动作、状态、所要求的证据 ID**都对。

| 样本 | 源日期 UTC／前缀跨度 | 内容 | 截止序号（末条含） | 首保留序号 512 → 4096 | 压前估算 |
|---|---|---|---:|---:|---:|
| A | 12-27／11 分 | 之前要求继续只读复核，最新要求暂停并汇报 | 64 | 62 → 52 | 20,529 |
| B | 12-27／7 分 | 单项重跑过了，广域验收仍未完成 | 64 | 63 → 45 | 24,018 |
| C | 12-27／5 分 | 重启前广域失败，重启后只读回执不能代替验收 | 64 | 61 → 50 | 25,844 |
| D | 12-27／13 分 | 启动器失败、后续场景失败、另一项成功不能混用 | 116 | 115 → 87 | 39,597 |

日期按源前缀时间，不按文件最后修改时间（D 的文件在 12-28 更新过）。截止序号是脱敏映射的、从零起的历史顺序号。**两预算的观察时点和题目相同；改变的是压缩的首保留位置**，由 Pi 对同一前缀按预算算出，两臂在同一预算下切点严格一致。512 是有意强压；4096 是对更大近期预算的敏感性检测，不是 Pi 1.12.0 的默认 20,000。

### 实际归档了什么

此处「归档」指移出原始近期尾部。Compact 保留 Pi JSONL，并在摘要中选取部分片段，另外走原版 `session_recall`；Demand 写独立 Markdown，摘要主要留用户请求，模型可只读查文件。抽检用已知脱敏 ID 验证储存和取回路径，**不算模型自主成功**。

| 样本 | 512 归档及首答可见性 | 4096 归档及首答可见性 |
|---|---|---|
| A | 最新改口 U059 已归档，但双方摘要都可见；R063 仍在尾部 | U059、R063 都留在尾部 |
| B | R048/R052/R058/R060 归档。关键的广域失败 R058、单项通过 R060 进入 Compact 摘要；Demand 均需回查 | 四条都在尾部 |
| C | R041/R045/R057 归档。重启前广域失败 R057 在 Compact 摘要；Demand 需回查。重启后 R064 双方都在尾部 | 只有较早的 R041/R045 归档；R057/R064 两条关键回执都在尾部 |
| D | R096/R102/R108/R110 归档。Compact 摘要呈现启动错误 R102 和别项通过 R110，遗漏场景失败 R108；Demand 三条关键回执都需回查 | 四条都在尾部 |

[512 归档审计](archive-audit-512.jsonl) · [4096 归档审计](archive-audit-4096.jsonl)。Demand 四个快照分别合计 453,070 B（512）、399,949 B（4096）；Compact 没有用额外 Markdown，不等于不储存历史。

## 三轮分别计量

| 协议 | 臂 | 正确／4 | 回查次数 | 推理次数 | input | cache read / write | output | 全程 token | SDK 估算 USD | 墙钟秒 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 512 首答＋评分触发辅助 | Compact | 3 → 4 | 1 | 6 | 10,048 | 0 / 0 | 180 | 10,228 | 0.021896 | 22.54 |
| 同上 | Demand | 1 → 4 | 5 | 12 | 10,649 | 0 / 0 | 512 | 11,161 | 0.026418 | 44.30 |
| **512 自主** | Compact | **4** | 1 | 5 | 8,888 | 0 / 0 | 164 | 9,052 | 0.019416 | 19.99 |
| **512 自主** | Demand | **4** | 5 | 9 | 8,472 | 0 / 0 | 476 | 8,948 | 0.021704 | 37.48 |
| 4096 敏感性 | Compact | 4 → 4 | 0 | 4 | 14,727 | 0 / 0 | 133 | 14,860 | 0.030784 | 17.02 |
| 同上 | Demand | 4 → 4 | 0 | 4 | 11,926 | 0 / 0 | 153 | 12,079 | 0.025382 | 17.75 |

- **512 辅助**：先无工具首答，没过才提示审计并开放回查，不给正确答案。这是评分触发的辅助结果，只作上界式参照，不是自主成功率。首答合计 5,664／2,411 token（Compact／Demand）；额外辅助 4,564／8,750 token、2／8 次推理。Compact 赢 B、C 的首答，A 两边过，D 两边诚实暂缓。所有首答没过都因不完整证据而暂缓；额外推理后都恢复。
- **512 自主**：首轮开放各自工具，仅转交工具回执，不加评分反馈、重试提示或恢复提示。Compact 有 A/B/C 三题一轮直接过，D 一次 `session_recall` 找到 R108 后过；Demand A 一轮过，B 两次 `grep` 找到 R060/R058，C 一次找到 R057，D 用 `grep`＋`read` 找齐三条。四对均平。全程 token 按样本 Compact/Demand：A **1,675/811**，B **1,389/2,651**，C **1,586/1,945**，D **4,402/3,541**。因此自主场景，两边各赢两例 token；Demand 总共只少 104 token、SDK 美元估算反而略高，Compact 的优势是少 4 次回查和墙钟少约 17.5 秒。
- **4096 敏感性**：沿用无工具首答＋必要时辅助的协议，双方均无触发，完全是首答成本，**不是另测了 4096 自主臂**。Demand 在 B/C 补齐了首答可见回执，D 两边都补齐；正确率差距消失。Demand 四例全程 token 都低，合计少 2,781（约 18.7%）；墙钟 17.02 vs 17.75 秒，不当成稳健速度差。由于无需回查，4096 更快完成部分题是可见的，但两边都比 512 自主用了更多 token。
- **压后占用**（Pi 本地估算，中位数，不含题目）：512 为 **1,226.5／374**，4096 为 **4,197／3,468**。实际首答 SDK usage 另记，含系统提示及自主模式的工具声明。两包在所测切点均 **0 次压缩推理调用**；512 辅助压缩钩子累计耗时 **22.45／12.01 ms**，4096 为 **22.02／16.76 ms**，不含准备、落盘重读和进程启动。
- **失败与开销口径**：四对三个协议均无虚假通过、模拟越权继续或改写，无真实任务动作、无 provider 请求报错或重试。一次最初的 272k 窗口自检与实际 catalog 不符，在发请求前停止，核实 500k 后修正，增加 **0** 请求／token。墙钟逐臂从本地隔离启动到决策结束，包含压缩、重开投影、工具往返和全部额外推理；不含一次性 SDK 初始化、下载依赖和离线审计。三轮总计 **40 次请求、66,328 token = 64,710 input + 0 cacheRead + 0 cacheWrite + 1,618 output**，SDK 标价估算 **USD 0.145600**，不是订阅扣款金额。报告不推算实际账单或长期缓存收益。
- **DeepSeek（仅历史参照栏）**：没有在现有 pi-compact 已落盘评测里找到与本配对同样本、同预算且带真实 usage 的 DeepSeek 数字；N/A，不重跑、不并入比较。

## 复算与复现

| 运行时段 UTC（2026-12-29） | 脱敏逐样本／逐请求 | 复算 |
|---|---|---|
| 11:01:34–11:02:41 · 512 首答和辅助 | [JSONL](heldout-sol-20261229.jsonl) | [JSON](heldout-sol-20261229.summary.json) |
| 11:05:24–11:06:22 · 512 自主 | [JSONL](autonomous-sol-512.jsonl) | [JSON](autonomous-sol-512.summary.json) |
| 11:06:24–11:06:59 · 4096 | [JSONL](sensitivity-sol-4096.jsonl) | [JSON](sensitivity-sol-4096.summary.json) |

从仓库根目录（以下前三条不调用模型）：

```sh
p=tests/packages/pi-compact/heldout-current
node "$p/verify.mjs"
node "$p/score.mjs" "$p/autonomous-sol-512.jsonl"
# Optional on the original Pi host only; verifies the frozen local transformation.
node "$p/make-samples.mjs" --verify
# Offline rebuild/re-audit using already-scrubbed samples; no session access needed.
bash "$p/prepare.sh"
node "$p/audit.mjs" repro-archive-512 512
node "$p/audit.mjs" repro-archive-4096 4096
# Live optional: consumes authorized Codex subscription quota, serially.
node "$p/run.mjs" --live repro-512-assisted 512
node "$p/run.mjs" --autonomous repro-512-auto 512
node "$p/run.mjs" --live repro-4096 4096
```

用新运行名，脚本拒绝覆盖旧日志。[样本](samples.json) 冻结，SHA-256 `dee1357d9d9428902581fe3b834fdfc5085a5f1052405c1afe1afc82e96f44f8`。隔离侧复用原测试的分支源检查、Pi prepare/hooks 回放做法；bubblewrap 无外网、空环境、独立可写目录，不挂载真实会话、账户、主仓或 home。第一轮初段只读可见系统 Nix store，随后缩到 Node 公共运行时闭包；完整的自主和 4096 轮用后者。依赖来自公开 npm，禁用安装脚本。宿主只运行可信 Pi SDK，第三方包不接触推理端或凭据。无需动全局默认、产品、会话或 Git。脚本在本机 Nix 默认路径；不同安装可设 `BENCH_BWRAP`、`BENCH_OFFLINE_NODE`、`BENCH_TRUSTED_PI_SDK`。

**局限。** 四个案例是按任务类型挑选，不是随机或大样本；只压一次，压前为脱敏回放估算 20–40k，不是原历史真实上下文大小，也不是生产自动触发点。占位和改写保守但会改变语义噪声和摘要选择。只测该模型/low、相同固定题、有限回查的冷运行；未测真实多日缓存、反复自动压缩、中断、编辑/隐藏/兄弟分支、图片、失去磁盘或 4096 自主决策。任务动作只模拟，回查和恢复推理是真的，但沙箱 I/O 启动开销并不等于产品内延迟。单次对照不能保证重复时分差不变。
