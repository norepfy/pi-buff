<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="../../assets/transcribe.svg" width="96" height="96" alt="transcribe"></a>
</p>

<h1 align="center">transcribe</h1>

<p align="center">
  <a href="README.md">English</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a> · <a href="SKILL.md">SKILL.md</a>
</p>

用豆包输入法把本地音视频转成中文文字稿。

**这是云端识别，不是离线转写。** 脚本会在本地提取音频并上传给豆包输入法。运行前须确认用户同意上传这份文件的音频，脚本本身不会弹出确认提示。

## 快速开始

需要 Python 3、FFmpeg 和 `libopus`。在终端运行：

```sh
npx pibuff --skill transcribe
```

在 Pi 中运行 `/reload`，然后说：

> 把 meeting.mp4 转成带时间戳的文字稿。我同意把这个文件的音频上传给豆包输入法。

输入须是包含 FFmpeg 可解码音轨的本地文件。首次使用时，脚本会从 [xifan2333/vinput-registry@dea73d6](https://github.com/xifan2333/vinput-registry/blob/dea73d6af8db5acc35d8e1afc7610f6943ba6eff/resources/providers/doubaoime/streaming/entry.py) 下载非官方适配器，校验 SHA-256 后才运行。音频逐段发送，速度接近实时。新任务默认每段 60 秒，相邻两段重叠 5 秒。

## 在技能目录运行

```sh
scripts/transcribe meeting.mp4 --timestamps --output notes.txt
```

- 不指定 `--output` 时，文字稿保存在原文件旁，名为 `meeting.txt`。终端显示进度。最终文件是 UTF-8 纯文本，不是字幕文件。`--timestamps` 添加的是分段的大致时间范围。请核对重叠处有无漏字或重复。
- 每完成一段就保存一次检查点，本例为 `notes.txt.checkpoint.json`。其中含有转写正文，请妥善保管。可用 `--checkpoint` 另选路径。
- 用同一素材和检查点重跑即可自动接续，沿用原分段计划，可以调整重试、发送速度和超时。遇到服务拒绝或限流，先暂停再续跑。全部分段完成后，文字稿丢失也能从检查点恢复，无需再次转码或上传。
- 源文件内容变化、续跑时解码出的音频不同、指定的分段参数冲突，或检查点损坏、版本不兼容时，脚本会停止。要保留校对稿，可指定原 `--checkpoint` 和新的 `--output`。仅在同意丢弃进度、重新上传并在成功后覆盖文字稿时使用 `--from-scratch`。
