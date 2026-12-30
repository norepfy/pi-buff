<p align="center">
  <a href="https://github.com/norepfy/pi-buff"><img src="../../assets/bilibili-download.svg" width="96" height="96" alt="bilibili-download"></a>
</p>

<h1 align="center">bilibili-download</h1>

<p align="center">
  <a href="README.zh.md">简体中文</a> · <a href="https://github.com/norepfy/pi-buff">pi-buff</a> · <a href="SKILL.md">SKILL.md</a>
</p>

Save one part of a Bilibili video as a local MP4. Use a Bilibili video URL, BV ID or AV number.

## Quick start

Install Python 3 and FFmpeg. In your terminal, run:

```sh
npx pibuff --skill bilibili-download
```

Run `/reload` in Pi, then ask:

> Save part 2 of this Bilibili video as lesson.mp4: `<video URL>`

**Start without cookies.** The script never looks up your login or reads stdin by default. It doesn't bypass login, membership, region or playback restrictions. Keep cookies and signed media URLs out of chat, commands, logs and the repository.

## From the skill directory

Replace `VIDEO_URL` with the video page URL:

```sh
scripts/bilibili-download 'VIDEO_URL' --page 2 --quality 64 --output lesson.mp4 --json
```

- `--page` overrides the URL's `p` parameter. Without either, the script downloads part 1. `--quality 64` requests 720p (the default); the actual quality may differ.
- Only **one progressive MP4 stream per part** is supported. For DASH-only video, try a lower quality. For separate tracks or multiple segments, use a tool that can merge them.
- `--output-dir` defaults to `~/Downloads`. `--output` overrides the directory and generated name. The script checks the size and MP4 structure, then decodes the full video and any audio before saving. It won't replace an existing file unless you pass `--force`.
- `--json` prints one line with the result or error. Success includes the path, actual quality, size and elapsed time. A nonzero exit code means failure.

## Optional account access

If your account has access, you can run the script yourself with `--cookie-stdin`. Use a pipe that closes after writing or redirect a private file outside the repository. Terminal input is refused. Never put the cookie in a command, even on the sending side of a pipe.

```sh
scripts/bilibili-download 'VIDEO_URL' --cookie-stdin --json < /private/path/cookie.txt
```

Provide just the Cookie header value: one line of semicolon-separated `name=value` pairs in printable ASCII, without the `Cookie:` prefix. The limit is 8192 bytes including any final LF or CRLF. Only the Bilibili player APIs for parts and playback URLs receive it, never redirects or media requests.
