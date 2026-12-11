#!/usr/bin/env node
// sanad-context.js — gives Sanad's rulebook (the plugin's CLAUDE.md) to every session and every helper agent.
//
// 2026-12-10 (owner, plugin PR, Part 1): a Claude Code plugin does not load a CLAUDE.md, and the rulebook must still reach
// every session with the same words and the same effect. A hook's additionalContext is cut at 10,000 characters, and the
// rulebook is longer, so hooks.json runs this file once per part ("1", "2", "3") on SessionStart (startup, resume, clear,
// compact) and on SubagentStart. Each run prints its part; a part the text does not need prints nothing.
// The text is CLAUDE.md word for word, under the same kind of header Claude Code puts on a CLAUDE.md, after the lines that
// name the plugin root, the plugin data folder (when the host gives it) and the plugin names. Helper agents get it as
// they got ~/.claude/CLAUDE.md before; Explore, Plan and web-fetch start without CLAUDE.md in Claude Code, so they get
// nothing here either.
// On SessionStart, part 1 also writes CLAUDE_PLUGIN_ROOT=<root> to CLAUDE_ENV_FILE, so a command written with the variable
// runs in the Bash and PowerShell tools.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SLASH_ROOT = ROOT.replace(/\\/g, '/');
const PART_LIMIT = 9500;            // under Claude Code's 10,000-character cap for one additionalContext string
// The built-in agents Claude Code starts without CLAUDE.md (code.claude.com/docs/en/sub-agents, checked 2026-12-10: "The
// built-in Explore, Plan, and `web-fetch` agents skip this").
const NO_CLAUDE_MD = new Set(['Explore', 'Plan', 'web-fetch']);

/** The whole text the session gets: header, the name lines, then CLAUDE.md with the root written in. */
function fullText(root = ROOT, data = process.env.CLAUDE_PLUGIN_DATA) {
  const slash = root.replace(/\\/g, '/');
  const rules = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8').replace(/\r\n/g, '\n').split('${CLAUDE_PLUGIN_ROOT}').join(slash);
  // 2026-12-11 (owner, any machine): the host's plugin data folder is named too, so learned lessons are written there
  // and survive a plugin update (each version gets its own plugin folder, .../cache/sanad/sanad/<version>).
  const dataLine = data ? [`Sanad's data folder is ${String(data).replace(/\\/g, '/')}. Learned expert lessons are kept there (experts/<role>.md), never in the plugin folder.`] : [];
  const head = [
    'Codebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.',
    '',
    `Contents of ${slash}/CLAUDE.md (user's private global instructions for all projects, from the sanad plugin):`,
    '',
    `Sanad's plugin folder is ${slash}. \`\${CLAUDE_PLUGIN_ROOT}\` in Sanad's pages and commands means this folder; in a command you run, write the folder itself (the guards trust Sanad's scripts only by their real path).`,
    ...dataLine,
    '`/sanad` and every Sanad skill or agent name in this text mean the plugin name `sanad:<name>`: the skill `sanad:sanad`, the agents `sanad:routing-boss`, `sanad:sonnet-worker` and the others.',
    '',
  ].join('\n');
  return { head, rules };
}

/** The parts, each under the cap: part 1 holds the header, every next part says which part it is. Cut at line ends only. */
function parts(root = ROOT, limit = PART_LIMIT) {
  const { head, rules } = fullText(root);
  const lines = rules.split(/(?<=\n)/);   // each line keeps its own line end, so the parts joined are the text exactly
  const out = [];
  let cur = head;
  const label = (n) => `(Sanad rulebook, part ${n}, continued from part ${n - 1}:)\n`;
  for (const add of lines) {
    if (cur.length + add.length > limit) {
      out.push(cur);
      cur = label(out.length + 1);
      if (cur.length + add.length > limit) throw new Error(`a line of CLAUDE.md is longer than ${limit} characters`);
    }
    cur += add;
  }
  out.push(cur);
  return out;
}

/** One shell word: plain path characters as they are, anything else in single quotes. */
function envValue(value) {
  return /^[\w/:.+@,-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

function readInput() {
  try { return JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { return {}; }
}

// The owner's switch (lib/sanad-off.cjs): 'project', 'session', or '' when Sanad is on (or the record cannot be read).
const OFF_LINE = {
  project: "Sanad is off for this project; type 'use Sanad again in this project' to turn it on.",
  session: "Sanad is off for this session; type 'use Sanad again' to turn it on.",
};
function switchedOff(input) {
  try {
    const state = require('./lib/sanad-off.cjs').isOff({ session_id: input && input.session_id, cwd: (input && input.cwd) || process.cwd() });
    return state.off === true && OFF_LINE[state.scope] ? state.scope : '';
  } catch { return ''; }
}

function main() {
  const n = Number(process.argv[2] || '1');
  const input = readInput();
  const event = input.hook_event_name || 'SessionStart';
  if (event === 'SubagentStart' && NO_CLAUDE_MD.has(String(input.agent_type || ''))) return;
  if (event === 'SessionStart' && n === 1 && process.env.CLAUDE_ENV_FILE) {
    // A plain assignment: Bash reads it as a shell variable, PowerShell copies it into the command's environment.
    // Review 2026-12-10 (Codex, note 10): a folder with a space or another shell character is quoted, or Bash would
    // read `CLAUDE_PLUGIN_ROOT=C:/Users/a b/...` as a variable for a command named `b/...`.
    const line = `CLAUDE_PLUGIN_ROOT=${envValue(SLASH_ROOT)}`;
    try {
      const had = fs.existsSync(process.env.CLAUDE_ENV_FILE) ? fs.readFileSync(process.env.CLAUDE_ENV_FILE, 'utf8') : '';
      if (!had.split(/\r?\n/).includes(line)) fs.appendFileSync(process.env.CLAUDE_ENV_FILE, (had && !had.endsWith('\n') ? '\n' : '') + line + '\n');
    } catch { /* the rulebook still goes out; the pages also name the folder */ }
  }
  // 2026-12-11 (owner, PR 1 item 2): the owner typed "do not use Sanad in this project" (or "do not use Sanad" in this
  // session): the rulebook is not given, to the session or its helpers. On SessionStart, part 1 says so once on screen.
  // The push guard stays on. Any error reads as on: the rulebook goes out as before.
  const off = switchedOff(input);
  if (off) {
    if (event === 'SessionStart' && n === 1) process.stdout.write(JSON.stringify({ systemMessage: OFF_LINE[off] }));
    return;
  }
  let all;
  try { all = parts(); } catch (e) {
    process.stdout.write(JSON.stringify({ systemMessage: `Sanad: the rulebook could not be read (${e.message}).` }));
    return;
  }
  const text = all[n - 1];
  if (!text) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
}

if (require.main === module) main();
module.exports = { fullText, parts, envValue, PART_LIMIT, ROOT };
