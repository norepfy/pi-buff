"""Launch the networkless Pi host and, for live runs, the credential-opaque broker."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import select
import shutil
import subprocess
import tempfile

base = Path(__file__).resolve().parent
repo = base.parents[3]
p = argparse.ArgumentParser()
p.add_argument("mode", choices=["offline", "live"])
p.add_argument("stem")
a = p.parse_args()
if not re.fullmatch(r"[a-z][a-z0-9-]{0,30}", a.stem):
    p.error("Use a new simple output stem")
dest = base / (a.stem + ".jsonl")
ledger = base / (a.stem + "-usage.jsonl")
if dest.exists() or ledger.exists():
    p.error("Refusing to overwrite results")
pi = Path(shutil.which("pi")).resolve().parents[2]
bun = str(Path(shutil.which("bun")).resolve())
deps = repo / "packages/node_modules"
source = repo / "packages/pi-lark"
assert json.loads((pi / "package.json").read_text())["version"] == "1.12.0"
assert deps.is_dir()
head = lambda d: subprocess.check_output(["git", "-C", str(d), "rev-parse", "HEAD"], text=True).strip()
# Short path inside the allowed directory; the broker binds relative to its synthetic cwd
# to avoid the AF_UNIX path limit.
with dest.open("x") as output, tempfile.TemporaryDirectory(prefix=".run-", dir=base) as temp:
    root = Path(temp)
    proc = None
    try:
        for d in ("audit", "work", "agent", "tmp", "home/audit"):
            (root / d).mkdir(mode=0o700, parents=True)
        shutil.copyfile(base / "host.mjs", root / "audit/host.mjs")
        files = [Path("package.json")]
        listing = subprocess.check_output(["git", "-C", str(source), "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "src"])
        for part in sorted(set(listing.split(b"\0")) - {b""}):
            f = Path(os.fsdecode(part))
            if not any(s.startswith(".") for s in f.parts) and f.suffix in {".ts", ".cjs"}:
                files.append(f)
        sh = hashlib.sha256()
        for f in files:
            src = source / f
            assert src.is_file() and not src.is_symlink()
            dst = root / "packages/pi-lark" / f
            dst.parent.mkdir(parents=True, exist_ok=True)
            data = src.read_bytes()
            dst.write_bytes(data)
            sh.update(os.fsencode(f) + b"\0" + hashlib.sha256(data).digest())
        print(json.dumps({"type": "source", "repoHead": head(repo), "larkHead": head(source),
                          "sourceSha256": sh.hexdigest(), "sourceFiles": len(files)}), file=output, flush=True)
        if a.mode == "live":
            with ledger.open("x"):
                pass
            env = {k: os.environ[k] for k in ("HOME", "PI_CODING_AGENT_DIR", "SSL_CERT_FILE", "SSL_CERT_DIR") if k in os.environ}
            env.update({"TMPDIR": str(root / "tmp"), "XDG_CACHE_HOME": str(root / "home/audit"), "PI_TELEMETRY": "0"})
            proc = subprocess.Popen([bun, str(base / "broker.mjs"), str(pi), "../b.sock", str(ledger), "48"],
                                    cwd=root / "work", env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            if not select.select([proc.stdout], [], [], 20)[0] or proc.stdout.readline().strip() != "READY":
                raise SystemExit("Read-only inference broker did not initialize")
        subprocess.run([shutil.which("unshare"), "-Urmnpf", shutil.which("python3"), "-B", str(base / "jail.py"),
                        str(root), str(pi.parents[1]), str(deps), bun, a.mode], stdout=output, check=True,
                       env={"PATH": os.environ["PATH"], "HOME": str(root / "home/audit"), "TMPDIR": str(root / "tmp"), "LANG": "C.UTF-8"})
    finally:
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
