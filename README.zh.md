<p align="center">
  <a href="assets/pi-buff-family.png"><img src="assets/pi-buff.svg" width="144" height="144" alt="Pi 增益药水"></a>
</p>

<h1 align="center">pi-buff</h1>

<p align="center">
  让 <a href="https://pi.dev/">Pi</a> 在长任务里稳住进度、验证结果并回到原会话汇报。<br>
  <a href="README.md">English</a>
</p>

<p align="center">
  <a href="assets/workflow.zh.svg"><img src="assets/workflow.zh.svg" alt="用 bitter-lesson 维护 GOAL.md，让主会话 super 分派任务、查收结果和核验交付。通过飞书私聊要求每小时汇报，pi-wake 定时唤醒 super，pi-peer 把进展传回飞书会话。支持长上下文、网页和浏览器操作，以及跨机器收发消息和文件。" width="100%"></a>
</p>

**在电脑上**，用 [bitter-lesson](skills/bitter-lesson/SKILL.md) 写好 `GOAL.md`，需求变化时随时更新。在主 Pi 会话里运行 `/peer name super`，再直接交代任务：

> 读 `GOAL.md`，让 Claude 实现功能，同时请 agy 编写测试。查收结果后逐项核验，补齐遗漏并复验。

**在手机上**，在有权限的私聊里发给飞书机器人，或在群里 @ 它：「让 super 每小时把进展发到这里，直到任务完成。」

## 快速开始

在目标项目运行 `npx pibuff` 或 `bunx pibuff`（需要 Node.js 22.20+ 和 Git；扩展另需 Pi）。勾选安装，取消勾选即可卸载。`pi-buff` 是资源目录，不是 `pi install` 包。

> [!IMPORTANT]
> 项目级扩展操作会传入 `--approve`，在本次命令中信任项目文件。仅在可信项目中操作。连接已登录 Chrome 前，先读 [pi-browse 信任边界](https://github.com/norepfy/pi-browse#readme)。
>
> 下文示例使用 Git 版。通过 npm 使用对应功能，请安装 Peer 0.11.0、Lark 0.12.0、Codex 0.3.0、Compact 0.2.11 或更新版本。Peer 和 Lark 请一起更新。后台任务联动需要 Wake 0.6.0 或更新版本。
>
> **同一扩展只选一种来源：要么 npm，要么 Git，不要混装。** 全局和项目也要选同一种。`pibuff` 安装的是 Git 版。 同来源时，受信任项目优先使用项目版。实测 Pi 1.10.0 和 1.12.0 即使版本号相同也会把 npm 和 Git 视为两个包。混用可能导致重复加载、原斜杠命令不可用、后台任务重复，或工具、启动参数和技能冲突。不同扩展可以各自选择来源。

安装图中组件（Pi 1.10+、Python 3.8+）。只需部分功能时可删减对应名称：

```sh
npx pibuff --skill bitter-lesson agent-delegation agent-link \
  --package pi-peer pi-wake pi-compact pi-lark pi-search pi-browse
```

确认安装范围后，在 Pi 里运行 `/reload`。委派需要 Herdr 或 Tern。飞书接入请在受信任项目的 Herdr 终端运行 `/lark link`；浏览器接入用 `/setup-browse`（Chrome 120+）。跨机器公网收件需要 `cloudflared`。

*如需审查 Agent 上下文和代码架构，可加 `--prompt audit-agent-context reduce-architecture-entropy`。*

<details>
<summary>CLI 示例、路径与更新说明</summary>

- **路径：** 技能 → `.agents/skills/` 或 `~/.agents/skills/`；提示词与扩展 → `.pi/` 或 `~/.pi/agent/`（可用 `PI_CODING_AGENT_DIR` 覆盖）。
- **常用：** `npx pibuff --help` · `npx pibuff@latest check` · `npx pibuff@latest update`
- **交互模式：** 安装和卸载确认默认选「否」。`update` 默认勾选待更新的技能和扩展，不勾选提示词（除非指定 `--prompt`）。按空格调整选择，按 Enter 直接更新勾选项。
- **无交互终端：** `update` 需加 `-y`；安装另需 `-p`/`--project` 或 `-g`/`--global`、`-y` 和资源参数。
- **范围与更新：** `check` 只读。`update` 先检查，默认只列有更新或中断的资源。两者默认扫描 Project 与 Global，可用 `-p`/`-g` 或参数缩小范围。
- **固定 CLI vs 上游：** 连 `--help` 都会通过 Git 刷新目录。固定 `pibuff` 只锁 CLI，不锁资源。刷新失败时会提示并使用已验证的本地缓存，跳过提示词更新；没有可用缓存则报错。
- **技能与提示词：** 技能安装和更新交给 `npx skills`，重新安装可能覆盖本地修改。提示词更新需显式勾选或传 `--prompt` 覆盖；批量 `update -y` 默认跳过。
- **扩展：** 调用 `pi install`/`remove`/`update`。项目操作会传 `--approve`（含 `update -y`），Pi 更新可能丢弃本地改动并安装依赖。
- **从源码运行：** `npm ci && node /path/to/pi-buff/cli/pibuff.mjs`

</details>

## 扩展（8）

除了使用 `pibuff`（Git），你也可以直接从 npm 安装扩展，包名为 `npm:pi-buff-<后缀>`，例如 `pi install npm:pi-buff-peer`（仅限扩展，不含技能；每个扩展仅选一种来源，切换前请先在原安装范围移除旧来源）。

| 图&#8288;标 | 扩展 | 用途 |
| --- | --- | --- |
| <img src="assets/pi-browse.png" width="36" height="36" alt=""> | [pi-browse](https://github.com/norepfy/pi-browse) | `/setup-browse` 连接已登录 Chrome（[信任边界](https://github.com/norepfy/pi-browse#readme)） |
| <img src="assets/pi-codex.png" width="36" height="36" alt=""> | [pi-codex](https://github.com/norepfy/pi-codex) | 查看 Codex 额度和重置时间 |
| <img src="assets/pi-compact.png" width="36" height="36" alt=""> | [pi-compact](https://github.com/norepfy/pi-compact) | 本地检查点与回查（零模型调用） |
| <img src="assets/pi-footer.png" width="36" height="36" alt=""> | [pi-footer](https://github.com/norepfy/pi-footer) | 自适应宽度终端底栏 |
| <img src="assets/pi-lark.png" width="36" height="36" alt=""> | [pi-lark](https://github.com/norepfy/pi-lark) | 飞书 / Lark 机器人（仅限可信项目） |
| <img src="assets/pi-peer.png" width="36" height="36" alt=""> | [pi-peer](https://github.com/norepfy/pi-peer) | 按名联系本机 Pi 会话，发送方无需设名 |
| <img src="assets/pi-search.png" width="36" height="36" alt=""> | [pi-search](https://github.com/norepfy/pi-search) | 网页搜索、读网页与 PDF（`/setup-search`） |
| <img src="assets/pi-wake.png" width="36" height="36" alt=""> | [pi-wake](https://github.com/norepfy/pi-wake) | 定时与后台事件提醒（Python 3.8+） |

## 技能（5）

| 图&#8288;标 | 技能 | 用途 |
| --- | --- | --- |
| <img src="assets/agent-delegation.png" width="36" height="36" alt=""> | [agent-delegation](skills/agent-delegation/README.zh.md) | 在 Herdr 或 Tern 分派任务（Bun 或 Node.js 22.19+） |
| <img src="assets/agent-link.png" width="36" height="36" alt=""> | [agent-link](skills/agent-link/README.zh.md) | 跨设备临时收件箱（Python 3 + `cloudflared`） |
| <img src="assets/bilibili-download.png" width="36" height="36" alt=""> | [bilibili-download](skills/bilibili-download/README.zh.md) | 下载可访问的 B 站视频为 MP4（Python 3 + FFmpeg） |
| <img src="assets/bitter-lesson.png" width="36" height="36" alt=""> | [bitter-lesson](skills/bitter-lesson/SKILL.md) | 围绕项目目标验证假设 |
| <img src="assets/transcribe.png" width="36" height="36" alt=""> | [transcribe](skills/transcribe/README.zh.md) | 豆包云端转写（Python 3 + FFmpeg；上传音频） |

单独安装技能：`bunx skills add norepfy/pi-buff --skill transcribe`（或 `npx skills ...`）。

## 组合示例：不经过模型，在飞书查 Codex 额度

监听端和聊天工作会话都加载 `pi-codex` 后，获授权的用户或群可以直接问「现在还剩多少 quota？」，无需配置任何斜杠命令。结果可能包含重置卡和关联 API 余额。获授权者也能通过自然语言切换 Fast，影响共享设置的其他会话。**命令权限不限制模型使用工具**，只给信任的人和群授权。

快速开始没有安装 `pi-codex`。先用 `npx pibuff --package pi-codex` 补装，再在同一受信项目、同一监听机器人的 Pi 会话加载 `pi-codex` 和 `pi-lark`。登录 **openai-codex** 后在本机执行 `/codex`，复制 `Account #` 后的 16 位指纹。把下例的命令合并到项目 `.pi/lark/config.json` 的 `commands` 中。替换两处占位符：`ownerId` 填 **Codex 账号本人在这个应用下的 Open ID**，`account` 填本机指纹。本人还须已有私聊权限；机器人管理员不自动等于账号本人。不要填写令牌。

```json
{
  "commands": {
    "codex": {
      "ownerId": "ou_REPLACE_ME",
      "account": "0123456789abcdef",
      "action": "codex.quota",
      "description": "Codex plan",
      "subcommands": {
        "credits": { "action": "codex.credits", "description": "API Credits (USD)" },
        "fast": { "action": "codex.fast", "access": "admin", "description": "View or set Codex speed" },
        "reset": { "action": "codex.reset", "description": "Choose one reset card" }
      }
    }
  }
}
```

`/codex fast` 显示当前生效和已保存的档位，可选 Standard（关闭）、Fast 或 Ultrafast。上例要求**同时是管理员和账号本人**；将子命令的 `access` 设为 `"authorized"` 则只保留根级本人限制。选择 Fast 或 Standard 不再二次确认；Ultrafast 仍需确认。切档影响共享配置的所有会话的后续请求，可能增加费用；模型支持不等于套餐有权限。

**仅自然语言兑换**需要在 `commands` 同级设置 `"accountBindings":{"codex.reset":{"ownerId":"ou_REPLACE_ME","account":"REPLACE_ME"}}`。以前只配了 `/codex reset` 的，也要将本人和指纹填到这里：工具不再读取命令，缺少绑定不兑换。**模型指定具体卡调用兑换时会直接消耗该卡。** 是否先询问、用文字还是卡片，由模型决定。仍核验本人私聊、账号绑定、卡的有效性和当前权限。仅列卡不消费。

**如要共享斜杠查询命令**：可将上例的 `ownerId` 和 `account` 从根节点移到子命令，删除或单独绑定 `credits`，根节点设 `"access":"authorized"`，重置子命令写成 `"reset": { "action": "codex.reset", "access": "admin", "ownerId": "ou_REPLACE_ME", "account": "REPLACE_ME" }`。此时只有同时是管理员和账号本人的用户能私聊兑换。注意：未绑定的概览会显示本机当前登录账号的额度、卡片和可用的关联余额；获授权群内的回复群成员都能看到。保留原例只会限制斜杠命令。

本人私聊发送 `/help`、`/codex help`、`/codex` 或 `/codex credits`。发送 `/codex reset`，从最近到期的卡开始列出，选择一张，核对脱敏账号、额度和到期时间。**确认将消耗所选的一张卡**，取消或等待两分钟不操作则不消耗。不需要本机二次确认，也不需要模型。结果不明时先查账户，不要重复兑换。此限制保护聊天流程，不能防御已有本机系统权限、可直接使用凭据的程序或人员。

## 进展如何回到飞书

上例中，你要求每小时汇报。机器人通过 `pi-peer` 把请求交给 `super`。设置定时器后，Pi 运行期间，`pi-wake` 可以按时唤醒 `super`，让它在原话题报告进展。机器人可以再用 `lark_reply` 发回原聊天。进度不结束原请求；如果你只要最终结果，就不必定时汇报。

通知不能证明任务成功，也不授予发送权限。若要等任务结束再联系人，需在处理请求时提前预留。每次预留只能联系一次，且原授权仍须有效。补收离线期间的事件不会恢复旧权限。

<a name="session-entry"></a>
<details>
<summary>受管会话入口：<code>pi:session-entry</code></summary>

`pi-lark` 在获授权的私聊和群聊中提供此事件。个人授权和整群授权均有效，只有管理员可更改授权或项目推送目标。`pi-peer` 可以使用遵守同一约定的其他可信入口。本机互发消息和机器人正常回复各自独立。

- **绑定。** 宿主启动 Pi 前设置 `PI_SESSION_ENTRY=managed`。提供方在每次 `session_start` 时调用 `pi.events.emit("pi:session-entry", { ctx, current })`。使用方按 `ctx.sessionManager` 匹配，不要求加载顺序。受管会话（包括受委派的 Pi 子会话）没有匹配入口时不能使用 Peer，不回退到本机权限。
- **可选动作。** `await current().command(name, input?, signal?)` 在当前会话中调用扩展工具，不依赖斜杠命令。提供方用 `offer(handler, { model: true })` 明确接入，校验 `input` 并返回实际结果；调用方不提供身份、绑定、审批或可执行文件。受管会话无本机回退。
- **核验权限。** 异步操作前调用 `current()`，没有当前请求时抛错。返回对象提供取消信号 `signal`。在该对象上调用 `await authorize(signal?)` 复核权限，不弹确认框。拒绝、取消或请求变化后不得执行。
- **回信。** 可选的 `receipt(text)` 报告本轮进展。需要稍后回信时，本轮内调用 `const reply = defer()`，在对应结果就绪后调用一次 `await reply(text, signal)`。本地处理回信前用 `await reply.check(signal)` 核验入口，不发送。`await reply.interrupted(signal)` 报告缺少最终答复；第二个参数传 `true` 时结束回信通道。提供方每次复核权限，只回原聊天。复核中可在重新核验原授权后，把唯一回信通道转给后续请求，不开放新入口。
- **更改待投递的回信。** 通过 `await current().verify(reply, signal?)` 核实新输入和原回信属于同一真实发送者、同一聊天，且两份授权都仍有效；否则拒绝。可选的 `reply.discard()` 释放旧通道，不发消息，不撤回已经发出的内容，也不中止对方工作。
- **按输入复核。** 提供方可让 `current()` 返回一个仅本次输入共用、绝不复用的 `reviewKey` 对象。Peer 只为选中复核且持有同一对象的请求共用一个回信通道；直返、其他输入以及没有该对象的请求各自独立。
- **后台关联。** 本机处理单一来源的来信时，Wake 通过 `pi:background-launch` 提供 `{ ctx }`。若接收方设置 `register(id, launch, pending?)`，Wake 为本次 Bash 调用提供私有目录 `PI_WAKE_LAUNCH`。可信启动程序在其中以新的一次性事件 ID 创建空文件，并把目录末段作为 `launch` 写入事件。可用 `pending()` 释放已取消的回信。不解析标准输出。这是同账号工具的关联方式，不能隔离恶意 Shell 代码。通知入队前发布 `pi:background-events`，参数为 `{ ctx, details, ids, launch }`，其中 `details` 必须为消息原始对象。为隔离不同回信，可先发布 `pi:background-batch`，参数为 `{ ctx, ids, isolate: new Set() }`，将被加入集合的任务逐条入队。通知本身不赋予权限。不得从事件正文推断任务或从历史恢复授权。
- **后续汇报。** 已关联后台任务且允许直返时，每次投递可用可选接口 `await reply.report(text, signal)`，消耗当前授权并将下一次回信限定为同一发起人、同一聊天。每次都复核权限，最后一条登记的通知处理完后调用 `reply.discard()` 关闭。不得用此通道直发待复核原文。

</details>

## 提示词

| 斜杠命令 | 用途 |
| --- | --- |
| [`/setup-flake`](prompts/setup-flake.md) | 用 `flake.nix` 和 `.envrc` 配置 Nix 开发环境。 |
| [`/tune-pi-context`](prompts/tune-pi-context.md) | 配置 Pi 的上下文上限和 codemode。 |
| [`/reduce-architecture-entropy`](prompts/khazix/reduce-architecture-entropy.md) | 分步重构，每次改动都验证行为。 |
| [`/audit-agent-context`](prompts/poteto/audit-agent-context.md) | 审查给 Agent 的指令，把可自动检查的规则移入代码或测试。 |
| [`/bro`](prompts/poteto/bro.md) | 让 Pi 不用术语，把上一条回复说得简单明白。 |
| [`/in-your-own-words`](prompts/poteto/in-your-own-words.md) | 让 Pi 用自己的话复述你的目标和想解决的问题。 |
| [`/reframe`](prompts/poteto/reframe.md) | 用领域术语重写需求描述。 |
| [`/sharpen`](prompts/poteto/sharpen.md) | 在不扩大范围的前提下，细化任务和验收标准。 |

<details>
<summary>本地开发</summary>

```sh
git clone --recurse-submodules https://github.com/norepfy/pi-buff.git && cd pi-buff
# 已有仓库：git submodule update --init --recursive
npm ci && npm test
node --test tests/skills/agent-delegation/*.test.mts
python3 -m unittest discover -s tests
(cd packages && npm ci && npm run typecheck && npm test)
npm run test:chrome --prefix packages  # 可选
```

更新扩展时先提交并推送子仓库分支，再更新主仓库指针。

</details>
