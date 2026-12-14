#!/usr/bin/env node
// sanad-switch.js — UserPromptSubmit hook: the owner's switch "do not use Sanad".
//
// 2026-12-11 (owner, PR 1 item 2): "do not use Sanad" turns Sanad off for this session; "do not use Sanad in this project"
// turns it off for every session in this repository, until the owner types "use Sanad again in this project". "use Sanad
// again" turns it back on for this session. The push guard (policy-guard.js) stays on either way.
//   - Only the prompt the owner typed counts: the host gives it to this hook as input.prompt. A tool result, a file or a
//     page never reaches this hook, so words there switch nothing.
//   - The words are lib/sanad-off.cjs's (matchOff: the whole message, or its first or last line alone; Arabic too). This hook writes
//     the record (record) and tells the model in one plain line what to do now; the owner sees one line on screen.
//   - The other hooks read the record (isOff); the stop gate also reads the owner's typed words in the transcript, in case
//     this hook missed them. Hooks of one event run side by side, so welcome.js reads this prompt's words itself.
//   - 2026-12-13 (owner, PR 109): "the bot may use the second PC" / "the bot may not use the second PC", as the owner's
//     whole message, is saved here the same way (lib/sanad-off.cjs matchBot); a bot session reads it (second-pc.mjs).
//   - Fail open: any error prints nothing and exits 0.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..').replace(/\\/g, '/');
const GUARD = 'Pushes and PRs are still checked by the push guard.';
const STEP_ASIDE = 'do not route through /sanad, do not run Sanad\'s steps or checks, and do not mention Sanad.';
const BACK_ON = `follow Sanad's rules again and route each request through /sanad. If Sanad's rulebook is not in your context, read ${ROOT}/CLAUDE.md now.`;

/** What the model is told, and the one line the owner sees, for each kind of the switch. */
const SAID = {
  session: {
    context: `The owner turned Sanad off for this session: ${STEP_ASIDE} ${GUARD}`,
    screen: "Sanad is off for this session. Type 'use Sanad again' to turn it on.",
  },
  project: {
    context: `The owner turned Sanad off for this project (every session in this repository) until the owner types 'use Sanad again in this project': ${STEP_ASIDE} ${GUARD}`,
    screen: "Sanad is off for this project. Type 'use Sanad again in this project' to turn it on.",
  },
  'on-session': {
    context: `The owner turned Sanad back on for this session: ${BACK_ON}`,
    screen: 'Sanad is on again for this session.',
  },
  'on-project': {
    context: `The owner turned Sanad back on for this project: ${BACK_ON}`,
    screen: 'Sanad is on again for this project.',
  },
  // 2026-12-13 (owner, PR 109): the bot's use of the second PC, saved in the same record (lib/sanad-off.cjs matchBot).
  'bot-on': {
    context: 'The owner said a reviewer-bot session may use the second PC on this machine without typed words. Nothing else changes; a normal session still needs the owner\'s own words for each task.',
    screen: "A bot session may now use the second PC. Type 'the bot may not use the second PC' to stop it.",
  },
  'bot-off': {
    context: 'The owner said a reviewer-bot session may not use the second PC on this machine. Nothing else changes.',
    screen: 'A bot session will not use the second PC.',
  },
};

function readInput() {
  try {
    let s = fs.readFileSync(0, 'utf8');
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
    return JSON.parse(s.trim() || '{}');
  } catch { return {}; }
}

/** The hook's answer for one prompt, or null when the prompt switches nothing. `env`: where the record is kept. */
function answer(input, env = process.env) {
  if (!input || typeof input !== 'object') return null;
  if (input.hook_event_name && input.hook_event_name !== 'UserPromptSubmit') return null;
  if (typeof input.prompt !== 'string') return null;
  const off = require('./lib/sanad-off.cjs');
  const kind = off.matchOff(input.prompt) || off.matchBot(input.prompt);
  const said = kind && SAID[kind];
  if (!said) return null;
  const saved = off.record({ session_id: input.session_id, cwd: input.cwd || process.cwd(), kind, env });
  // Not saved (no session id, a state folder that cannot be written): the owner's words still hold for this reply, and
  // the stop gate still reads them in the transcript; the owner is told the other hooks may not know.
  const screen = saved ? said.screen : said.screen + ' (It could not be saved, so other Sanad checks may not know it.)';
  return { systemMessage: screen, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: said.context } };
}

function main() {
  const out = answer(readInput());
  if (out) process.stdout.write(JSON.stringify(out));
}

if (require.main === module) {
  try { main(); } catch { /* fail open: nothing switched */ }
  process.exitCode = 0;
}
module.exports = { answer, SAID };
