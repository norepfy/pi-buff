<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="../../assets/bilibili-download.svg" width="96" height="96" alt="bilibili-download"></a>
</p>

<h1 align="center">bilibili-download</h1>

<p align="center">
  <a href="README.md">English</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a> · <a href="SKILL.md">SKILL.md</a>
</p>

把可访问的 B 站视频中的一个分 P 保存为本地 MP4。可用视频页链接、BV 号或 AV 号。

## 快速开始

需要 Python 3 和 FFmpeg。在终端运行：

```sh
npx pibuff --skill bilibili-download
```

在 Pi 中运行 `/reload`，然后说：

> 把这个 B 站视频的第 2 P 保存为 lesson.mp4：`<视频页链接>`

**先不带 Cookie 试。** 脚本不会自动查找登录态，默认不读标准输入，也不会绕过登录、会员、地区或播放限制。不要把 Cookie 或带签名的媒体地址写进聊天、命令、日志或仓库。

## 在技能目录运行

把 `VIDEO_URL` 换成视频页链接：

```sh
scripts/bilibili-download 'VIDEO_URL' --page 2 --quality 64 --output lesson.mp4 --json
```

- `--page` 优先于链接中的 `p` 参数，都没指定时下载第 1 P。`--quality 64` 请求 720p（默认值），实际清晰度可能不同。
- 所选分 P 必须是**单段渐进式 MP4**。如果只有 DASH，可尝试降低清晰度。音视频分离或有多段时，请用能合并它们的工具。
- `--output-dir` 默认为 `~/Downloads`。`--output` 指定完整输出路径，取代目录和自动生成的文件名。脚本检查大小和 MP4 结构，并完整解码视频和随附音轨后才保存。默认不覆盖已有文件，除非指定 `--force`。
- `--json` 用单行 JSON 输出结果或错误。成功时包含路径、实际清晰度、大小和耗时。退出码非零表示失败。

## 可选：使用账号权限

如果你的账号有访问权限，可以自行运行脚本并指定 `--cookie-stdin`。请使用写完即关闭的管道，或从仓库外仅自己可读的文件重定向输入。脚本拒绝从终端读取。即使在管道的发送端，也不要把 Cookie 写进命令。

```sh
scripts/bilibili-download 'VIDEO_URL' --cookie-stdin --json < /private/path/cookie.txt
```

只提供 Cookie 请求头的值：一行用分号分隔的 `name=value`，仅限可打印 ASCII 字符，不含 `Cookie:` 前缀。上限为 8192 字节，包含可选的行尾 LF 或 CRLF。Cookie 只发给 B 站查询分 P 和播放地址的两个播放器 API，不随重定向或媒体请求发送。
