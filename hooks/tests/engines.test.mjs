import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The plugin root is two folders above this test; the Codex roles the setup step places come from its codex/ folder.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const codexRoot = path.join(root, 'codex');
// 2026-11-19: the family of each role is pinned, never the version: the exact model lives only in the role file,
// so a new Codex model is an edit of the settings and of nothing else (no test, no rule file, no script).
const models = {
  'sanad-boss': 'astra',
  'sanad-risk-reviewer': 'astra',
  'sanad-reviewer': 'sol',
  'sanad-expert': 'astra',
  'sanad-practical-expert': 'sol',
  'sanad-worker': 'sol'
};

test('every installed Codex role pins xhigh and its assigned Codex model', () => {
  for (const [name, model] of Object.entries(models)) {
    const text = fs.readFileSync(path.join(codexRoot, 'agents', name + '.toml'), 'utf8').replaceAll('\r\n','\n');
    assert.match(text, new RegExp(`^name = "${name}"$`, 'm'));
    assert.match(text, new RegExp(`^model = "gpt-[0-9.]+-${model}"$`, 'm'), name + ' runs a ' + model + ' model');
    assert.match(text, /^model_reasoning_effort = "xhigh"$/m, name);
    assert.match(text, /developer_instructions = """\n[\s\S]+\n"""/);
    assert.match(text, /\[agents\]\nenabled = false/, 'A delegated role cannot grow another panel');
    if (name !== 'sanad-worker') assert.match(text, /^sandbox_mode = "read-only"$/m, name);
    else {
      assert.doesNotMatch(text, /^sandbox_mode = /m, 'The worker must inherit its parent permission boundary');
      assert.match(text, /STOP: not mechanical/);
    }
  }
});

test('Codex parent and unspecified children default to xhigh', () => {
  const config = fs.readFileSync(path.join(codexRoot, 'config.example.toml'), 'utf8');
  assert.match(config.split(/^\[/m)[0], /^model_reasoning_effort = "xhigh"$/m);
  const agents = /\[agents\]\r?\n([^[]*)/.exec(config)?.[1];
  assert.match(agents ?? '', /^default_subagent_reasoning_effort = "xhigh"$/m);
});
