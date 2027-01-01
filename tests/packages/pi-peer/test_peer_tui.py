"""Disposable Pi processes, separate workspaces, real TUI, loopback model only."""
import json
import os
import re
import select
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PEER = ROOT / "packages/pi-peer/extensions/index.ts"


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append(payload)
        message = payload["messages"][-1]
        if "private-memory" in str(message["content"]):
            message = payload["messages"][-2]
        last = message["content"]
        if "hold-busy" in str(last):
            self.server.started.set()
            self.server.resume.wait(timeout=10)
        text = "fixture-response"
        calls = []
        def tool(name, args, key):
            function = dict(name=name, arguments=json.dumps(args))
            calls.append(dict(index=len(calls), id="call-" + key, type="function", function=function))
        match = re.search(r"provider-call-(\w+)", str(last)) if message["role"] == "user" else None
        if message["role"] == "tool":
            if message["tool_call_id"].startswith("call-send"):
                text = "finished-" + message["tool_call_id"]
            elif message["tool_call_id"] == "call-status":
                text = "status-from-main: " + ("running-42" if "running-42" in str(last) else "unknown")
            else:
                text = f"tool-finished-{len(self.server.requests)}"
        elif "[peer]" in str(last):
            raw = last if isinstance(last, str) else last[-1]["text"]
            body = raw.split("\n", 1)[1]
            if body == "first-1":
                self.server.batch.set()
                self.server.finish_batch.wait(timeout=12)
            if body == "status-probe":
                tool("read", dict(path="status.txt"), "status")
            else:
                text = "received-" + body
        elif match:
            tool("peer", self.server.calls[match[1]], match[1])
        delta = {"role": "assistant", "tool_calls": calls} if calls else {"role": "assistant", "content": text}
        finish = "tool_calls" if calls else "stop"
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for delta, reason in [(delta, None), ({}, finish)]:
            chunk = dict(id="chatcmpl-1", object="chat.completion.chunk", created=1, model="test",
                         choices=[dict(index=0, delta=delta, finish_reason=reason)])
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


class Terminal:
    def __init__(self, case, workspace, *args, rows=48, installed=False):
        import termios
        self.master, slave = os.openpty()
        case.addCleanup(os.close, self.master)
        case.addCleanup(os.close, slave)
        termios.tcsetwinsize(slave, (rows, 140))
        cwd = case.home / workspace
        cwd.mkdir(exist_ok=True)
        sources = [] if installed else ["--approve", "-e", str(PEER)]
        cmd = ["pi", "--offline", "--no-mcp", "--model", "mock/test", "--tui-mode", "fullscreen",
               *sources, "-e", str(case.home / "observe.ts"), *args]
        self.pi = case.enterContext(subprocess.Popen(cmd, cwd=cwd, env=case.env, stdin=slave, stdout=slave, stderr=slave))
        case.addCleanup(self.pi.kill)
        self.ready = self.wait("peer-test-ready")
        self.path = (cwd / "identity").read_text()
        self.cwd = cwd

    def commands(self):
        self.submit("/inspect-commands", "commands-ready")
        return json.loads((self.cwd / "commands").read_text())

    def wait(self, expected):
        output = b""
        deadline = time.monotonic() + 12
        while self.pi.poll() is None and time.monotonic() < deadline:
            if select.select([self.master], [], [], 0.2)[0]:
                output += os.read(self.master, 65536)
                plain = re.sub(r"\x1b\[[0-9;?]*[a-zA-Z]", "", output.decode(errors="replace"))
                if expected in plain:
                    return plain
        raise AssertionError(f"Missing {expected!r}: {plain[-1200:] if output else 'no output'}")

    def submit(self, command, expected):
        os.write(self.master, (command + "\r").encode())
        return self.wait(expected)

    def send(self, case, name, text):
        key = "send" + str(len(case.calls))
        case.calls[key] = dict(op="send", name=name, text=text)
        self.submit("provider-call-" + key, "finished-call-" + key)

    def start(self, name):
        self.submit("private-" + name, "fixture-response")
        self.submit("/peer name " + name, "😎 " + name)

    def stop(self):
        self.pi.kill()
        self.pi.wait(timeout=5)


@unittest.skipUnless(os.name == "posix" and shutil.which("pi"), "requires Pi and a POSIX terminal")
class PeerTerminal(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.env = dict(PATH=os.environ["PATH"], HOME=str(self.home), XDG_CACHE_HOME=str(self.home / "cache"),
                        TERM="xterm-256color", PI_OFFLINE="1", LANG="C.UTF-8")
        model = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Provider))
        self.started = model.started = threading.Event()
        self.resume = model.resume = threading.Event()
        self.requests = model.requests = []
        self.calls = model.calls = {}
        self.batch = model.batch = threading.Event()
        self.finish_batch = model.finish_batch = threading.Event()
        self.addCleanup(self.finish_batch.set)
        self.addCleanup(self.resume.set)
        threading.Thread(target=model.serve_forever, daemon=True).start()
        self.addCleanup(model.shutdown)
        agent = self.home / ".pi/agent"
        agent.mkdir(parents=True)
        provider = dict(baseUrl=f"http://127.0.0.1:{model.server_port}/v1", api="openai-completions",
                        apiKey="test", models=[dict(id="test")])
        (agent / "settings.json").write_text(json.dumps({"steeringMode": "one-at-a-time"}))
        (agent / "models.json").write_text(json.dumps({"providers": {"mock": provider}}))
        (self.home / "observe.ts").write_text("""
            import { writeFileSync } from "node:fs";
            export default pi => {
                pi.on("session_start", (_, ctx) => {
                    writeFileSync("identity", ctx.sessionManager.getSessionFile());
                    ctx.ui.notify("peer-test-ready");
                });
                // Inspect after every session_start listener has had a chance to bind.
                pi.registerCommand("inspect-commands", { handler(_, ctx) {
                    const commands = pi.getCommands().filter(c => ["peer", "wake"].includes(c.name))
                        .map(c => [c.name, c.sourceInfo.scope]);
                    writeFileSync("commands", JSON.stringify(commands));
                    ctx.ui.notify("commands-ready");
                } });
            };
        """)

    def test_anonymous_message_uses_real_main_tools_without_auto_return(self):
        a = Terminal(self, "origin")
        b = Terminal(self, "service", "--peer-name", "main")
        (self.home / "service/status.txt").write_text("running-42")
        b.submit("receiver-context", "fixture-response")
        a.submit("asker-context", "fixture-response")
        self.calls["probe"] = dict(op="send", name="main", text="status-probe")
        a.submit("provider-call-probe", "tool-finished-")
        b.wait("status-from-main: running-42")
        time.sleep(0.5)
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("main",)])
        self.assert_no_message_table()
        self.assertEqual(len(self.requests), 6)
        probe_req = next(r for r in self.requests if "[peer] #" in str(r["messages"][-1]))
        status_req = next(r for r in self.requests if r["messages"][-1].get("tool_call_id") == "call-status")
        self.assertIn("receiver-context", str(probe_req))
        self.assertNotIn("asker-context", str(probe_req))
        self.assertRegex(str(probe_req), r"\[peer\] #[0-9a-f]{8}")
        self.assertIn("running-42", str(status_req["messages"][-1]))

    def test_replay_uses_recorded_recipient_without_resending(self):
        a = Terminal(self, "origin")
        b = Terminal(self, "service", "--peer-name", "main")
        os.write(b.master, b"draft")
        b.wait("draft")
        listing = a.submit("/peer", "#")
        a.send(self, "main", "recorded-message")
        b.wait("received-recorded-message")
        delivery = next(r["messages"][-1]["content"][0]["text"] for r in self.requests
                        if r["messages"][-1]["role"] == "user" and "recorded-message" in str(r["messages"][-1]) and "[peer]" in str(r["messages"][-1]))
        heading = delivery.splitlines()[0]
        self.assertRegex(heading, r"^\[peer\] #[0-9a-f]{8} → main$")
        self.assertIn(heading.removeprefix("[peer] ").split(" → ")[0] + " *", listing)
        a.submit("/peer name Alice", "😎 Alice")
        a.stop()
        b.stop()
        before = len(self.requests)
        resumed = Terminal(self, "origin", "--session", a.path)
        screen = resumed.ready
        if heading not in screen:
            screen += resumed.wait(heading)
        self.assertNotIn("[peer] Sent to", screen)
        self.assertIn("recorded-message", screen)
        self.assertNotIn("delivered · thread", screen)
        self.assertEqual(len(self.requests), before)

    def test_native_steering_without_auto_return(self):
        a, b = Terminal(self, "one"), Terminal(self, "two")
        main = Terminal(self, "service", "--peer-name", "main")
        os.write(main.master, b"hold-busy\r")
        self.assertTrue(self.started.wait(5))
        a.send(self, "main", "first-1")
        b.send(self, "main", "first-2")
        a.send(self, "main", "first-3")
        time.sleep(1.2)
        self.assertEqual(len(self.requests), 7)
        self.resume.set()
        main.wait("fixture-response")  # Drain the busy terminal before waiting for its next request.
        self.assertTrue(self.batch.wait(6))
        a.send(self, "main", "next-4")
        b.send(self, "main", "next-5")
        self.finish_batch.set()
        main.wait("next-5")
        self.assert_no_message_table()
        time.sleep(1.5)
        def inputs():
            return [r["messages"][-1]["content"][0]["text"] for r in self.requests
                    if "hold-busy" in str(r) and r["messages"][-1]["role"] == "user"
                    and "[peer]" in str(r["messages"][-1])]
        self.assertEqual([item.splitlines()[1] for item in inputs()],
                         ["first-1", "first-2", "first-3", "next-4", "next-5"])
        events = [json.loads(line) for line in Path(main.path).read_text().splitlines()]
        displayed = [body if isinstance(body, str) else body[0]["text"]
                     for e in events if e.get("customType") == "peer" and e["display"]
                     for body in [e["content"]]]
        self.assertEqual(displayed, inputs())
        keys = [item["key"] for e in events if e.get("customType") == "peer"
                for item in e.get("details", {}).get("history", {}).get("items", [])]
        self.assertEqual(len(keys), 5)
        self.assertEqual(len(set(keys)), 5)
        main.submit("/reload", "Reloaded keybindings")
        time.sleep(1.2)
        self.assertEqual(len(inputs()), 5)

    def test_deferred_turn_while_another_settlement_listener_is_running(self):
        plugin = self.home / "listener.ts"
        plugin.write_text("""
          import { writeFileSync } from "node:fs";
          export default pi => {
            let first = true;
            pi.on("before_agent_start", () => ({ message:
              { customType: "memory", content: "private-memory", display: false }
            }));
            pi.on("agent_settled", async () => {
              if (!first) return;
              first = false;
              writeFileSync("delaying", "yes");
              await new Promise(resolve => setTimeout(resolve, 3100));
            });
          }
        """)
        a = Terminal(self, "client")
        b = Terminal(self, "receiver", "--peer-name", "main", "-e", str(plugin))
        b.submit("work", "fixture-response")
        for _ in range(80):
            if (self.home / "receiver/delaying").exists():
                break
            time.sleep(.02)
        self.assertTrue((self.home / "receiver/delaying").exists())
        a.send(self, "main", "deferred")
        b.wait("received-deferred")
        self.assertEqual(len(self.requests), 4)
        self.assert_no_message_table()

    def test_offline_and_draft(self):
        a, b = Terminal(self, "one"), Terminal(self, "two")
        b.start("Bob")
        b.stop()
        self.assertRegex(a.submit("/peer", "#"), r"#[a-f0-9]{8} \*")
        _, error = self.call(a, "offline", op="send", name="Bob", text="not sent")
        self.assertIn("offline", error)
        self.assert_no_message_table()
        b = Terminal(self, "two", "--session", b.path)
        a.submit("/peer", "Bob")
        os.write(b.master, b"pending-draft")
        b.wait("pending-draft")
        a.send(self, "Bob", "delayed")
        b.wait("received-delayed")
        self.assertNotIn("pending-draft", str(self.requests))
        b.submit("-end", "fixture-response")
        self.assertIn("pending-draft-end", str(self.requests[-1]["messages"][-1]))
        self.assertNotIn("delayed", str(self.requests[-1]["messages"][-1]))
        self.assertEqual(len(self.requests), 7)

    def test_peer_name_conflict_reload_and_resume(self):
        first = Terminal(self, "one", "--peer-name", "Blue")
        second = Terminal(self, "two", "--peer-name", "blue")
        if "already taken" not in second.ready:
            second.wait("already taken")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("Blue",)])
        first.submit("/peer name Alice", "😎 Alice")
        first.submit("/reload", "Reloaded keybindings")
        second.send(self, "Alice", "same-session")
        first.wait("received-same-session")
        os.write(first.master, b"/quit\r")
        self.assertEqual(first.pi.wait(timeout=5), 0)

        self.assertRegex(second.submit("/peer", "#"), r"#[a-f0-9]{8} \*")
        second.submit("/peer name Alice", "😎 Alice")
        original = Terminal(self, "one", "--session", first.path)
        self.assertEqual(original.path, first.path)
        listing = original.submit("/peer", "Alice")
        self.assertNotIn("Alice#", listing)
        self.assertNotIn("Alice #", listing)
        self.assertRegex(original.ready + listing, r"(?i)Alice[^\n]*(?:unnamed|anonymous)")
        self.assertNotIn("Alice *", listing)
        second.submit("/peer", "Alice *")
        original.stop()

        second.submit("/peer leave", "released")
        original = Terminal(self, "one", "--session", first.path)
        original.submit("/peer", "Alice *")
        self.assertEqual(len(self.requests), 3)

    def test_peer_name_on_explicit_resume_and_invalid_alias(self):
        original = Terminal(self, "work")
        original.start("Initial")
        original.stop()
        invalid = Terminal(self, "work", "--session", original.path, "--peer-name", "bad name")
        if "Use 1–32" not in invalid.ready:
            invalid.wait("Use 1–32")
        self.assertRegex(invalid.submit("/peer", "#"), r"#[a-f0-9]{8} \*")
        invalid.stop()
        renamed = Terminal(self, "work", "--session", original.path, "--peer-name", "Changed")
        if "😎 Changed" not in renamed.ready:
            renamed.wait("😎 Changed")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("Changed",)])
        self.assertEqual(len(self.requests), 1)

    def test_reload_releases_alias_and_warns_if_taken(self):
        delay = self.home / "delay.ts"
        delay.write_text("""
            import { writeFileSync } from "node:fs";
            export default pi => pi.on("session_shutdown", async e => {
                if (e.reason !== "reload") return;
                writeFileSync("reloading", "1");
                await new Promise(r => setTimeout(r, 1200));
            });
        """)
        a = Terminal(self, "one", "--peer-name", "Blue", "-e", str(delay))
        b = Terminal(self, "two")
        os.write(a.master, b"/reload\r")
        for _ in range(200):
            if (self.home / "one/reloading").exists():
                break
            time.sleep(.01)
        self.assertTrue((self.home / "one/reloading").exists())
        b.submit("/peer name Blue", "😎 Blue")
        screen = a.wait("Reloaded keybindings")
        if "already taken" not in screen:
            a.wait("already taken")
        a.send(self, "Blue", "after-reload")
        b.wait("after-reload")

    def test_startup_busy_retries_name(self):
        a = Terminal(self, "one", "--peer-name", "Blue")
        b = Terminal(self, "two")
        b.start("Before")
        b.stop()
        db = sqlite3.connect(self.home / ".pi/agent/pi-peer/mail.db")
        db.execute("BEGIN IMMEDIATE")
        try:
            c = Terminal(self, "two", "--session", b.path, "--peer-name", "After")
        finally:
            db.close()
        c.wait("😎 After")
        self.assertEqual(self.rows("SELECT name FROM contacts ORDER BY name"), [("After",), ("Blue",)])
        self.assert_no_message_table()

    def test_tab_and_unnamed_send(self):
        sender, recipient = Terminal(self, "left"), Terminal(self, "right")
        sender.submit("hello", "fixture-response")
        recipient.submit("hello", "fixture-response")
        os.write(recipient.master, b"/peer na")
        recipient.wait("Set or rename")
        os.write(recipient.master, b"\t")
        recipient.wait("/peer name ")
        self.assertFalse((self.home / ".pi/agent/pi-peer/mail.db").exists())
        recipient.submit("Alice", "😎 Alice")
        listing = sender.submit("/peer", "Alice")
        self.assertNotIn("Alice#", listing)
        self.assertNotIn("Alice #", listing)
        sender.submit("/peer ask Alice outdated", "List online peers")
        self.assert_no_message_table()
        sender.send(self, "Alice", "any news?")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("Alice",)])
        recipient.wait("received-any news?")
        self.assert_no_message_table()
        self.assertEqual(len(self.requests), 5)

    def test_herdr_sidebar_follows_only_published_names_in_the_calling_pane(self):
        herdr = self.home / "herdr"
        herdr.write_text("""#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
if args == ["pane", "process-info", "--current"]:
    print(json.dumps({"result": {"process_info": {
        "pane_id": "w2:p7", "foreground_processes": [{"pid": os.getppid()}]}}}))
else:
    with Path("events").open("a") as f:
        print(json.dumps(args), file=f)
""")
        herdr.chmod(0o700)
        self.env.update(HERDR_ENV="1", HERDR_PANE_ID="w1:p4", HERDR_BIN_PATH=str(herdr))
        (self.home / "work").mkdir()
        events = self.enterContext((self.home / "work/events").open("w+"))

        def expect(name=None):
            deadline = time.monotonic() + 4
            while not (line := events.readline()):
                self.assertLess(time.monotonic(), deadline, "no Herdr sidebar update")
                time.sleep(0.02)
            args = json.loads(line)
            self.assertEqual(args[:3], ["pane", "report-metadata", "w2:p7"])
            self.assertEqual(args[args.index("--agent") + 1], "pi")
            self.assertEqual(args[args.index("--source") + 1], "pi-peer")
            self.assertNotIn("--title", args)
            if name is None:
                self.assertIn("--clear-display-agent", args)
            else:
                self.assertIn(name, args[args.index("--display-agent") + 1])

        a = Terminal(self, "work", "--peer-name", "neo")
        expect("neo")
        a.submit("/peer name bad!", "Use 1–32")
        a.submit("/peer name 小蓝", "😎 小蓝")
        expect("小蓝")
        a.submit("/peer leave", "released")
        expect()
        a.submit("/peer name Blue", "😎 Blue")
        expect("Blue")
        a.stop()
        Terminal(self, "work")
        expect()

    def test_name_tool_on_first_prompt(self):
        a = Terminal(self, "left")
        self.call(a, "name", op="name", name="小蓝")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("小蓝",)])
        self.call(a, "rename", op="name", name="Blue")
        self.assertEqual(self.rows("SELECT name FROM contacts"), [("Blue",)])
        a.submit("/peer leave", "released")
        _, listing = self.call(a, "check", op="list")
        self.assertRegex(listing, r"#[a-f0-9]{8} \*")
        self.assertNotIn("Blue", listing)
        a.submit("Unrelated question", "fixture-response")
        for req in self.requests:
            system = "\n".join(m["content"] for m in req["messages"] if m["role"] == "system")
            self.assertNotIn("Your current Peer name:", system)
            self.assertNotIn("小蓝", system)
            self.assertNotIn("Blue *", system)

    def call(self, terminal, key, **request):
        self.calls[key] = request
        before = len(self.requests)
        prompt, done = "provider-call-" + key, f"tool-finished-{before + 2}"
        output = terminal.submit(prompt, done)
        self.assertEqual(len(self.requests), before + 2)
        result = self.requests[-1]["messages"][-1]
        self.assertEqual((result["role"], result["tool_call_id"]), ("tool", "call-" + key))
        return output, str(result["content"])

    def rows(self, query):
        database = sqlite3.connect(self.home / ".pi/agent/pi-peer/mail.db", timeout=5)
        try:
            return database.execute(query).fetchall()
        finally:
            database.close()

    def assert_no_message_table(self):
        self.assertEqual(self.rows("SELECT name FROM sqlite_master WHERE type='table' AND name='peer_messages'"), [])

    def test_lark_worker_peer_access_matches_entry_support(self):
        # Use Pi's trust pass (not --approve) and two physical installs of the same package.
        # The worker resumes a saved session: an eager listener can seize its mailbox at startup.
        agent = self.home / ".pi/agent"
        project = self.home / "remote"
        names = ["peer", "wake"]
        for base in (agent, project / ".pi"):
            sources = []
            for name in names:
                source = "github.com/norepfy/pi-" + name
                src, dest = ROOT / "packages" / ("pi-" + name), base / "git" / source
                shutil.copytree(src / "extensions", dest / "extensions")
                shutil.copyfile(src / "package.json", dest / "package.json")
                if (src / "skills").exists():
                    shutil.copytree(src / "skills", dest / "skills")
                sources.append("git:" + source)
            (base / "settings.json").write_text(json.dumps({"packages": sources}))
        (agent / "trust.json").write_text(json.dumps({str(project): True}))
        local = Terminal(self, "local", installed=True)
        self.assertCountEqual(local.commands(), [[n, "user"] for n in names])
        local.start("Alice")
        saved = Terminal(self, "remote", installed=True)
        expected = [[n, "project"] for n in names]
        self.assertCountEqual(saved.commands(), expected)
        saved.submit("save history", "fixture-response")
        saved.submit("/reload", "Reloaded keybindings")
        self.assertCountEqual(saved.commands(), expected)
        saved.stop()
        server = self.enterContext(socket.socket(socket.AF_UNIX))
        path = str(self.home / "lark.sock")
        server.bind(path)
        server.listen()
        server.settimeout(10)
        lark = ROOT / "packages/pi-lark"
        self.env.update(PI_LARK_WORKER="1", PI_LARK_SOCKET=path, PI_LARK_TOKEN="test", PI_LARK_RUN_ID="run",
                        PI_SESSION_ENTRY="managed")

        def worker(*args):
            terminal = Terminal(self, "remote", "-e", str(lark / "src/worker-extension.ts"), *args, installed=True)
            sock = self.enterContext(server.accept()[0])
            sock.settimeout(8)
            return terminal, sock, self.enterContext(sock.makefile("rb"))

        def send(**fields):
            sock.sendall((json.dumps(fields) + "\n").encode())

        def receive(kind):
            while True:
                row = json.loads(stream.readline())
                if row["type"] == kind:
                    return row
                self.assertNotIn(row["type"], ("request", "done"), row)

        remote, sock, stream = worker("--session", saved.path)
        self.assertCountEqual(remote.commands(), expected)
        self.assertEqual(receive("hello")["token"], "test")
        receive("ready")

        def begin(key, request, allow=True, user="guest", chat="group"):
            self.calls[key] = request
            send(type="prompt", id=key, text="provider-call-" + key,
                 sender=dict(userId=user, chatId="room" if chat == "group" else "dm", chatType=chat))
            receive("accepted")
            auth = receive("request")
            self.assertEqual((auth["action"], auth["deliveryId"]), ("entry", key))
            self.assertEqual(set(auth), {"type", "id", "action", "deliveryId"})
            send(type="response", id=auth["id"], ok=allow, text="cancelled")
            done = receive("done")["text"]
            self.assertTrue(done.startswith("tool-finished-"), done)
            receive("release")
            return done

        for chat, user in [("group", "member"), ("group", "admin")]:
            remote.wait(begin("list_" + user, dict(op="list"), user=user, chat=chat))
            self.assertIn("Alice", str(self.requests[-1]["messages"][-1]["content"]))

        def name(key, alias, allow=True):
            remote.wait(begin(key, dict(op="name", name=alias), allow=allow))
            return str(self.requests[-1]["messages"][-1]["content"])

        self.assertIn("cancelled", name("deny", "example", False))
        name("publish", "bridge")
        self.assertIn(("bridge",), self.rows("SELECT name FROM contacts"))
        local.submit("/peer name B", "😎 B")
        remote.wait(begin("revoked", dict(op="send", name="B", text="private"), allow=False))
        self.assert_no_message_table()

        def ask(key, text, **target):
            done = begin(key, dict(op="send", text=text, **target))
            remote.wait(done)
            # Only the model's answer goes to chat. The delivery receipt
            # (including the resolved contact) belongs in its tool result.
            receipts = [r["messages"][-1]["content"] for r in self.requests
                        if r["messages"][-1].get("tool_call_id") == "call-" + key]
            self.assertEqual(len(receipts), 1)
            self.assertIn("Sent to B", str(receipts[0]))
            local.wait("received-" + text)

        ask("direct", "status", name="B")
        ask("followup", "remaining work", name="B")
        self.assertFalse(select.select([sock], [], [], 0.3)[0])
        remote.stop()
        remote, sock, stream = worker()
        receive("ready")
        remote.wait(begin("guestdm", dict(op="send", name="B", text="from guest"), chat="p2p"))
        local.wait("received-from guest")
        self.assert_no_message_table()

    def test_unrelated_worker_variable_and_extension_flag_do_not_hide_peer(self):
        self.env["PI_UNRELATED_WORKER"] = "1"
        a = Terminal(self, "left")
        a.start("Alice")
        del self.env["PI_UNRELATED_WORKER"]
        flag = self.home / "flag.ts"
        flag.write_text('export default pi => pi.registerFlag("delegation-socket", { type: "string" });')
        b = Terminal(self, "right", "-e", str(flag), "--delegation-socket", "unused")
        b.send(self, "Alice", "local")
        a.wait("received-local")

    def test_managed_without_entry_cannot_claim_an_alias_or_send(self):
        a = Terminal(self, "left")
        a.start("Alice")
        saved = Terminal(self, "right")
        saved.start("Bob")
        saved.stop()
        self.env["PI_SESSION_ENTRY"] = "managed"
        child = Terminal(self, "right", "--session", saved.path)
        self.assertEqual(child.commands(), [])
        self.call(child, "blocked", op="send", name="Alice", text="child-payload")
        for request in self.requests[-2:]:
            self.assertNotIn("peer", [t["function"]["name"] for t in request.get("tools", [])])
        a.submit("/peer name Bob", "😎 Bob")
        self.assert_no_message_table()

    @unittest.skipUnless(shutil.which("script") and Path("/proc/self").exists(), "Linux script PTY")
    def test_delegation_continues_by_receipt_without_peer_registration(self):
        a, b = Terminal(self, "left"), Terminal(self, "right")
        a.start("Alice")
        b.start("Bob")
        os.write(b.master, b"draft")
        b.wait("draft")
        a.send(self, "Bob", "private-mail")
        b.wait("received-private-mail")
        b.stop()
        before = len(self.requests)
        for mode in ["baseline", "enabled"]:
            subprocess.run(["node", str(Path(__file__).with_name("delegation.mjs")), mode],
                           cwd=self.home, env=self.env, check=True, timeout=40)
            for request in self.requests[-2:]:
                self.assertNotIn("private-mail", str(request))
                self.assertFalse(any(t["function"]["name"] == "peer" for t in request.get("tools", [])))
            self.assertIn("first-step", str(self.requests[-1]["messages"]))
            self.assertIn("continue-step", str(self.requests[-1]["messages"]))
        self.assertEqual(len(self.requests), before + 4)
        self.assert_no_message_table()
