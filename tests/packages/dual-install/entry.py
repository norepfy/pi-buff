"""Exercise packaged extensions in a disposable Pi TUI and its real Lark worker.
Only a loopback provider and a synthetic Unix socket controller exchange messages.
"""
from pathlib import Path
import itertools
import json
import os
import shutil
import socket
import sys
import unittest

root = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(root / "tests/packages/pi-peer"))
import test_peer_tui as tui

if len(sys.argv) != 2:
    sys.exit("Usage: entry.py SDK_ROOT")
kit = Path(sys.argv[1]).resolve(strict=True)
if not (kit / "bin/node").exists():
    sys.exit("Supply the SDK root used by run.py")
names = ["codex", "lark", "peer"]

class Check(unittest.TestCase):
    setUp = tui.PeerTerminal.setUp

    def runTest(self):
        worker = mode == "chat"
        deps = kit / sdk / "packages/node_modules"
        if not (deps / ".bin/pi").exists():
            self.fail(f"Pi not found in {deps}")
        self.env["PATH"] = f"{kit}/bin:{deps}/.bin:" + os.environ["PATH"]
        agent = self.home / ".pi/agent"
        project = self.home / "work"
        project.mkdir()
        (project / ".git").mkdir()
        self.env.update(NODE_PATH=str(deps), npm_config_offline="true", PI_LARK_LOCALE="en")
        (agent / "trust.json").write_text(json.dumps({str(project): True}))
        for where, base in [("global", agent), ("project", project / ".pi")]:
            if scope not in ("both", where):
                continue
            sources = []
            for name in names:
                src = root / "packages" / ("pi-" + name)
                meta = json.loads((src / "package.json").read_text())
                spec = "github.com/norepfy/pi-" + name if source == "git" else meta["name"]
                dest = base / ("git" if source == "git" else "npm/node_modules") / spec
                dest.mkdir(parents=True)
                shutil.copyfile(src / "package.json", dest / "package.json")
                for folder in ("extensions", "src"):
                    if (src / folder).is_dir():
                        shutil.copytree(src / folder, dest / folder)
                sources.append(source + ":" + spec)
                if name == "lark":
                    active = dest / "src/worker-extension.ts"
            (base / "settings.json").write_text(json.dumps({"packages": sources}))
        (self.home / "observe.ts").write_text("""
          import {writeFileSync} from "node:fs";
          export default pi => {
            pi.on("session_start", (_, ctx) => {
              writeFileSync("identity", ctx.sessionManager.getSessionFile());
              ctx.ui.notify("peer-test-ready");
            });
            pi.registerCommand("inspect-commands",{handler(_, ctx) {
              const commands = pi.getCommands().filter(c=>/^(peer|codex|lark)(:|$)/.test(c.name)).map(c=>[c.name, c.sourceInfo.scope]);
              const offers = {};
              for(const name of ["codex.quota", "codex.reset", "example.pick"]) {
                offers[name]=0; pi.events.emit("pi:command:v1",{ name, offer(){offers[name]++} });
              }
              writeFileSync("commands", JSON.stringify({commands, offers, tools:pi.getActiveTools()}));
              ctx.ui.notify("commands-ready");
            }});
          }
        """)
        args = []
        if worker:
            server = self.enterContext(socket.socket(socket.AF_UNIX))
            server.bind(str(self.home / "lark.sock"))
            server.listen()
            server.settimeout(10)
            self.env.update(PI_LARK_WORKER="1", PI_LARK_SOCKET=server.getsockname(), PI_LARK_RUN_ID="run", PI_LARK_TOKEN="test", PI_SESSION_ENTRY="managed")
            args = ["-e", str(active)]

        def exercise(term, phase, visible):
            info = term.commands()
            expected = ["peer", "codex"] if worker else names
            self.assertCountEqual(info["commands"], [[n, "user" if scope == "global" else "project"] for n in expected])
            self.assertEqual(info["offers"], {"codex.quota": 1, "codex.reset": 1, "example.pick": int(not worker)})
            self.assertEqual(info["tools"].count("peer"), 1)
            self.assertEqual(info["tools"].count("lark_card"), int(worker))
            self.assertNotRegex(visible, r"(?i)conflicts with|already open|provider unavailable|collision|failed to load|duplicate extension")
            self.calls[phase] = {"op": "list"}
            before = len(self.requests)
            answer = "tool-finished-" + str(before + 2)
            if worker:
                sock = self.enterContext(server.accept()[0])
                sock.settimeout(8)
                stream = self.enterContext(sock.makefile("rb"))

                def send(**fields):
                    sock.sendall((json.dumps(fields) + "\n").encode())

                def read():
                    return json.loads(stream.readline())
                self.assertEqual(read()["token"], "test")
                self.assertEqual(read()["type"], "ready")
                send(type="prompt", id=phase, text="provider-call-" + phase, sender=dict(userId="guest", chatId="dm", chatType="p2p"))
                kinds = []
                while "release" not in kinds or "done" not in kinds:
                    row = read()
                    kinds.append(row["type"])
                    if row["type"] == "request":
                        self.assertEqual((row["action"], row["deliveryId"]), ("entry", phase))
                        send(type="response", id=row["id"], ok=True, text="")
                    if row["type"] == "done":
                        self.assertEqual(row["text"], answer)
                for k in ["request", "accepted", "release", "done"]:
                    self.assertEqual(kinds.count(k), 1)
            else:
                term.submit("provider-call-" + phase, answer)
            self.assertEqual(len(self.requests), before + 2)
            receipt = str(self.requests[-1]["messages"][-1]["content"])
            self.assertNotRegex(receipt, r"(?i)already open|unavailable|error|failed")
            self.assertRegex(receipt, r"\(you\)|No online peers")
            print(sdk, source, scope, mode, phase, "PASS", flush=True)

        a = tui.Terminal(self, "work", *args, installed=True)
        exercise(a, "startup", a.ready)
        a.stop()
        b = tui.Terminal(self, "work", *args, "--session", a.path, installed=True)
        self.assertEqual(a.path, b.path)
        exercise(b, "resume", b.ready)
        screen = b.submit("/reload", "Reloaded keybindings")
        exercise(b, "reload", screen)
        b.stop()

for sdk, source, scope, mode in itertools.product(
    ("110", "112"), ("npm", "git"), ("global", "project", "both"), ("tui", "chat")
):
    if not unittest.TextTestRunner().run(Check()).wasSuccessful():
        sys.exit(f"Failed: {sdk} {source} {scope} {mode}")
