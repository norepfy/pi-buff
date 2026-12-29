"""Run the SDK context audit. No auth handling here; live mode starts the trusted broker."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import select
import shutil
import subprocess
import tempfile

base = Path(__file__).resolve().parent
repo = base.parents[2]
ap = argparse.ArgumentParser()
ap.add_argument("mode", choices=["smoke", "offline", "live", "supplement", "highfreq", "copy-check", "copy-lark", "copy-peer", "copy-replies", "copy-checked"])
ap.add_argument("output", type=Path)
args = ap.parse_args()
dest = args.output.resolve()
if dest.parent != base or dest.suffix != ".jsonl":
    ap.error("Output must be a new .jsonl directly in tests/packages/context-audit")
wire = dest.with_name(dest.stem + "-usage.jsonl")
pi = Path(shutil.which("pi")).resolve().parents[2]
if not (pi / "dist/core/model-runtime.js").is_file():
    ap.error("Expected the installed Pi CLI symlink, resolving to dist/bundle/cli.js")
bun = str(Path(shutil.which("bun")).resolve())
names = "browse codex compact footer lark peer search wake".split()
deps = repo / "packages/node_modules"
if not deps.is_dir():
    ap.error("Install the repo dependencies in advance; this harness does not install them")
with dest.open("x") as output, tempfile.TemporaryDirectory(prefix=".run-", dir=base) as work:
    root = Path(work)
    broker = None
    try:
        for d in ("audit", "work", "agent", "tmp", "home/audit"):
            (root / d).mkdir(mode=0o700, parents=True, exist_ok=True)
        for module in ("host.mjs", "worker-copy.mjs"):
            shutil.copyfile(base / module, root / "audit" / module)
        # Initialize the trusted, read-only Pi credential runtime before the extension host.
        if args.mode in ("live", "supplement", "highfreq", "copy-lark", "copy-peer", "copy-replies", "copy-checked"):
            with wire.open("x"):
                pass
            env = {k: os.environ[k] for k in ("HOME", "PI_CODING_AGENT_DIR", "SSL_CERT_FILE", "SSL_CERT_DIR") if k in os.environ}
            env.update({"TMPDIR": str(root / "tmp"), "XDG_CACHE_HOME": str(root / "home/audit"), "PI_TELEMETRY": "0"})
            broker = subprocess.Popen([bun, str(base / "broker.mjs"), str(pi), str(root / "b.sock"), str(wire), "24" if args.mode in ("supplement", "highfreq", "copy-replies", "copy-checked") else "56"],
                                      cwd=root / "work", env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            if not select.select([broker.stdout], [], [], 20)[0] or broker.stdout.readline().strip() != "READY":
                raise SystemExit("Trusted Pi inference runtime did not initialize (no model substitution)")
        # Copy source only. No package hooks, .git, hidden directories, repo/user config, or sessions.
        versions = {}
        for name in names:
            source = repo / "packages" / ("pi-" + name)
            snapshot = root / "packages" / source.name
            listing = subprocess.check_output(["git", "-C", str(source), "ls-files", "-z", "--cached", "--others", "--exclude-standard"])
            digest = hashlib.sha256()
            for f in sorted(set(os.fsdecode(x) for x in listing.split(b"\0") if x)):
                p = Path(f)
                if any(x.startswith(".") for x in p.parts):
                    continue
                if f not in ("package.json", "index.ts") and (p.parts[0] not in
                    ("src", "native", "chrome", "extensions", "skills", "assets") or
                    p.suffix not in (".ts", ".mts", ".mjs", ".cjs", ".js", ".json", ".md", ".png", ".svg")):
                    continue
                if not (source / p).is_file() or (source / p).is_symlink():
                    continue
                target = snapshot / p
                target.parent.mkdir(parents=True, exist_ok=True)
                data = (source / p).read_bytes()
                target.write_bytes(data)
                digest.update(f.encode() + b"\0" + hashlib.sha256(data).digest())
            versions[name] = {"head": subprocess.check_output(["git", "-C", str(source), "rev-parse", "HEAD"], text=True).strip(),
                              "sourceSha256": digest.hexdigest()}
        output.write(json.dumps({"type": "source-snapshots", "repo": subprocess.check_output(
            ["git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip(), "packages": versions}) + "\n")
        output.flush()
        cmd = [shutil.which("unshare"), "-Urmnpf", shutil.which("python3"), "-B", str(base / "jail.py"),
               str(root), str(pi.parents[1]), str(deps), bun, args.mode]
        # The mount bootstrap gets only a path to standard OS tools, not the caller environment.
        p = subprocess.run(cmd, stdout=output, env={"PATH": os.environ["PATH"], "HOME": str(root / "home/audit"),
                           "TMPDIR": str(root / "tmp"), "LANG": "C.UTF-8"}, check=False)
        if p.returncode:
            raise SystemExit(p.returncode)
    finally:
        if broker is not None and broker.poll() is None:
            broker.terminate()
            try:
                broker.wait(timeout=4)
            except subprocess.TimeoutExpired:
                broker.kill()
                broker.wait()
