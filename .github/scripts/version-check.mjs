// version-check.mjs — CI, on a PR: fails when plugin files changed and the plugin's version did not go up.
// 2026-12-10 (owner): "A release whose version did not change is not delivered: claude plugin update answers 'already at
// the latest version'. Every PR that changes the plugin raises the version in plugin.json." (workflow-changes.md, Version)
// The plugin is every file outside NOT_PLUGIN: the marketplace source is the repository root, so all else is delivered.
//
//   node version-check.mjs <base ref> [<head ref>]      exit 0: fine · 1: the version must go up · 2: a wrong call
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST = '.claude-plugin/plugin.json';
const NOT_PLUGIN = [/^\.github\//, /^README\.md$/, /^LICENSE$/, /^index\.html$/, /^logo\.png$/, /^sanad\.zip$/];

export const isPluginFile = (file) => !NOT_PLUGIN.some((re) => re.test(String(file).replace(/\\/g, '/')));

/** The parts of a plain x.y.z version, or null. */
function parts(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim());
  return m ? m.slice(1).map(Number) : null;
}
/** a > b, both x.y.z. */
export function newer(a, b) {
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/**
 * The decision. changed: the files the PR changes; before: the version on the base ('' when the base has no plugin
 * yet); after: the version on the head. Returns { ok, line }.
 */
export function decide({ changed, before, after }) {
  const plugin = changed.filter(isPluginFile);
  if (!plugin.length) return { ok: true, line: 'VERSION: no plugin file changed; no new version needed' };
  if (!parts(after)) return { ok: false, line: `VERSION: FAILED — ${MANIFEST} has no x.y.z version on this branch ("${after || ''}")` };
  if (!before) return { ok: true, line: `VERSION: ${after} (the base has no plugin yet)` };
  if (newer(after, before)) return { ok: true, line: `VERSION: ${before} → ${after}, ${plugin.length} plugin file(s) changed` };
  const shown = plugin.slice(0, 5).join(', ') + (plugin.length > 5 ? ` and ${plugin.length - 5} more` : '');
  return { ok: false, line: `VERSION: FAILED — plugin files changed (${shown}) but the version is ${after} on this branch and ${before} on the base. Raise "version" in ${MANIFEST}: an update does not deliver a release whose version did not change.` };
}

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
const versionAt = (ref, cwd) => {
  const r = git(['show', `${ref}:${MANIFEST}`], cwd);
  if (!r.ok) return '';
  try { return String(JSON.parse(r.out).version || ''); } catch { return ''; }
};

export function run(base, head = 'HEAD', cwd = process.cwd()) {
  // --no-renames: a file moved out of the plugin is a removal from it (review 2026-12-10, Codex note 12: git named only
  // the new place, under .github, and the check passed).
  const diff = git(['diff', '--name-only', '--no-renames', `${base}...${head}`], cwd);
  if (!diff.ok) return { code: 2, line: `VERSION: cannot compare ${base}...${head}: ${diff.err.split('\n')[0]}` };
  const changed = diff.out ? diff.out.split('\n') : [];
  const d = decide({ changed, before: versionAt(base, cwd), after: versionAt(head, cwd) });
  return { code: d.ok ? 0 : 1, line: d.line };
}

// 2026-12-15 (owner, 1.5.0 item 27): the command sets process.exitCode and returns. process.exit() right after the write
// could drop the line on Linux and macOS, where a write to a pipe finishes later (PR #112).
if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const [base, head] = process.argv.slice(2);
  if (!base) { process.stderr.write('usage: node version-check.mjs <base ref> [<head ref>]\n'); process.exitCode = 2; }
  else {
    const r = run(base, head || 'HEAD');
    (r.code === 0 ? process.stdout : process.stderr).write(r.line + '\n');
    process.exitCode = r.code;
  }
}
