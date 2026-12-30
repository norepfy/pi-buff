"""Run with python3 -ISB. The supplied SDK trees are read-only inputs."""
import ctypes as c
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import re
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
PACKAGES = HERE.parents[2] / "packages"
NAMES = "browse codex compact footer lark peer search wake".split()
NODE = Path(shutil.which("node")).resolve()
BASE = Path(sys.argv[1]).resolve(strict=True)
SDKS = {"1.10.0": "110", "1.12.0": "112"}
# Default: full diagnostics, including known cross-source failures.
supported = sys.argv[2:] == ["--supported"]
if len(sys.argv) == 2 or supported:
    mixed_only = None
elif len(sys.argv) == 4 and sys.argv[2] == "--mixed-only" and sys.argv[3] in NAMES:
    mixed_only = sys.argv[3]
else:
    sys.exit("Usage: run.py SDK_ROOT [--supported | --mixed-only PACKAGE_SUFFIX]")


def offline():
    # Apply before creating threads. Children inherit the filter across exec.
    try:
        lib = c.CDLL("libseccomp.so.2")
    except OSError:
        lib = c.CDLL(str(next(Path("/nix/store").glob("*-libseccomp-*-lib/lib/libseccomp.so.2"))))
    lib.seccomp_init.restype = c.c_void_p
    ctx = c.c_void_p(lib.seccomp_init(0x7fff0000))  # SCMP_ACT_ALLOW
    if not ctx:
        raise RuntimeError("seccomp_init")
    for name in (b"socket", b"connect", b"io_uring_setup"):
        nr = lib.seccomp_syscall_resolve_name(name)
        if nr < 0 or lib.seccomp_rule_add(ctx, 0x50001, nr, 0):  # EPERM
            raise RuntimeError(name)
    if lib.seccomp_load(ctx):
        raise RuntimeError("seccomp_load")
    lib.seccomp_release(ctx)


def snapshot(dest):
    result = {}
    for name in NAMES:
        src = PACKAGES / ("pi-" + name)
        meta = json.loads((src / "package.json").read_text())
        target = dest / name
        target.mkdir()
        for item in ["package.json", *meta["files"]]:
            if item not in ("package.json", "src", "extensions", "index.ts", "skills", "chrome", "native"):
                continue
            path = src / item
            if path.is_symlink() or any(p.is_symlink() for p in path.rglob("*")):
                raise ValueError(path)
            (shutil.copytree if path.is_dir() else shutil.copyfile)(path, target / item)
        digest = hashlib.sha256()
        for p in sorted(target.rglob("*")):
            if p.is_file():
                digest.update(str(p.relative_to(target)).encode() + b"\0" + hashlib.sha256(p.read_bytes()).digest())
        result[name] = {"version": meta["version"], "sha256": digest.hexdigest(),
                        "npm": "npm:" + meta["name"], "git": "git:github.com/norepfy/pi-" + name,
                        "entry": meta["pi"]["extensions"][0]}
    return result


def run(case):
    version, global_, project, trust = case
    deps = BASE / SDKS[version] / "packages/node_modules"
    with TemporaryDirectory(dir="/tmp", prefix="pi-f-") as tmp:
        root = Path(tmp)
        home, cwd = root / "home", root / "work"
        agent = home / ".pi/agent"
        paths = {}
        for scope, source, directory in (("G", global_, agent), ("P", project, cwd / ".pi")):
            directory.mkdir(parents=True)
            specs = []
            if source:
                for name, data in packages.items():
                    if mixed_only and scope == "G" and name != mixed_only:
                        continue
                    spec = data[source]
                    specs.append(spec)
                    cache = "npm/node_modules" if source == "npm" else "git"
                    target = directory / cache / spec.split(":", 1)[1]
                    shutil.copytree(fixture / name, target)
                    paths[scope + "/" + name] = str((target / data["entry"]).relative_to(root))
            (directory / "settings.json").write_text(json.dumps({"packages": specs}))
        (root / "paths.json").write_text(json.dumps({v: k for k, v in paths.items()}))
        (cwd / ".git").mkdir()  # Bound Pi's ancestor skill discovery to this fixture.
        shutil.copyfile(HERE / "probe.mjs", root / "probe.mjs")
        env = dict(HOME=str(home), TMPDIR=tmp, PATH=str(root / "empty"), NODE_PATH=str(deps),
                   PI_CODING_AGENT_DIR=str(agent), PI_OFFLINE="1", PI_BROWSE_DIR=str(root / "browse"),
                   PI_WAKE_ROOT=str(root / "wake"), npm_config_offline="true", TZ="UTC")
        cmd = [NODE, "--permission", "--allow-fs-read=" + tmp, "--allow-fs-read=" + str(deps),
               "--allow-fs-write=" + tmp, root / "probe.mjs", version, trust]
        result = {"case": case, "paths": paths, "phases": {}}
        for start in ("startup", "resume"):
            try:
                proc = subprocess.run([*cmd, start], cwd=cwd, env=env, capture_output=True,
                                      stdin=subprocess.DEVNULL, text=True, timeout=90)
            except subprocess.TimeoutExpired:
                result[start + ".exit"] = "timeout"
                continue
            for stream, data in (("stdout", proc.stdout), ("stderr", proc.stderr)):
                if data:
                    log = data.replace(tmp, "$ROOT").replace(str(deps), "$DEPS")
                    result[start + "." + stream] = re.sub(r"\(node:\d+\)", "(node:PID)", log)
            file = root / (start + ".json")
            if file.exists():
                result["phases"].update(json.loads(file.read_text().replace(tmp, "$ROOT").replace(str(deps), "$DEPS")))
            if proc.returncode:
                result[start + ".exit"] = proc.returncode
        return result


offline()
cases = [(version, g, p, trust)
         for version in SDKS
         for g in (None, "npm", "git") for p in (None, "npm", "git") if g or p
         for trust in (["untrusted", "trusted", "direct"] if g and p else ["untrusted", "trusted"])]
if supported:
    # Keep the untrusted cross-source control: project code must never run there.
    cases = [(v, g, p, t) for v, g, p, t in cases if not (g and p and g != p and t != "untrusted")]
if mixed_only:
    # Keep the project stack constant; add just one cross-source global copy.
    cases = [case for case in cases if case[2] and case[1] != case[2] and case[3] == "trusted"]
with TemporaryDirectory(dir="/tmp", prefix="pi-src-") as tmp:
    fixture = Path(tmp)
    packages = snapshot(fixture)
    with ThreadPoolExecutor(max_workers=4) as pool:
        rows = list(pool.map(run, cases))
# Compare each dual install with its actual preferred single-scope control,
# not a golden error string. Keep the entire observations even on failure.
index = {r["case"]: r["phases"] for r in rows}
failed = incomplete = 0
for result in rows:
    version, g, p, trust = result["case"]
    trusted = trust != "untrusted"
    scope = "P" if trusted and p else "G"
    expected = {}
    for key, path in result.pop("paths").items():
        if key.startswith(scope + "/"):
            spec = packages[key[2:]][p if scope == "P" else g]
            expected[path] = (spec, "project" if scope == "P" else "user", "package")
    single = (version, None, p, "trusted") if scope == "P" else (version, g, None, trust)
    phases = result["phases"]
    if set(phases) != {"startup", "resume", "reload"} or any(k.endswith(".exit") for k in result):
        incomplete += 1
    for phase, obs in phases.items():
        issues = []
        if obs.get("fatal") or obs["errors"] or any(n.get("level") in ("error", "warning") for n in obs["notices"]):
            issues.append("diagnostics")
        loaded = obs.get("loaded", [])
        actual = {e["path"]: (e.get("source"), e.get("scope"), e.get("origin")) for e in loaded}
        if obs.get("trusted") != trusted or actual != expected or len(loaded) != len(expected):
            issues.append("selection")
        if expected:
            sends = [{"type": "pi-wake", "trigger": True, "keys": ["event:" + phase + ".json"]}]
            if obs.get("busySends") != 0 or obs["sends"] != sends or obs.get("inboxRemaining") or obs["background"] != 1:
                issues.append("wake")
            flows = obs.get("flows", {})
            if (len(flows) != 2 or any(f["offers"] != 1 or f["calls"] != 1 for f in flows.values())
                    or flows.get("example.pick", {}).get("prompts") != 2
                    or obs.get("otherOffers", {}).get("example.source") != 1):
                issues.append("flow")
        if g and p:
            control = index[single].get(phase, {})
            keys = (obs.keys() | control.keys()) - {"bootstrap", "bootstrapOffers", "issues"}
            delta = sorted(k for k in keys if obs.get(k) != control.get(k))
            if delta:
                issues.append({"vsSingle": delta})
        if issues:
            obs["issues"] = issues
            failed += 1

# Intern repeated values without dropping failures or conflating SDK runs.
tables = {"paths": [], "observations": [], "logs": []}


def ref(table, value):
    values = tables[table]
    if value not in values:
        values.append(value)
    return values.index(value)


for result in rows:
    for key in list(result):
        if key.endswith((".stderr", ".stdout")):
            result[key] = ref("logs", result[key])
    for phase, obs in result["phases"].items():
        entry = {}
        for key in ("bootstrap", "loaded"):
            if key in obs:
                entry[key] = ref("paths", obs.pop(key))
        for key in ("bootstrapOffers", "sends", "issues"):
            if key in obs:
                entry[key] = obs.pop(key)
        entry["observation"] = ref("observations", obs)
        result["phases"][phase] = entry
header = {"node": "22.24.0", "packages": packages, "failedPhases": failed, "incompleteCases": incomplete}
if supported:
    header["supportedOnly"] = True
if mixed_only:
    header["mixedOnly"] = mixed_only
print(json.dumps(header, indent=2)[:-2], end="")
for name, entries in {"rows": rows, **tables}.items():
    print(',\n  "' + name + '": [')
    print(",\n".join("    " + json.dumps(e, ensure_ascii=False) for e in entries))
    print("  ]", end="")
print("\n}")
sys.exit(2 if incomplete else int(bool(failed)))
