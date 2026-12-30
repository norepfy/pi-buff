"""Codex and OpenCode interactive acceptance, with isolated state and loopback APIs."""
from contextlib import contextmanager
import http.server
import json
import os
from pathlib import Path
import shlex
import signal
import shutil
import subprocess
import threading
import time
import tomllib
from uuid import uuid4

from test_herdr_native import herdr, hold_additions, native_caller, reject_request, request_fixture, session_id


class Provider(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if b"QuotaProbe-" in body:
            if self.path == "/v1/responses":
                return reject_request(self, 429, "insufficient_quota")
            # OpenCode retries 429; 402 is terminal.
            return reject_request(self, 402, "insufficient_balance")
        answer = "second-ok" if b"Followup-" in body else "first-ok"
        if b"ResumeProbe-" in body:
            answer = "history-ok" if b"Verify-" in body and b"first-ok" in body else "missing-history"
            if b"ThirdProbe-" in body and b"history-ok" in body:
                answer = "third-ok"
        held = hold_additions(self.server.fixture, body.decode())
        if held is not None:
            answer = held
        time.sleep(2)  # allow the working state to be observed
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()

        def send(**data):
            self.wfile.write(("data: " + json.dumps(data) + "\n\n").encode())

        key = uuid4().hex
        if self.path == "/v1/responses":
            msg = dict(type="message", role="assistant", id="msg_" + key, status="completed",
                       phase="final_answer", content=[dict(type="output_text", text=answer)])
            response = dict(id="resp_" + key, object="response", created_at=int(time.time()), model="gpt-5.4",
                            status="completed", output=[msg], usage=dict(input_tokens=15, output_tokens=3, total_tokens=18))
            send(type="response.created", response=dict(response, status="in_progress", output=[]))
            send(type="response.output_item.added", output_index=0, item=dict(msg, content=[], status="in_progress"))
            send(type="response.output_text.delta", output_index=0, content_index=0, item_id=msg["id"], delta=answer)
            send(type="response.output_item.done", output_index=0, item=msg)
            send(type="response.completed", response=response)
        elif self.path == "/v1/chat/completions":
            for delta, reason in [({"role": "assistant", "content": answer}, None), ({}, "stop")]:
                send(id="chatcmpl-" + key, model="local", object="chat.completion.chunk", created=int(time.time()),
                     choices=[dict(index=0, delta=delta, finish_reason=reason)])
            self.wfile.write(b"data: [DONE]\n\n")


@contextmanager
def clients(root):
    """Do not copy credentials, trust a new hook, or install packages over the network."""
    project = root / "empty"
    project.mkdir()
    codex = root / ".codex"
    codex.mkdir()
    user = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex"))
    hooks = user / "hooks.json"
    hook = json.loads(hooks.read_text())["hooks"]["SessionStart"][0]["hooks"][0]
    if shlex.split(hook["command"]) != ["bash", str(user / "herdr-agent-state.sh"), "session"]:
        raise RuntimeError("need the reviewed Herdr Codex session hook")
    trusted = tomllib.loads((user / "config.toml").read_text())["hooks"]["state"][str(hooks) + ":session_start:0:0"]
    (codex / "hooks.json").write_text(json.dumps({"hooks": {"SessionStart": [{"hooks": [hook]}]}}))
    config = root / ".config"
    op = config / "opencode"
    op.mkdir(parents=True)
    packages = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "opencode"
    shutil.copytree(packages / "node_modules", op / "node_modules")
    for filename in ["package.json", "package-lock.json"]:
        shutil.copyfile(packages / filename, op / filename)
    env = {k: v for k, v in os.environ.items() if k in ("PATH", "TERM", "LANG", "SHELL") or k.startswith(("__", "HD_TESTS"))}
    (config / "fish").mkdir()
    (config / "fish/config.fish").write_text("set -gx PATH " + shlex.join(env["PATH"].split(":")) + " $PATH\n")
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server:
        server.fixture = root
        url = f"http://127.0.0.1:{server.server_port}/v1"
        (codex / "config.toml").write_text(f'''model = "gpt-5.4"
model_provider = "local"
model_reasoning_effort = "high"
check_for_update_on_startup = false
[model_providers.local]
name = "local"
base_url = "{url}"
wire_api = "responses"
requires_openai_auth = false
[features]
hooks = true
[hooks.state."{codex}/hooks.json:session_start:0:0"]
trusted_hash = "{trusted["trusted_hash"]}"
''')
        local = dict(npm="@ai-sdk/openai-compatible", name="test", options=dict(baseURL=url, apiKey="local"),
                     models=dict(local=dict(name="local")))
        options = dict(model="local/local", small_model="local/local", enabled_providers=["local"], provider=dict(local=local))
        env.update(HOME=str(root), XDG_CONFIG_HOME=str(config), CODEX_HOME=str(codex),
                   OPENCODE_CONFIG_CONTENT=json.dumps(options), OPENCODE_DISABLE_MODELS_FETCH="1",
                   OPENCODE_DISABLE_AUTOUPDATE="1", OPENCODE_DISABLE_DEFAULT_PLUGINS="1",
                   HTTPS_PROXY="http://127.0.0.1:1", HTTP_PROXY="http://127.0.0.1:1", NO_PROXY="127.0.0.1,localhost")
        (root / ".pi/agent/extensions").mkdir(parents=True)
        for client in ("opencode", "pi"):
            subprocess.run(["herdr", "integration", "install", client], check=True, env=env, cwd=project)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield env
        finally:
            server.shutdown()


def exercise_pi():
    """Use the same controlled Pi turns as Tern, under real Herdr identity hooks."""
    from check_tern_delegation import CLI, Model, check_recursive, check_steer, check_user_input, configure_pi, wait

    root = Path.home()
    cwd = root / "empty"
    env = request_fixture(root, "pi")

    def call(*args, code=0):
        proc = subprocess.run([CLI, *args], cwd=cwd, env=env, capture_output=True, text=True, timeout=60)
        assert proc.returncode == code, (args, proc.stdout, proc.stderr)
        return json.loads(proc.stdout)

    def panes():
        return {p["pane_id"] for p in herdr("pane", "list")["panes"]}

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Model) as server:
        agent = configure_pi(root, f"http://127.0.0.1:{server.server_port}/v1")
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            # One native turn larger than 8 MiB, without sending padding to a model.
            large = agent / "extensions" / "large.ts"
            large.write_text("""export default function(pi) {
              pi.on('before_agent_start', ({ prompt }) => {
                if (prompt === 'steer-start') for (let i = 0; i < 10; i++)
                  pi.appendEntry('padding', { data: 'x'.repeat(1024 * 1024) });
              });
            }""")
            check_steer(call, panes, panes(), wake_probe(env, root / "wake-steer"))
            large.unlink()
            check_user_input(call, panes, panes(), lambda task: wake_probe(env, root / ("wake-" + task)),
                             lambda pane, text: herdr("agent", "prompt", pane, text),
                             lambda pane: herdr("agent", "send-keys", pane, "esc"))
            for key in ("PI_SESSION_ID", "PI_WAKE_ACTIVE_SESSION", "PI_WAKE_ROOT"):
                env.pop(key)
            assert any(file.stat().st_size > 8 * 1024 * 1024 for file in agent.glob("sessions/*/*.jsonl"))
            before = panes()
            kept = call("run", "--keep", "--task", "exit-after-collection")
            pane = kept["pane"]
            info = herdr("pane", "process-info", "--pane", pane)["process_info"]
            pid = next(p["pid"] for p in info["foreground_processes"]
                       if p["name"] == "pi" and p["pid"] == info["foreground_process_group_id"])
            os.kill(pid, signal.SIGTERM)
            wait(lambda: panes() == before and not Path(f"/proc/{pid}").exists())
            state, = (row for row in call("status") if row["receipt"] == kept["receipt"])
            assert state["resource"] == "gone", state
            call("close", kept["receipt"])
            print("PASS: Herdr tab gone after retained Pi exits", flush=True)
            check_recursive(call, panes, panes())
            # A real child Pi invokes the native CLI; the root never launches Codex.
            before = panes()
            assert call("grant", "--kind", "codex")["status"] == "granted" and panes() == before
            review = call("run", "--task", "tree-review", "--", "--tools", "bash")
            assert json.loads(review["result"])["result"] == "first-ok", review
            second = call("ask", review["receipt"], "--task", "tree-review")
            assert json.loads(second["result"])["result"] == "first-ok", second
            assert call("revoke", "--kind", "codex")["status"] == "revoked"
            denied = call("ask", second["receipt"], "--task", "tree-review")
            assert json.loads(denied["result"])["reason"] == "root_grant_revoked", denied
            call("grant", "--kind", "codex")
            resumed = call("ask", denied["receipt"], "--task", "tree-review")
            assert json.loads(resumed["result"])["result"] == "first-ok" and panes() == before, resumed
            print("PASS: Pi → Pi → Codex root grant, ask, revoke and re-grant", flush=True)
            prior = set(agent.glob("sessions/*/*.jsonl"))
            first = call("run", "--task", "original")
            session, = set(agent.glob("sessions/*/*.jsonl")) - prior
            owner = herdr("pane", "current", "--current")["pane"]
            pane = herdr("tab", "create", "--workspace", owner["workspace_id"], "--no-focus",
                         "--label", "Manual resume", "--cwd", str(cwd))["root_pane"]["pane_id"]
            try:
                herdr("agent", "start", "manual-resume", "--kind", "pi", "--pane", pane, "--", "--session", str(session))
                wait(lambda: herdr("agent", "get", pane)["agent"].get("agent_session", {}).get("value") == str(session))
                result = call("ask", first["receipt"], "--task", "collision", code=1)
                assert result["reason"] == "session_in_use", result
                assert pane in panes() and "collision" not in session.read_text()
            finally:
                herdr("pane", "close", pane)
        finally:
            server.shutdown()


def wake_probe(env, root):
    """Advertise a pi-wake inbox; require exactly one result event before collection."""
    env.update(PI_SESSION_ID="steer", PI_WAKE_ACTIVE_SESSION="steer", PI_WAKE_ROOT=str(root))

    def woken():
        deadline = time.monotonic() + 40
        while not (events := list(root.glob("inbox/*/*.json"))):
            if time.monotonic() > deadline:
                raise RuntimeError("dispatcher was not woken")
            time.sleep(.2)
        if [json.loads(e.read_text())["kind"] for e in events] != ["result"]:
            raise RuntimeError("wrong or duplicate wake")
    return woken


def dump(kind, root, result):
    """Fixture-only record shapes for a failed probe."""
    if kind == "codex":
        for path in (root / ".codex/sessions").glob("*/*/*/*.jsonl"):
            if "SteerProbe-" in path.read_text():
                for row in map(json.loads, path.read_text().splitlines()):
                    if row["type"] != "response_item":
                        print(row["type"], json.dumps(row["payload"])[:300], flush=True)
                print("--", flush=True)
    else:
        listing = json.loads(subprocess.check_output(["opencode", "session", "list", "--format", "json"], cwd=root / "empty"))
        raw = subprocess.check_output(["opencode", "export", listing[0]["id"], "--pure"], text=True, cwd=root / "empty")
        for m in json.loads(raw)["messages"]:
            print(json.dumps(m["info"])[:500], json.dumps(m["parts"])[:400], flush=True)


def exercise(kind):
    hd = Path(__file__).resolve().parents[3] / "skills/agent-delegation/scripts/delegate"
    root = Path.home()
    cwd = root / "empty"
    # For a queue-capable client, prove the dispatcher never types into
    # the worker's editor. The user's manual input bypasses the wrapper.
    queue = False
    if kind == "codex":
        help_text = subprocess.run(["codex", "queue", "--help"], cwd=cwd,
                                   text=True, capture_output=True, timeout=5).stdout
        queue = "--thread" in help_text and "--message" in help_text
    env = request_fixture(root, kind, forbid_prompt=queue)

    def run(*args, code=0):
        p = subprocess.run([hd, *args], cwd=cwd, env=env, capture_output=True, text=True, timeout=70)
        if p.returncode != code and not p.stdout.strip():
            raise RuntimeError(f"{kind}: {args[0]} crashed: {p.stderr[-600:]}")
        if p.returncode != code:
            raise RuntimeError(f"{kind}: {args[0]} failed: {json.loads(p.stdout).get('reason')}")
        return json.loads(p.stdout)

    def check(ok, detail):
        if not ok:
            raise RuntimeError(f"{kind}: {detail}")

    refusal = run("run", "--authorized", "session", "--kind", kind, "--task", "QuotaProbe-" + uuid4().hex, code=1)
    reason = "quota_exhausted" if kind == "codex" else "insufficient_balance"
    check(refusal["status"] == "failed" and refusal["reason"] == reason and refusal["cleanup"] == "closed"
          and "private loopback error" not in json.dumps(refusal), "wrong refusal or cleanup")
    check(all(p["pane_id"] != refusal["pane"] for p in herdr("pane", "list")["panes"]), "refused pane left open")
    job = run("run", "--authorized", "session", "--kind", kind, "--task", "Verify-" + uuid4().hex)
    check(job["cleanup"] == "closed" and job["result"] == "first-ok", "first turn or cleanup failed")
    check(all(p["pane_id"] != job["pane"] for p in herdr("pane", "list")["panes"]), "pane left after return")
    if kind == "codex":
        second = run("ask", job["receipt"], "--keep", "--task", "ResumeProbe-" + uuid4().hex)
        try:
            check(second["cleanup"] == "kept" and second["session"] == job["session"] and
                  second["result"] == "history-ok", "closed session did not resume with original history")
            spent = run("ask", job["receipt"], "--task", "stale", code=1)
            check(spent["reason"] == "receipt_unavailable", "spent receipt accepted")
            third = run("ask", second["receipt"], "--task", "ThirdProbe-" + uuid4().hex)
            check(third["session"] == job["session"] and third["pane"] == second["pane"] and
                  third["result"] == "third-ok", "live follow-up changed session or lost history")
            [path] = (root / ".codex/sessions").glob("*/*/*/*-" + job["session"] + ".jsonl")
            contexts = [r["payload"] for r in map(json.loads, path.read_text().splitlines()) if r["type"] == "turn_context"]
            check(len(contexts) == 3 and all((c["cwd"], c["model"], c["effort"], c["approval_policy"]) ==
                  (str(cwd), "gpt-5.4", "high", "never") for c in contexts), "Codex settings changed")
            print(f"PASS: {kind} closed and kept follow-up, history and single-use receipts", flush=True)
        finally:
            herdr("pane", "close", second["pane"])
    for who in ("dispatcher", "user", "both"):
        probe = "SteerProbe-" + uuid4().hex
        woken = wake_probe(env, root / ("wake-" + probe))
        job = run("run", "--authorized", "session", "--kind", kind, "--async", "--task", probe)
        pane = job["pane"]
        try:
            deadline = time.monotonic() + 30
            while not (root / ("ready-" + probe)).exists():
                check(time.monotonic() < deadline, "worker did not start")
                time.sleep(.2)
            if who != "dispatcher":
                time.sleep(1)  # a person first sees the session; OpenCode drops keys while opening it
            for update in ("Add-one: first\n  second line", "Add-two"):
                if who == "dispatcher" or (who == "both" and update == "Add-two"):
                    if who == "both":
                        herdr("tab", "focus", herdr("pane", "get", pane)["pane"]["tab_id"])
                    check(run("steer", job["receipt"], "--task", update)["status"] == "queued", "not queued")
                    herdr("tab", "focus", os.environ["HERDR_TAB_ID"])
                else:
                    herdr("tab", "focus", herdr("pane", "get", pane)["pane"]["tab_id"])
                    herdr("agent", "prompt", pane, update)
                    herdr("tab", "focus", os.environ["HERDR_TAB_ID"])
            (root / ("release-" + probe)).touch()
            woken()
            result = run("collect", job["receipt"])
            expected = (None, "closed") if who == "dispatcher" else ("user_active", "kept")
            if (result.get("result"), result.get("reason"), result["cleanup"]) != ("saw:Add-one,Add-two", *expected):
                dump(kind, root, result)
                check(False, f"{who} input: {result}")
            print(f"PASS: {kind} {who} input received, answered and delivered", flush=True)
        finally:
            if any(p["pane_id"] == pane for p in herdr("pane", "list")["panes"]):
                herdr("pane", "close", pane)
    for key in ("PI_SESSION_ID", "PI_WAKE_ACTIVE_SESSION", "PI_WAKE_ROOT"):
        env.pop(key)
    job = run("run", "--authorized", "session", "--kind", kind, "--keep", "--async", "--task", "First-" + uuid4().hex)
    pane = job["pane"]
    try:
        deadline = time.monotonic() + 30
        while not any(r["receipt"] == job["receipt"] and r["recovered"] for r in run("pending")):
            check(time.monotonic() < deadline, "first turn completion not recorded")
            time.sleep(.3)
        agent = herdr("agent", "get", pane)["agent"]
        session = session_id(agent["agent_session"])
        check(agent["agent_status"] in ("idle", "done") and agent["agent"] == kind, "no live session")
        info = herdr("pane", "process-info", "--pane", pane)["process_info"]
        cli = next(p for p in info["foreground_processes"] if p["name"] == kind)
        check(not {"exec", "run", "--print", "-p"}.intersection(cli["argv"]), "headless")
        if kind == "codex":
            check("--no-daemon" in cli["argv"], "shared daemon")
        mark = "Followup-" + uuid4().hex
        if kind == "codex":
            # Herdr 0.9.5 may miss codex-cli 0.178.0's working spinner; verify the native rollout directly.
            herdr("agent", "prompt", pane, mark)
            [path] = (root / ".codex/sessions").glob("*/*/*/*-" + session + ".jsonl")
            deadline = time.monotonic() + 20
            while True:
                rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
                answers = [r["payload"].get("last_agent_message") for r in rows if r["payload"].get("type") == "task_complete"]
                if mark in path.read_text() and answers == ["first-ok", "second-ok"]:
                    break
                check(time.monotonic() < deadline, "wrong second rollout turn")
                time.sleep(.2)
        else:
            herdr("agent", "prompt", pane, mark, "--wait", "--until", "working", "--timeout", "8000")
            herdr("agent", "wait", pane, "--timeout", "12000")
            raw = subprocess.check_output(["opencode", "export", session, "--pure"], text=True, cwd=cwd, timeout=15)
            messages = json.loads(raw)["messages"]
            check(len(messages) == 4 and mark in json.dumps(messages[2]) and
                  "second-ok" in json.dumps(messages[3]), "wrong second exported turn")
        result = run("collect", job["receipt"])
        check(result["cleanup"] == "kept" and result["session"] == session and result["result"] == "first-ok",
              "receipt changed after takeover")
        if kind == "codex":
            stale = run("ask", job["receipt"], "--task", "stale", code=1)
            check(stale["reason"] == "session_changed", "takeover was not respected")
        child = native_caller(hd, root, cwd, kind, result, "Probe-" + uuid4().hex)
        check(child["result"] == "first-ok", "wrong nested turn")
    finally:
        herdr("pane", "close", pane)
        check(all(p["pane_id"] != pane for p in herdr("pane", "list")["panes"]), "kept pane left open")
    print(f"PASS: {kind} automatic close, second turn, receipt replay and native caller")
