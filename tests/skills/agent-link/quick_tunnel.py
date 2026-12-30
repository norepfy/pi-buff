"""Run the actual CLI and detached child with a loopback-only Quick Tunnel stand-in."""
import os
import socket
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path


def simulate(env, mode):
    root = Path(env["AGENT_LINK_STATE_DIR"]).parent
    tunnel = root / "cloudflared"
    tunnel.write_text("""#!/usr/bin/env python3
import os, pathlib, signal, sys
root = pathlib.Path(__file__).parent
mode = os.environ["FAKE_TUNNEL"]
if mode == "blocked":
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
with (root / "launches").open("a") as f:
    print(os.getpid(), sys.argv[-1], file=f)
if mode != "registering":
    print(f"https://delayed-{os.getpid()}.trycloudflare.com", file=sys.stderr, flush=True)
signal.pause()
""")
    tunnel.chmod(0o700)
    env.update(AGENT_LINK_CLOUDFLARED=str(tunnel), FAKE_TUNNEL=mode)
    return [sys.executable, str(Path(__file__).resolve())]


if __name__ == "__main__":
    from test_agent_link import module

    root = Path(os.environ["AGENT_LINK_STATE_DIR"]).parent
    mode = os.environ["FAKE_TUNNEL"]
    module.__file__ = __file__  # Re-enter this fixture in the detached child.
    module.DETACH_GRACE = 0.25
    if mode in ("timeout", "race_failure"):
        module.VERIFY_TIMEOUT = 2

    if mode.startswith("race_"):
        # Force the parent's very first poll to see a completed handoff.
        poll = module.wait_child_ready

        def after_completion(proc, *args):
            if mode == "race_failure":
                proc.wait(timeout=6)
            else:
                deadline = time.monotonic() + 6
                while not list(Path(os.environ["PI_WAKE_ROOT"]).glob("inbox/*/*.json")):
                    if time.monotonic() > deadline:
                        raise TimeoutError("missing completion")
                    time.sleep(0.05)
            return poll(proc, *args)

        module.wait_child_ready = after_completion

    def probe(req, timeout):
        if mode == "blocked":
            time.sleep(60)
        if mode == "race_ready":
            time.sleep(0.5)
        elif not (root / "published").exists():
            raise urllib.error.URLError(socket.gaierror(socket.EAI_NONAME, "not published: " + req.full_url))
        _, origin = (root / "launches").read_text().splitlines()[-1].split()
        assert origin.startswith("http://127.0.0.1:")
        return urllib.request.build_opener(urllib.request.ProxyHandler({}), module.NoRedirects()).open(
            origin + req.selector, timeout=timeout)

    module.HTTP.open = probe
    os.umask(0o077)
    raise SystemExit(module.main())
