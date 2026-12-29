"""Enter an already private mount, network and PID namespace (Linux)."""
import ctypes
import os
import subprocess
import sys

root, modules, deps, bun, mode = sys.argv[1:]
mount = "/run/current-system/sw/bin/mount"
if not os.path.exists(mount):
    mount = "/usr/bin/mount"

def run(*args):
    subprocess.run(args, check=True)

def bind(source, target, is_file=False, readonly=True):
    dst = root + target
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if is_file:
        open(dst, "ab").close()
    else:
        os.makedirs(dst, exist_ok=True)
    run(mount, "--bind", source, dst)
    if readonly:
        run(mount, "-o", "remount,bind,ro,nosuid,nodev", dst)

run(mount, "--make-rprivate", "/")
bind(modules, "/node_modules")
bind(deps, "/packages/node_modules")
for dev in ("null", "zero", "urandom"):
    bind("/dev/" + dev, "/dev/" + dev, True, False)
os.makedirs(root + "/proc", exist_ok=True)
run(mount, "-t", "proc", "-o", "ro,nosuid,nodev,noexec,subset=pid", "proc", root + "/proc")
bind(bun, bun, True)
libs = subprocess.check_output(["ldd", bun], text=True).split()
for path in sorted({p for p in libs if p.startswith("/") and os.path.isfile(p)}):
    bind(path, path, True)
os.chroot(root)
os.chdir("/work")
libc = ctypes.CDLL(None, use_errno=True)
for i in range(41):
    if libc.prctl(24, i, 0, 0, 0) != 0:  # PR_CAPBSET_DROP
        raise OSError(ctypes.get_errno(), "drop capability")
if libc.prctl(38, 1, 0, 0, 0) != 0:  # PR_SET_NO_NEW_PRIVS
    raise OSError(ctypes.get_errno(), "no_new_privs")
os.closerange(3, 1024)
os.execve(bun, [bun, "/audit/host.mjs", mode], {
    "HOME": "/home/audit", "PI_CODING_AGENT_DIR": "/agent", "USER": "audit",
    "PATH": "/none", "TMPDIR": "/tmp", "PI_OFFLINE": "1", "TERM": "xterm-256color",
    "LANG": "C.UTF-8", "XDG_CACHE_HOME": "/home/audit/.cache", "HERDR_RUNTIME_DIR": "/tmp/herdr",
})
