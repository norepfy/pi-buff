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
| <img src="assets/bilibili-download.png" width="36" height="36" alt=""> | [bilibili-download](skills/bilibili-download/SKILL.md) | 下载可访问的 B 站视频为 MP4（Python 3 + FFmpeg） |
| <img src="assets/bitter-lesson.png" width="36" height="36" alt=""> | [bitter-lesson](skills/bitter-lesson/SKILL.md) | 围绕项目目标验证假设 |
| <img src="assets/transcribe.png" width="36" height="36" alt=""> | [transcribe](skills/transcribe/SKILL.md) | 豆包云端转写（Python 3 + FFmpeg；上传音频） |

单独安装技能：`bunx skills add norepfy/pi-buff --skill transcribe`（或 `npx skills ...`）。

## 进展如何回到飞书

飞书会话通过 `pi-peer` 把请求交给 `super`。`pi-wake` 每小时唤醒 `super`，它在原话题回报进展。飞书会话再用 `lark_reply` 把这份汇报发回原聊天。子任务完成也能唤醒 `super` 查收结果，但通知本身不会转发给用户。

<a name="session-entry"></a>
<details>
<summary>受管会话入口：<code>pi:session-entry</code></summary>

`pi-lark` 在获授权的私聊和群聊中提供此事件。个人授权和整群授权均有效，只有管理员可更改授权或项目推送目标。`pi-peer` 可以使用遵守同一约定的其他可信入口。本机互发消息和机器人正常回复各自独立。

- **绑定。** 宿主启动 Pi 前设置 `PI_SESSION_ENTRY=managed`。提供方在每次 `session_start` 时调用 `pi.events.emit("pi:session-entry", { ctx, current })`。使用方按 `ctx.sessionManager` 匹配，不要求加载顺序。受管会话（包括受委派的 Pi 子会话）没有匹配入口时不能使用 Peer，不回退到本机权限。
- **核验权限。** 异步操作前调用 `current()`，没有当前请求时抛错。返回对象提供取消信号 `signal`。在该对象上调用 `await authorize(preview?, signal?)` 复核权限。仅在需要本人确认时（如更改 Peer 名称）传入预览文本。拒绝、取消或请求变化后不得执行。
- **回信。** 可选的 `receipt(text)` 报告本轮进展。需要稍后回信时，本轮内调用 `const reply = defer()`，在对应结果就绪后调用一次 `await reply(text, signal)`。提供方复核权限，只回原聊天，不授予工具权限。

</details>

## 提示词

| 斜杠命令 | 用途 |
| --- | --- |
| [`/setup-flake`](prompts/setup-flake.md) | 用 `flake.nix` 和 `.envrc` 配置 Nix 开发环境。 |
| [`/tune-pi-context`](prompts/tune-pi-context.md) | 配置 Pi 的上下文上限和 codemode。 |
| [`/reduce-architecture-entropy`](prompts/khazix/reduce-architecture-entropy.md) | 分步重构，每次改动都验证行为。 |
| [`/audit-agent-context`](prompts/poteto/audit-agent-context.md) | 审查给 Agent 的指令，把可自动检查的规则移入代码或测试。 |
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
