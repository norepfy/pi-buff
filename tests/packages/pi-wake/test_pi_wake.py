"""Unit tests for the pi-wake file-based CLI."""

from __future__ import annotations

import json
import os
import re
import signal
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "packages/pi-wake/skills/pi-wake/scripts/pi-wake"


class PiWakeTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.base = self.home / "wake"
        self.env = {
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "HOME": str(self.home),
            "PI_WAKE_ROOT": str(self.base),
            "PI_WAKE_SESSION_ID": "session_a",
        }

    def run_cli(self, *args, env=None, expect_ok=True):
        merged = dict(self.env)
        if env:
            for key, value in env.items():
                if value is None:
                    merged.pop(key, None)
                else:
                    merged[key] = value
        result = subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            env=merged,
            text=True,
            capture_output=True,
            timeout=10,
        )
        self.assertTrue(result.stdout.strip(), result.stderr)
        payload = json.loads(result.stdout)
        if expect_ok:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        return payload

    def test_pi_scheduling_requires_listener_for_current_session(self):
        env = dict(PI_CODING_AGENT="true", PI_SESSION_ID="session_a")
        for marker, target in [(None, "session_a"), ("other", "session_a"), ("session_a", "other")]:
            env.update(PI_WAKE_ACTIVE_SESSION=marker, PI_WAKE_SESSION_ID=target)
            for command in ("after", "every"):
                result = self.run_cli(command, "10", env=env, expect_ok=False)
                self.assertIn("/reload", result["error"])
                self.assertFalse(self.base.exists())
        env.update(PI_WAKE_SESSION_ID="session_a")
        job = self.run_cli("after", "10", env=env)["job"]
        env.update(PI_WAKE_ACTIVE_SESSION=None)
        self.assertEqual(self.run_cli("list", env=env)["jobs"], [job])
        self.run_cli("cancel", job["id"], env=env)

    def test_nested_pi_cannot_target_inherited_session(self):
        job = self.run_cli("after", "60")["job"]
        nested = dict(PI_CODING_AGENT="true", PI_SESSION_ID="child", PI_WAKE_ACTIVE_SESSION="session_a",
                      PI_WAKE_ROOT=str(self.base), XDG_CACHE_HOME=str(self.home / "child"))
        for args in [("list",), ("cancel", job["id"]), ("emit",)]:
            with self.subTest(command=args[0]):
                self.run_cli(*args, env=nested, expect_ok=False)
        self.assertEqual(self.run_cli("list")["jobs"], [job])
        self.assertFalse((self.base / "inbox").exists())

    def test_listener_root_survives_project_cache_override(self):
        env = dict(PI_CODING_AGENT="true", PI_SESSION_ID="session_a", PI_WAKE_ACTIVE_SESSION="session_a",
                   PI_WAKE_ROOT=str(self.base), XDG_CACHE_HOME=str(self.home / "project"))
        job = self.run_cli("after", "10", env=env)["job"]
        self.assertEqual(self.run_cli("list")["jobs"], [job])
        self.run_cli("cancel", job["id"], env=env)
        self.assertEqual(self.run_cli("list")["jobs"], [])
        event = self.run_cli("emit", env=env)
        self.assertTrue((self.base / "inbox" / "session_a" / (event["id"] + ".json")).exists())
        self.assertFalse((self.home / "project" / "pi-wake").exists())

    def test_after_creates_job_file(self):
        before = int(time.time() * 1000)
        payload = self.run_cli("after", "1.5", "--label", "remind_me")
        after = int(time.time() * 1000)
        self.assertTrue(payload["ok"])
        job = payload["job"]
        self.assertRegex(job["id"], r"^[0-9a-f]{16}$")
        self.assertEqual(job["label"], "remind_me")
        self.assertEqual(job["interval"], 0)
        self.assertGreaterEqual(job["due"], before + 1400)
        self.assertLessEqual(job["due"], after + 1600)
        path = self.base / "jobs" / "session_a" / (job["id"] + ".json")
        self.assertTrue(path.is_file())
        self.assertEqual(json.loads(path.read_text()), job)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(path.parent.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((self.base / "jobs").stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(self.base.stat().st_mode), 0o700)

    def test_after_default_label_and_fractional_seconds(self):
        payload = self.run_cli("after", "0.25")
        self.assertEqual(payload["job"]["label"], "timer")
        self.assertEqual(payload["job"]["interval"], 0)

    def test_every_creates_repeating_job(self):
        before = int(time.time() * 1000)
        payload = self.run_cli("every", "1.25", "--label", "poll")
        after = int(time.time() * 1000)
        job = payload["job"]
        self.assertEqual(job["label"], "poll")
        self.assertEqual(job["interval"], 1250)
        self.assertGreaterEqual(job["due"], before + 1200)
        self.assertLessEqual(job["due"], after + 1300)
        path = self.base / "jobs" / "session_a" / (job["id"] + ".json")
        self.assertEqual(json.loads(path.read_text()), job)

    def test_unacknowledged_timer_ignores_file_mtime(self):
        job = self.run_cli("every", "60")["job"]
        path = self.base / "jobs" / "session_a" / (job["id"] + ".json")
        os.utime(path, (job["due"] / 1000 + 1,) * 2)
        self.assertEqual(self.run_cli("list")["jobs"], [job])
        path.with_suffix(".json.ack").write_text(str(job["due"]))
        self.assertEqual(self.run_cli("list")["jobs"][0]["due"], job["due"] + job["interval"])

    def test_every_requires_at_least_one_second(self):
        payload = self.run_cli("every", "0.999", expect_ok=False)
        self.assertFalse(payload["ok"])
        self.assertIn("error", payload)
        job_dir = self.base / "jobs" / "session_a"
        self.assertFalse(job_dir.exists())

    def test_rejects_non_positive_and_non_finite_seconds(self):
        for value in ["0", "-1", "nan", "inf", "-inf", "abc", "1e999"]:
            with self.subTest(value=value):
                payload = self.run_cli("after", value, expect_ok=False)
                self.assertFalse(payload["ok"])
                payload = self.run_cli("every", value, expect_ok=False)
                self.assertFalse(payload["ok"])

    def test_unicode_labels_round_trip_without_becoming_paths(self):
        for label in ["测试完成", "café / v2.0", "🚀" * 64]:
            job = self.run_cli("after", "5", "--label", label)["job"]
            self.assertEqual(job["label"], label)
            self.assertEqual(self.run_cli("list")["jobs"], [job])
            self.run_cli("cancel", job["id"])

    def test_rejects_invalid_labels(self):
        for label in ["", "   ", "line\nbreak", "a\x1bb", "x" * 65, "a\u202eb", "a\u2028b"]:
            with self.subTest(label=label):
                payload = self.run_cli("after", "2", "--label", label, expect_ok=False)
                self.assertFalse(payload["ok"])

    def test_list_returns_session_jobs_sorted(self):
        first = self.run_cli("after", "30", "--label", "later")["job"]
        second = self.run_cli("after", "1", "--label", "soon")["job"]
        payload = self.run_cli("list")
        self.assertEqual(payload, {"ok": True, "jobs": [second, first], "tasks": [], "events": []})

    def test_list_empty_when_no_directory(self):
        self.assertEqual(self.run_cli("list"), {"ok": True, "jobs": [], "tasks": [], "events": []})

    def test_sessions_are_isolated(self):
        mine = self.run_cli("after", "5", "--label", "mine")["job"]
        other_env = {"PI_WAKE_SESSION_ID": "session_b"}
        other = self.run_cli("after", "5", "--label", "other", env=other_env)["job"]

        self.assertEqual(self.run_cli("list")["jobs"], [mine])
        self.assertEqual(self.run_cli("list", env=other_env)["jobs"], [other])

        # Cannot cancel the other session's job.
        payload = self.run_cli("cancel", other["id"], expect_ok=False)
        self.assertFalse(payload["ok"])
        self.assertTrue((self.base / "jobs" / "session_b" / (other["id"] + ".json")).is_file())

        # Cancelling my job leaves the other untouched.
        payload = self.run_cli("cancel", mine["id"])
        self.assertEqual(payload, {"ok": True, "id": mine["id"]})
        self.assertFalse((self.base / "jobs" / "session_a" / (mine["id"] + ".json")).exists())
        self.assertEqual(self.run_cli("list")["jobs"], [])
        self.assertEqual(self.run_cli("list", env=other_env)["jobs"], [other])

    def test_cancel_missing_and_invalid_id(self):
        payload = self.run_cli("cancel", "0123456789abcdef", expect_ok=False)
        self.assertFalse(payload["ok"])
        for bad in ["", "abc", "ABCDEF0123456789", "../" + "a" * 13, "0" * 15, "0" * 17]:
            with self.subTest(bad=bad):
                payload = self.run_cli("cancel", bad, expect_ok=False)
                self.assertFalse(payload["ok"])

    def test_list_ignores_malformed_or_foreign_files(self):
        job = self.run_cli("after", "5")["job"]
        job_dir = self.base / "jobs" / "session_a"
        (job_dir / "not-an-id.json").write_text("{}")
        (job_dir / ("a" * 16 + ".json")).write_text("not json")
        (job_dir / ("b" * 16 + ".json")).write_text(json.dumps({
            "id": "c" * 16, "label": "x", "due": 1, "interval": 0
        }))
        payload = self.run_cli("list")
        self.assertEqual(payload["jobs"], [job])

    def test_queued_events_are_session_local_data_not_commands(self):
        inbox = self.base / "inbox/session_a"
        event = self.run_cli("emit", "--source", "remote")
        queued = inbox / "channel-123.json"
        queued.write_text(json.dumps(dict(event["event"], manager="pi-wake", pid=os.getpid(),
                                          channel="channel", next=123, secret="hidden")))
        result = self.run_cli("list")
        self.assertNotIn("hidden", str(result))
        self.assertCountEqual([e["id"] for e in result["events"]], [event["id"], "channel-123"])
        self.run_cli("stop", "channel-123", expect_ok=False)
        self.run_cli("cancel", "channel-123", env={"PI_WAKE_SESSION_ID": "other"}, expect_ok=False)
        self.assertTrue(queued.exists())
        self.run_cli("cancel", "channel-123")
        self.assertFalse(queued.exists())
        self.run_cli("cancel", event["id"])
        self.assertEqual(self.run_cli("list")["events"], [])

    def test_external_manager_metadata_is_discoverable_and_never_killed(self):
        running = self.base / "running/session_a"
        running.mkdir(parents=True)
        now = int(time.time())
        cases = [
            ("ext_valid", "agent-delegation", "agent-delegation"),
            ("ext_other", "custom-manager_1", "custom-manager_1"),
            ("ext_bad_space", "bad manager", None),
            ("ext_bad_len", "m" * 65, None),
            ("ext_bad_type", 123, None),
        ]
        for key, raw_manager, _ in cases:
            (running / f"{key}.json").write_text(json.dumps({
                "source": "external-task", "kind": "watch_lost", "count": 1,
                "time": now, "started": now * 1000, "pid": os.getpid(), "manager": raw_manager,
            }))
        tasks = {t["id"]: t for t in self.run_cli("list")["tasks"]}
        for key, _, expected_manager in cases:
            self.assertEqual(tasks[key]["manager"], expected_manager)
            self.assertTrue(tasks[key]["reminder"])
            self.run_cli("stop", key, expect_ok=False)
        # Cancelling an external/independent entry only mutes its reminder, never kills the PID.
        self.assertEqual(self.run_cli("cancel", "ext_valid")["status"], "reminder_cancelled")
        tasks = {t["id"]: t for t in self.run_cli("list")["tasks"]}
        self.assertFalse(tasks["ext_valid"]["reminder"])
        self.assertEqual(tasks["ext_valid"]["manager"], "agent-delegation")

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_cancel_stops_managed_watch_and_suppresses_exit(self):
        code = "import time; time.sleep(10)"
        a, b = [self.run_cli("watch", "--background", "--label", "same", "--", sys.executable, "-c", code)
                for _ in range(2)]
        self.run_cli("cancel", a["id"], env={"PI_WAKE_SESSION_ID": "other"}, expect_ok=False)
        result = self.run_cli("cancel", a["id"])
        self.assertEqual(result["status"], "cancelled")
        self.assertEqual(result["stop"], "stopped")
        self.assertEqual([r["id"] for r in self.run_cli("list")["tasks"]], [b["id"]])
        self.assertEqual(self.run_cli("list")["events"], [])
        self.run_cli("cancel", a["id"], expect_ok=False)
        result_b = self.run_cli("cancel", b["id"])
        self.assertEqual(result_b["status"], "cancelled")
        self.assertEqual(self.run_cli("list")["tasks"], [])
        self.assertEqual(self.run_cli("list")["events"], [])

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_continuous_listener_emits_matches_ignores_nonmatches_and_stops_without_killing_producer(self):
        feed = self.home / "feed.log"
        feed.touch()
        producer = self.enterContext(subprocess.Popen(
            [sys.executable, "-c", "import sys, time; [time.sleep(0.05) for _ in range(400)]"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        ))
        self.addCleanup(producer.kill)
        observer_code = f"""
import pathlib, subprocess, sys, time
path = pathlib.Path({str(feed)!r})
cli = {str(SCRIPT)!r}
seen = 0
while True:
    lines = path.read_text().splitlines()
    for line in lines[seen:]:
        seen += 1
        if line.startswith("match:"):
            subprocess.run([cli, "emit", "--source", "event_watch", "--kind", "match"], check=True)
    time.sleep(0.05)
"""
        task = self.run_cli("watch", "--background", "--label", "event_watch",
                            "--", sys.executable, "-c", observer_code)
        listed, = self.run_cli("list")["tasks"]
        self.assertEqual((listed["id"], listed["label"], listed["manager"], listed["reminder"]),
                         (task["id"], "event_watch", "pi-wake", True))

        def wait_events(count):
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                events = self.run_cli("list")["events"]
                if len(events) >= count:
                    return events
                time.sleep(0.05)
            self.fail(f"Expected {count} events, got {self.run_cli('list')['events']!r}")

        with feed.open("a") as f:
            f.write("ignore: noise\n")
            f.flush()
        time.sleep(0.2)
        self.assertEqual(self.run_cli("list")["events"], [])

        with feed.open("a") as f:
            f.write("match: first\n")
            f.flush()
        first = wait_events(1)
        self.assertEqual(first[0]["kind"], "match")

        with feed.open("a") as f:
            f.write("ignore: more noise\nmatch: second\n")
            f.flush()
        both = wait_events(2)
        self.assertEqual(len({e["id"] for e in both}), 2)
        self.assertTrue(all(e["source"] == "event_watch" and e["kind"] == "match" for e in both))

        # Cancelling stops listening (no exit_143 or future match), leaves producer alive.
        res = self.run_cli("cancel", task["id"])
        self.assertEqual((res["status"], res["stop"]), ("cancelled", "stopped"))
        self.assertEqual(self.run_cli("list")["tasks"], [])
        self.assertIsNone(producer.poll())

        with feed.open("a") as f:
            f.write("match: after_cancel\n")
            f.flush()
        time.sleep(0.3)
        after = self.run_cli("list")["events"]
        self.assertEqual({e["id"] for e in after}, {e["id"] for e in both})
        self.assertIsNone(producer.poll())

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_cancel_killed_before_handshake_never_mutes_active_monitor(self):
        gate = self.home / "go"
        code = f"""
import pathlib, time
while not pathlib.Path({str(gate)!r}).exists():
    time.sleep(0.02)
"""
        task = self.run_cli("watch", "--background", "--label", "safe_cancel",
                            "--", sys.executable, "-c", code)
        for method in ("connect", "sendall"):
            hook = """
import os, runpy, signal, socket, sys
method = sys.argv.pop(1)
def crash(self, *args):
    os.kill(os.getpid(), signal.SIGKILL)
setattr(socket.socket, method, crash)
sys.argv.pop(0)
runpy.run_path(sys.argv[0], run_name="__main__")
"""
            p = subprocess.run([sys.executable, "-c", hook, method, str(SCRIPT), "cancel", task["id"]],
                               env=self.env, timeout=4)
            self.assertEqual(p.returncode, -signal.SIGKILL)
            self.assertFalse((self.base / "running/session_a" / (task["id"] + ".muted")).exists())
            self.assertTrue(self.run_cli("list")["tasks"][0]["reminder"])
        gate.touch()
        self.assertEqual(self.wait_exit(task)["kind"], "exit_0")

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_socket_collision_neither_launches_nor_unlinks_another_monitor(self):
        address = self.base / "running/session_a/0123456789abcdef.sock"
        address.parent.mkdir(parents=True)
        address.write_text("existing")
        harness = """
import runpy, secrets, sys
secrets.token_hex = lambda n: '0123456789abcdef'
sys.argv.pop(0)
runpy.run_path(sys.argv[0], run_name="__main__")
"""
        proof = self.home / "launched"
        proc = subprocess.run([sys.executable, "-c", harness, str(SCRIPT), "watch", "--background",
                               "--label", "test", "--", "touch", str(proof)], env=self.env,
                              capture_output=True, text=True, timeout=5)
        self.assertEqual(json.loads(proc.stdout)["status"], "failed")
        self.assertEqual(address.read_text(), "existing")
        self.assertFalse(proof.exists())

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_stale_and_disconnected_stop_do_not_poison_next_request(self):
        self.env.update(PI_WAKE_ROOT=str(self.home / ("x" * 160)), PI_WAKE_SESSION_ID="s" * 128)
        task = self.run_cli("watch", "--background", "--label", "long paths", "--",
                            sys.executable, "-c", "import time; time.sleep(20)")
        # Freeze only our new monitor. Kill requesters before connect and after send.
        os.kill(task["pid"], signal.SIGSTOP)
        try:
            for method in ("connect", "sendall"):
                hook = """
import os, runpy, signal, socket, sys
method = sys.argv.pop(1)
original = getattr(socket.socket, method)
def crash(self, *args):
    if method == 'sendall':
        original(self, *args)
    os.kill(os.getpid(), signal.SIGKILL)
setattr(socket.socket, method, crash)
sys.argv.pop(0)
runpy.run_path(sys.argv[0], run_name="__main__")
"""
                p = subprocess.run([sys.executable, "-c", hook, method, str(SCRIPT), "cancel", task["id"]],
                                   env=self.env, timeout=4)
                self.assertEqual(p.returncode, -signal.SIGKILL)
            res = self.run_cli("cancel", task["id"], expect_ok=False)
            self.assertEqual(res["status"], "unconfirmed")
            self.assertTrue(self.run_cli("list")["tasks"][0]["reminder"])
        finally:
            os.kill(task["pid"], signal.SIGCONT)
        time.sleep(.4)
        self.assertEqual(self.run_cli("cancel", task["id"])["status"], "cancelled")

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_concurrent_stops_share_one_signal_even_if_first_requester_dies(self):
        sentinel = self.home / "signals"
        code = r"""
import pathlib, signal, sys, time
sentinel = pathlib.Path(sys.argv[1])
def record(line):
    with sentinel.open("a", encoding="utf-8") as fh:
        fh.write(line + "\n")
        fh.flush()
def finish(*_):
    record("term")
    time.sleep(1)
    raise SystemExit(0)
signal.signal(signal.SIGTERM, finish)
record("ready")
time.sleep(12)
"""
        task = self.run_cli("watch", "--background", "--label", "trap",
                            "--", sys.executable, "-c", code, str(sentinel))
        def expect(line):
            for _ in range(200):
                if sentinel.exists() and line in sentinel.read_text():
                    return
                time.sleep(.01)
            self.fail(sentinel.read_text() if sentinel.exists() else "<missing>")
        expect("ready")
        with subprocess.Popen([str(SCRIPT), "cancel", task["id"]], env=self.env) as caller:
            expect("term")
            caller.kill()
            caller.wait()
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(2) as pool:
            answers = list(pool.map(lambda _: self.run_cli("cancel", task["id"]), range(2)))
        self.assertEqual(answers[0], answers[1])
        self.assertEqual((answers[0]["status"], answers[0]["stop"], answers[0]["exit"]), ("cancelled", "exited", 0))
        self.assertEqual(sentinel.read_text().splitlines(), ["ready", "term"])
        self.assertEqual(self.run_cli("list")["tasks"], [])
        self.assertEqual(self.run_cli("list")["events"], [])

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_stop_waits_for_the_rest_of_the_group(self):
        sentinel = self.home / "child"
        code = r"""
import os, pathlib, signal, sys, time
sentinel = pathlib.Path(sys.argv[1])
def record(line):
    with sentinel.open("a", encoding="utf-8") as fh:
        fh.write(line + "\n")
        fh.flush()
if not os.fork():
    def delayed(*_):
        time.sleep(.4)
        record("done")
        os._exit(0)
    signal.signal(signal.SIGTERM, delayed)
    record("ready")
time.sleep(12)
"""
        task = self.run_cli("watch", "--background", "--label", "group",
                            "--", sys.executable, "-c", code, str(sentinel))
        for _ in range(200):
            if sentinel.exists() and sentinel.read_text():
                break
            time.sleep(.01)
        self.assertEqual(self.run_cli("cancel", task["id"])["status"], "cancelled")
        self.assertEqual(sentinel.read_text().splitlines(), ["ready", "done"])

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_ignored_cancel_is_not_success_and_keeps_reminder_active(self):
        ready = self.home / "ready"
        code = "import pathlib, signal, sys, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); pathlib.Path(sys.argv[1]).touch(); time.sleep(3.5)"
        task = self.run_cli("watch", "--background", "--label", "ignore",
                            "--", sys.executable, "-c", code, str(ready))
        for _ in range(100):
            if ready.exists():
                break
            time.sleep(.01)
        self.assertEqual(self.run_cli("cancel", task["id"], expect_ok=False)["status"], "unconfirmed")
        self.assertTrue(self.run_cli("list")["tasks"][0]["reminder"])
        self.assertEqual(self.wait_exit(task)["kind"], "exit_0")

    def test_watch_tracks_same_label_separately_and_reports_exit_once(self):
        command = [str(SCRIPT), "watch", "--label", "experiment", "--", sys.executable, "-c",
                   "import sys; print(sys.argv[1], flush=True); sys.exit(int(input()))", "private arg"]
        running = self.base / "running/session_a"
        inbox = self.base / "inbox/session_a"
        tasks = []
        for _ in range(2):
            task = self.enterContext(subprocess.Popen(command, env=self.env, text=True,
                                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE))
            self.addCleanup(task.kill)
            self.assertEqual(task.stdout.readline(), "private arg\n")
            tasks.append(task)
        files = list(running.glob("*.json"))
        self.assertEqual(len(files), 2)
        self.assertFalse(inbox.exists())
        for path in files:
            data = json.loads(path.read_text())
            self.run_cli("stop", path.stem, expect_ok=False)
            self.assertIsNone(tasks[0].poll())
            self.assertNotIn("private arg", path.read_text())
            self.assertEqual(data["source"], "experiment")
            self.assertEqual(data["kind"], "watch_lost")
            self.assertGreater(data["started"], 0)
            self.assertIn(data["pid"], [t.pid for t in tasks])
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        for i, code in enumerate([7, 0]):
            self.assertEqual(tasks[i].communicate(f"{code}\n", timeout=5)[0], "")
            self.assertEqual(tasks[i].returncode, code)
            self.assertEqual(len(list(running.glob("*.json"))), 1 - i)
        events = [json.loads(p.read_text()) for p in inbox.glob("*.json")]
        self.assertCountEqual([(e["source"], e["kind"]) for e in events],
                              [("experiment", "exit_7"), ("experiment", "exit_0")])

    def test_watch_rejects_missing_command_or_listener_before_start(self):
        self.run_cli("watch", "--label", "test", "--", expect_ok=False)
        result = self.run_cli("watch", "--label", "test", "--", sys.executable, "-c", "print(42)",
                              env=dict(PI_CODING_AGENT="true", PI_SESSION_ID="session_a"), expect_ok=False)
        self.assertIn("/reload", result["error"])
        self.assertFalse(self.base.exists())

    @unittest.skipUnless(os.name == "posix", "POSIX signal status")
    def test_watch_forwards_termination(self):
        with subprocess.Popen([str(SCRIPT), "watch", "--label", "signal", "--", sys.executable, "-c",
                               "import time; print('ready', flush=True); time.sleep(5)"],
                              env=self.env, stdout=subprocess.PIPE) as task:
            self.assertEqual(task.stdout.readline(), b"ready\n")
            task.terminate()
            self.assertEqual(task.wait(timeout=3), 143)
        event, = (self.base / "inbox/session_a").glob("*.json")
        self.assertEqual(json.loads(event.read_text())["kind"], "exit_143")

    def test_watch_publish_failure_preserves_exit_and_output(self):
        self.base.mkdir(parents=True)
        (self.base / "inbox").touch()
        result = subprocess.run([str(SCRIPT), "watch", "--label", "test", "--", sys.executable,
                                 "-c", "print(42); raise SystemExit(7)"],
                                env=self.env, text=True, capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 7)
        self.assertEqual(result.stdout, "42\n")
        self.assertIn("cannot publish", result.stderr)
        record, = (self.base / "running/session_a").glob("*.json")
        self.assertEqual(json.loads(record.read_text())["kind"], "exit_7")

    def test_watch_spawn_failure_is_reported(self):
        result = subprocess.run([str(SCRIPT), "watch", "--label", "test", "--", str(self.home / "absent")],
                                env=self.env, capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 127)
        event, = (self.base / "inbox/session_a").glob("*.json")
        self.assertEqual(json.loads(event.read_text())["kind"], "exit_127")
        self.assertFalse(list((self.base / "running/session_a").glob("*.json")))

    def wait_exit(self, task):
        event = self.base / "inbox/session_a" / (task["id"] + ".json")
        deadline = time.monotonic() + 5
        while not event.exists() and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertTrue(event.exists())
        self.assertFalse((self.base / "running/session_a" / event.name).exists())
        return json.loads(event.read_text())

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_background_start_ack_precedes_exit_and_releases_pipes(self):
        gate = self.home / "release"
        code = """
import os, signal, sys, time
from pathlib import Path
assert os.getsid(0) == os.getppid()
assert sys.stdin.read() == ''
null_id = (os.stat(os.devnull).st_dev, os.stat(os.devnull).st_ino)
for fd in (0, 1, 2):
    st = os.fstat(fd)
    assert (st.st_dev, st.st_ino) == null_id
assert sys.argv[1] == 'one argument; $HOME'
signal.raise_signal(signal.SIGHUP)
for _ in range(500):
    if Path('release').exists():
        break
    time.sleep(.01)
else:
    sys.exit(98)
print(sys.argv[1], flush=True)
print('done', file=sys.stderr)
sys.exit(7)
"""
        arg = "one argument; $HOME"
        proc = subprocess.run([str(SCRIPT), "watch", "--background", "--label",
                               "build", "--", sys.executable, "-c", code, arg], cwd=self.home,
                              env=self.env, input="not forwarded", capture_output=True, text=True, timeout=4)
        try:
            self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
            self.assertEqual(proc.stderr, "")
            task = json.loads(proc.stdout)
            self.assertTrue(task["ok"])
            self.assertEqual(task["status"], "started")
            self.assertNotIn("log", task)
            self.assertRegex(task["id"], r"^[0-9a-f]{16}$")
            marker = self.base / "running/session_a" / (task["id"] + ".json")
            data = json.loads(marker.read_text())
            self.assertEqual((data["source"], data["pid"]), ("build", task["pid"]))
            self.assertNotIn(arg, marker.read_text())
            self.assertFalse((self.base / "inbox/session_a").exists())
        finally:
            gate.touch()
        self.assertEqual(self.wait_exit(task)["kind"], "exit_7")
        self.assertEqual({p.name for p in self.home.iterdir()}, {"wake", "release"})
        self.assertEqual(len(list((self.base / "inbox/session_a").glob("*.json"))), 1)

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_background_fast_exit_is_not_spawn_failure(self):
        for status in (0, 127):
            task = self.run_cli("watch", "--label", "fast", "--background", "--", sys.executable,
                                "-c", f"print('not part of ack'); raise SystemExit({status})")
            self.assertEqual(task["status"], "started")
            self.assertNotIn("log", task)
            self.assertEqual(self.wait_exit(task)["kind"], f"exit_{status}")

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_background_rejection_never_starts_a_job_or_reports_an_exit(self):
        cmd = ("watch", "--label", "test", "--background")
        log = self.home / "build.log"
        proof = self.home / "unexpected"
        argv = ("--", sys.executable, "-c", "import pathlib,sys; pathlib.Path(sys.argv[1]).touch()", str(proof))
        # The requested destination is session_a, even when a nested session has its own listener.
        for current, marker in (("session_a", None), ("session_a", "other"), ("other", "other"), (None, None)):
            env = dict(PI_CODING_AGENT="true", PI_SESSION_ID=current, PI_WAKE_ACTIVE_SESSION=marker)
            failure = self.run_cli(*cmd, *argv, env=env, expect_ok=False)
            self.assertIn("/reload", failure["error"])
        self.run_cli(*cmd, "--", expect_ok=False)
        for bad in ((*cmd, "--log", str(log), *argv), ("watch", "--log", str(log), "--label", "test", *argv)):
            self.run_cli(*bad, expect_ok=False)
        self.assertFalse(self.base.exists())
        self.assertFalse(log.exists())
        nonexec = self.home / "not_exec"
        nonexec.write_text("preserve")
        for exe in (self.home / "absent", nonexec):
            outcome = self.run_cli(*cmd, "--", str(exe), expect_ok=False)
            self.assertFalse(outcome["ok"])
            self.assertNotEqual(outcome.get("status"), "unknown")
            self.assertNotIn("log", outcome)
        self.assertFalse(proof.exists())
        self.assertEqual(list(self.base.rglob("*.json")), [])

    @unittest.skipUnless(os.name == "posix", "POSIX background monitor")
    def test_background_monitor_lost_before_ack_is_unknown(self):
        # Real fork and exec. Simulate losing the monitor just after exec returned.
        harness = """
import os, runpy, subprocess, sys
start = subprocess.Popen
def lose_ack(*args, **kwargs):
    start(*args, **kwargs)
    os._exit(1)
subprocess.Popen = lose_ack
sys.argv.pop(0)
runpy.run_path(sys.argv[0], run_name="__main__")
"""
        p = subprocess.run([sys.executable, "-c", harness, str(SCRIPT), "watch", "--background",
                            "--label", "check", "--", sys.executable, "-c", "pass"],
                           env=self.env, capture_output=True, text=True, timeout=5)
        self.assertNotEqual(p.returncode, 0)
        result = json.loads(p.stdout)
        self.assertFalse(result["ok"])
        self.assertEqual(result["status"], "unknown")
        self.assertNotIn("log", result)
        marker, = (self.base / "running/session_a").glob("*.json")
        self.assertEqual(marker.stem, result["id"])
        self.assertEqual(json.loads(marker.read_text())["kind"], "watch_lost")

    def test_emit_defaults_and_file(self):
        before = int(time.time())
        payload = self.run_cli("emit")
        after = int(time.time())
        self.assertTrue(payload["ok"])
        self.assertRegex(payload["id"], r"^[0-9a-f]{16}$")
        event = payload["event"]
        self.assertEqual(event["source"], "local")
        self.assertEqual(event["kind"], "event")
        self.assertEqual(event["count"], 1)
        self.assertGreaterEqual(event["time"], before)
        self.assertLessEqual(event["time"], after)
        self.assertIsInstance(event["time"], int)
        path = self.base / "inbox" / "session_a" / (payload["id"] + ".json")
        data = json.loads(path.read_text())
        self.assertEqual(data, event)
        self.assertEqual(set(data), {"source", "kind", "count", "time"})
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(path.parent.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((self.base / "inbox").stat().st_mode), 0o700)
        self.assertEqual([p.name for p in path.parent.iterdir()], [payload["id"] + ".json"])

    def test_emit_custom_values(self):
        payload = self.run_cli(
            "emit", "--source", "agent-link", "--kind", "message", "--count", "3"
        )
        self.assertEqual(payload["event"]["source"], "agent-link")
        self.assertEqual(payload["event"]["kind"], "message")
        self.assertEqual(payload["event"]["count"], 3)

    def test_emit_rejects_bad_fields(self):
        cases = [
            ("--count", "0"),
            ("--count", "-1"),
            ("--count", "1.5"),
            ("--count", "abc"),
            ("--source", "bad source"),
            ("--source", "a/b"),
            ("--source", "x" * 65),
            ("--kind", ""),
            ("--kind", "bad.kind"),
        ]
        for flag, value in cases:
            with self.subTest(flag=flag, value=value):
                payload = self.run_cli("emit", flag, value, expect_ok=False)
                self.assertFalse(payload["ok"])

    def test_emit_sessions_are_isolated(self):
        self.run_cli("emit", "--kind", "a")
        self.run_cli("emit", "--kind", "b", env={"PI_WAKE_SESSION_ID": "session_b"})
        a_files = list((self.base / "inbox" / "session_a").iterdir())
        b_files = list((self.base / "inbox" / "session_b").iterdir())
        self.assertEqual(len(a_files), 1)
        self.assertEqual(len(b_files), 1)
        self.assertEqual(json.loads(a_files[0].read_text())["kind"], "a")
        self.assertEqual(json.loads(b_files[0].read_text())["kind"], "b")

    def test_session_precedence_and_fallback(self):
        other = {"PI_WAKE_SESSION_ID": "primary", "PI_SESSION_ID": "fallback"}
        job = self.run_cli("after", "5", env=other)["job"]
        self.assertTrue((self.base / "jobs" / "primary" / (job["id"] + ".json")).is_file())
        self.assertFalse((self.base / "jobs" / "fallback").exists())

        fallback = {"PI_WAKE_SESSION_ID": None, "PI_SESSION_ID": "fallback"}
        job = self.run_cli("after", "5", env=fallback)["job"]
        self.assertTrue((self.base / "jobs" / "fallback" / (job["id"] + ".json")).is_file())

    def test_session_missing_empty_and_invalid(self):
        for env in [
            {"PI_WAKE_SESSION_ID": None, "PI_SESSION_ID": None},
            {"PI_WAKE_SESSION_ID": ""},
            {"PI_WAKE_SESSION_ID": None, "PI_SESSION_ID": ""},
            {"PI_WAKE_SESSION_ID": ""},
            {"PI_WAKE_SESSION_ID": "../escape"},
            {"PI_WAKE_SESSION_ID": "a/b"},
            {"PI_WAKE_SESSION_ID": "bad session"},
            {"PI_WAKE_SESSION_ID": "x" * 129},
        ]:
            with self.subTest(env=env):
                payload = self.run_cli("list", env=env, expect_ok=False)
                self.assertFalse(payload["ok"])

    def test_explicit_empty_primary_disables_even_if_fallback_set(self):
        env = {"PI_WAKE_SESSION_ID": "", "PI_SESSION_ID": "fallback"}
        payload = self.run_cli("list", env=env, expect_ok=False)
        self.assertFalse(payload["ok"])

    def test_default_address_is_independent_of_the_project_cache(self):
        env = {"PI_WAKE_ROOT": None, "XDG_CACHE_HOME": str(self.home / "project")}
        payload = self.run_cli("emit", "--kind", "home", env=env)
        path = self.home / ".cache" / "pi-wake" / "inbox" / "session_a" / (payload["id"] + ".json")
        self.assertTrue(path.is_file())

    def test_bad_arguments_still_json(self):
        for args in [[], ["bogus"], ["after"], ["cancel"], ["emit", "--unknown"]]:
            with self.subTest(args=args):
                result = subprocess.run(
                    [sys.executable, str(SCRIPT), *args],
                    env=self.env,
                    text=True,
                    capture_output=True,
                    timeout=10,
                )
                self.assertNotEqual(result.returncode, 0)
                payload = json.loads(result.stdout)
                self.assertFalse(payload["ok"])
                self.assertIn("error", payload)


if __name__ == "__main__":
    unittest.main()
