#!/usr/bin/env python3
"""Verify pinned HTML offline by default. --fetch only installs hash-identical public bytes."""
from hashlib import sha256
from json import loads
from pathlib import Path
from sys import argv
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path(__file__).resolve().parent
SOURCES = loads((ROOT / "sources.json").read_text())
EXPECTED = dict(reversed(line.split()) for line in (ROOT / "SHA256SUMS").read_text().splitlines())

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

assert len(argv) == 1 or argv[1:] == ["--fetch"], "Usage: snapshots.py [--fetch]"
failed = False
for name, spec in SOURCES.items():
    key = f".cache/{name}.html"
    path = ROOT / key
    want = EXPECTED[key]
    if path.is_file() and sha256(path.read_bytes()).hexdigest() == want:
        print(f"{name}: OK")
        continue
    try:
        if len(argv) == 1:
            raise ValueError("missing or different pinned bytes; restore from a local copy or explicitly try --fetch")
        request = Request(spec[0], headers={"User-Agent": "pi-search/0.1", "Accept": "text/html"})
        with build_opener(NoRedirect).open(request, timeout=15) as response:
            if response.status != 200 or "text/html" not in response.headers.get("Content-Type", ""):
                raise ValueError("unexpected status or content type")
            content = response.read(500001)
        if sha256(content).hexdigest() != want:
            raise ValueError(f"origin differed (received {sha256(content).hexdigest()}); nothing installed")
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(content)
        print(f"{name}: verified and cached")
    except (OSError, URLError, ValueError) as exc:
        print(f"{name}: {exc}")
        failed = True
raise SystemExit(failed)
