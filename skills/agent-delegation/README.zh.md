<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="assets/agent-delegation.svg" width="96" height="96" alt="agent-delegation"></a>
</p>

<h1 align="center">agent-delegation</h1>

<p align="center">
  <a href="README.md">English</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a>
</p>

在 [Herdr](references/herdr.md) 或 [Tern](references/tern.md) 中向交互式编码代理分派任务，从代理会话文件读取回复。可选配合 [`pi-wake`](https://github.com/norepfy/pi-wake/blob/main/README.zh.md) 使用，让 Pi 在后台任务结束后自动续跑。

## 权限与安全

> **警告：** 在 Herdr 中，委派启动的 `claude`、`agy`、`codex` 默认附带免确认参数（`--dangerously-skip-permissions` / `--dangerously-bypass-approvals-and-sandbox`）。

- 直接说「这次只用 Pi 的 6.2 Sol 审核」即可，无需另配名单或重复确认。代理须把限制传给下游，派发和追问都不能擅自换用其他 Harness 或模型。默认沿用当前 Harness；没有限定模型时，调用方可选模或沿用原生默认值。
- 「让 Claude 和 agy 交叉审核」是任务：在 Herdr 中直接派给双方，核对并汇总两份意见。「允许你派发 A 和 B 来节省 token」是授权：不因此启动任务；后续需要分工时可在 A、B 中按需选择，不必每次都派两个。
- 授权不限于对话。系统提示、`AGENTS.md`、`GOAL.md` 等当前生效的用户指令均可明确授权，无需重复确认。文件名或示例本身不授予权限，脚本不扫描文件来猜测授权。
- 授权记录只在当前根会话及其委派链内有效。新会话不继承记录，但仍适用的长期指令可以重新授权。重读旧指令不会恢复本会话已撤销的权限。随时说「再允许 C」「别再用 B」「改成只用 C」或「停止所有委派」即可。变更适用于后续派发和追问，不中断已提交的任务。仅限本次的选择不延续到其他任务。
- 在 Herdr 中，只有根会话能登记跨 Harness 授权。仅本次任务可用时，在每次获准的直接 `run` 或 `ask` 上用 `--authorized once`，不向子会话授予可复用权限。会话授权用 `--authorized session` 在首次直接派发时登记，或预先用 `grant --kind claude` 登记。会话授权覆盖整条委派链，唤醒和追问后仍有效，直至撤销。
- **升级注意：** 不再读取项目或全局的 `agent-delegation.json`。旧文件不再授权，也不再限制模型。模型和用途要求由代理遵守，脚本不强制执行模型白名单或费用上限。
- 限定在当前工作区（Herdr 的 `parent.workspace_id`）。勿注入编辑器、代点确认或重发状态不明任务，请在同一父会话与目录查 `pending`。
- agy 和 Codex 仅在本次启动时信任任务目录，不授予委派权限，也不修改已保存的信任设置。
- Herdr 专用标签页随代理进程退出而关闭，不退回交互式 shell。Pi 按条读取当前任务的原生记录（单条上限 16 MiB，回复正文上限 8 MiB），不限制整轮累计大小。
- 任务结束并关闭标签页时，不保留执行窗口中未发送的文字。
- 如果子任务留下了 Herdr 窗格，只有在确认旧进程和进程组都已退出后，才把同一终端里另开的全新会话视为独立会话。它不继承原授权。恢复原子会话仍受原委派链约束；无法核实归属时，不允许自行授权。

## 快速开始

安装：`npx pibuff --skill agent-delegation`（`.agents/skills/` 或 `~/.agents/skills/`）。在目标项目中运行：

```sh
DELEGATE=".agents/skills/agent-delegation/scripts/delegate" # 或 "$HOME/.agents/skills/agent-delegation/scripts/delegate"
"$DELEGATE" run --async --label "audit" --task "Review src/auth.ts for edge cases."
```

| 后端 | 调用方与目标 |
| --- | --- |
| Herdr | Pi、Claude Code、Codex、OpenCode、agy |
| Tern | Pi → Pi（Linux、Tern 0.9.36、Pi 1.11.0） |

## 非阻塞工作流与 `pi-wake`

收到 Wake 的完成、失败或未确认通知时，在原会话执行 `delegate collect --async EVENT_ID` 即可直接查收。恢复时可用 `delegate status` 或 `pending` 查看对应的 `wakeId`。`pi-wake cancel ID` 只取消完成提醒，结果仍可查收。停止任务需由原会话执行 `delegate cancel RECEIPT`，并核实返回 `cancelled`。

非阻塞让出（yield）工作流仅适用于**用户主会话**；派发方退出或通知丢失后，仍可凭回执用 `pending` / `collect --async` 找回结果，无需重派。一次性受委派工作者不要照搬让出：有依赖时结束回合可能直接关闭（即使 `wake: true`），应先用有界同步或 `collect` 收齐，收不齐时明确报告未完成。

- **`pi-wake` 可选**（[安装说明](https://github.com/norepfy/pi-wake/blob/main/README.zh.md)）。Pi 无 `pi-wake` 时仍支持异步派发、自动清理、查收与 `ask`，仅缺无人输入时的主动续跑。
- **等待方式**（避免 `sleep` 或轮询）：
  - **已启用 `pi-wake` 的 Pi：** 直接等事件，不使用 `delegate wait`。
  - **原生支持后台完成自动续跑的宿主：** 将 `wait RECEIPT...` 放在**宿主后台任务**中执行（勿在前台），提示后仍需 `collect --async` 核实。仅凭后台 PID 不代表能自动续跑；若后台 `wait` 被宿主打断且回执仍为 `submitted`，重新后台 `wait` 即可，不要重派。
  - **无自动续跑能力的宿主：** 派发时说明限制和查收方式。
- 收到 `submitted`、通知或 `wait` 退出均不代表完成，依赖步骤须等 `collect --async` 核实后再执行。
- **本次 Herdr 直连实测：** `Pi + pi-wake`、Claude Code、`agy` 和 Codex CLI `0.178.0`（GPT-6.3 Astra）均在无新输入时自动继续；Codex 在 365 秒运行中约 2 秒答出插问，随后无人再输入完成了修复与原会话复审。Codex 用的是活跃回合内的 Code Mode 可中断等待，并非后台进程退出唤醒已结束的回合（单独 `exec_command` 本地模型实测未唤醒）。不推断其他版本、模型或工具；受委派会话可能不同。

**Herdr 原生委派失败。** 确认拒绝时返回 `status: "failed"`（退出码 1）、`kind`、`reason`、`phase`、`cleanup`，能确定时附带额度池 `quota` 和 ISO 重置时间 `resetAt`。原因包括额度用尽 `quota_exhausted`、限流 `rate_limited`、余额不足 `insufficient_balance`、认证失败 `auth_failed`、服务不可用 `service_unavailable`。单独的 429 不代表额度用尽。结果无法核实时仍为 `unconfirmed`，不要重发。

- `preflight`：本机默认配置下，Codex 查询 ChatGPT 套餐和可用点数。确认拒绝时不开 Tab，不消耗原 `ask` 回执。每次实时查询，不跨任务缓存；账号或额度池不明、点数信息冲突或查询超时则照常派发。agy 的额度报告不能确定所选模型使用的额度池，仅根据原生轮次确认拒绝。
- `turn`：agy 核对当轮输入与独立进程日志；Codex、Claude、OpenCode 读取原生终态错误。`ask` 已提交时，即使本轮失败，原回执也已消耗。技能不重试、不换模型。失败时若用户访问过、指定保留、仍在工作或无法安全关闭，则保留 Tab。唤醒只含元数据，详情通过回执查收。

<details>
<summary>工作流程</summary>

```mermaid
flowchart LR
  A["派发任务"] --> B["打开新 Tab"]
  B --> C["从会话文件读回复"]
  C --> D{"有未完成的后台任务、用户输入或 --keep?"}
  D -- "没有" --> E["自动关闭"]
  D -- "有" --> F["保留 Tab"]
  E --> G["返回结果"]
  F --> G
```

</details>

<details>
<summary>常用命令</summary>

使用原父会话。每轮在发起该轮的目录里列出和查收回执：

- `"$DELEGATE" --help` — 查看用法。用 `run` 或 `batch` 的 `--model ID` 选模；Pi 须使用 `pi --no-extensions --list-models` 中的完整 `provider/id`。
- `"$DELEGATE" run [--label TITLE] --task TEXT` — 派发单个任务（默认有界同步；`--async` 确认提交即返回；亦支持 `--keep`、`--thinking`）。
- `"$DELEGATE" batch [--label TITLE] TASK ...` — 并行派发多个任务（`--async`）。
- `"$DELEGATE" steer RECEIPT --task "补充要求"` — 给**运行中的** Pi、Claude、agy、Codex 或 OpenCode 追加消息，不另开任务。仍用原回执查收最终回复；`queued` 不等于已送达。绝不重发。跨 Harness 时使用现有授权，或再次传 `--authorized once`。任务结束后，可直接在支持的 Harness 上用 `ask`。详见[运行中的消息](#messages-during-a-run)。
- `"$DELEGATE" status` — 只读查看当前父会话、目录和工作区的待查收或保留任务。区分任务状态、回收结果（`cleanup`）和当前窗格（`resource`）；`gone` 表示已不在该工作区。不会查收、重发或关闭任务。
- `"$DELEGATE" pending` — 核查状态不明或待查收的任务。在同一终端服务、原工作目录中用原会话文件恢复 Pi，换窗格也能查收。`already_collected` 表示已归档的回执已查收，应核对原结果，不以通知为准。
- `"$DELEGATE" collect [--async] RECEIPT...` — 查收回复；`--async` 立即查收已完成项，未完成项返回 `submitted` 不消费。查收不会关闭保留的窗口。
- `"$DELEGATE" wait RECEIPT...` — *（仅用于宿主后台任务）* 等待全部回执结算，不消费、不受原前台预算影响；提示后仍需 `collect --async` 核实。
- `"$DELEGATE" ask [--async] [--keep] RECEIPT --task TEXT` — 本轮结束即可在原会话追问，无需先查收。
- `"$DELEGATE" cancel RECEIPT` — 取消单个运行中的任务并关闭其窗格（包括 `--keep`）。成功返回 `cancelled`，从 `pending` 移除且不再唤醒；不回滚已做的修改，也不递归取消下游委派。任务已完成时请用 `collect` 查收。你向 Pi 执行者输入过消息，或切到过其他执行者的窗格后，拒绝取消。
- `"$DELEGATE" close RECEIPT` — 关闭驻留的 Pi 会话。
- `"$DELEGATE" grant --kind NAME` — 预登记用户授权，不启动模型（仅 Herdr 根会话）。
- `"$DELEGATE" revoke --kind NAME` — 对整条委派链撤销该授权，不中断已提交的任务（仅 Herdr 根会话）。

</details>

<details>
<summary>运行中的消息</summary>

<a id="messages-during-a-run"></a>

**你在执行窗口里输入。** 补充信息或纠偏（包括按 Esc 之后）不会终止委派。派发方仍会收到一次唤醒和一份结合你输入的最终回复，并标注 `reason: "user_active"`。窗口保留，之后的对话不会回传。如果你停下任务后不再输入，30 分钟后回执变为 `unconfirmed`；如果停止前没有输入过，Pi 任务可由派发方提前 `cancel`。

**派发方用 `steer` 追加。** 只要执行者仍在运行就能追加，即使你已打开窗口、输入过消息或回答过提问。只有执行者自己的会话记录中出现该消息，之后的回复才算最终结果。若始终未出现，结果会标注 `steer_unconfirmed` 并保留窗口。

| 执行者 | 送达方式 | 何时拒绝 |
| --- | --- | --- |
| Pi | 专用通道，不碰输入框 | 本轮已结束或被你停止（`not_running`），或你切换了模型（`settings_changed`） |
| Claude、agy、Codex、OpenCode（仅 Herdr） | Codex 优先用原生队列；否则由 Herdr 在执行窗口提交 | 有待处理的审批或提问（`agent_blocked`，回答后可再次追加）、你停止了本轮（`not_running`），或本轮已结束、尚未开始 |

Tern 仅支持 Pi。Herdr 在窗口中提交消息时，可能会将你未发送的文字一并提交。在 Herdr 中，非 Pi 执行者停在提问上（`agent_blocked`）或被你停止（`agent_stopped`）满 30 秒会报告一次；你在窗口中继续后，最终回复仍会送达并单独唤醒。30 分钟没有进展则停止跟踪。执行者停下约 3 秒后，回复才算最终结果，因此这期间发送的消息会算作本任务的一部分。

</details>

<details>
<summary>续接与宿主差异</summary>

**续接原会话**
- Herdr 支持 Pi、Claude、agy、Codex 和 OpenCode，Tern 支持 Pi。无需再填 Harness、模型或会话 ID。每轮返回新回执，下一轮用新回执；独立复审用 `run`。
- `ask` 复核当前授权，在子任务原工作目录续接原会话。`--keep` 或用户补充后保留的窗口仍会保留。自动回收后，只要能可靠恢复原会话即可续接，不保证恢复进程内状态。
- Codex 关窗后用 `resume` 恢复，窗口仍在时优先用 `queue`。发送前确认队列不可用时，可改用 Herdr 提交。发送结果不明时绝不重发。
- 父会话换目录后仍可追问。每张回执只能续接一次，未读原文仍可分轮查收。用 `close` 关闭保留的 Pi 前须先查收末轮回复。会话已变化、被接管或回执已用时不会重派。送达不明时不要重发。
- `pendingChildren` 非零表示子 Pi 还有下游结果待收，可让它回到原派发目录继续查收，无需重派任务。
- 续接会核对会话记录和当前终端可见的占用信息。Tern 只能识别启动命令中包含原会话路径或 ID 的占用；在其他终端、已有 Shell 或 Pi 内手动恢复后，请勿同时委派续接。
- 升级前请先收齐未查收的回复，并结束驻留会话。

**Claude 一次性会话**
- 默认禁用后台命令和后台子代理。Shell 命令超时即停止，不会转入后台占用标签页。
- 长命令请设置足够的超时时间；需要保留后台能力时，使用 `--keep` 保留会话及 Claude 原有设置。委派本身仍支持 `--async`。

</details>

<details>
<summary>验证</summary>

- `python3 tests/skills/agent-delegation/check_tern_delegation.py`（本地模型 fixture）
- `python3 tests/skills/agent-delegation/check_herdr_goal.py`（需要已配置的 Herdr 客户端）
- `python3 tests/skills/agent-delegation/natural_review.py --help`（自然验收夹具；须另审原生记录与回收）

</details>
