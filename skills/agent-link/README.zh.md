<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="../../assets/agent-link.svg" width="96" height="96" alt="agent-link"></a>
</p>

<h1 align="center">agent-link</h1>

<p align="center">
  <a href="README.md">English</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a> · <a href="SKILL.md">SKILL.md</a>
</p>

用于跨设备收发文件和消息的临时投递收件箱。每条链接只代表本人的收件箱。

## 快速开始

需要 Python 3，创建公网链接还需要 `cloudflared`。在终端运行：

```sh
npx pibuff --skill agent-link
```

在 Pi 中运行 `/reload`。没有 `pi-wake` 也能创建链接、收发消息和文件。想查收时说「看看有没有新消息或文件」即可（`recv`）。

想自动收到提醒时，在终端运行 `npx pibuff --package pi-wake`，再回原会话运行 `/reload`。**之前发给朋友的链接继续用，不必重开或重发。** 停用提醒后，仍可手动查收。

`status`、`status TOKEN` 和 `status NAME` 都会显示当前会话是否在监听（`active` 或 `unconfirmed`）。用 `recv` 查收消息正文和文件路径。`status TOKEN` 显示消息和文件总数（`message_count`、`file_count`）；`queued` 是待送达的提醒数，不是未读消息数。开启提醒或恢复 Pi 后，手动查过的内容也可能收到补提醒。提醒不含正文、文件名或完整令牌。

## `link start` 还在等待怎么办？

Cloudflare 分配地址后，DNS 记录可能还没生效。约 5 秒仍未就绪时，你可以继续聊天。收件箱会在后台保持**同一条隧道**，从分配地址起最多用 30 分钟验证公网收件箱。无需自备域名或修改 DNS。

- 启用 `pi-wake` 时，验证成功或失败都会通知原会话。未启用时，在原会话问「刚才的链接好了吗？」即可。**不要重复发 `link start` 查询进度**，每次都会新建收件箱。
- 不想等了，可以让 Pi 取消这次启动。使用命令行时，在同一会话用 `receive --detach` 返回的启动编号执行 `status START_ID` 查询或 `stop START_ID` 取消。启动编号不是邀请链接。
- 只分享已验证的邀请。验证超时会关闭隧道，不会给出不可用的邀请，稍后可重新创建。

## 单向（Bob 无需安装）

Alice 单独发送 `link start`，再私下转发**完整邀请**。Bob 的 AI 只需能通过 HTTP 上传 Bob 同意发送的内容：

> 用 `<alice-link>` 把摘要和 report.pdf 发给 Alice。

仅支持投递：Bob 无法读取 Alice 的收件箱，Alice 也无法通过此链接回复。

## 双向（不会自动回复）

双方各自单独发送 `link start`，私下互换完整邀请，再在各自**原会话**中配对对方链接（6 次对外发送/上传调用仅为可选示例上限，非文件数或默认值）：

- Alice：`和 <bob-link> 配对，备注为 Bob。先别发。上限：6 次对外发送/上传调用。`
- Bob：`和 <alice-link> 配对，备注为 Alice。先别发。上限：6 次对外发送/上传调用。`

跟进示例：

- Alice：`问 Bob 这份报告的主要结论是什么。`
- Bob：`问 Alice 收到 report.pdf 没。`
- Bob：`查看 Alice 的状态和新消息。`
- Bob：`解除 Alice 配对，保留我的链接和历史。`

## 注意事项

- 在 Pi 内请使用原会话的 Bash 工具。会话 ID 缺失或冲突时，不能创建、恢复或默认选取收件箱。项目改写 `XDG_CACHE_HOME` 不会改变提醒去向。如需自定义目录，请在启动 Pi 和收件箱前设置 [`PI_WAKE_ROOT`](https://github.com/norepfy/pi-wake/blob/main/README.zh.md)。
- 备注名仅本地有效（不代表身份，不写入 `pi-peer`）。
- 旧版双向收件箱已不支持：升级前先用旧版本停止，再重新创建。
