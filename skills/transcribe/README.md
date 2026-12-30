<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="../../assets/transcribe.svg" width="96" height="96" alt="transcribe"></a>
</p>

<h1 align="center">transcribe</h1>

<p align="center">
  <a href="README.zh.md">简体中文</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a> · <a href="SKILL.md">SKILL.md</a>
</p>

Turn local audio or video into a Chinese text transcript with Doubao IME.

**This is cloud recognition, not offline transcription.** The script extracts audio locally and uploads it to Doubao IME. Confirm consent for this file before running it. The script itself does not prompt.

## Quick start

Install Python 3, FFmpeg and `libopus`. In your terminal, run:

```sh
npx pibuff --skill transcribe
```

Run `/reload` in Pi, then ask:

> Transcribe meeting.mp4 with timestamps. I agree to upload this file's audio to Doubao IME.

The input must be a local file with audio FFmpeg can decode. On first use, the script downloads the unofficial adapter from [xifan2333/vinput-registry@dea73d6](https://github.com/xifan2333/vinput-registry/blob/dea73d6af8db5acc35d8e1afc7610f6943ba6eff/resources/providers/doubaoime/streaming/entry.py) and verifies its SHA-256 before running it. Audio is sent one segment at a time, near real time. New runs default to 60-second segments with a 5-second overlap.

## From the skill directory

```sh
scripts/transcribe meeting.mp4 --timestamps --output notes.txt
```

- Without `--output`, the transcript goes next to the input as `meeting.txt`. The terminal shows progress. The final file is UTF-8 plain text, not a subtitle file. `--timestamps` adds approximate segment ranges. Check overlaps for missing or repeated words.
- Each completed segment is saved in `notes.txt.checkpoint.json` for this example. It contains transcript text; keep it private. Use `--checkpoint` to choose another path.
- Rerun with the same input and checkpoint to resume. The saved segment plan is reused; you can change retries, pacing and timeouts. If the service rejects or rate-limits requests, wait before resuming. A completed checkpoint can restore a missing transcript without decoding or uploading again.
- Changed source content, different decoded audio during resume, conflicting segment options and damaged or incompatible checkpoints stop the run. To keep an edited transcript, specify the existing `--checkpoint` and a new `--output`. Use `--from-scratch` only to discard progress, upload again and replace the transcript on success.
