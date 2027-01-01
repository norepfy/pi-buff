"""Real localhost inboxes; no public tunnel, browser, or model required."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
from unittest import mock

from test_agent_link import LinkFixture, http_request, module


class PairTests(LinkFixture):
    def setUp(self):
        super().setUp()
        self.a = self.start_channel()
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="bob"):
            self.b = self.start_channel()

    def pair(self, *options):
        return self.cli_json("pair", self.a["token"], self.b["link"], *options)

    def test_explicit_round_trip_files_budgets_and_receipts(self):
        paired = self.pair("--turns", "2")
        self.assertEqual(paired["token"], self.a["token"])
        self.assertEqual(paired["channel"], self.a["token"][:8])
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="bob"):
            self.cli_json("send", self.b["token"], "no implicit pairing", expect=1)
            self.cli_json("pair", self.b["token"], self.a["link"], "--turns", "2")
        # Name-based addressing is not supported.
        for command, arg in (("send", "Bob"), ("recv", "Bob"), ("status", "Bob")):
            self.cli_json(command, arg, *(("text",) if command == "send" else ()), expect=1)
        self.cli_json("send", self.a["token"], "What time?")
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="bob"):
            msg, = self.cli_json("recv", self.b["token"])["messages"]
            self.assertEqual(msg["text"], "What time?")
            self.assertEqual(self.cli_json("send", self.b["token"], "10:30")["remaining"], 1)
        incoming = self.cli_json("recv", self.a["token"])
        self.assertEqual([m["text"] for m in incoming["messages"]], ["10:30"])
        source = self.root / "approved.bin"
        source.write_bytes(b"approved")
        self.assertEqual(self.cli_json("upload", self.a["token"], source)["remaining"], 0)
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="bob"):
            page = self.cli_json("recv", self.b["token"], "--after", "1")
            self.assertEqual(page["messages"], [])
            self.assertEqual(Path(page["files"][0]["path"]).read_bytes(), b"approved")
            self.cli_json("send", self.b["token"], "Received")
            self.cli_json("upload", self.b["token"], source, expect=1)
        self.assertIn("limit", self.cli_json("send", self.a["token"], "extra", expect=1)["error"])
        self.assertEqual(self.cli_json("recv", self.a["token"], "--after", "1")["messages"][0]["text"], "Received")
        status = self.cli_json("status", self.a["token"])
        self.assertTrue(status["paired"])
        self.assertTrue(status["active"])
        self.assertEqual(status["incoming_seq"], 2)
        self.assertEqual(status["message_count"], 2)
        self.assertEqual(status["file_count"], 0)
        self.assertTrue(status["outgoing"]["reachable"])
        self.assertEqual(status["outgoing"]["last"]["delivery"], "acknowledged")
        self.assertEqual(status["outgoing"]["remaining"], 0)
        self.assertEqual(status["notifications"]["listener"], "unconfirmed")
        self.assertEqual(status["notifications"]["queued"], 2)
        self.assertNotIn(self.b["token"], json.dumps(status))
        inbox = self.root / "cache" / "pi-wake" / "inbox"
        for session, data, kinds in (("test-session", self.a, ["message", "message"]),
                                     ("bob", self.b, ["message", "file"])):
            receipts = [json.loads(p.read_text()) for p in sorted((inbox / session).glob("*.json"))]
            self.assertEqual([r["kind"] for r in receipts], kinds)
            self.assertEqual({r["channel"] for r in receipts}, {data["token"][:8]})

    def test_simultaneous_distinct_channels_without_cross_delivery(self):
        a2 = self.start_channel()
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="carol"):
            c = self.start_channel()
        # Same session pairs two separate inboxes with two different peers without names.
        self.cli_json("pair", self.a["token"], self.b["link"], "--turns", "2")
        self.cli_json("pair", a2["token"], c["link"], "--turns", "3")
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="bob"):
            self.cli_json("pair", self.b["token"], self.a["link"])
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="carol"):
            self.cli_json("pair", c["token"], a2["link"])

        f1 = self.root / "for-bob.txt"
        f2 = self.root / "for-carol.txt"
        f1.write_text("bob-only")
        f2.write_text("carol-only")

        self.cli_json("send", self.a["token"], "hello-b")
        self.cli_json("send", a2["token"], "hello-c")
        self.cli_json("upload", self.a["token"], f1)
        self.cli_json("upload", a2["token"], f2)
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="bob"):
            self.cli_json("send", self.b["token"], "reply-from-b")
            b_recv = self.cli_json("recv", self.b["token"])
            self.assertEqual([m["text"] for m in b_recv["messages"]], ["hello-b"])
            self.assertEqual([f["name"] for f in b_recv["files"]], ["for-bob.txt"])
            self.assertEqual(Path(b_recv["files"][0]["path"]).read_text(), "bob-only")
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="carol"):
            self.cli_json("send", c["token"], "reply-from-c")
            c_recv = self.cli_json("recv", c["token"])
            self.assertEqual([m["text"] for m in c_recv["messages"]], ["hello-c"])
            self.assertEqual([f["name"] for f in c_recv["files"]], ["for-carol.txt"])
            self.assertEqual(Path(c_recv["files"][0]["path"]).read_text(), "carol-only")

        a1_recv = self.cli_json("recv", self.a["token"])
        a2_recv = self.cli_json("recv", a2["token"])
        self.assertEqual([m["text"] for m in a1_recv["messages"]], ["reply-from-b"])
        self.assertEqual([m["text"] for m in a2_recv["messages"]], ["reply-from-c"])

        s1 = self.cli_json("status", self.a["token"])
        s2 = self.cli_json("status", a2["token"])
        self.assertEqual(s1["outgoing"]["remaining"], 0)
        self.assertEqual(s2["outgoing"]["remaining"], 1)
        self.assertNotEqual(s1["notifications"]["channel"], s2["notifications"]["channel"])
        self.assertNotIn(self.b["token"], json.dumps(s1))
        self.assertNotIn(c["token"], json.dumps(s2))

        # Unpairing one channel preserves its inbox/history and does not affect the other.
        self.cli_json("unpair", self.a["token"])
        self.assertNotIn("paired", self.cli_json("status", self.a["token"]))
        self.assertEqual([m["text"] for m in self.cli_json("recv", self.a["token"])["messages"]], ["reply-from-b"])
        self.assertTrue(self.cli_json("status", a2["token"])["paired"])
        self.cli_json("send", a2["token"], "still-works")
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="carol"):
            self.assertEqual([m["text"] for m in self.cli_json("recv", c["token"])["messages"]],
                             ["hello-c", "still-works"])

    def test_empty_tokens_and_implicit_selection_cannot_grab_another_inbox(self):
        self.assertEqual(self.cli_json("status")["token"], self.a["token"])
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="unrelated"):
            for command in ("status", "wait", "stop"):
                self.cli_json(command, expect=1, timeout=3)
        for command in ("status", "recv", "stop", "close"):
            self.cli_json(command, "", expect=1)
        self.cli_json("pair", "", self.a["link"], expect=1)
        for inbox in self.a, self.b:
            self.assertTrue(self.cli_json("status", inbox["token"])["active"])

    def test_only_the_original_session_can_pair_and_use_the_token(self):
        for local, remote in ((self.a, self.a), (self.b, self.a)):
            self.cli_json("pair", local["token"], remote["link"], expect=1)
        for bad in ("Bob", "../Bob"):
            self.cli_json("pair", bad, self.b["link"], expect=1)
        for n in ("0", "-1", "101"):
            self.cli_json("pair", self.a["token"], self.b["link"], "--turns", n, expect=1)
        self.pair()
        pair, = (self.root / "state" / "pairs").rglob("*.json")
        self.assertEqual(pair.name, f"{self.a['token']}.json")
        self.assertEqual(pair.stat().st_mode & 0o777, 0o600)
        self.assertEqual(pair.parent.stat().st_mode & 0o777, 0o700)
        self.assertNotIn(self.b["token"], json.dumps(self.cli_json("status", self.a["token"])))
        for other in ("", "bob", "unrelated"):
            with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID=other):
                self.cli_json("send", self.a["token"], "wrong session", expect=1)
                self.assertNotIn("paired", self.cli_json("status", self.a["token"]))
        self.cli_json("stop", self.a["token"])
        with mock.patch.dict(self.env, AGENT_LINK_SESSION_ID="bob"):
            self.cli_json("resume", self.a["token"], expect=1)
        self.resume_channel(self.a["token"])
        self.assertEqual(self.cli_json("recv", self.b["token"])["messages"], [])
        self.assertTrue(self.cli_json("status", self.a["token"])["active"])

    def test_dead_peer_never_retargets_or_closes_the_inbox(self):
        self.pair("--turns", "2")
        self.cli_json("close", self.b["token"])
        self.cli_json("send", self.a["token"], "unreachable", expect=1)
        status = self.cli_json("status", self.a["token"])
        self.assertFalse(status["outgoing"]["reachable"])
        self.assertEqual(status["outgoing"]["remaining"], 2)
        self.assertTrue(status["active"])
        self.assertEqual(http_request(self.a["link"] + "/message", "POST", b'{"text":"still open"}')[0], 200)
        self.assertEqual(self.cli_json("recv", self.a["token"])["messages"][0]["text"], "still open")
        replacement = self.start_channel()
        args = ("pair", self.a["token"], replacement["link"])
        self.cli_json(*args, expect=1)
        self.cli_json("send", self.a["token"], "still unreachable", expect=1)
        self.assertEqual(self.cli_json("recv", replacement["token"])["messages"], [])
        self.assertEqual(self.cli_json(*args, "--replace")["remaining"], 2)
        self.cli_json("send", self.a["token"], "approved")
        self.cli_json("unpair", self.a["token"])
        self.cli_json("send", self.a["token"], "no route", expect=1)
        self.assertTrue(self.cli_json("status", self.a["token"])["active"])
        self.cli_json("close", self.a["token"])
        self.cli_json("resume", self.a["token"], expect=1)
        self.assertEqual(self.cli_json("recv", self.a["token"])["messages"][0]["text"], "still open")
        page = self.cli_json("recv", replacement["token"])
        self.assertTrue(page["active"])
        self.assertEqual([m["text"] for m in page["messages"]], ["approved"])

    def test_pair_credentials_are_not_included_in_directory_uploads(self):
        self.pair()
        package = self.root / "share"
        package.mkdir()
        (package / "text").write_bytes(b"ok")
        secret, = (self.root / "state" / "pairs").rglob("*.json")
        (package / "not-approved").symlink_to(secret)
        self.cli_json("upload", self.a["token"], secret, expect=1)
        self.cli_json("upload", self.a["token"], package)
        files = self.cli_json("recv", self.b["token"])["files"]
        self.assertEqual([entry["name"] for entry in files], ["text"])

    def test_competing_sends_cannot_overspend(self):
        self.pair("--turns", "1")
        gate = threading.Barrier(4)

        def run(i):
            gate.wait(timeout=5)
            return self.cli("send", self.a["token"], str(i)).returncode

        with ThreadPoolExecutor(max_workers=4) as pool:
            self.assertEqual(sorted(pool.map(run, range(4))), [0, 1, 1, 1])
        self.assertEqual(len(self.cli_json("recv", self.b["token"])["messages"]), 1)
        self.assertEqual(self.cli_json("status", self.a["token"])["outgoing"]["remaining"], 0)

    def outbound_with_fault(self, script):
        result = subprocess.run([sys.executable, "-c", "from test_agent_link import module\n" + script],
                                cwd=Path(__file__).parent, env=self.env, capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 1, result.stderr)
        return json.loads(result.stdout)

    def test_explicit_rejection_keeps_http_status_and_spends_one_turn(self):
        self.pair("--turns", "2")
        error = self.outbound_with_fault(f"""
post = module.http_json
def reject(url, **kwargs):
    return (413, {{"error": "too many messages"}}) if url.endswith("/message") else post(url, **kwargs)
module.http_json = reject
raise SystemExit(module.main(["send", {self.a["token"]!r}, "rejected"]))
""")
        self.assertEqual(error["delivery"], "rejected")
        self.assertIn("413", error["error"])
        out = self.cli_json("status", self.a["token"])["outgoing"]
        self.assertEqual((out["last"]["delivery"], out["remaining"]), ("rejected", 1))
        self.assertEqual(self.cli_json("recv", self.b["token"])["messages"], [])
        self.assertEqual(self.cli_json("send", self.a["token"], "another approved message")["remaining"], 0)
        self.assertIn("limit", self.cli_json("send", self.a["token"], "extra", expect=1)["error"])

    def test_upload_reports_confirmed_partial_batch_separately_from_unknown(self):
        self.pair("--turns", "2")
        files = [self.root / name for name in ("a.txt", "b.txt")]
        for file in files:
            file.write_text(file.name)
        error = self.outbound_with_fault(f"""
post = module.http_json
def partial(url, **kwargs):
    if not url.endswith("/finish"):
        return post(url, **kwargs)
    payload = kwargs["payload"]
    first = payload["fids"][0]
    status, ack = post(url, payload={{"fids": [first], "sha256": {{first: payload["sha256"][first]}}}})
    assert status == 200 and ack["fids"] == [first]
    return 500, {{"completed_fids": [first]}}
module.http_json = partial
module.CLIENT_RETRIES = 1
raise SystemExit(module.main(["upload", {self.a["token"]!r}, *{repr([str(file) for file in files])}]))
""")
        self.assertEqual(error["delivery"], "partial")
        self.assertIn("1/2", error["error"])
        out = self.cli_json("status", self.a["token"])["outgoing"]
        self.assertEqual((out["last"]["delivery"], out["remaining"]), ("partial", 1))
        self.assertEqual([f["name"] for f in self.cli_json("recv", self.b["token"])["files"]], ["a.txt"])

    def test_ambiguous_reply_blocks_a_second_send_without_acknowledgement(self):
        self.pair("--turns", "2")
        error = self.outbound_with_fault(f"""
post = module.http_json
def lose_ack(url, **kwargs):
    result = post(url, **kwargs)
    return (502, {{}}) if url.endswith("/message") else result
module.http_json = lose_ack
raise SystemExit(module.main(["send", {self.a["token"]!r}, "once"]))
""")
        self.assertEqual(error["delivery"], "unknown")
        self.assertIn("502", error["error"])
        self.assertIn("unknown", self.cli_json("send", self.a["token"], "once", expect=1)["error"])
        self.assertEqual(self.cli_json("status", self.a["token"])["outgoing"]["remaining"], 1)
        self.assertEqual(len(self.cli_json("recv", self.b["token"])["messages"]), 1)

    def test_crash_after_real_deposit_preserves_unknown_and_spent_turn(self):
        self.pair("--turns", "2")
        crash = f"""import os
from test_agent_link import module
post = module.http_json
def lose_ack(url, **kwargs):
    result = post(url, **kwargs)
    if url.endswith("/message") and result[0] == 200:
        os._exit(91)
    return result
module.http_json = lose_ack
module.main(["send", {self.a["token"]!r}, "once"])
"""
        proc = subprocess.run([sys.executable, "-c", crash], cwd=Path(__file__).parent,
                              env=self.env, timeout=15)
        self.assertEqual(proc.returncode, 91)
        out = self.cli_json("status", self.a["token"])["outgoing"]
        self.assertEqual((out["last"]["delivery"], out["remaining"]), ("unknown", 1))
        # Address verification or re-pairing cannot imply an acknowledgement.
        self.pair("--replace")
        for _ in range(2):
            self.assertIn("unknown", self.cli_json("send", self.a["token"], "once", expect=1)["error"])
        self.assertEqual(len(self.cli_json("recv", self.b["token"])["messages"]), 1)
        self.cli_json("send", self.a["token"], "confirmed next", "--ack-unknown")
        seen = self.cli_json("recv", self.b["token"])["messages"]
        self.assertEqual([m["text"] for m in seen], ["once", "confirmed next"])


class PeerURLTests(LinkFixture):
    def test_no_write_to_legacy_changed_or_invalid_peer(self):
        url = "https://test.trycloudflare.com/" + "A" * 24
        for link in ("file:///tmp/test", url + "?redirect=1", url + "#more",
                     url.replace("https:", "http:"), url.replace("test.", "guest@test.")):
            with mock.patch.object(module, "http_json") as request:
                with self.assertRaises(ValueError):
                    module.check_peer(link)
                request.assert_not_called()
        for response in ({"service": "agent-link", "link": url},
                         {"service": "agent-link", "link": url + "A", "deposit_only": True}):
            with mock.patch.object(module, "http_json", return_value=(200, response)) as request:
                with self.assertRaises(ValueError):
                    module.check_peer(url)
                request.assert_called_once_with(url + "?format=json", timeout=5)
