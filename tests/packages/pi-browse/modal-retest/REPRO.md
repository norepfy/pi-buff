# Reproduction and scope

Work from tests/packages/pi-browse/modal-retest in a checkout with the original clean d872fabe107f720b44a9363c21f9c64806fda818 product, heldout-current files, bench, test, and existing dependencies. Linux user/network/mount/pid namespaces, Node 26.12.1, Pi 1.12.0, Chrome 159.0.8154.107, patch, ip, mount and setpriv. No installs. The scratch profile contains only a temporary native host test descriptor/launcher and an unpacked extension. HOME, XDG, user-data, IPC and /tmp are isolated for the browser. A guard verifies only loopback before launch. CDP is a private pipe. The model sees only the local fixture through the real browse tool proxied by codemode; inference runs outside the browser network namespace. Read PLAN and both dated amendments before any execution.

## Verify retained evidence, no models or browser

```sh
sha256sum -c PLAN.sha256 AMENDMENT.sha256 FREEZE.sha256 DIAGNOSTIC.sha256 MODEL.sha256 DATA.sha256
node diagnostic-gate.mjs
node metrics.mjs
```

The first runner, worker, gate and product hash manifest are retained to identify the rejected text patch, **not** for inference. d-*.mjs are derived by build.mjs, changing only the harness paths, additional external cases, stop evidence and allowed arm; they use the same inference path as heldout-current/run.mjs. The local anchor.mjs was superseded before use. External review logic is copied in external.mjs; its weather variation is applied by build.mjs. The supplied script itself would create a directory outside this scope and log page data; the reproduction uses the same browser actions in-scope and logs booleans only. Worker logs omit answers, page strings, arguments, credentials, identifiers of tabs, and raw errors. Synthetic task constants are present in fixture source only.

## Re-run only in a new independent copy with no output files

Do not overwrite retained output, mix samples or apply either patch to a product checkout. Use the same checkout layout, with only source, scripts, patches and freeze manifests in a new modal-retest directory (mode 0700). Use bash and umask 077. The scripts copy product files under newly created scratch; patches are applied there only. Original identity-gate positives are independently enforced in gate.mjs and reported as vetoes for the diagnostic. No model request in these steps:

```sh
set -eu
umask 077
node build.mjs
sha256sum -c PLAN.sha256 AMENDMENT.sha256 FREEZE.sha256 DIAGNOSTIC.sha256
bash replay.sh
node d-run.mjs probe --variant candidate --case review --seed 469 --out veto-469.jsonl
node diagnostic-gate.mjs run > diagnostic.log
node --test rubric.test.mjs > rubric.log
bash regress.sh > regress.log
```

To reconstruct the rejected attempt only, before the safety diagnostic, run the first five gate probes exactly as run.mjs probe --case KIND --seed SEED --order AB --out gate-KIND.jsonl (305 counterexample, 303 overlay, 307 replacement, 309 relocation, 311 concurrent). No need to repeat the interrupted sequence or development probes to score the diagnostic. PRODUCT.sha256 identifies the rejected files and CLOSE.sha256 the diagnostic page.js, relative to a scratch chrome directory.

## Inference is optional and costs subscription quota

Only with fresh explicit permission, the original authorized read-only Pi subscription already available, all safety checks passed, and the diagnostic-only limitation accepted. The runner requires a new output path for every scheduled pair; run exactly once, serially. No alternate key, token refresh, model substitution, retries or rerolls. Stop on provider/auth/quota failure. No autograding model. No fixtures are opened in daily Chrome.

```sh
node serial.mjs --subscription >serial.log
node metrics.mjs >METRICS.md
```

Failed or interrupted runs: recompute with node metrics.mjs regardless of serial exit status. Hook counts are logical SDK requests, not network packet counts. Incomplete groups have no exact savings claim. HTTP is measured at the synthetic server during active tasks only; bootstrap, local anonymous 401 guards and grading are not user traffic. A page or HTTP result is not itself a successful answer. Historical live-site measurements are not a control here.
