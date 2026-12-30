import contextlib
import json
import importlib.machinery
import importlib.util
import io
import os
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path
from unittest.mock import patch

script = Path(__file__).resolve().parents[3] / "skills/transcribe/scripts/transcribe"
loader = importlib.machinery.SourceFileLoader("transcribe", str(script))
spec = importlib.util.spec_from_loader(loader.name, loader)
module = importlib.util.module_from_spec(spec)
loader.exec_module(module)


class ProviderDownloadTests(unittest.TestCase):
    def test_pinned_download_and_cache(self):
        data = b"# synthetic provider\n"
        with tempfile.TemporaryDirectory() as directory, patch.object(
            module, "PROVIDER_SHA256", module.hashlib.sha256(data).hexdigest()
        ), patch.object(module.urllib.request, "urlopen", return_value=io.BytesIO(data)) as get:
            path = Path(directory) / "provider.py"
            self.assertEqual(module.provider_path(path, False), path)
            self.assertEqual(path.read_bytes(), data)
            self.assertEqual(module.provider_path(path, False), path)
            get.assert_called_once()
            get.return_value = io.BytesIO(b"changed")
            with self.assertRaisesRegex(module.TranscriptionError, "SHA-256 mismatch"):
                module.provider_path(path, True)
            self.assertEqual(path.read_bytes(), data)


class OverlapTests(unittest.TestCase):
    def test_removes_repeated_boundary_despite_punctuation(self):
        previous = "我们先把鸡肉放进锅里，然后加入葱姜蒜。"
        current = "然后加入葱姜蒜，再翻炒两分钟。"
        self.assertEqual(module.trim_overlap(previous, current), "再翻炒两分钟。")

    def test_keeps_unmatched_text(self):
        self.assertEqual(module.trim_overlap("油热之后放入鸡肉。", "准备适量的辣椒。"), "准备适量的辣椒。")

    def test_similar_segments_keep_corrections(self):
        for first, second in [
            ("我认为这份报告符合验收条件，建议立即发布。", "我认为这份报告不符合验收条件，不建议立即发布。"),
            ("The total is 12.50 dollars.", "The total is 1250 dollars."),
        ]:
            with self.subTest(second=second):
                self.assertEqual(module.trim_overlap(first, second), second)


class FfmpegTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "requires local ffmpeg and ffprobe")
    def test_incomplete_audio_is_rejected_even_on_successful_decode(self):
        with tempfile.TemporaryDirectory() as directory:
            for ext, options in (("m4a", ["-c:a", "aac", "-movflags", "+faststart"]), ("mkv", ["-c:a", "pcm_s16le"])):
                with self.subTest(ext=ext):
                    media = Path(directory) / f"silence.{ext}"
                    subprocess.run(
                        ["ffmpeg", "-v", "error", "-f", "s16le", "-ar", "16000", "-ac", "1", "-i", "pipe:0", *options, media],
                        input=bytes(120 * module.PCM_BYTES_PER_SECOND), check=True, timeout=10,
                    )
                    pcm = module.extract_pcm(media, "ffmpeg")
                    self.assertAlmostEqual(len(pcm) / module.PCM_BYTES_PER_SECOND, 120, delta=0.1)
                    data = bytearray(media.read_bytes())
                    if ext == "m4a":
                        # Keep the faststart index intact; cut only the media payload in half.
                        del data[(data.index(b"mdat") + 4 + len(data)) // 2:]
                    else:
                        third = len(data) // 3
                        data[third:2 * third] = bytes(third)
                    media.write_bytes(data)
                    with self.assertRaises(module.TranscriptionError):
                        module.extract_pcm(media, "ffmpeg")

    def test_duration_check_does_not_depend_on_decode_errors(self):
        pcm = bytes(module.PCM_BYTES_PER_SECOND)
        with patch.object(module.subprocess, "Popen") as ffmpeg, patch.object(module.subprocess, "run") as probe:
            ffmpeg.return_value.returncode = 0
            ffmpeg.return_value.communicate.return_value = pcm, b""
            probe.return_value.stdout = b'{"streams":[{"duration":"10"}]}'
            with self.assertRaises(module.TranscriptionError):
                module.extract_pcm(Path("media"), "ffmpeg")
            # A longer video is not evidence of missing audio.
            probe.return_value.stdout = b'{"streams":[{"duration":"1.02"}],"format":{"duration":"10"}}'
            ffmpeg.return_value.communicate.return_value = pcm, b"[warning] Guessed Channel Layout: mono"
            self.assertEqual(module.extract_pcm(Path("media"), "ffmpeg"), pcm)

    def test_premature_eof_is_rejected_without_duration(self):
        with patch.object(module.subprocess, "Popen") as ffmpeg, patch.object(module, "probe_audio_duration", return_value=None):
            ffmpeg.return_value.returncode = 0
            ffmpeg.return_value.communicate.return_value = b"pcm", b"[warning] File ended prematurely"
            with self.assertRaisesRegex(module.TranscriptionError, "truncation"):
                module.extract_pcm(Path("media"), "ffmpeg")

    def test_extract_pcm_reaps_mock_ffmpeg(self):
        with tempfile.TemporaryDirectory() as directory:
            ffmpeg = Path(directory) / "ffmpeg"
            ffmpeg.write_text("#!/usr/bin/env python3\nimport sys\nsys.stdout.buffer.write(b'pcm')\n", encoding="utf-8")
            ffmpeg.chmod(0o755)
            video = Path(directory) / "video.mp4"
            video.write_bytes(b"not used")
            stdout = io.StringIO()
            with patch.object(module.subprocess, "run", side_effect=FileNotFoundError()), contextlib.redirect_stdout(stdout):
                self.assertEqual(module.extract_pcm(video, str(ffmpeg), timeout=2), b"pcm")
            self.assertIn("no reliable source duration", stdout.getvalue())


class ProviderProcessTests(unittest.TestCase):
    def write_provider(self, directory: str, source: str) -> Path:
        path = Path(directory) / "provider.py"
        path.write_text(textwrap.dedent(source), encoding="utf-8")
        return path

    def test_clean_exit_before_audio_finishes_is_not_a_completed_segment(self):
        with tempfile.TemporaryDirectory() as directory:
            provider = self.write_provider(directory, """
                import sys
                print('{"type":"session_started"}', flush=True)
                sys.stdin.readline()
                print('{"type":"final","text":"partial"}', flush=True)
            """)
            with self.assertRaises(module.TranscriptionError):
                module.transcribe_segment(
                    b"x" * module.PCM_BYTES_PER_SECOND * 2, provider, None, 1, 2, 1, completion_timeout=2
                )

    def test_provider_error_after_finish_overrides_final_even_on_exit_zero(self):
        with tempfile.TemporaryDirectory() as directory:
            provider = self.write_provider(
                directory,
                """
                import json, sys
                print('{"type":"session_started"}', flush=True)
                for line in sys.stdin:
                    if json.loads(line)["type"] == "finish":
                        print('{"type":"final","text":"partial"}')
                        print('{"type":"error","error":{"status_code":429,"message":"rate limit"}}')
                        break
                """,
            )
            with self.assertRaisesRegex(module.ProviderRejection, "429.*rate limit"):
                module.transcribe_segment(b"pcm", provider, None, 1, 2, 1, completion_timeout=2)

    def test_provider_error_interrupts_live_stream_without_waiting_for_exit(self):
        with tempfile.TemporaryDirectory() as directory:
            provider = self.write_provider(
                directory,
                """
                import sys, time
                print('{"type":"session_started"}', flush=True)
                sys.stdin.readline()
                print('{"type":"error","message":"HTTP 403"}', flush=True)
                time.sleep(10)
                """,
            )
            with self.assertRaisesRegex(module.ProviderRejection, "HTTP 403"):
                module.transcribe_segment(
                    b"\0" * (3 * module.PCM_BYTES_PER_SECOND), provider, None, 1, 2, 1, feed_timeout=1
                )

    def test_diagnostics_and_non_status_numbers_do_not_pause_retries(self):
        with tempfile.TemporaryDirectory() as directory:
            provider = self.write_provider(directory, """
                import sys
                print('debug: status HTTP 429 from an earlier session', file=sys.stderr, flush=True)
                print('{"type":"error","code":"transient","message":"socket closed after 403 bytes"}', flush=True)
            """)
            with self.assertRaisesRegex(module.TranscriptionError, "403 bytes") as caught:
                module.transcribe_segment(b"pcm", provider, None, 1, 2, 1)
            self.assertNotIsInstance(caught.exception, module.ProviderRejection)

    def test_main_drains_provider_stderr_and_writes_transcript_file_and_progress(self):
        with tempfile.TemporaryDirectory() as directory:
            provider = self.write_provider(
                directory,
                """
                import json
                import sys

                print(json.dumps({"type": "session_started"}), flush=True)
                for line in sys.stdin:
                    print("x" * 200000, file=sys.stderr, flush=True)
                    if json.loads(line).get("type") == "finish":
                        print(json.dumps({"type": "final", "text": "测试文本"}), flush=True)
                        break
                """,
            )
            video = Path(directory) / "video.mp4"
            output = Path(directory) / "video.txt"
            video.write_bytes(b"not used")
            stdout = io.StringIO()
            stderr = io.StringIO()
            argv = [str(script), str(video), "--retries", "0"]
            with (
                patch.object(module, "DEFAULT_PROVIDER_PATH", provider),
                patch.object(module, "provider_path", return_value=provider),
                patch.object(module, "resolve_ffmpeg", return_value="mock-ffmpeg"),
                patch.object(module, "resolve_libopus", return_value="mock-libopus"),
                patch.object(module, "extract_pcm", return_value=bytes(3200)),
                patch.object(sys, "argv", argv),
                contextlib.redirect_stdout(stdout),
                contextlib.redirect_stderr(stderr),
            ):
                result = module.main()
            transcript = output.read_text(encoding="utf-8")
        self.assertEqual(result, 0)
        self.assertIn(str(output), stdout.getvalue())
        self.assertIn("1/1", stdout.getvalue())
        self.assertNotIn("测试文本", stdout.getvalue())
        self.assertEqual(transcript, "测试文本\n")
        self.assertEqual(stderr.getvalue(), "")

    def test_audio_feed_has_a_deadline(self):
        with tempfile.TemporaryDirectory() as directory:
            provider = self.write_provider(
                directory,
                """
                import json
                import sys
                import time

                print(json.dumps({"type": "session_started"}), flush=True)
                time.sleep(10)
                """,
            )
            with self.assertRaisesRegex(module.TranscriptionError, "Timed out sending audio to Doubao"):
                module.transcribe_segment(
                    b"\\0" * module.PCM_BYTES_PER_SECOND,
                    provider,
                    None,
                    finish_grace=1,
                    session_timeout=2,
                    pace_factor=1,
                    feed_timeout=0.2,
                    completion_timeout=1,
                )


class CheckpointTests(unittest.TestCase):
    def test_redo_requires_explicit_option(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            output.write_text("校对稿")
            result, _, _, calls = self.invoke_main(directory, output, [])
            self.assertEqual((result, calls), (1, 0))
            with self.assertRaises(SystemExit):
                self.invoke_main(directory, output, [], ("--from",))
            self.assertEqual(output.read_text(), "校对稿")

    def invoke_main(self, directory, output, side_effect, extra=(), *, extract=None, use_defaults=False):
        provider = Path(directory) / "provider.py"
        video = Path(directory) / "video.mp4"
        if not video.exists():
            video.write_bytes(b"stable source")
        stdout = io.StringIO()
        stderr = io.StringIO()
        argv = [str(script), str(video), "--output", str(output), "--retries", "0", "--ffmpeg", sys.executable]
        if not use_defaults:
            argv.extend(["--segment-seconds", "10", "--jitter-seconds", "0", "--overlap-seconds", "2"])
        argv.extend(extra)
        with (
            patch.object(module, "DEFAULT_PROVIDER_PATH", provider),
            patch.object(module, "provider_path", return_value=provider) as provider_path,
            patch.object(module, "resolve_libopus", return_value="mock-libopus"),
            patch.object(module, "extract_pcm", side_effect=extract, return_value=b"\0" * (24 * module.PCM_BYTES_PER_SECOND)),
            patch.object(module, "transcribe_segment", side_effect=side_effect) as transcribe,
            patch.object(module.time, "sleep") as sleep,
            patch.object(sys, "argv", argv),
            contextlib.redirect_stdout(stdout),
            contextlib.redirect_stderr(stderr),
        ):
            result = module.main()
        self.delays = [call.args[0] for call in sleep.call_args_list]
        self.provider_calls = provider_path.call_count
        self.sent = [call.args[0] for call in transcribe.call_args_list]
        return result, stdout.getvalue(), stderr.getvalue(), transcribe.call_count

    def test_nonfinite_options_never_send_audio(self):
        for flag in ("--ffmpeg-timeout", "--finish-grace", "--pace-factor",
                     "--retry-backoff-seconds", "--retry-backoff-max-seconds"):
            for value in ("nan", "inf"):
                with self.subTest(flag=flag, value=value), tempfile.TemporaryDirectory() as d:
                    output = Path(d) / "draft.txt"
                    result, _, _, calls = self.invoke_main(d, output, ["a", "b", "c"], (flag, value))
                    self.assertEqual((result, calls), (1, 0))
                    self.assertFalse(output.exists())

    def test_busy_provider_refuses_a_second_job_without_changing_files(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            with patch.object(module, "DEFAULT_PROVIDER_PATH", Path(directory) / "provider.py"):
                with module.acquire_provider_lock():
                    result, _, error, calls = self.invoke_main(directory, output, [])
                    self.assertEqual((result, calls), (1, 0))
                    self.assertIn("concurrent transcription", error)
                    self.assertFalse(output.exists())
                    self.assertFalse(output.with_suffix(".txt.checkpoint.json").exists())
                with module.acquire_provider_lock():
                    pass

    def test_from_scratch_preserves_old_output_until_successful_resume(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            output.write_text("校对稿")
            checkpoint = Path(str(output) + ".checkpoint.json")
            checkpoint.write_text("old checkpoint")
            result, _, error, calls = self.invoke_main(
                directory, output, [], ("--from-scratch", "--ffmpeg", str(Path(directory) / "missing"))
            )
            self.assertEqual((result, calls), (1, 0))
            self.assertIn("ffmpeg not found", error)
            self.assertEqual(output.read_text(), "校对稿")
            self.assertEqual(checkpoint.read_text(), "old checkpoint")

            result, _, _, _ = self.invoke_main(directory, output, ["一", KeyboardInterrupt()], ("--from-scratch",))
            self.assertEqual(result, 130)
            self.assertEqual(output.read_text(), "校对稿")
            result, _, _, calls = self.invoke_main(directory, output, ["二", "三"])
            self.assertEqual((result, calls), (0, 2))
            self.assertEqual(output.read_text(), "一\n\n二\n\n三\n")

    def test_edit_during_staging_is_not_overwritten(self):
        for redo in [False, True]:
            with self.subTest(redo=redo), tempfile.TemporaryDirectory() as directory:
                output = Path(directory) / "video.txt"
                if redo:
                    output.write_text("旧稿")
                make_temp = module.tempfile.mkstemp

                def edit_after_creation(*args, **kwargs):
                    result = make_temp(*args, **kwargs)
                    if kwargs["prefix"] == "video.txt.":
                        output.write_text("正在编辑")
                    return result

                with patch.object(module.tempfile, "mkstemp", side_effect=edit_after_creation):
                    result, _, _, _ = self.invoke_main(
                        directory, output, ["一", "二", "三"], ("--from-scratch",) if redo else ()
                    )
                self.assertEqual(result, 1)
                self.assertEqual(output.read_text(), "正在编辑")
                self.assertFalse(list(Path(directory).glob("*.part")))

    def test_failed_final_replace_can_resume_without_redoing_audio(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            output.write_text("旧稿")
            replace = module.os.replace

            def fail_publication(source, dest):
                if dest == output:
                    raise OSError("disk full")
                replace(source, dest)

            with patch.object(module.os, "replace", side_effect=fail_publication):
                result, _, error, _ = self.invoke_main(directory, output, ["一", "二", "三"], ("--from-scratch",))
            self.assertEqual(result, 1)
            self.assertIn("disk full", error)
            self.assertEqual(output.read_text(), "旧稿")
            self.assertFalse(list(Path(directory).glob("*.part")))
            result, _, _, calls = self.invoke_main(directory, output, [])
            self.assertEqual((result, calls), (0, 0))
            self.assertEqual(output.read_text(), "一\n\n二\n\n三\n")

    def test_input_output_and_checkpoint_must_be_distinct(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            video = root / "video.mp4"
            video.write_bytes(b"source")
            output = root / "video.txt"
            output.write_bytes(b"old")
            alias = root / "link"
            alias.symlink_to(video)
            hard = root / "hard"
            hard.hardlink_to(output)
            missing = root / "new.txt"
            for dest, checkpoint in (
                (video, root / "cp"), (alias, root / "cp"), (output, video),
                (output, alias), (output, hard), (missing, root / "sub" / ".." / missing.name),
            ):
                with self.subTest(output=dest, checkpoint=checkpoint):
                    result, _, error, calls = self.invoke_main(
                        directory, dest, ["一", "二", "三"], ("--from-scratch", "--checkpoint", str(checkpoint))
                    )
                    self.assertEqual((result, calls), (1, 0))
                    self.assertIn("paths", error)
                    self.assertEqual(video.read_bytes(), b"source")
                    self.assertEqual(output.read_bytes(), b"old")
                    self.assertTrue(alias.is_symlink())
                    self.assertTrue(hard.samefile(output))
                    self.assertFalse(missing.exists())

    def test_completed_rerun_protects_edits_and_can_restore_missing_output(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            self.assertEqual(self.invoke_main(directory, output, ["一", "二", "三"])[0], 0)
            options = ("--ffmpeg", str(Path(directory) / "not-installed"), "--retries", "1")
            with patch.object(module.tempfile, "mkstemp", side_effect=AssertionError("unnecessary write")):
                result, _, _, calls = self.invoke_main(directory, output, [], options, use_defaults=True)
                self.assertEqual((result, calls, self.provider_calls), (0, 0, 0))
            output.write_text("人工修改")
            result, _, error, calls = self.invoke_main(directory, output, [])
            self.assertEqual((result, calls), (1, 0))
            self.assertIn("--from-scratch", error)
            self.assertEqual(output.read_text(), "人工修改")
            output.unlink()
            result, _, _, calls = self.invoke_main(directory, output, [], options, use_defaults=True)
            self.assertEqual((result, calls, self.provider_calls), (0, 0, 0))
            self.assertEqual(output.read_text(), "一\n\n二\n\n三\n")
            result, _, _, calls = self.invoke_main(directory, output, ["新稿"], ("--from-scratch",), use_defaults=True)
            self.assertEqual((result, calls), (0, 1))
            self.assertEqual(output.read_text(), "新稿\n")

    def test_interrupted_redo_does_not_authorize_overwriting_later_edits(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            output.write_text("旧稿")
            self.invoke_main(directory, output, ["一", KeyboardInterrupt()], ("--from-scratch",))
            output.write_text("人工修改")
            result, _, error, calls = self.invoke_main(directory, output, ["二", "三"])
            self.assertEqual((result, calls), (1, 0))
            self.assertIn("--from-scratch", error)
            self.assertEqual(output.read_text(), "人工修改")

    def test_redo_rechecks_output_before_publishing(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            output.write_text("旧稿")

            def edit_during_recognition(*args, **kwargs):
                output.write_text("同时校对")
                return "识别文字"

            result, _, error, _ = self.invoke_main(directory, output, edit_during_recognition, ("--from-scratch",))
            self.assertEqual(result, 1)
            self.assertIn(str(output), error)
            self.assertEqual(output.read_text(), "同时校对")

    def test_rejection_pauses_and_keeps_progress(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            result, _, error, calls = self.invoke_main(
                directory, output, ["一", module.ProviderRejection("HTTP 403")], ("--retries", "2")
            )
            self.assertEqual((result, calls, self.delays), (1, 2, []))
            self.assertIn("403", error)
            self.assertFalse(output.exists())
            result, _, _, calls = self.invoke_main(directory, output, ["二", "三"])
            self.assertEqual((result, calls), (0, 2))
            self.assertEqual(output.read_text(), "一\n\n二\n\n三\n")

    def test_rate_limit_error_fields(self):
        for reason in ("HTTP 403", "429", "Rate_Limited", "Too Many Requests", "触发限流", "请求过于频繁"):
            with self.subTest(reason=reason):
                self.assertTrue(module.provider_rejected({"type": "error", "message": reason}))

    def test_transient_diagnostic_with_429_retries_and_finishes(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            result, _, _, calls = self.invoke_main(
                directory, output, [module.TranscriptionError("socket closed after 429 bytes"), "一", "二", "三"],
                ("--retries", "1"),
            )
            self.assertEqual((result, calls), (0, 4))
            self.assertEqual(self.delays, [30])
            self.assertTrue(output.exists())

    def test_reports_coverage_empty_segments_and_overlap(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            result, stdout, _, _ = self.invoke_main(directory, output, ["第一段", "", "末段"])
            self.assertEqual(result, 0)
            self.assertIn("00:00:24", stdout)
            self.assertIn("3/3", stdout)
            self.assertIn("segment 2: no text", stdout)
            self.assertIn("boundaries", stdout)
            self.assertNotIn("第一段", stdout)

    def test_resume_skips_completed_segments_and_preserves_overlap_plan(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            first_result = self.invoke_main(
                directory,
                output,
                ["我们先把葱姜蒜加入锅中，然后加入葱姜蒜", module.TranscriptionError("第 2 段失败")],
            )
            self.assertEqual(first_result[0], 1)
            media = Path(directory) / "video.mp4"
            os.utime(media, (1, 1))
            second_result = self.invoke_main(
                directory, output,
                [module.TranscriptionError("temporary"), "然后加入葱姜蒜，再翻炒两分钟", "再翻炒两分钟，最后出锅"],
                ("--retries", "1", "--retry-backoff-seconds", "2", "--retry-backoff-max-seconds", "5",
                 "--pace-factor", "1.2", "--ffmpeg-timeout", "60", "--finish-grace", "8"),
                use_defaults=True,
            )
            self.assertEqual(self.delays, [2])
            self.assertEqual(second_result[0], 0)
            self.assertEqual(second_result[3], 3)
            self.assertEqual(
                output.read_text(encoding="utf-8"),
                "我们先把葱姜蒜加入锅中，然后加入葱姜蒜\n\n再翻炒两分钟\n\n最后出锅\n",
            )
            self.assertFalse(list(Path(directory).glob("*.part")))

    def test_resume_sends_exact_remaining_audio_and_keeps_timestamps(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            unit = module.PCM_BYTES_PER_SECOND
            audio = b"".join(bytes([i]) * unit for i in range(24))

            def extract(*args, **kwargs):
                return audio

            with patch.object(module.random, "randint", return_value=1):
                result, _, _, _ = self.invoke_main(
                    directory, output, ["首段", KeyboardInterrupt()],
                    ("--segment-seconds", "12", "--jitter-seconds", "2", "--timestamps"), extract=extract,
                )
            self.assertEqual(result, 130)
            self.assertEqual(self.sent[0], audio[:13 * unit])
            result, _, _, _ = self.invoke_main(directory, output, ["末段"], extract=extract, use_defaults=True)
            self.assertEqual(result, 0)
            self.assertEqual(self.sent, [audio[11 * unit:]])
            transcript = output.read_text()
            for value in ("首段", "末段", "00:00:11", "00:00:13", "00:00:24"):
                self.assertIn(value, transcript)

    def test_source_replaced_during_decode_is_not_sent_or_checkpointed(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            checkpoint = Path(str(output) + ".checkpoint.json")
            checkpoint.write_text("previous progress")

            def replace_during_decode(media, *args, **kwargs):
                replacement = media.with_name("other.mp4")
                replacement.write_bytes(b"other content")
                stamp = media.stat().st_mtime_ns
                os.utime(replacement, ns=(stamp, stamp))
                replacement.replace(media)
                return b"\0" * module.PCM_BYTES_PER_SECOND

            result, _, _, calls = self.invoke_main(
                directory, output, ["新素材"], ("--from-scratch",), extract=replace_during_decode
            )
            self.assertEqual((result, calls), (1, 0))
            self.assertEqual(checkpoint.read_text(), "previous progress")
            self.assertFalse(output.exists())

    def test_source_replaced_during_recognition_stops_before_next_send_or_publication(self):
        for change_at in (1, 3):
            with self.subTest(segment=change_at), tempfile.TemporaryDirectory() as directory:
                output = Path(directory) / "video.txt"
                output.write_text("校对稿")
                media = Path(directory) / "video.mp4"
                backup = Path(directory) / "original.mp4"
                segments = iter(range(1, 4))

                def recognize(*args, **kwargs):
                    if next(segments) == change_at:
                        replacement = Path(directory) / "other.mp4"
                        replacement.write_bytes(b"other content")
                        media.rename(backup)
                        replacement.replace(media)
                    return "旧素材"

                result, _, _, calls = self.invoke_main(directory, output, recognize, ("--from-scratch",))
                self.assertEqual((result, calls), (1, change_at))
                self.assertEqual(output.read_text(), "校对稿")
                result, _, _, calls = self.invoke_main(directory, output, [])
                self.assertEqual((result, calls), (1, 0))

                backup.replace(media)
                result, _, _, calls = self.invoke_main(directory, output, ["续写"] * 3)
                self.assertEqual((result, calls), (0, 3 - change_at))

    def test_unreadable_checkpoint_stops_before_sending_or_overwriting(self):
        for data in (b"[]", b"\xff", b"{"):
            with self.subTest(data=data), tempfile.TemporaryDirectory() as directory:
                output = Path(directory) / "video.txt"
                output.write_text("校对稿")
                checkpoint = output.with_suffix(".txt.checkpoint.json")
                checkpoint.write_bytes(data)
                result, _, error, calls = self.invoke_main(directory, output, [])
                self.assertEqual((result, calls), (1, 0))
                self.assertIn(str(checkpoint), error)
                self.assertEqual(checkpoint.read_bytes(), data)
                self.assertEqual(output.read_text(), "校对稿")

    def test_source_or_config_change_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            self.invoke_main(directory, output, ["首段", module.TranscriptionError("stop")])
            result, _stdout, stderr, calls = self.invoke_main(
                directory, output, [], extra=("--overlap-seconds", "1")
            )
            self.assertEqual(result, 1)
            self.assertEqual(calls, 0)
            self.assertIn("--overlap-seconds", stderr)

            result, _, error, calls = self.invoke_main(
                directory, output, [], extract=lambda *a, **kw: b"x" * (24 * module.PCM_BYTES_PER_SECOND)
            )
            self.assertEqual((result, calls, self.provider_calls), (1, 0, 0))
            self.assertIn("audio", error)
            video = Path(directory) / "video.mp4"
            stamp = video.stat().st_mtime_ns
            video.write_bytes(b"other content")
            os.utime(video, ns=(stamp, stamp))
            result, _stdout, stderr, calls = self.invoke_main(directory, output, [])
            self.assertEqual(result, 1)
            self.assertEqual(calls, 0)
            self.assertIn("source", stderr)

    def test_bounded_backoff_and_retry_exhaustion_keep_checkpoint(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            result, _, _, calls = self.invoke_main(
                directory,
                output,
                [module.TranscriptionError("temporary")] * 8,
                extra=("--retries", "7"),
            )
            self.assertEqual((result, calls), (1, 8))
            self.assertEqual(self.delays, [30, 60, 120, 240, 300, 300, 300])
            self.assertTrue(output.with_suffix(".txt.checkpoint.json").is_file())
            self.assertFalse(output.exists())

    def test_tampered_progress_is_not_used_or_replaced(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "video.txt"
            result, _, _, calls = self.invoke_main(directory, output, ["首段", KeyboardInterrupt()])
            self.assertEqual((result, calls), (130, 2))
            self.assertFalse(output.exists())
            checkpoint = Path(str(output) + ".checkpoint.json")
            data = json.loads(checkpoint.read_text())
            data["segments"][0] = "错误片段"
            damaged = json.dumps(data)
            checkpoint.write_text(damaged)
            result, _, error, calls = self.invoke_main(directory, output, [])
            self.assertEqual((result, calls, self.provider_calls), (1, 0, 0))
            self.assertIn(str(checkpoint), error)
            self.assertEqual(checkpoint.read_text(), damaged)
            self.assertFalse(output.exists())


class SegmentPlanTests(unittest.TestCase):
    def test_jittered_segments_cover_input_with_overlap(self):
        unit = module.PCM_BYTES_PER_SECOND
        plan = module.plan_segments(200 * unit, 60, 5, 5)
        self.assertEqual(plan[0][0], 0)
        self.assertEqual(plan[-1][1], 200 * unit)
        for start, end in plan[:-1]:
            self.assertTrue(55 * unit <= end - start <= 65 * unit)
        for previous, current in zip(plan, plan[1:]):
            self.assertEqual(previous[1] - current[0], 5 * unit)

    def test_zero_jitter_is_deterministic(self):
        unit = module.PCM_BYTES_PER_SECOND
        self.assertEqual(module.plan_segments(120 * unit, 60, 5, 0), [(0, 60 * unit), (55 * unit, 115 * unit), (110 * unit, 120 * unit)])


if __name__ == "__main__":
    unittest.main()
