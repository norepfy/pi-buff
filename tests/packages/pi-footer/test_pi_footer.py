"""Exercise the installed footer in a real, narrow Pi terminal."""
import os
import re
import select
import shutil
import signal
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

PACKAGE = Path(__file__).resolve().parents[3] / "packages/pi-footer"


@unittest.skipUnless(os.name == "posix" and shutil.which("pi") and shutil.which("git"),
                     "requires Pi, Git and a POSIX terminal")
class PiFooterTests(unittest.TestCase):
    def test_footer_reflows_on_resize(self):
        import termios

        home = self.enterContext(tempfile.TemporaryDirectory())
        env = dict(HOME=home, PATH=os.environ["PATH"], TERM="xterm-256color", PI_OFFLINE="1")
        agent = ["--agent-dir", str(Path(home) / "agent")]
        subprocess.run(["pi", "install", *agent, "--approve", str(PACKAGE)], cwd=home,
                       env=env, check=True, timeout=15, stdout=subprocess.DEVNULL)

        workspace = Path(home) / "long-footer-workspace"
        subprocess.run(["git", "init", "-q", "-b", "feature/long-branch-name", str(workspace)],
                       env=env, check=True, timeout=5)
        master, slave = os.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        termios.tcsetwinsize(slave, (24, 20))
        model = "gpt-5.4-mini"
        fixture = Path(home) / "usage.ts"
        fixture.write_text("""
            export default pi => pi.on("session_start", (_, ctx) => {
                pi.setSessionName("long-session-title");
                ctx.ui.setStatus("wake", "wake in 10m");
                ctx.ui.setStatus("build", "build passed");
                pi.appendUsage({
                    kind: "test", provider: "openai", model: "gpt-5.4-mini",
                    usage: { input: 12000, output: 4000, cacheRead: 15000, cacheWrite: 3000,
                             totalTokens: 34000, cost: { input: 0.42, output: 0, cacheRead: 0,
                                                        cacheWrite: 0, total: 0.42 } }
                });
            });
        """)
        cmd = ["pi", *agent, "--offline", "--no-session", "--no-approve", "-e", str(fixture),
               "--tui-mode", "fullscreen", "--model", f"openai/{model}:high", "--api-key", "test"]
        pi = self.enterContext(subprocess.Popen(cmd, cwd=workspace, env=env, stdin=slave,
                                                stdout=slave, stderr=slave))
        self.addCleanup(pi.kill)

        def read_rows(predicate):
            output = b""
            rows = []
            deadline = time.monotonic() + 8
            while pi.poll() is None and time.monotonic() < deadline:
                if not select.select([master], [], [], 0.2)[0]:
                    continue
                output += os.read(master, 65536)
                # Only the latest paint of each row counts, not text from earlier frames.
                plain = re.sub(r"\x1b\[[0-9;]*[mK]", "", output.decode(errors="replace"))
                screen = dict(re.findall(r"\x1b\[(\d+);1H([^\x1b\r\n]*)", plain))
                rows = [screen.get(str(i), "").rstrip() for i in range(8, 25)]
                if predicate(rows):
                    return rows
            self.fail(f"Footer condition not met: {rows or output[-500:]}")

        # Narrow width (20 cols): stats stay on one line truncated with "...",
        # model is on its own separate line (not hidden), statuses remain visible.
        def narrow_ok(rows):
            content = "".join(rows).replace(" ", "")
            has_location = all(x.replace(" ", "") in content for x in (
                "long-footer-workspace", "feature/long-branch-name", "long-session-title"))
            has_statuses = "buildpassed" in content and "wakein10m" in content
            stats_lines = [r for r in rows if r.startswith("↑12k") and r.endswith("...")]
            model_lines = [r for r in rows if f"{model} • high" in r]
            if len(stats_lines) != 1 or len(model_lines) != 1:
                return False
            stats_idx = rows.index(stats_lines[0])
            other_rows = [r for i, r in enumerate(rows) if i != stats_idx]
            no_extra_usage = not any(tok in r for r in other_rows
                                     for tok in ("↓4.0k", "R15k", "W3.0k", "$0.420"))
            return (has_location and has_statuses and no_extra_usage
                    and rows.index(model_lines[0]) == stats_idx + 1)

        read_rows(narrow_ok)

        # Very narrow width (10 cols): model is right-truncated without ellipsis on one line.
        termios.tcsetwinsize(slave, (24, 10))
        pi.send_signal(signal.SIGWINCH)

        def tiny_ok(rows):
            stats_lines = [r for r in rows if r.startswith("↑12k") and r.endswith("...")]
            if len(stats_lines) != 1:
                return False
            stats_idx = rows.index(stats_lines[0])
            if stats_idx + 1 >= len(rows):
                return False
            model_line = rows[stats_idx + 1]
            return model_line == model[:10] and not model_line.endswith("...") and not model_line.endswith("…")

        read_rows(tiny_ok)

        # Wide width (100 cols): stats and model share the same line with full usage.
        termios.tcsetwinsize(slave, (24, 100))
        pi.send_signal(signal.SIGWINCH)

        def wide_ok(rows):
            content = "".join(rows).replace(" ", "")
            fields = ("↑12k", "↓4.0k", "R15k", "W3.0k", "$0.420", "%", "auto",
                      model, "high", "build passed", "wake in 10m")
            if not all(f.replace(" ", "") in content for f in fields):
                return False
            return any(model in r and "↑12k" in r and "%" in r for r in rows)

        read_rows(wide_ok)
