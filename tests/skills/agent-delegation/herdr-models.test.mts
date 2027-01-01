import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

const cli = join(import.meta.dirname, '../../../skills/agent-delegation/scripts/delegate');

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'ad-models-'));
  const cwd = join(home, 'project');
  mkdirSync(cwd);
  const env = { HOME: home, PATH: home + ':' + process.env.PATH, HERDR_ENV: '1',
    HERDR_SOCKET_PATH: join(home, 'fake.sock'), HERDR_PANE_ID: 'parent' };
  writeFileSync(join(home, 'herdr'), `#!/bin/sh
if [ "$1 $2" = "pane current" ]; then
  echo '{"result":{"pane":{"pane_id":"parent","tab_id":"t","workspace_id":"w","agent_session":{"agent":"pi","source":"herdr:pi","kind":"path","value":"/tmp/parent.jsonl"}}}}'
else
  echo "$*" >> launched
  exit 1
fi
`, { mode: 0o700 });
  writeFileSync(join(home, 'pi'), `#!/bin/sh
if [ "$*" = "--no-extensions --help" ]; then
  echo '  --thinking <level>  Set thinking level: off, minimal, low, medium, high, xhigh, max'
  exit 0
fi
[ "$*" = "--no-extensions --list-models" ] || exit 1
echo list >> probes
echo 'Warning: No models match pattern "old/m"' >&2
echo 'provider model context max-out thinking images'
cat catalog
`, { mode: 0o700 });
  writeFileSync(join(home, 'claude'), `#!/bin/sh
if [ "$1" = "--help" ]; then
  cat <<'EOF'
  --effort <level>                      Effort level for the current session
                                        (low, medium, high, xhigh, max)
  --model <model>                       Model for the current session
EOF
  exit 0
fi
exit 1
`, { mode: 0o700 });
  writeFileSync(join(home, 'agy'), `#!/bin/sh
if [ "$1" = "--help" ]; then
  echo '  --effort  Reasoning effort for the current CLI session (none|low|medium|high|xhigh|max)'
  exit 0
fi
if [ "$1" = "models" ]; then
  cat agy_models 2>/dev/null || exit 1
  exit 0
fi
exit 1
`, { mode: 0o700 });
  writeFileSync(join(home, 'opencode'), `#!/bin/sh
if [ "$1" = "models" ]; then
  echo "$*" >> opencode_calls
  cat opencode_models 2>/dev/null || exit 1
  exit 0
fi
exit 1
`, { mode: 0o700 });
  writeFileSync(join(home, 'codex'), `#!/usr/bin/env node
const readline = require('readline');
const fs = require('fs');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ id: msg.id, result: { codexHome: '/tmp/fake-codex' } }));
  } else if (msg.method === 'model/list') {
    fs.writeFileSync('codex_params', JSON.stringify(msg.params));
    const mode = fs.existsSync('codex_mode') ? fs.readFileSync('codex_mode', 'utf8').trim() : 'ok';
    if (mode === 'error') {
      console.log(JSON.stringify({ id: msg.id, error: { code: -32601, message: 'Method not found' } }));
    } else {
      console.log(JSON.stringify({
        id: msg.id,
        result: {
          data: [
            {
              id: 'gpt-6-codex', model: 'gpt-6-codex', displayName: 'GPT-6 Codex', isDefault: true,
              defaultReasoningEffort: 'medium',
              supportedReasoningEfforts: [
                { reasoningEffort: 'low', description: 'fast' },
                { reasoningEffort: 'medium', description: 'balanced' },
                { reasoningEffort: 'high', description: 'deep' },
              ],
            },
          ],
          nextCursor: null,
        },
      }));
    }
  }
});
`, { mode: 0o700 });
  function call(code: number, ...args: string[]) {
    const result = spawnSync(cli, args, { encoding: 'utf8', env, cwd, timeout: 10000 });
    assert.equal(result.status, code, result.stdout + result.stderr);
    assert.doesNotMatch(result.stderr, /No models match/);
    return result.stdout;
  }
  const reject = (...args: string[]) => JSON.parse(call(1, ...args)).reason;
  const catalog = (rows: string) => writeFileSync(join(cwd, 'catalog'), rows);
  t.after(() => {
    try { assert.ok(!existsSync(join(cwd, 'launched'))); }
    finally { rmSync(home, { recursive: true, force: true }); }
  });
  return { home, cwd, catalog, call, reject };
}

test('help and removed commands do not probe models or expose grant manager', t => {
  const { cwd, call, reject } = fixture(t);
  const help = call(0, '--help');
  assert.match(help, /models: --kind NAME/);
  assert.match(help, /--model ID.*provider\/id/);
  assert.match(help, /--async/);
  assert.match(help, /--thinking/);
  assert.doesNotMatch(help, /allowlist|configure\.md|pre-authorized|--authorized|grant --kind|revoke --kind/);
  assert.equal(reject('config'), 'invalid_command');
  assert.equal(reject('grant', '--kind', 'claude'), 'invalid_command');
  assert.equal(reject('revoke', '--kind', 'claude'), 'invalid_command');
  assert.ok(!existsSync(join(cwd, 'probes')));
});

test('explicit Pi selections must match the live catalogue before creating a tab', t => {
  const { cwd, catalog, reject } = fixture(t);
  const run = (id: string) => reject('run', '--task', 'test', '--model', id);
  assert.equal(run('new/a'), 'pi_model_list_unavailable');
  catalog('No models available. Please log in.\n');
  assert.equal(run('new/a'), 'exact_pi_model_required');
  catalog('new a-plus 32K 8K yes yes\n');
  for (const id of ['new/a', 'a-plus', 'old/a-plus', 'provider/model']) {
    assert.equal(run(id), 'exact_pi_model_required');
  }
  assert.equal(readFileSync(join(cwd, 'probes'), 'utf8'), 'list\n'.repeat(6));
});

test('invalid thinking and raw model overrides fail without probing Pi', t => {
  const { cwd, reject } = fixture(t);
  const run = (...args: string[]) => reject('run', '--task', 'test', ...args);
  assert.equal(run('--thinking', 'BAD TOKEN'), 'invalid_thinking');
  assert.equal(run('--thinking', 'high', '--thinking', 'low'), 'invalid_thinking');
  assert.equal(run('--thinking', 'high', '--', '--thinking', 'low'), 'invalid_thinking');
  assert.equal(run('--', '--thinking', 'BAD TOKEN'), 'invalid_thinking');
  assert.equal(run('--', '--model', 'new/a'), 'invalid_pi_option');
  assert.equal(run('--kind', 'opencode', '--thinking', 'high'), 'thinking_unsupported');
  assert.ok(!existsSync(join(cwd, 'probes')));
  assert.equal(run('--', '--models', 'new/a'), 'invalid_pi_option');
});

test('models query returns honest native results for all 5 executors', t => {
  const { cwd, catalog, call } = fixture(t);

  // 1. Pi (filtered by provider)
  catalog('openai gpt-4o 128K 16K no yes\nanthropic claude-sonnet-4 200K 16K yes yes\n');
  const piRes = JSON.parse(call(0, 'models', '--kind', 'pi', '--provider', 'anthropic'));
  assert.equal(piRes.status, 'ok');
  assert.equal(piRes.providerFilter, 'supported');
  assert.deepEqual(piRes.models, [{ id: 'anthropic/claude-sonnet-4', thinkingSupported: true }]);
  assert.equal(piRes.reasoning.status, 'flag_declared');
  assert.equal(piRes.reasoning.perModel, false);
  assert.ok(piRes.reasoning.levels.includes('xhigh'));
  assert.equal(readFileSync(join(cwd, 'probes'), 'utf8'), 'list\n');

  // 2. Claude (unverifiable model list, declared --effort levels)
  const claudeRes = JSON.parse(call(0, 'models', '--kind', 'claude'));
  assert.equal(claudeRes.status, 'unverifiable');
  assert.equal(claudeRes.providerFilter, 'unsupported');
  assert.deepEqual(claudeRes.models, []);
  assert.equal(claudeRes.reasoning.flag, '--effort');
  assert.deepEqual(claudeRes.reasoning.levels, ['low', 'medium', 'high', 'xhigh', 'max']);

  // 3. agy (native models output + declared --effort levels; arbitrary prose rejected)
  writeFileSync(join(cwd, 'agy_models'), 'Please authenticate first to list models.\nWarning: no session found\nSign-in required\nUnauthorized\n');
  const agyProse = JSON.parse(call(0, 'models', '--kind', 'agy'));
  assert.equal(agyProse.status, 'unverifiable');
  assert.deepEqual(agyProse.models, []);

  writeFileSync(join(cwd, 'agy_models'), 'Available models:\n  gemini-helium-medium\n  gemini-neon-high\n');
  const agyRes = JSON.parse(call(0, 'models', '--kind', 'agy'));
  assert.equal(agyRes.status, 'ok');
  assert.equal(agyRes.providerFilter, 'unsupported');
  assert.deepEqual(agyRes.models.map((m: { id: string }) => m.id), ['gemini-helium-medium', 'gemini-neon-high']);
  assert.equal(agyRes.reasoning.flag, '--effort');
  assert.ok(agyRes.reasoning.levels.includes('none'));

  // 4. Codex (app-server model/list RPC with per-model reasoning efforts)
  const codexRes = JSON.parse(call(0, 'models', '--kind', 'codex', '--provider', 'openai'));
  assert.equal(codexRes.status, 'ok');
  assert.equal(codexRes.providerFilter, 'supported');
  assert.equal(JSON.parse(readFileSync(join(cwd, 'codex_params'), 'utf8')).modelProvider, 'openai');
  assert.equal(codexRes.reasoning.status, 'native_per_model');
  assert.equal(codexRes.reasoning.perModel, true);
  assert.deepEqual(codexRes.models[0].supportedReasoningEfforts, ['low', 'medium', 'high']);

  writeFileSync(join(cwd, 'codex_mode'), 'error');
  const codexErr = JSON.parse(call(0, 'models', '--kind', 'codex'));
  assert.equal(codexErr.status, 'unverifiable');
  assert.deepEqual(codexErr.models, []);

  // 5. OpenCode (provider filter + interactive thinking marked unsupported)
  writeFileSync(join(cwd, 'opencode_models'), 'openai/gpt-4o\nanthropic/claude-sonnet-4\n');
  const ocRes = JSON.parse(call(0, 'models', '--kind', 'opencode', '--provider', 'openai'));
  assert.equal(ocRes.status, 'ok');
  assert.deepEqual(ocRes.models, [{ id: 'openai/gpt-4o' }]);
  assert.equal(ocRes.providerFilter, 'supported');
  assert.equal(ocRes.reasoning.status, 'unsupported');
  assert.equal(ocRes.reasoning.flag, null);
  assert.match(readFileSync(join(cwd, 'opencode_calls'), 'utf8'), /models openai --pure/);
});
