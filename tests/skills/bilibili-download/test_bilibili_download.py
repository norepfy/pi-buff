import importlib.machinery
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr, redirect_stdout
from http.client import IncompleteRead
from pathlib import Path
from threading import Barrier
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler

script = Path(__file__).resolve().parents[3] / "skills/bilibili-download/scripts/bilibili-download"
loader = importlib.machinery.SourceFileLoader("bilibili_download", str(script))
spec = importlib.util.spec_from_loader(loader.name, loader)
module = importlib.util.module_from_spec(spec)
loader.exec_module(module)


class IdentifyVideoTests(unittest.TestCase):
    def test_identifies_bv_from_url(self):
        self.assertEqual(
            module.identify_video("https://www.bilibili.com/video/BV1Rkuw69EdC/?p=2"),
            ("bvid", "BV1Rkuw69EdC"),
        )

    def test_identifies_av_input(self):
        for value in ("av12345", "12345", "https://m.bilibili.com/video/AV12345?p=2"):
            with self.subTest(value=value):
                self.assertEqual(module.identify_video(value), ("aid", "12345"))

    def test_rejects_unrelated_links(self):
        for value in (
            "https://space.bilibili.com/12345",
            "https://example.com/12345",
            "https://www.bilibili.com/read/12345",
            "https://bilibili.com.example.com/video/av12345",
            "https://example.com/video/BV1Rkuw69EdC",
        ):
            with self.subTest(value=value), self.assertRaises(module.DownloadError):
                module.identify_video(value)


class FilenameTests(unittest.TestCase):
    def test_unsafe_title_is_one_filename(self):
        name = module.safe_filename('a/b:c*?"<>|', "fallback")
        self.assertIn("a", name)
        self.assertIn("b", name)
        self.assertNotRegex(name, r'[\\/:*?"<>|]')
        self.assertEqual(module.safe_filename(" .. ", "BV1test"), "BV1test")


def sample_mp4():
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "frame.mp4"
        subprocess.run([
            "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=s=32x32",
            "-frames:v", "1", "-c:v", "mpeg4", str(path),
        ], check=True)
        return path.read_bytes()


MARKER = "synthetic-private-marker"
COOKIE = f"demo={MARKER}; other=a=b"
MP4 = sample_mp4()
RANGE = f"bytes 0-{len(MP4) - 1}/{len(MP4)}"


class Response(io.BytesIO):
    def __init__(self, data=MP4, content_range=RANGE, status=206):
        super().__init__(data)
        self.status = status
        self.headers = {"Content-Range": content_range}


class DownloadTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        self.output = self.directory / "video.mp4"
        self.urls = ["https://cdn.example/primary", "https://cdn.example/backup"]
        self.entry = {"url": self.urls[0], "backup_url": self.urls[1:], "size": len(MP4)}
        self.media = MP4
        self.pages = [{"cid": 1, "part": "第一集"}, {"cid": 2, "part": "第二集"}]
        self.play = {"durl": [self.entry]}
        network = patch.object(module, "urlopen", side_effect=self.respond)
        self.urlopen = network.start()
        self.addCleanup(network.stop)
        sleep = patch.object(module.time, "sleep")
        sleep.start()
        self.addCleanup(sleep.stop)

    def respond(self, request, timeout):
        if request.host == "api.bilibili.com":
            data = self.pages if "/pagelist?" in request.full_url else self.play
            return Response(json.dumps({"code": 0, "data": data}).encode(), status=200)
        return Response(self.media, f"bytes 0-{len(self.media) - 1}/{len(self.media)}")

    def cli(self, *args, ok=False, as_json=True):
        stdout, stderr = io.StringIO(), io.StringIO()
        argv = [str(script)]
        if args:
            argv.extend(["--output-dir", str(self.directory), *args])
        if as_json:
            argv.append("--json")
        with patch.object(sys, "argv", argv), redirect_stdout(stdout), redirect_stderr(stderr):
            self.assertEqual(module.main(), 0 if ok else 1)
        self.assertNotIn(MARKER, stdout.getvalue() + stderr.getvalue())
        if not as_json:
            self.assertEqual(bool(stderr.getvalue()), not ok)
            return
        self.assertEqual(stderr.getvalue(), "")
        self.assertEqual(len(stdout.getvalue().splitlines()), 1)
        result = json.loads(stdout.getvalue())
        self.assertIs(result["ok"], ok)
        if not ok:
            self.assertTrue(result["error"])
        return result

    def test_specialized_major_brand_with_mp4_compatibility_is_accepted(self):
        # FFmpeg's MP4 has ISO/MP4 compatible brands after the minor version.
        self.media = MP4[:8] + b"MSNV" + MP4[12:]
        result = self.cli("av12345", "--output", str(self.output), ok=True)
        self.assertEqual(result["bytes"], len(self.media))
        self.assertEqual(self.output.read_bytes(), self.media)

    def download(self, urls=None, size=len(MP4), chunk_size=len(MP4)):
        module.download_parallel(urls or self.urls, self.output, size, "referer", 2, chunk_size, False)

    def test_invalid_page_never_defaults_to_first_but_explicit_page_wins(self):
        for query in ("p=no", "p=", "p", "p=0", "p=-1", "p=1&p=2", "p=1.5"):
            with self.subTest(query=query):
                self.assertIn("Part", self.cli("av12345?" + query)["error"])
                self.assertEqual(list(self.directory.iterdir()), [])
        self.urlopen.assert_not_called()
        result = self.cli("av12345?p=no", "--page", "2", ok=True)
        self.assertEqual((result["page"], result["cid"]), (2, 2))

    def test_single_flv_is_rejected_before_media_request(self):
        self.play["format"] = "flv"
        self.assertIn("MP4", self.cli("av12345")["error"])
        self.assertEqual(self.urlopen.call_count, 2)
        self.assertEqual(list(self.directory.iterdir()), [])

    def test_same_size_wrong_container_is_never_published(self):
        self.play["format"] = "mp4_720"
        self.output.write_bytes(b"original")
        for self.media in (
            b"FLV".ljust(len(MP4)), b"<html>".ljust(len(MP4)), MP4[:20] + bytes(len(MP4) - 20),
            MP4[:8] + b"qt  " + MP4[12:], MP4[:8] + b"3gp6" + MP4[12:],
            MP4.replace(b"isom", b"free").replace(b"iso2", b"free").replace(b"mp41", b"free"),
            MP4.replace(b"mdat", b"free"),
            MP4.replace(b"trak", b"free"),  # valid top-level boxes, no video track
        ):
            with self.subTest(media=self.media):
                self.assertIn("MP4", self.cli("av12345", "--output", str(self.output), "--force")["error"])
                self.assertEqual(self.output.read_bytes(), b"original")
                self.assertEqual(list(self.directory.iterdir()), [self.output])
        self.media = MP4
        self.cli("av12345", "--output", str(self.output), "--force", ok=True)
        self.assertEqual(self.output.read_bytes(), MP4)

    def test_late_packet_damage_never_replaces_a_good_download(self):
        source = self.directory / "source.mp4"
        subprocess.run([
            "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x64:r=25:d=4",
            "-f", "lavfi", "-i", "sine=duration=4", "-c:v", "mpeg4", "-c:a", "aac", source,
        ], check=True)
        original = self.media = source.read_bytes()
        self.entry["size"] = len(original)
        args = ("av12345", "--output", str(self.output))
        self.cli(*args, ok=True)
        self.assertEqual(self.output.read_bytes(), original)
        for stream in ("v", "a"):
            with self.subTest(stream=stream):
                packets = json.loads(subprocess.check_output([
                    "ffprobe", "-v", "error", "-select_streams", stream,
                    "-show_entries", "packet=pos,size", "-of", "json", source,
                ]))["packets"]
                self.assertGreaterEqual(len(packets), 100)
                damaged = bytearray(original)
                for packet in packets[-30:]:
                    pos, size = int(packet["pos"]), int(packet["size"])
                    damaged[pos:pos + size] = bytes(size)
                self.media = bytes(damaged)
                self.assertIn("MP4", self.cli(*args, "--force")["error"])
                self.assertEqual(self.output.read_bytes(), original)
                self.assertCountEqual(self.directory.iterdir(), [source, self.output])

    def test_av_referer_page_and_long_generated_filename(self):
        title = "分集" * 60
        self.pages[1]["part"] = title
        result = self.cli("av12345?p=1", "--page", "2", ok=True)
        self.assertEqual((result["cid"], result["title"], result["bytes"]), (2, title, len(MP4)))
        output = Path(result["output"])
        self.assertTrue(output.name.startswith("12345_02_分集"))
        self.assertTrue(output.name.endswith(".mp4"))
        self.assertLessEqual(len(output.name.encode()), 255)
        self.assertEqual(output.read_bytes(), MP4)
        for call in self.urlopen.call_args_list:
            self.assertEqual(call.args[0].get_header("Referer"), "https://www.bilibili.com/video/av12345/")

    def test_disconnect_during_read_retries_on_backup(self):
        for error in (ConnectionResetError(), IncompleteRead(b"a", 3)):
            response = Response()
            response.read = Mock(side_effect=error)
            self.urlopen.reset_mock()
            self.urlopen.side_effect = [response, Response()]
            self.download()
            self.assertEqual([c.args[0].full_url for c in self.urlopen.call_args_list], self.urls)
            self.assertEqual(self.output.read_bytes(), MP4)
            self.output.unlink()

    def test_rejects_inconsistent_range_or_body_size(self):
        for body, header in ((MP4, RANGE + "0"), (MP4, RANGE.split("/")[0] + "/*"), (MP4[:-1], RANGE), (MP4 + b'x', RANGE)):
            with self.subTest(header=header):
                self.urlopen.side_effect = lambda *a, **kw: Response(body, header)
                with self.assertRaises(module.DownloadError):
                    self.download()
                self.assertEqual(list(self.directory.iterdir()), [])

    def test_json_errors_hide_transport_details_and_clean_up(self):
        for error in (ConnectionResetError("private"), HTTPError(self.urls[0], 403, "private", {}, None)):
            with self.subTest(error=error):
                def fail_media(request, timeout):
                    if request.host == "cdn.example":
                        raise error
                    return self.respond(request, timeout)

                self.urlopen.side_effect = fail_media
                result = self.cli("av12345")
                self.assertNotIn("private", result["error"])
                if isinstance(error, HTTPError):
                    self.assertIn("403", result["error"])
                self.assertEqual(list(self.directory.iterdir()), [])

    def test_api_and_probe_retry_interruptions(self):
        pages = Response(json.dumps({"code": 0, "data": self.pages}).encode())
        play = Response(json.dumps({"code": 0, "data": {"durl": [{"url": self.urls[0]}]}}).encode())
        self.urlopen.side_effect = [
            ConnectionResetError(), pages, play,
            IncompleteRead(b""), Response(b"a", f"bytes 0-0/{len(MP4)}"), Response(),
        ]
        result = self.cli("https://www.bilibili.com/video/BV1Rkuw69EdC/?p=2", ok=True)
        self.assertEqual((result["page"], result["bytes"]), (2, len(MP4)))
        self.assertEqual(self.urlopen.call_args_list[4].args[0].get_header("Range"), "bytes=0-0")

    def test_api_failures_never_echo_private_details(self):
        pages = {"code": 0, "data": self.pages}
        denial = {"code": -101, "message": "Cookie: demo=private https://cdn.example/media?sign=private"}
        for replies in ([denial], [pages, denial]):
            with self.subTest(requests=len(replies)):
                self.urlopen.reset_mock()
                self.urlopen.side_effect = [Response(json.dumps(reply).encode()) for reply in replies]
                error = self.cli("av12345")["error"]
                self.assertIn("-101", error)
                self.assertNotIn("private", error)
                self.assertEqual(self.urlopen.call_count, len(replies))
                self.assertEqual(list(self.directory.iterdir()), [])

    def test_denial_stops_queued_chunks(self):
        self.urlopen.side_effect = HTTPError(self.urls[0], 403, "denied", {}, None)
        with self.assertRaisesRegex(module.DownloadError, "403"):
            self.download([self.urls[0]], size=400, chunk_size=48)
        self.assertLessEqual(self.urlopen.call_count, 2)

    @unittest.skipIf(module.os.name == "nt", "Windows uses rename")
    def test_no_hardlinks_fails_before_media_transfer(self):
        with patch.object(module.os, "link", side_effect=PermissionError()):
            self.assertIn("hard links", self.cli("av12345")["error"])
        self.assertEqual(self.urlopen.call_count, 2)
        self.assertEqual(list(self.directory.iterdir()), [])

    def test_write_failure_is_not_retried_or_published(self):
        self.output.write_bytes(b"original")
        with patch.object(Path, "open", side_effect=PermissionError("denied")):
            self.cli("12345", "--output", str(self.output), "--force")
        self.assertEqual(self.urlopen.call_count, 3)
        self.assertEqual(self.output.read_bytes(), b"original")
        self.assertEqual(list(self.directory.iterdir()), [self.output])

    def test_json_filesystem_bad_api_and_argument_errors(self):
        with patch.object(Path, "mkdir", side_effect=PermissionError("denied")):
            self.cli("av12345")
        self.output.mkdir()
        self.cli("av12345", "--output", str(self.output), "--force")
        self.assertEqual(list(self.directory.iterdir()), [self.output])
        self.entry["size"] = "bad size"
        self.cli("av12345")
        self.cli("av12345", "--workers", "bad")

    def test_rejects_unsupported_streams_without_media_requests(self):
        for self.play in ({"dash": {"video": [{}]}}, {"durl": [self.entry, self.entry]}):
            self.urlopen.reset_mock()
            self.assertIn("ffmpeg", self.cli("av12345")["error"])
            self.assertEqual(self.urlopen.call_count, 2)

    def test_late_destination_is_preserved_unless_forced(self):
        def create_destination(*args, **kwargs):
            self.output.write_bytes(b"other")
            return Response()

        self.urlopen.side_effect = create_destination
        with self.assertRaises(module.DownloadError):
            self.download()
        self.assertEqual(self.output.read_bytes(), b"other")
        self.urlopen.side_effect = self.respond
        self.cli("12345", "--output", str(self.output), "--force", ok=True)
        self.assertEqual(self.output.read_bytes(), MP4)
        self.assertEqual(list(self.directory.iterdir()), [self.output])

    def test_concurrent_writers_publish_only_one_complete_file(self):
        barrier = Barrier(4, timeout=5)
        chunk_size = (len(MP4) + 1) // 2
        streams = {self.urls[0]: MP4, self.urls[1]: MP4.replace(b"isom", b"mp42")}

        def concurrent_read(request, timeout):
            barrier.wait()
            start = int(request.get_header("Range").split("=")[1].split("-")[0])
            end = min(start + chunk_size, len(MP4))
            return Response(streams[request.full_url][start:end], f"bytes {start}-{end - 1}/{len(MP4)}")

        self.urlopen.side_effect = concurrent_read
        with ThreadPoolExecutor(max_workers=2) as pool:
            writers = [pool.submit(self.download, [url], len(MP4), chunk_size) for url in self.urls]
        outcomes = [writer.exception() for writer in writers]
        self.assertEqual(outcomes.count(None), 1)
        self.assertIsInstance(next(e for e in outcomes if e), module.DownloadError)
        winner = self.urls[outcomes.index(None)]
        self.assertEqual(self.output.read_bytes(), streams[winner])
        self.assertEqual(list(self.directory.iterdir()), [self.output])

    def test_default_ignores_stdin_and_environment(self):
        with tempfile.TemporaryFile("w+") as source, patch.object(sys, "stdin", source), \
                patch.dict(os.environ, {"BILIBILI_COOKIE": COOKIE}):
            source.write(COOKIE)
            source.seek(0)
            self.cli("12345", ok=True)
            self.assertEqual(source.tell(), 0)
        for call in self.urlopen.call_args_list:
            self.assertIsNone(call.args[0].get_header("Cookie"))

    def test_bad_arguments_neither_read_nor_echo(self):
        with tempfile.TemporaryFile("w+") as source, patch.object(sys, "stdin", source):
            source.write(COOKIE)
            source.seek(0)
            for args in (
                (), ("--cookie-stdin",), ("12345", "--cookie"), ("12345", "--cookie-s"),
                ("12345", "--cookie", COOKIE), ("12345", "--cookie=" + COOKIE),
                ("12345", "--cookie-stdin=" + COOKIE), ("12345", "--cookie-stdin", COOKIE),
                ("12345", "--workers", COOKIE),
            ):
                for as_json in (True, False):
                    self.cli(*args, as_json=as_json)
                    self.assertEqual(source.tell(), 0)
        self.urlopen.assert_not_called()

    def test_empty_pair_value_and_optional_trailing_separator(self):
        with tempfile.TemporaryFile("w+") as source, patch.object(sys, "stdin", source):
            source.write(f"empty=; {COOKIE}; \n")
            source.seek(0)
            self.cli("12345", "--cookie-stdin", ok=True)
        self.assertEqual(self.urlopen.call_args_list[0].args[0].get_header("Cookie"), f"empty=; {COOKIE}")

    def test_invalid_cookie_never_sent_or_echoed(self):
        data = COOKIE.encode()
        for raw in (
            b"", b" \n", b"\n", MARKER.encode(), b"Cookie: " + data, data + b"\n\n",
            data + b"\r\nextra=1", data + b"\rX", data + b"\0", data + b"\xff",
            b";", b"=no-name", data + b";; next=1", data.ljust(8193, b"x"),
        ):
            with tempfile.TemporaryFile("w+") as source, patch.object(sys, "stdin", source):
                source.buffer.write(raw)
                for as_json in (True, False):
                    source.seek(0)
                    self.cli("12345", "--cookie-stdin", as_json=as_json)
        self.urlopen.assert_not_called()

    def test_cookie_read_failure_and_non_file_input(self):
        with open(os.devnull) as device, patch.object(sys, "stdin", device):
            with patch.object(device.buffer, "read", side_effect=AssertionError("read device")):
                self.cli("12345", "--cookie-stdin")
        with tempfile.TemporaryFile("w+") as source, patch.object(sys, "stdin", source):
            with patch.object(source.buffer, "read", side_effect=OSError(5, MARKER)):
                self.cli("12345", "--cookie-stdin")
                self.cli("12345", "--cookie-stdin", as_json=False)
        self.urlopen.assert_not_called()

    def test_redirected_cookie_api_and_transport_errors_are_safe(self):
        with tempfile.TemporaryFile("w+") as source, patch.object(sys, "stdin", source):
            source.write(COOKIE)
            for as_json in (True, False):
                for failure in (
                    Response(json.dumps({"code": -101, "message": COOKIE}).encode()),
                    HTTPError(self.urls[0], 403, COOKIE, {}, None),
                ):
                    self.urlopen.side_effect = [failure]
                    source.seek(0)
                    self.cli("12345", "--cookie-stdin", as_json=as_json)
                    self.assertEqual(self.urlopen.call_args.args[0].get_header("Cookie"), COOKIE)

    def test_empty_cookie_value_is_not_a_media_query_credential(self):
        self.entry["url"] += "?mid=0&sid=9"
        with tempfile.TemporaryFile("w+") as source, patch.object(sys, "stdin", source):
            source.write(f"{COOKIE}; sid=")
            source.seek(0)
            self.cli("12345", "--cookie-stdin", ok=True)
        request = self.urlopen.call_args.args[0]
        self.assertEqual(request.full_url, self.entry["url"])
        self.assertIsNone(request.get_header("Cookie"))

    def test_echoed_cookie_not_published_or_forwarded(self):
        with tempfile.TemporaryFile("w+") as source, patch.object(sys, "stdin", source):
            source.write(COOKIE)
            for title, url in (
                ("Reflected: " + COOKIE, self.urls[0]),
                ("Part 1", self.urls[0] + "?demo=" + MARKER),
            ):
                self.pages[0]["part"] = title
                self.entry["url"] = url
                for as_json in (True, False):
                    source.seek(0)
                    self.cli("12345", "--cookie-stdin", as_json=as_json)
        self.assertEqual(list(self.directory.iterdir()), [])
        for call in self.urlopen.call_args_list:
            self.assertNotIn(MARKER, call.args[0].full_url)
            self.assertEqual(call.args[0].host, "api.bilibili.com")

    def test_cookie_only_sent_to_player_apis_not_redirects_probe_or_media(self):
        self.entry["size"] = 0

        def respond(request, timeout):
            if request.get_header("Range") == "bytes=0-0":
                return Response(b"a", f"bytes 0-0/{len(MP4)}")
            if request.full_url == self.urls[0]:
                raise ConnectionResetError(COOKIE)
            return self.respond(request, timeout)

        self.urlopen.side_effect = respond
        reader, writer = os.pipe()
        with os.fdopen(reader) as source, patch.object(sys, "stdin", source):
            with os.fdopen(writer, "wb") as sink:
                sink.write(COOKIE.encode() + b"\r\n")
            self.cli("12345", "--cookie-stdin", ok=True)

        requests = [call.args[0] for call in self.urlopen.call_args_list]
        for request in requests:
            self.assertNotIn(MARKER, request.full_url)
        for request, endpoint in zip(requests, ("pagelist", "playurl")):
            self.assertTrue(request.full_url.startswith(f"https://api.bilibili.com/x/player/{endpoint}?"))
            self.assertEqual(request.get_header("Cookie"), COOKIE)
            for target in ("https://other.example/", "https://api.bilibili.com/redirect"):
                redirected = HTTPRedirectHandler().redirect_request(request, None, 302, "", {}, target)
                self.assertIsNone(redirected.get_header("Cookie"))
        self.assertEqual([r.full_url for r in requests[2:]], [self.urls[0], *self.urls])
        for request in requests[2:]:
            self.assertIsNone(request.get_header("Cookie"))

    def test_cookie_rejected_for_other_api_destinations(self):
        for url in (
            "http://api.bilibili.com/x/player/pagelist?aid=1",
            "https://api.bilibili.com.example/x/player/playurl?aid=1",
            "https://api.bilibili.com/other",
        ):
            with self.assertRaises(module.DownloadError):
                module.api_data(url, "referer", COOKIE, "Test")
        self.urlopen.assert_not_called()

    def test_order_urls_rotates_healthy_and_deprioritizes_failing_cdn(self):
        urls = ["https://cdn.example/a", "https://cdn.example/b", "https://cdn.example/c"]
        self.assertEqual(module.order_urls(urls, 0), urls)
        self.assertEqual(module.order_urls(urls, 1), [urls[1], urls[2], urls[0]])
        # A failing CDN moves behind healthy ones while preserving tie order.
        self.assertEqual(
            module.order_urls(urls, 0, {urls[0]: 1}),
            [urls[1], urls[2], urls[0]],
        )
        # Equal failure counts preserve round-robin order.
        self.assertEqual(
            module.order_urls(urls, 1, {urls[0]: 1, urls[1]: 1, urls[2]: 1}),
            [urls[1], urls[2], urls[0]],
        )

    def test_failing_cdn_is_deprioritized_across_chunks(self):
        chunk_size = (len(MP4) + 3) // 4
        primary_hits = 0

        def respond(request, timeout):
            nonlocal primary_hits
            if request.full_url == self.urls[0]:
                primary_hits += 1
                raise ConnectionResetError()
            start_s, end_s = request.get_header("Range").split("=")[1].split("-")
            start, end = int(start_s), int(end_s)
            return Response(MP4[start:end + 1], f"bytes {start}-{end}/{len(MP4)}")

        self.urlopen.side_effect = respond
        # Use 1 worker so chunk 0 records the failure before chunks 1..3 are scheduled.
        module.download_parallel(self.urls, self.output, len(MP4), "referer", 1, chunk_size, False)
        self.assertEqual(primary_hits, 1)
        self.assertEqual(self.output.read_bytes(), MP4)


if __name__ == "__main__":
    unittest.main()
