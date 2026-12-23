#!/usr/bin/env node
// size-check.mjs — size a task from facts, not feelings: tiny, small, medium or big, and the roles
// each size needs.
//
// Sanad sizes every implementation before code (boss-routing.md). A size picked by feel was wrong
// more than once (2026-11-05: a "small fix" changed a function with two callers and three
// reviewers found the same regression). This reads what the change touches — access rules, the
// database, money, files and URLs, concurrency, dependencies, the shared API contract, how many
// callers each changed function has — and maps those facts to a size by fixed rules. It runs
// twice: on the planned files before code (--files) and on the real diff before review (--base);
// with --was <size> it fails when the real change grew past the size it was routed at. Before code,
// --names gives the names the places list searched: each named function in the planned files is read
// whole (attributes, signature, body) by the same content rules as a diff; without it a plan reads
// file names only (2026-11-15: a plan that removed four actions deleting stored objects by a client
// key sized small; its diff sized big). The callers of each named function are counted before code
// too, by the rules of a diff (2026-11-17: a plan read the function and did not count who calls it,
// so a task planned small turned big only on its diff — SIZE GREW — when the expert planning step
// before code was already missed). 2026-12-21 (owner, 1.6.5 item 4): a big signal that read finds in a named function is
// a LOOK line, not the plan's size (signals, below); medium signals and the callers it counts still size the plan.
//
//
// 2026-11-19: the answer as data. --json also holds `allCallers` (every caller row; the text prints 12 and a
// "+N more" note that a reader once took for a function name), `testsOnly` (every changed file is a test file and
// no other code uses one of them) and the signal `afterSave` (a changed function saves and then calls another
// system; it never raises the size). The changed files come from change-set.mjs: a FOREIGN? answer (another
// session's folder, more than 200 untracked files) ends the run with that one line before any file is read.
// --from <commit> --at <commit> is the range form: only what differs between two exact commits, for a re-check
// after a fix (the base form always compares with the merge base, so after an amend it sized the whole PR again).
//
// Usage: node size-check.mjs --repo <path> (--base <ref> | --from <commit> --at <commit> | --files <a,b,...> [--names <n1,n2,...>]) [--was <size>] [--json]
// Exit 0: sized (and not grown). 1: --was given and the change grew. 2: usage error, or not sized (FOREIGN?).
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules, createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readStack } from './stack.mjs';
import { TEST_FILE } from './check-ticket-lines.mjs';
import { isMain } from './is-main.mjs';
import { changeSet, foreignLine } from './change-set.mjs';
import { workTreeId, keyOf, readKept, keepIfSame } from './kept.mjs';
import { answerHelp } from './help.mjs';
import { isPageCode, maySend } from './page-money.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `size-check.mjs — size a task from facts, not feelings: tiny, small, medium or big, and the roles each size needs.
Usage: node size-check.mjs --repo <path> (--base <ref> | --from <commit> --at <commit> | --files <a,b,...> [--names <n1,n2,...>]) [--was <size>] [--json]
  --from and --at size only what differs between two commits (a re-check after a fix); --files sizes a planned change.
Exit 0: sized (and not grown). 1: --was given and the change grew. 2: usage error, or not sized.
Example: node {script} --repo /work/shop --base origin/develop`);

export const SIZES = ['tiny', 'small', 'medium', 'big'];
const CODE = /\.(?:cs|[cm]?[jt]sx?|py|go|java|kt|rb|php|sql|razor|cshtml|vue|svelte)$/i;
// 2026-11-18: prose is read by the very rule of the hooks (isProsePath of hooks/lib/code-paths.cjs, loaded as the other
// gate scripts load hooks/lib), so the two never disagree: .md .rst .adoc, a notes name (README, CHANGELOG, CHANGES,
// LICENSE, NOTICE, AUTHORS, NOTES, TODO) bare or as a .txt file. .mdx, every other .txt, notes.html, todo.rs, notes.bat,
// changelog.xml and every manifest or lock file are code. A copy of the rule here drifted (28 code paths sized tiny);
// if the hooks file cannot be loaded, only .md .rst .adoc are prose (more code, never less).
let proseByHooks = null;
try { proseByHooks = createRequire(import.meta.url)('../../../hooks/lib/code-paths.cjs').isProsePath; } catch { /* fallback below */ }
const DOC = { test: name => proseByHooks ? proseByHooks(name) : /\.(?:md|rst|adoc)$/i.test(name) };
// A change to one of these is a dependency change (plan and diff alike).
const REQUIREMENTS = /(?:^|\/)requirements[^/]*\.txt$/i;
// Text-only locale data: data files under a locale folder (Larkspur keeps its 277 locale bundles as
// `export default {...}` .ts modules under locales/), JSON or YAML under i18n/, messages.<lang>.json and
// .resx. Code in an i18n folder is code (2026-11-12: the i18next setup in i18n/index.ts sized "tiny").
const LOCALE = /(?:^|\/)(?:locales?|translations?|langs?)\/(?:[^/]+\/)*[^/]+\.(?:json|ya?ml|[cm]?[jt]s)$|(?:^|\/)i18n\/(?:[^/]+\/)*[^/]+\.(?:json|ya?ml)$|(?:^|\/)messages\.[\w-]+\.json$|\.resx$/i;
// Data and pictures hold no logic lines (2026-11-12: a JSON fixture, a test snapshot or an SVG counted
// toward the 400-line split). Binary files are listed by name and never read as lines.
const NOT_LOGIC = /\.(?:json|snap|svg)$/i;
// Generated code (designer files, migration snapshots, source-generator output) is not reviewed logic.
const GENERATED = /\.(?:Designer|g|g\.i|generated)\.[^/.]+$|ModelSnapshot\.cs$|(?:^|\/)(?:__generated__|generated)\//i;
const STYLE = /\.(?:css|scss|sass|less)$/i;
const SERVER_TS = /(?:^|\/)(?:app\/(?:.+\/)?route\.[jt]s|pages\/api\/.+\.[jt]s|middleware\.[jt]s|[^/]+\.server\.[jt]sx?)$/i;

// One rule per signal: the size it forces, the seat it calls, and how it is found.
export const SIGNALS = {
  schema: { size: 'big', seat: 'Database expert', label: 'database schema or migration' },
  access: { size: 'big', seat: 'Security auditor', label: 'server access rules' },
  files: { size: 'big', seat: 'Security auditor', label: 'server file or URL handling' },
  concurrency: { size: 'big', seat: 'Skeptic', label: 'concurrency, transactions or background work' },
  dependency: { size: 'big', seat: 'user approval for the package', label: 'a dependency change' },
  callersMany: { size: 'big', seat: 'Architect', label: 'a changed function with more than 10 callers' },
  query: { size: 'medium', seat: 'Database expert', label: 'database query shape' },
  contract: { size: 'medium', seat: 'contract check on both halves', label: 'the shared API contract' },
  serverEntry: { size: 'medium', seat: 'access check in every new server entry', label: 'a server action or route handler' },
  // 2026-11-18: money is Big, as loop.md and CLAUDE.md say (it was medium here while the rule text said Big).
  money: { size: 'big', seat: 'boss confirms money or not', label: 'money words' },
  // 2026-12-22 (owner, 1.6.5 item L): "Money shown on a page is not money logic." Sure page code that sends no payment and no
  // amount (moneyOnlyShown); in every other file, and when the tool cannot tell, money words are `money`, Big.
  moneyUi: { size: 'medium', seat: 'the server computes and checks this amount', label: 'money shown on a page' },
  accessUi: { size: 'medium', seat: 'server check behind each UI gate', label: 'role gating in the UI' },
  filesUi: { size: 'medium', seat: 'server check of what the client sends', label: 'file or URL handling in the client' },
  concurrencyUi: { size: 'medium', seat: 'Skeptic', label: 'timers or cross-tab state in the client' },
  infra: { size: 'medium', seat: 'deploy check', label: 'infrastructure or startup config' },
  // 2026-11-15 (user rule "one job per PR"): a large change is a question for the user, never a risk size.
  split: { size: 'small', seat: 'one job per PR: the user decides split or keep (one-job.mjs)', label: 'more than 400 logic lines or 30 files' },
  // 2026-11-12 (three sizes, user-approved): Small is one side only. Logic on both sides is Medium.
  bothSides: { size: 'medium', seat: 'the page rule and the server rule agree (the same cases tested on both)', label: 'server and page code in one change' },
  // Does not raise the size; adds the Client state lens (the seat on a panel, its checks in every review brief).
  clientState: { size: 'small', seat: 'Client state checks (the Client state seat on a panel)', label: 'client state (URL, cache, storage)' },
  // 2026-11-19: does not raise the size either; it adds the after-save questions to the review. It is found by
  // patterns in the changed function itself, so its label says what it cannot see.
  afterSave: { size: 'small', seat: 'After-save checks (the call fails, times out, runs twice or arrives late)', label: 'a call to another system after a save (a call inside an unchanged helper is not seen)' },
};
// What the afterSave signal cannot see, for a reader of the JSON when the signal is absent.
export const AFTER_SAVE_LIMIT = 'afterSave reads the changed function only (a plan: the named one): a call to another system inside a helper the change does not touch is not seen';

// A file that names any DbContext type (AppDbContext, GetRequiredService<AppDbContext>(), an
// IDbContextFactory<…>) or a DbSet is a database file, whatever its local variable is called
// (2026-11-12: BulkImportWorker.cs keeps its AppDbContext in a local `context`; `\bDbContext` missed it).
const DB_FILE = /\w*DbContext\b|IDbContextFactory<|\b(?:DbSet<|IQueryable<|_context\b|_db\b|dbContext\b|prisma\.|knex\b|drizzle\b|getRepository\(|createQueryBuilder\()/;
// A file named like an access file, or under an Auth, Authorization, Security or Permissions folder, is
// access code in plan and diff mode alike (2026-11-12: in diff mode a change in
// Api/Auth/LocalUserViewAuthorizer.cs with no access word on the changed line sized small).
const AUTH_FILE = /(?:^|\/)[^/]*(?:Auth|Authorization|Permission|Policy|Tenant|Identity)[^/]*\.(?:cs|[jt]s)$|(?:^|\/)(?:Auth|Authorization|Security|Permissions)\/(?:[^/]+\/)*[^/]+$/i;
// The same test without the word "Policy": a name or folder that says access by itself.
const AUTH_NAME = /(?:^|\/)[^/]*(?:Auth|Authorization|Permission|Tenant|Identity)[^/]*\.(?:cs|[jt]s)$|(?:^|\/)(?:Auth|Authorization|Security|Permissions)\/(?:[^/]+\/)*[^/]+$/i;
const RE = {
  schemaPath: /(?:^|\/)(?:Migrations|migrations?|prisma\/migrations|drizzle|db\/migrate)\/.+|(?:^|\/)schema\.prisma$|\.sql$|ModelSnapshot\.cs$|(?:DbContext|EntityTypeConfiguration|Configuration)\.cs$/i,
  schemaLine: /\b(?:modelBuilder|HasIndex|HasKey|HasAlternateKey|ToTable|HasColumnType|HasMaxLength|IEntityTypeConfiguration|migrationBuilder|CREATE\s+(?:TABLE|INDEX)|ALTER\s+TABLE|DROP\s+(?:TABLE|INDEX|COLUMN))\b/i,
  query: /\.(?:Where|Include|ThenInclude|OrderBy\w*|ThenBy\w*|GroupBy|Join|SelectMany|Select|Any|All|Count|LongCount|Sum|Max|Min|Average|First\w*|Single\w*|Last\w*|ToList\w*|ToArray\w*|ToDictionary\w*|AsNoTracking\w*|AsSplitQuery|Skip|Take|ExecuteUpdate\w*|ExecuteDelete\w*|findMany|findFirst|findUnique|groupBy|aggregate|upsert)\s*\(|\bFromSql\w*\(|\bSqlQuery\w*\(|\bExecuteSql\w*\(|\bsql`|\bSELECT\s.+\sFROM\s/i,
  access: /\[(?:Authorize|AllowAnonymous)\b|RequireAuthorization|AuthorizeAsync|IAuthorizationHandler|AuthorizationPolicy|\bPolicy\s*=|\bRoles\s*=|ClaimTypes\.|User\.(?:FindFirst\w*|IsInRole|Identity|Claims)|HttpContext\.User|SignInAsync|SignOutAsync|getServerSession|\bauth\(\)|\bisAdmin\b|\bhasRole\b|\bcanManage\b|\bForbid\w*\(|\bForbidden\w*|\bUnauthorized\w*\(/i,
  // A field that scopes data (campus, tenant, owner, the current user) is an access rule only on a line that
  // compares or filters with it; a DTO field, a projection or a parameter is not (2026-11-12, audit C18:
  // CampusId alone sits on 7,966 backend lines, so any edited line with it sized "big").
  // 2026-11-18: a private field starts with an underscore (`_currentUser.UserId`, 827 product lines); `\b` is no
  // boundary between `_` and a letter, so the name is read after an optional underscore.
  // 2026-11-18 (repair round 3): a current-user service (`_currentUserService.UserId`) and the call `GetCurrentUserId(`
  // are the current user too; a compare with a plain `userId` is left to the user's decision (it may size up honest filters).
  accessField: /(?<![A-Za-z0-9])_?(?:currentUser\w*|tenant\w*|campusIds?|ownerId|owner)\b|(?<![A-Za-z0-9])GetCurrentUserId\s*\(/i,
  compare: /\.(?:Where|Any|All|Contains)\s*\(|\.(?:First|Single)\w*\s*\(|\bif\s*\(|[!=]==?|&&|\|\||\s\?\s|\?\?|\[Authorize|\bRoles\b|\bClaims\b/,
  accessUi: /\bRoleGuard\b|\bProtectedRoute\b|\ballowedRoles\b|\bhasRole\b|\bisAdmin\b|\bcanManage\b|\brole\s*===?\s*['"]/i,
  // 2026-11-30 (owner, part D task 3; test 6 problem 8): a type check on a value is not role gating. `typeof role ===
  // 'string'` in a text helper sized a display fix Medium. The type check is taken out of a line before accessUi reads it.
  // Strings are emptied before this reads a line (codeOnly), so the type name may be gone: `typeof role === ''`.
  typeCheck: /\btypeof\s+[\w$.?[\]]+\s*[!=]==?\s*(['"`])\w*\1|(['"`])\w*\2\s*[!=]==?\s*typeof\s+[\w$.?[\]]+/g,
  // Stored-file code counts by its calls (a file storage service, S3 object calls and keys, file name and
  // extension handling), not by words: with comments no longer read, commit ff3b3b0405, which copies a stored
  // file across schools, had no "files" word left in its code (2026-11-12).
  files: /IFormFile|\bFormData\b|multipart|Content-Disposition|PresignedUrl|GetPreSignedURL|presign\w*|\b(?:up|down)load\w*\s*[(<]|\b(?:up|down)load\w*(?:Request|Result|Response|Stream|Options)\b|\bRedirect\w*\(|\bredirect\(|new URL\(|HttpClient|\bReturnUrl\b|\breturnUrl\b|Path\.(?:Combine|GetExtension|GetFileName\w*)|File\.(?:Open|Read|Write)\w*|FileStream|ZipArchive|\bcreateReadStream\b|\bwriteFile\w*\(|FileStorage|\b(?:Put|Get|Copy|Delete)Objects?(?:Async|Request)?\b|\w*StorageKey\b|\bObjectKey\b/i,
  money: /\b(?:price|amount|payment|invoice|refund|wallet|currency|billing|payout|subtotal|discount)\w*\b/i,
  // "tax" as its own word or a camelCase part (taxRate, TotalTax), never inside taxonomy or syntax.
  tax: /(?:\b[Tt]ax|[a-z0-9_]Tax)(?:es)?(?![a-z])/,
  concurrency: /\block\s*\(|SemaphoreSlim|Interlocked\.|BackgroundService|IHostedService|Channel<|Parallel\.|BeginTransaction\w*|TransactionScope|IsolationLevel|RowVersion|ConcurrencyCheck|\[Timestamp\]|DbUpdateConcurrencyException|FOR\s+UPDATE|idempoten\w*|\bMutex\b|SKIP\s+LOCKED/i,
  concurrencyUi: /\bsetInterval\(|BroadcastChannel|navigator\.locks|\bstorage\b.*addEventListener|visibilitychange/i,
  clientState: /\b(?:useSearchParams|setSearchParams|URLSearchParams|searchParams|useParams|localStorage|sessionStorage|queryKey|invalidateQueries|setQueryData|getQueryData|removeQueries|history\.(?:push|replace)State)\b|\bparams\.(?:get|set|delete|append)\(|\bnavigate\(/,
  contractPath: /(?:^|\/)(?:DTOs?|Contracts?|Dtos)\/|Dto\.cs$|Request\.cs$|Response\.cs$/i,
  contractLine: /\[Http(?:Get|Post|Put|Delete|Patch)\b|\[Route\(|\bMap(?:Get|Post|Put|Delete|Patch|Group)\(|ProducesResponseType/,
  contractClient: /(?:^|\/)src\/(?:types|api)\/.+\.[jt]sx?$/i,
  infra: /(?:^|\/)(?:Dockerfile[^/]*|[^/]*compose[^/]*\.ya?ml|nginx[^/]*\.conf|appsettings[^/]*\.json|\.env[^/]*|vite\.config\.[cm]?[jt]s|next\.config\.[cm]?[jt]s|Program\.cs|Startup\.cs|web\.config)$|(?:^|\/)\.github\/workflows\//i,
  lockfile: /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|packages\.lock\.json|Directory\.Packages\.props|Pipfile\.lock|poetry\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/i,
  depLine: /^\s*"(?:@[\w.-]+\/)?[\w.-]+"\s*:\s*"[~^<>=]*[\dx*]|<PackageReference\b|<PackageVersion\b/,
  // afterSave (2026-11-19). A save: the unit of work or a set-based write is sent to the database.
  saved: /\bSaveChanges(?:Async)?\s*\(|\bExecute(?:Update|Delete)(?:Async)?\s*\(|\bExecuteSql\w*\s*\(|\.\s*Commit(?:Async|Transaction(?:Async)?)?\s*\(|\bBulk(?:Insert|Update|Delete|Merge)\w*\s*\(|\.\s*(?:save|saveAll|saveChanges|commit|insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|bulkWrite|bulkCreate|createMany|upsert)\s*\(|\bprisma\s*\.\s*\w+\s*\.\s*(?:create|update|delete)\w*\s*\(|\$transaction\s*\(/,
  // A call to another system: an HTTP client call, a queue or bus send, or a member call on a value whose name
  // ends like a client of one (`_coreApiClient.SyncAsync(`, `emailSender.Send(`, `jobQueue.Enqueue(`).
  outbound: /\bnew\s+HttpClient\b|\bCreateClient\s*\(|\.\s*(?:PostAsJsonAsync|PutAsJsonAsync|PatchAsJsonAsync|PostAsync|PutAsync|PatchAsync|GetFromJsonAsync|GetStringAsync|GetStreamAsync|SendAsync|SendMessageAsync|SendMessagesAsync|PublishAsync|Publish|EnqueueAsync|Enqueue|ProduceAsync|BasicPublish|sendToQueue|sendMessage|publish|enqueue)\s*(?:<[^>()]*>)?\s*\(|\bBackgroundJob\s*\.|(?<![\w$.])(?:fetch|axios|got|ky)\s*(?:\.\s*\w+\s*)?\(|(?<![\w$])_?\w*(?:[Cc]lient|[Gg]ateway|[Pp]ublisher|[Pp]roducer|[Ww]ebhook|[Nn]otifier|[Ss]ender|[Qq]ueue|[Bb]us|[Aa]pi)\s*\??\.\s*\w+\s*(?:<[^>()]*>)?\s*\(/,
};
// One function's code lines (codeOnly): whether it saves and, after that save, calls another system. The order is
// the order of the lines; a call before the first save is another risk and is not this signal.
function savesThenCalls(code) {
  for (let i = 0; i < code.length; i++) {
    const m = RE.saved.exec(code[i]);
    if (!m) continue;
    if (RE.outbound.test(code[i].slice(m.index + m[0].length))) return true;
    for (let k = i + 1; k < code.length; k++) if (RE.outbound.test(code[k])) return true;
    return false;
  }
  return false;
}
// Signals are read in code only (codeOnly below): a word in a comment, an i18n key or a log text is no
// signal. These few are code that lives inside string text, so they are read in the whole line: SQL (in
// upper case, as written in code), the multipart and download headers, and the browser event names.
const RAW = {
  query: /\bSELECT\s.+\sFROM\s/,
  concurrency: /\bFOR\s+UPDATE\b|\bSKIP\s+LOCKED\b/,
  schema: /\b(?:CREATE\s+(?:TABLE|INDEX)|ALTER\s+TABLE|DROP\s+(?:TABLE|INDEX|COLUMN))\b/,
  files: /multipart\/form-data|content-disposition/i,
  concurrencyUi: /addEventListener\(\s*['"`](?:storage|visibilitychange)['"`]/,
};

/**
 * One source line as code only: string and template literals emptied (their quotes kept, so `role === ''`
 * still reads as a compare) and `//` and `/* *\/` comment text removed (2026-11-12, audit C18). One pass,
 * left to right. A quote with no closing quote on the line is plain text, and so is one whose "string" would
 * run into ` //` (an apostrophe in JSX text, "Don't", paired with one in a trailing comment); a URL in a
 * string has no space before its `//`.
 */
export function codeOnly(line) {
  const s = String(line ?? '');
  let out = '';
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === '/' && s[i + 1] === '/') break;
    if (c === '/' && s[i + 1] === '*') { const end = s.indexOf('*/', i + 2); if (end < 0) break; out += ' '; i = end + 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < s.length && s[j] !== c && !(s[j] === '/' && s[j + 1] === '/' && /\s/.test(s[j - 1]))) j += s[j] === '\\' ? 2 : 1;
      if (s[j] === '/') j = s.length;
      if (j < s.length) { out += c + c; i = j + 1; continue; }
    }
    out += c; i++;
  }
  return out;
}

function git(repo, args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, timeout: 30000 });
  } catch (error) { if (allowFail) return ''; throw error; }
}

// A FOREIGN? answer of the change set: nothing was read. Its message is the shared line (foreignLine).
export class ForeignError extends Error {
  constructor(foreign) { super(foreignLine(foreign)); this.name = 'ForeignError'; this.foreign = foreign; }
}
// The range form: each of the two names is resolved once to a full commit id; a name that is no commit is refused.
// `ancestor` is false when <from> is not an ancestor of <at> (an amend, a rebase): the two trees are still
// compared, and the answer says so.
function resolveRange(repo, range) {
  const id = (label, ref) => {
    if (typeof ref !== 'string' || !ref || ref.startsWith('-')) throw new Error(`${label} must be a commit, not ${JSON.stringify(ref)}`);
    const full = git(repo, ['rev-parse', '--verify', '--quiet', ref + '^{commit}'], { allowFail: true }).trim();
    if (!full) throw new Error(`${label} ${ref} is not a commit in this repository`);
    return full;
  };
  const from = id('--from', range.from), at = id('--at', range.at);
  let ancestor = true;
  try { git(repo, ['merge-base', '--is-ancestor', from, at]); } catch { ancestor = false; }
  return { from, at, ancestor };
}

// Changed files since the merge base with <base>, committed and not, as added/removed lines. A pure
// rename and a binary file have no lines: they go to `extra.renamed` ("old → new") and `extra.binary`
// (2026-11-12: both were dropped without a word, and a new untracked picture counted as code lines).
//
// 2026-11-19: the merge base and the untracked files come from change-set.mjs, the one list every tool reads. Its
// FOREIGN? answer ends the run here, before any untracked file is read (another session's folder was 1,498 files,
// each read line by line: 852 s).
// The range form: `base` is { from, at }, two exact commits. Only `git diff <from> <at>` is read: no merge base,
// no work folder, no untracked file. It also compares a commit with its amended copy, which is not its child.
export function readDiff(repo, base, extra = {}) {
  const range = base && typeof base === 'object' ? base : null;
  // A name that starts with `-` would be read by git as an option.
  if (range) for (const ref of [range.from, range.at]) if (typeof ref !== 'string' || !ref || ref.startsWith('-')) throw new Error(`the range form needs two commits, not ${JSON.stringify(ref)}`);
  const set = range ? null : changeSet(repo, base);
  if (set && set.foreign.length) throw new ForeignError(set.foreign);
  const from = range ? range.from : set.mergeBase;
  const files = new Map();
  extra.renamed = []; extra.binary = []; extra.moved = [];   // moved: both names of every rename, edited or not
  let cur = null, oldName = '', block = null;
  const endBlock = () => {
    if (!block || block.lines) return;
    if (block.binary) extra.binary.push(block.name);
    else if (block.renameFrom && block.renameTo) extra.renamed.push(`${block.renameFrom} → ${block.renameTo}`);
  };
  for (const line of git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', '--find-renames', '--src-prefix=a/', '--dst-prefix=b/', from, ...(range ? [range.at] : [])]).split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      endBlock();
      const m = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(line);
      block = { name: m ? m[2] : line.slice(11), lines: false };
      cur = null; oldName = ''; continue;
    }
    if (!cur && block) {
      if (line.startsWith('rename from ')) { block.renameFrom = line.slice(12).trim(); extra.moved.push(block.renameFrom); continue; }
      if (line.startsWith('rename to ')) { block.renameTo = line.slice(10).trim(); extra.moved.push(block.renameTo); continue; }
      if (/^Binary files .* differ$/.test(line)) { block.binary = true; continue; }
    }
    if (!cur && line.startsWith('--- ')) { oldName = line.slice(4).replace(/^a\//, '').trim(); continue; }
    if (!cur && line.startsWith('+++ ')) {
      if (block) block.lines = true;
      const newName = line.slice(4).replace(/^b\//, '').trim();
      const deleted = newName === '/dev/null';
      const name = deleted ? oldName : newName;
      cur = files.get(name) || { name, oldName: oldName === '/dev/null' ? null : oldName, from, added: [], removed: [], hunks: [], deleted };
      files.set(name, cur);
      continue;
    }
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h && cur) {
      cur.hunks.push({
        oldStart: Number(h[1]), oldCount: h[2] === undefined ? 1 : Number(h[2]),
        start: Number(h[3]), count: h[4] === undefined ? 1 : Number(h[4]),
      });
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('+')) cur.added.push(line.slice(1));
    else if (line.startsWith('-')) cur.removed.push(line.slice(1));
  }
  endBlock();
  for (const name of range ? [] : set.untracked) {
    let bytes; try { bytes = fs.readFileSync(path.join(repo, name)); } catch { continue; }
    // Git's own test: a NUL byte in the first 8000 bytes means a binary file.
    if (bytes.subarray(0, 8000).includes(0)) { extra.binary.push(name); continue; }
    const lines = bytes.toString('utf8').split(/\r?\n/);
    files.set(name, { name, added: lines, removed: [], hunks: [{ start: 1, count: lines.length }] });
  }
  return [...files.values()].filter(f => f.added.length || f.removed.length);
}

const isDoc = name => DOC.test(name);
const KIND = name => TEST_FILE.test(name) ? 'test' : isDoc(name) ? 'doc' : LOCALE.test(name) ? 'locale' : STYLE.test(name) ? 'style' : 'code';

export const fileKind = KIND;

// Signal → list of "file:hint" pieces of evidence.
// Page code: what runs in the browser. Server TypeScript (route handlers, "use server") is the server side.
const PAGE_CODE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/i;
// 2026-11-30 (owner, part D task 3; test 5 problem 13: upload code elsewhere in a named page component sized a small
// display fix Medium): in a plan, these page signals found in a named function's body do not set the size. They print
// as LOOK lines; the diff check before the review reads the changed lines and grows the size when they hold one.
export const PLAN_LOOK_ONLY = new Set(['accessUi', 'filesUi', 'concurrencyUi', 'moneyUi']);
// 2026-12-21 (owner, 1.6.5 item 4, corrected): "Only a signal whose size is big (access, money, concurrency, files or URLs,
// schema by content) becomes LOOK-only when it is found only in a named function's body. Medium signals (database query
// shape, the shared API contract, a server entry and the others) size the plan exactly as on main, so a planned query still
// gets its Database optimizer seat before code." This widens the 2026-11-30 rule above to the big signals of server code:
// an access rule in the unchanged body of two named server functions sized a medium change Big, and a six-seat panel waited
// 12 minutes for it. Found only in the body of a named function, a big signal is a LOOK line; its path or file name,
// dependencies, background files, both sides and the callers rule still size the plan. 2026-12-21 (Codex review of 1.6.5,
// finding 7: an [Authorize] above a named method became LOOK-only and lowered the plan's size): the attributes and the
// signature above the body are not the body, so a big signal there sizes the plan as on main (headOf; a definition whose
// body cannot be told from its signature is all head). A big LOOK line goes to the second look as a question
// (siblings.mjs) and adds the risk-files seat to a Small or Medium task's first review (review-brief.mjs); the diff check
// before the review reads the changed lines and grows the size when they hold one.
const LOOK_ONLY = key => PLAN_LOOK_ONLY.has(key) || SIGNALS[key].size === 'big';
/** The big signals of a plan's LOOK lines: they ask the second look a question and add the risk-files seat. */
export const bigLook = (look) => Object.fromEntries(Object.entries(look || {}).filter(([k, w]) => SIGNALS[k] && SIGNALS[k].size === 'big' && Array.isArray(w) && w.length));
// 2026-12-21 (Codex review of 1.6.5, findings 4 to 9): the saved plan and its LOOK lines, read in one way by the ready check
// and the quick lane (sanad.mjs), the first review (review-brief.mjs) and the second look (siblings.mjs).
/**
 * The size record a plan saved in the notes folder: size.json, or on a split task (`pr`) that PR's own size-pr<k>.json
 * (PR 1: also the size.json made before the split, which names no PR). null when there is none, or when it is another
 * PR's; {} when the file is there and cannot be read.
 */
export function planRecord(notesDir, pr = 0) {
  const read = (name) => {
    let text;
    try { text = fs.readFileSync(path.join(notesDir, name), 'utf8'); } catch (e) { return e && e.code === 'ENOENT' ? null : {}; }
    try { const v = JSON.parse(text.replace(/^\uFEFF/, '')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
  };
  if (!notesDir) return null;
  if (!(pr > 0)) return read('size.json');
  const own = read(`size-pr${pr}.json`);
  if (own) return 'pr' in own && own.pr !== pr ? null : own;
  const before = pr === 1 ? read('size.json') : null;
  return before && !('pr' in before) ? before : null;
}
/**
 * The big LOOK lines a size record holds: { known, look }, `look` { key: ['<repo path>:<Function>'] }. `known` is false for a
 * record that does not say (made before the LOOK lines were saved, or damaged): each caller then takes the stricter answer.
 * No record at all is known: no plan was saved, as before. 2026-12-22 (third read of 1.6.5, a record that held only
 * `{"look":{}}`): one that names no size is damaged, so its empty `look` says nothing.
 */
export function recordLook(rec) {
  if (rec && !SIZES.includes(rec.saved)) return { known: false, look: {} };
  if (!rec || rec.mode === 'diff') return { known: true, look: {} };   // a diff's signals are its changed lines
  const saved = rec.look;
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return { known: false, look: {} };
  const whole = Object.entries(saved).every(([k, w]) => SIGNALS[k] && Array.isArray(w) && w.every(x => typeof x === 'string' && /.:./.test(x)));
  return whole ? { known: true, look: bigLook(saved) } : { known: false, look: {} };
}
export function signals(files, { plan = false, repo } = {}) {
  const found = new Map();
  const look = new Map();
  found.look = look;
  // The same LOOK lines by repository path (`<path>:<Function>`, Codex review of 1.6.5, findings 5 and 8): two planned files
  // of one base name stay apart, and the size record keeps them, so the review never searches for them again by name.
  const lookAt = new Map();
  found.lookAt = lookAt;
  const sides = { server: '', page: '' };
  const add = (key, where) => {
    if (!found.has(key)) found.set(key, []);
    const list = found.get(key);
    if (list.length < 3 && !list.includes(where)) list.push(where);
  };
  for (const f of files) {
    const kind = KIND(f.name);
    if (kind !== 'code' && !RE.infra.test(f.name) && !RE.lockfile.test(f.name) && !/package\.json$|\.csproj$/i.test(f.name)) continue;
    const base = path.basename(f.name);
    const lines = plan ? [] : [...f.added, ...f.removed];
    const server = /\.cs$|\.py$|\.go$|\.java$|\.kt$|\.rb$|\.php$|\.sql$/i.test(f.name) || SERVER_TS.test(f.name) || (!plan && f.added.some(l => /^\s*['"]use server['"]/.test(l))) || (repo && /\.[cm]?[jt]sx?$/.test(f.name) && fileText(repo, f.name).slice(0, 200).includes('use server'));
    if (RE.lockfile.test(f.name) || ((/package\.json$|\.csproj$/i.test(f.name)) && (plan || lines.some(l => RE.depLine.test(l))))) add('dependency', base);
    // 2026-11-18: requirements*.txt is a dependency manifest; a comment or blank line in it is no dependency change.
    if (REQUIREMENTS.test(f.name) && (plan || lines.some(l => /^\s*[^#\s]/.test(l)))) add('dependency', base);
    if (RE.infra.test(f.name)) add('infra', base);
    if (kind !== 'code') continue;
    if (server) sides.server ||= base;
    else if (PAGE_CODE.test(f.name)) sides.page ||= base;
    // What the content rules read, and the name a hit carries: the changed lines of the file (diff mode), or each
    // function --names names, whole (plan mode, `file:Function`). A plan without --names reads names only.
    const db = !!repo && DB_FILE.test(fileText(repo, f.name));
    // Read once per file, and only when a money word is there.
    let shown = null;
    const moneyShown = () => (shown ??= !server && !db && moneyOnlyShown(repo, f));
    // `head`: the keys of the attributes and signature alone (finding 7): a big key there sizes the plan.
    const read = plan
      ? (f.named || []).map(d => ({ where: `${base}:${d.name}`, at: `${f.name}:${d.name}`, keys: contentSignals(d.code, d.raw, { server, db, moneyShown }), head: contentSignals(d.head.code, d.head.raw, { server, db, moneyShown }) }))
      : [{ where: base, keys: contentSignals(changedCode(repo, f), lines, { server, moneyShown }) }];
    const content = key => {
      for (const r of read) {
        if (!r.keys.has(key)) continue;
        if (!plan || !LOOK_ONLY(key) || (!PLAN_LOOK_ONLY.has(key) && r.head.has(key))) { add(key, r.where); continue; }
        if (!look.has(key)) look.set(key, []);
        if (!look.get(key).includes(r.where)) look.get(key).push(r.where);
        if (!lookAt.has(key)) lookAt.set(key, []);
        if (!lookAt.get(key).includes(r.at)) lookAt.get(key).push(r.at);
      }
    };
    if (RE.schemaPath.test(f.name)) add('schema', base); else content('schema');
    if (!plan && db && queryChanged(repo, f)) add('query', base); else content('query');
    if (RE.contractPath.test(f.name)) add('contract', base); else content('contract');
    if (RE.contractClient.test(f.name)) add('contract', base);
    if (SERVER_TS.test(f.name) || (!plan && f.added.some(l => /^\s*['"]use server['"]/.test(l)))) add('serverEntry', base);
    if (/(?:^|\/)middleware\.[jt]s$/i.test(f.name)) add('access', base);
    // "Policy" alone names business rules as often as access rules (ExamPolicy.cs = exam settings): in
    // diff mode, where the text can be read, such a file counts only when it speaks of authorization.
    const policyOnly = !plan && repo && !AUTH_NAME.test(f.name) && !/authoriz|ClaimsPrincipal|\[Authorize|\bIdentity\b|\bRoles?\b/i.test(fileText(repo, f.name));
    if (AUTH_FILE.test(f.name) && !policyOnly) add(server ? 'access' : 'accessUi', base);
    for (const key of ['access', 'accessUi', 'files', 'filesUi', 'concurrency', 'concurrencyUi', 'clientState', 'money', 'moneyUi']) content(key);
    // 2026-11-18: background work and transactions are read by the file and the whole function, not only by the
    // changed line (a worker's loop line, or a line between BeginTransactionAsync and CommitAsync, holds no keyword).
    if (server && repo) {
      if (isBackgroundFile(repo, f.name)) add('concurrency', base);
      else if (!plan && enclosingCode(repo, f).some(code => code.some(l => RE.concurrency.test(l)))) add('concurrency', base);
    }
    // 2026-11-19: a changed function (a plan: a named one) that saves and then calls another system, read whole.
    // Server code, or a file that names a database handle: a page's `form.save()` and `fetch(` are not this.
    if (server || db) {
      if (plan) { for (const d of f.named || []) if (savesThenCalls(d.code)) add('afterSave', `${base}:${d.name}`); }
      else if (repo && enclosingCode(repo, f).some(savesThenCalls)) add('afterSave', base);
    }
  }
  if (sides.server && sides.page) found.set('bothSides', [sides.server, sides.page]);
  return found;
}

/**
 * The signals a piece of code raises by what it says, as a Set of SIGNALS keys. Diff mode gives a file's changed
 * lines; plan mode with --names gives one named function whole. One rule set for both, so a plan and its diff
 * read code alike. `code`: its code lines (codeOnly); `raw`: the same lines whole, for RAW (SQL, header names).
 * `db`: a database file, where a query call is a query (plan mode only: diff mode reads the query statement
 * around each hunk, queryChanged). `moneyShown()`: whether money words in this file are only shown (moneyOnlyShown).
 */
function contentSignals(code, raw, { server, db = false, moneyShown = () => false }) {
  const hit = (re, rawRe) => code.some(l => re.test(l)) || (!!rawRe && raw.some(l => rawRe.test(l)));
  const keys = new Set();
  if (hit(RE.schemaLine, RAW.schema)) keys.add('schema');
  if (db && hit(RE.query, RAW.query)) keys.add('query');
  if (hit(RE.contractLine)) keys.add('contract');
  const scopedFilter = code.some(l => RE.accessField.test(l) && RE.compare.test(l));
  const uiGate = code.some(l => RE.accessUi.test(String(l).replace(RE.typeCheck, '')));
  if (server ? hit(RE.access) || scopedFilter : uiGate) keys.add(server ? 'access' : 'accessUi');
  if (hit(RE.files, RAW.files)) keys.add(server ? 'files' : 'filesUi');
  if (server && hit(RE.concurrency, RAW.concurrency)) keys.add('concurrency');
  if (hit(RE.concurrencyUi, RAW.concurrencyUi)) keys.add('concurrencyUi');
  if (!server && hit(RE.clientState)) keys.add('clientState');
  if (hit(RE.money) || hit(RE.tax)) keys.add(moneyShown() ? 'moneyUi' : 'money');
  return keys;
}
/**
 * Whether the money words of a file are only shown on a page (2026-12-22, owner, 1.6.5 item L; page-money.mjs). Both the
 * new and the old text must say so: a change that takes a payment call out of a page is a change of money logic too.
 */
function moneyOnlyShown(repo, f) {
  if (!repo) return false;
  const texts = [[f.name, fileText(repo, f.name)], [f.oldName || f.name, oldText(repo, f)]].filter(([, t]) => t.trim());
  return texts.length > 0 && texts.every(([name, text]) => {
    const isCode = codeLines(text), code = text.split(/\r?\n/).filter((_, i) => isCode[i]).join('\n');
    return !DB_FILE.test(code) && isPageCode(name, code) && !maySend(name, code);
  });
}

// A class that is a hosted service: any code change in its file is background work (2026-11-18).
// 2026-11-18 (repair round 3): the header runs to its first `{`, so a base list or parameters on later lines count; and a
// class that derives from a project base class that is a hosted service counts (hostedTypeNames, one search per run).
const BACKGROUND_FILE = /\b(?:class|record)\s+\w+[^{]*[:,]\s*(?:BackgroundService|IHostedService|IHostedLifecycleService)\b/;
const hostedCache = new Map();
function hostedTypeNames(repo) {
  if (!hostedCache.has(repo)) hostedCache.set(repo, new Set(derivedTypeNames(repo, ['BackgroundService', 'IHostedService', 'IHostedLifecycleService'])));
  return hostedCache.get(repo);
}
function isBackgroundFile(repo, name) {
  const text = fileText(repo, name);
  if (BACKGROUND_FILE.test(text)) return true;
  if (!CS.test(name)) return false;
  const hosted = hostedTypeNames(repo);
  for (const m of text.matchAll(/\b(?:class|record)\s+([A-Za-z_]\w*)/g)) if (hosted.has(m[1])) return true;
  return false;
}

const texts = new Map();
function fileText(repo, name) {
  if (!texts.has(name)) { let t = ''; try { t = fs.readFileSync(path.join(repo, name), 'utf8'); } catch { /* deleted */ } texts.set(name, t); }
  return texts.get(name);
}

// The functions a change edits: the nearest definition above each hunk, and definitions inside it.
const DEFS = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*[(<]/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/,
  /^\s*(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:React\.)?(?:useCallback|useMemo|memo|forwardRef)\(/,
  /^\s*(?:(?:public|private|protected|internal|static|virtual|override|async|sealed|abstract|partial|new|extern|unsafe)\s+)+[\w<>[\],.?() ]+?\s+([A-Za-z_]\w*)\s*(?:<[^>()]*>)?\s*\(/,
  /^\s*(?:(?:public|private|protected|static|async|readonly)\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{=]+)?\{\s*$/,
  // 2026-11-18: a C# property with logic, expression-bodied (`public bool IsLate => …;`) or with a bodied accessor
  // (`{ get { … } }`, `{ get => …; }`). An auto-property (`{ get; set; }`) holds no logic and is no definition.
  /^\s*(?:(?:public|private|protected|internal|static|virtual|override|abstract|sealed|new|required)\s+)+[\w<>[\],.?]+(?:\s+[\w<>[\],.?]+)*?\s+([A-Za-z_]\w*)\s*(?:=>|\{\s*(?:get|set|init)\s*(?:\{|=>))/,
];
const NOT_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'constructor', 'render', 'function', 'get', 'set', 'then', 'map', 'filter', 'main', 'Main', 'Dispose', 'ToString', 'Equals', 'GetHashCode', 'default', 'new', 'using', 'lock', 'foreach', 'it', 'test', 'describe']);
function defName(line) {
  for (const re of DEFS) { const m = re.exec(line); if (m && !NOT_NAMES.has(m[1]) && m[1].length >= 3) return m[1]; }
  return '';
}
// 2026-11-18 (repair round 3): a C# property written over several lines, its header alone on a line, then `{` and an
// accessor with a body (`get { … }`, `get => …;`, or `get` and `{` on their own lines). `get; set;` only is no logic.
const PROP_HEADER = /^\s*(?:(?:public|private|protected|internal|static|virtual|override|abstract|sealed|new|required)\s+)+[\w<>[\],.?]+(?:\s+[\w<>[\],.?]+)*?\s+([A-Za-z_]\w*)\s*$/;
const NOT_PROP = /\b(?:class|record|struct|interface|enum|namespace|delegate|event)\b/;
const BODIED_ACCESSOR = /^\s*(?:(?:private|protected|internal)\s+)?(?:get|set|init)\s*(?:\{|=>|$)/;
function propHeaderName(lines, at) {
  const m = PROP_HEADER.exec(lines[at] || '');
  if (!m || NOT_PROP.test(lines[at]) || NOT_NAMES.has(m[1]) || m[1].length < 3) return '';
  if (String(lines[at + 1] || '').trim() !== '{') return '';
  for (let k = at + 2; k < Math.min(lines.length, at + 9); k++) {
    if (String(lines[k] || '').trim() === '}') break;
    if (BODIED_ACCESSOR.test(lines[k])) return m[1];
  }
  return '';
}
// defName that also reads the lines under a property header.
const defNameAt = (lines, at) => defName(lines[at]) || propHeaderName(lines, at);
const indent = line => /^\s*/.exec(line || '')[0].replace(/\t/g, '    ').length;
// Opened minus closed brackets on one line, strings and line comments left out.
function bracketBalance(line) {
  const code = String(line || '').replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '').replace(/\/\/.*$/, '');
  let n = 0;
  for (const c of code) { if (c === '{' || c === '(' || c === '[') n++; else if (c === '}' || c === ')' || c === ']') n--; }
  return n;
}
/**
 * For each line of a C-style source (JS/TS/C#/Java…), whether it holds any code — false for blank lines and lines
 * that are only `//`, `/* … *\/` or JSX `{/* … *\/}` comment, including the inside of a multi-line comment.
 */
export function codeLines(text) {
  const lines = String(text).split(/\r?\n/);
  let inBlock = false, jsx = false;
  return lines.map((line) => {
    let j = 0;
    while (j < line.length) {
      if (inBlock) {
        const end = line.indexOf('*/', j);
        if (end < 0) return false;
        inBlock = false; j = end + 2;
        if (jsx) { const close = /^\s*\}/.exec(line.slice(j)); if (close) j += close[0].length; jsx = false; }
        continue;
      }
      const rest = line.slice(j);
      if (/^\s/.test(rest)) { j++; continue; }
      if (rest.startsWith('{/*')) { inBlock = true; jsx = true; j += 3; continue; }
      if (rest.startsWith('/*')) { inBlock = true; j += 2; continue; }
      if (rest.startsWith('//')) return false;
      return true;
    }
    return false;
  });
}
const C_STYLE = /\.(?:cs|[cm]?[jt]sx?|java|kt|go|php|vue|svelte)$/i;
const oldTexts = new Map();
function oldText(repo, f) {
  const key = `${f.from}:${f.oldName || f.name}`;
  if (!oldTexts.has(key)) {
    let t = '';
    if (f.from && f.oldName !== null) { try { t = git(repo, ['show', key]); } catch { /* new file */ } }
    oldTexts.set(key, t);
  }
  return oldTexts.get(key);
}
// A hunk that changes only comments or blank lines, on both sides, changes no function (2026-11-09: a reworded
// JSX comment in a dialog sized a one-line style fix "big", because the dialog has eleven callers).
function commentOnlyHunk(repo, f, h) {
  if (!C_STYLE.test(f.name) || h.oldStart == null) return false;
  const now = codeLines(fileText(repo, f.name)), before = codeLines(oldText(repo, f));
  for (let i = h.start - 1; i < h.start - 1 + h.count; i++) if (now[i]) return false;
  for (let i = h.oldStart - 1; i < h.oldStart - 1 + h.oldCount; i++) if (before[i]) return false;
  return true;
}

// The changed lines of a file (added and removed) as code only: lines that are all comment (a block comment's
// inside, a JSX comment) are left out by the file's own reading, and codeOnly empties strings and trailing comments.
function changedCode(repo, f) {
  if (!repo || !C_STYLE.test(f.name)) return [...f.added, ...f.removed].map(codeOnly);
  const now = fileText(repo, f.name).split(/\r?\n/), nowCode = codeLines(now.join('\n'));
  const old = f.from && f.oldName !== null ? oldText(repo, f).split(/\r?\n/) : [];
  const oldCode = old.length ? codeLines(old.join('\n')) : [];
  const out = [];
  for (const h of f.hunks) {
    const first = h.count ? h.start - 1 : h.start;
    for (let i = first; i < first + h.count; i++) if (nowCode[i]) out.push(codeOnly(now[i]));
    if (h.oldStart != null) for (let i = h.oldStart - 1; i < h.oldStart - 1 + h.oldCount; i++) if (oldCode[i]) out.push(codeOnly(old[i]));
  }
  return out;
}

// A line that ends a statement: blank, a comment only, `;` at its end, or a lone `}`.
function endsStatement(line) {
  const t = String(line ?? '').replace(/\/\/.*$/, '').trim();
  return t === '' || t.endsWith(';') || t === '}';
}
// Whether a hunk changes a query's shape. A query is often wrapped, so a changed predicate on the line under
// `.Where(a =>` holds no query word (2026-11-12, audit C4b). Each hunk is read with up to three unchanged
// lines above and below it that belong to the same statement (no `;` or lone `}` between): a whole three-line
// window would count a plain line next to every finished query. Comment lines and comment-only hunks do not count.
// A changed line and its old line, read with the last plain argument of each `xxxAsync(…)` call taken out: in
// an async query call that argument is the cancellation token, which never reaches the SQL (2026-11-14: a fix
// that only handed queries another token grew to medium). A lambda, an operator or a nested call there is not
// plain, so a changed predicate still differs.
const asyncTokenFree = (line) => String(line ?? '').replace(/(\w+Async\s*\((?:[^()]*?,\s*)?)[A-Za-z_][\w.]*(\s*\))/g, '$1·$2').trim();
function tokenOnlyHunk(added, removed) {
  if (!added.length || added.length !== removed.length) return false;
  let differs = false;
  for (let i = 0; i < added.length; i++) {
    if (asyncTokenFree(added[i]) !== asyncTokenFree(removed[i])) return false;
    if (String(added[i] ?? '').trim() !== String(removed[i] ?? '').trim()) differs = true;
  }
  return differs;
}
function queryChanged(repo, f) {
  const text = fileText(repo, f.name), now = text.split(/\r?\n/);
  const code = C_STYLE.test(f.name) ? codeLines(text) : null;
  const old = f.from && f.oldName !== null ? oldText(repo, f).split(/\r?\n/) : [];
  const oldCode = code && old.length ? codeLines(old.join('\n')) : null;
  for (const h of f.hunks) {
    if (commentOnlyHunk(repo, f, h)) continue;
    const seen = [];
    const first = h.count ? h.start - 1 : h.start, end = first + h.count;
    for (let i = first; i < end; i++) if (!code || code[i]) seen.push(now[i]);
    const removed = [];
    if (h.oldStart != null) for (let i = h.oldStart - 1; i < h.oldStart - 1 + h.oldCount; i++) if (!oldCode || oldCode[i]) removed.push(old[i]);
    if (tokenOnlyHunk(seen, removed)) continue;
    seen.push(...removed);
    for (let i = first - 1, k = 0; i >= 0 && k < 3 && !endsStatement(now[i]); i--, k++) if (!code || code[i]) seen.push(now[i]);
    let last = h.count ? now[end - 1] : removed[removed.length - 1];
    for (let i = end, k = 0; i < now.length && k < 3 && !endsStatement(last); i++, k++) { if (!code || code[i]) seen.push(now[i]); last = now[i]; }
    if (seen.some(l => RE.query.test(codeOnly(l)) || RAW.query.test(String(l ?? '')))) return true;
  }
  return false;
}

// A local function is called only from its own file; an exported or public one from anywhere.
const SHARED = /^\s*(?:export\b|(?:public|internal|protected)\b)/;
// Callers are counted for EVERY changed function; only the printed rows are capped at 12, and the output says
// how many more rows there were (2026-11-17, audit 5: the cap was applied before the analysis, so a 13th
// function with eleven callers could not raise the size).
const MAX_SYMBOLS = 12;
export function changedSymbols(repo, files) { return allChangedSymbols(repo, files); }
// `moved` collects the changed functions whose body moved into a new function (movedTo): they are not kept.
function allChangedSymbols(repo, files, moved = []) {
  const names = new Map(), judged = new Map();
  let added = null;
  const addedOnce = () => (added ||= addedFunctions(repo, files));
  const keep = (n, f, line, at, lines) => {
    if (!n) return;
    const key = f.name + ':' + at;
    if (!judged.has(key)) {
      const to = movedTo(repo, f, at, addedOnce);
      judged.set(key, to);
      if (to) moved.push({ name: n, file: f.name, to });
    }
    if (judged.get(key)) return;
    // One function per file, name and (C#) declaring type: two definitions named Apply in two files or two types
    // are two functions, each with its own callers (2026-11-17, audit 5: they were merged by bare name).
    const id = f.name + ':' + n + (CS.test(f.name) ? ':' + declaringType(lines, at).name : '');
    const had = names.get(id);
    // 2026-11-18: a function exported below its definition (`export default X;`, `export { X }`,
    // `module.exports = { X }`) is as shared as one exported on its own line.
    const shared = SHARED.test(line) || (JS.test(f.name) && exportedByName(repo, f.name, n));
    if (!had) names.set(id, { name: n, file: f.name, shared, at });
    else if (shared) had.shared = true;
  };
  // A method of an exported object (`export const api = { save: (id) => … }`) is reached as `api.save(…)`.
  const keepMember = (m, f) => {
    const id = f.name + ':' + m.object + '.' + (m.member || '?');
    if (!names.has(id)) names.set(id, { name: m.object + '.' + (m.member || '(member)'), object: m.object, member: m.member, file: f.name, shared: true, at: m.at });
  };
  for (const f of files) {
    if (KIND(f.name) !== 'code' || !CODE.test(f.name)) continue;
    const lines = fileText(repo, f.name).split(/\r?\n/);
    // C# reads a signature over several lines and an expression body (wide), and an attribute line belongs to
    // the method under it (2026-11-13: CSharpier's long signatures hid the method and its callers).
    const cs = CS.test(f.name);
    for (const h of f.hunks) {
      if (commentOnlyHunk(repo, f, h)) continue;
      const from = Math.max(0, h.start - 1), to = Math.min(lines.length, from + Math.max(h.count, 1));
      for (let i = from; i < to; i++) {
        keep(defNameAt(lines, i), f, lines[i], i, lines);
        const under = cs ? attributeTarget(lines, i) : -1;
        if (under >= 0) keep(defNameAt(lines, under), f, lines[under], under, lines);
      }
      const around = enclosingDef(lines, from, to, { wide: cs });
      if (around.name) keep(around.name, f, lines[around.at], around.at, lines);
      if (JS.test(f.name)) for (let i = from; i < to && i < from + 400; i++) {
        const m = memberAt(lines, i);
        if (m && (m.exported || exportedByName(repo, f.name, m.object))) keepMember(m, f);
      }
    }
  }
  return [...names.values()];
}

/**
 * The enclosing function of lines[from..to) (0-based): the nearest definition above whose body is still open
 * there (brackets opened since its line are not all closed). Scanned to the top of the file, so a change deep
 * in a large component still names that component; a sibling helper that ended before is skipped.
 * `{ name, at }`, or `{ name: '', at: -1 }` at the top level. Extracted from allChangedSymbols unchanged
 * (2026-11-12), so places.mjs names the function a hit sits in the same way. `wide` (places.mjs, and the size
 * check for C# since 2026-11-13) also reads a signature over several lines and an expression body
 * (bodyAfterSignature).
 */
function enclosingDef(lines, from, to, { wide = false } = {}) {
  // s[j] = brackets opened from line j down to the lines and still open there. A bracket opened on line j
  // (or up to two lines below a definition, for a brace on its own line) holds them when s[j] is above every
  // s[k] below it.
  let first = from; while (first < to - 1 && !String(lines[first] || '').trim()) first++;
  const depth = indent(lines[first]);
  const s = new Map(), maxBelow = new Map();
  let sum = 0, best = 0;
  for (let i = from - 1; i >= 0; i--) {
    maxBelow.set(i, best);
    sum += bracketBalance(lines[i]);
    s.set(i, sum);
    best = Math.max(best, sum);
    const n = defNameAt(lines, i);
    if (!n || depth <= indent(lines[i])) continue;
    // A lone `{` one or two lines down is this definition's body (a brace on its own line).
    const opener = [i, i + 1, i + 2].filter(j => j === i || String(lines[j] || '').trim() === '{');
    const holds = opener.some(j => j < from && s.get(j) > maxBelow.get(j));
    if (holds) return { name: n, at: i };
    if (!wide) continue;
    const body = bodyAfterSignature(lines, i);
    if (body && body.block !== undefined && body.block < from && s.get(body.block) > maxBelow.get(body.block)) return { name: n, at: i };
    if (body && body.expr && from >= body.expr[0] && from <= body.expr[1]) return { name: n, at: i };
  }
  return { name: '', at: -1 };
}

// Parentheses opened minus closed on one line, strings and line comments left out.
function parenBalance(line) {
  const code = String(line || '').replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '').replace(/\/\/.*$/, '');
  let n = 0;
  for (const c of code) { if (c === '(') n++; else if (c === ')') n--; }
  return n;
}
// The body of the definition on line i when its signature runs over several lines, as CSharpier writes a long
// one (`CreateAsync(`, the parameters, `)` alone, `{` alone): `{ block: <line of its {> }`, or for an
// expression body (`=> …;`) `{ expr: [<line of =>>, <line of its ;>] }`; null when neither is found
// (2026-11-12: the three EnsurePublishInput calls of AssignmentService.cs sat in three such methods).
function bodyAfterSignature(lines, i) {
  let open = 0;
  const name = defName(lines[i]);
  for (let k = i; k < Math.min(lines.length, i + 40); k++) {
    const before = open;
    open += parenBalance(lines[k]);
    if (open > 0) continue;
    const t = String(lines[k] || '').replace(/\/\/.*$/, '').trim(), next = String(lines[k + 1] || '').trim();
    if (t.endsWith('{')) return { block: k };
    if (next === '{') return { block: k + 1 };
    // `=>` right after the parameter list (a return type or a C# `where` between), or after the line's last `)`
    // as before (a return type with `{ … }` in it). 2026-11-13: `… Shift(DateTime at) => Clock.Round(at)` with
    // `.AddMinutes(…)` on the next line has its last `)` inside the body.
    const rest = afterParameters(k === i && name ? t.slice(Math.max(0, t.indexOf(name))) : t, before);
    const arrowHere = /^\s*(?:(?::|where\b)[^{;]*?)?=>/.test(rest) || /=>/.test(t.slice(Math.max(0, t.lastIndexOf(')'))));
    const arrow = arrowHere ? k : next.startsWith('=>') ? k + 1 : -1;
    if (arrow < 0) return null;
    let depth = 0;
    for (let m = arrow; m < Math.min(lines.length, arrow + 60); m++) {
      depth += bracketBalance(lines[m]);
      if (depth <= 0 && /;\s*$/.test(String(lines[m] || '').replace(/\/\/.*$/, ''))) return { expr: [arrow, m] };
    }
    return null;
  }
  return null;
}

// The text after the `)` that closes a parameter list on this line; `open` = parentheses still open before it.
function afterParameters(line, open) {
  const code = String(line || '').replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '');
  for (let c = 0, seen = open > 0; c < code.length; c++) {
    if (code[c] === '(') { open++; seen = true; } else if (code[c] === ')' && --open === 0 && seen) return code.slice(c + 1);
  }
  return '';
}

// C#: the line of the definition that an attribute line (`[HttpPost("x")]`, one of several stacked, or the first
// line of one that runs over several lines) sits above; -1 when line i is no attribute or no definition follows.
function attributeTarget(lines, i) {
  let depth = 0;
  for (let k = i; k < Math.min(lines.length, i + 30); k++) {
    const line = String(lines[k] || '');
    if (depth === 0) {
      if (k > i && defName(line)) return k;
      if (!/^\s*\[/.test(line)) return -1;
    }
    for (const c of codeOnly(line)) { if (c === '[') depth++; else if (c === ']') depth--; }
  }
  return -1;
}

/**
 * Plan mode with --names: each definition of a named function in one planned C#, JS or TS file, as
 * `{ name, line, shared, raw, code, head }`: the attributes or decorators stacked right above it, its signature and its whole
 * body (`raw` the lines whole, `code` its code lines through codeOnly); `head` the same two for the attributes and the
 * signature alone (headOf); `shared`: exported or public, so reached from other files (SHARED). [] for a missing file or
 * another language.
 */
function namedDefinitions(repo, file, names) {
  const cs = CS.test(file);
  if (!names || !names.length || !(cs || JS.test(file))) return [];
  const text = fileText(repo, file);
  if (!text) return [];
  const lines = text.split(/\r?\n/), isCode = codeLines(text), wanted = new Set(names), out = [];
  for (let at = 0; at < lines.length; at++) {
    if (!isCode[at]) continue;
    const name = defName(lines[at]);
    if (!name) {
      // A method of an exported object (2026-11-18): `save: (id) => …` inside `export const api = { … }`.
      const m = !cs && wanted.size ? memberAt(lines, at) : null;
      if (m && m.at === at && m.member && wanted.has(m.member) && (m.exported || exportedByName(repo, file, m.object))) {
        const raw = lines.slice(at, memberEnd(lines, at) + 1);
        out.push({ name: m.member, object: m.object, line: at + 1, shared: true, raw, code: raw.filter((_, k) => isCode[at + k]).map(codeOnly), head: headOf(lines, isCode, at, at, at + raw.length - 1, cs) });
      }
      continue;
    }
    if (!wanted.has(name)) continue;
    const from = attributesAbove(lines, at, cs), to = definitionEnd(lines, at, isCode);
    const raw = lines.slice(from, to + 1);
    out.push({ name, line: at + 1, shared: SHARED.test(lines[at]) || (!cs && exportedByName(repo, file, name)), raw, code: raw.filter((_, k) => isCode[from + k]).map(codeOnly), head: headOf(lines, isCode, from, at, to, cs) });
  }
  return out;
}
/**
 * The head of the definition on line `at` (its attributes from line `from`, its end line `to`) as `{ raw, code }`
 * (2026-12-21, Codex review of 1.6.5, finding 7): the attributes and the signature, through the line that opens the body
 * (`{` or `=>`, bodyAfterSignature). In C# the plain `=>` line is cut at its arrow (`… CanSee(long id) => User.IsInRole("x");`
 * holds its body on that line). A body that is not found this way (a one-line block, a `where` line, another shape) is
 * not told apart: the whole definition is head, so its big signals size the plan, as on main.
 */
function headOf(lines, isCode, from, at, to, cs) {
  const body = bodyAfterSignature(lines, at);
  const end = body ? Math.min(to, body.expr ? body.expr[0] : body.block) : to;
  const raw = lines.slice(from, end + 1);
  if (cs && body && body.expr && end === body.expr[0]) {
    const last = raw.length - 1, arrow = raw[last].indexOf('=>');
    // Nothing before the arrow may be a string or a comment: an arrow inside one is not the body's.
    if (arrow >= 0 && !/["'/]/.test(raw[last].slice(0, arrow))) raw[last] = raw[last].slice(0, arrow + 2);
  }
  return { raw, code: raw.filter((_, k) => isCode[from + k]).map(codeOnly) };
}
// The first line of the attributes (C#, attributeTarget) or decorators (JS/TS, one per line) stacked right above the
// definition on line `at`; `at` when there are none. A route attribute is the API contract, so it is read too.
function attributesAbove(lines, at, cs) {
  let top = at;
  if (cs) { for (let k = at - 1; k >= Math.max(0, at - 30); k--) if (attributeTarget(lines, k) === at) top = k; }
  else while (top > 0 && /^\s*@[A-Za-z_$]/.test(lines[top - 1])) top--;
  return top;
}
// The last line of the definition on line `at`: the `}` that closes its block body or the `;` that ends its expression
// body (bodyAfterSignature reads a signature over several lines); else, for a one-line body, an interface member or
// a wrapped definition (`useCallback(…)`), the first line where its brackets are closed and its statement ends.
// `at` when no end is found.
function definitionEnd(lines, at, isCode) {
  const body = bodyAfterSignature(lines, at);
  if (body && body.expr) return body.expr[1];
  let depth = 0;
  for (let k = at; k < lines.length; k++) {
    if (!isCode[k]) continue;
    const code = codeOnly(lines[k]);
    for (const c of code) { if (c === '{' || c === '(' || c === '[') depth++; else if (c === '}' || c === ')' || c === ']') depth--; }
    if (depth > 0) continue;
    if (body) { if (k >= body.block) return k; continue; }
    if (/[;})\]]\s*$/.test(code)) return k;
  }
  return at;
}
// 2026-11-18: `export default X;`, `export { X }` / `export { Y as X }`-less lists and `module.exports = X | { X }`
// name a function or object that its own line does not export. A re-export `export { X } from '…'` is another file's.
function exportedByName(repo, file, name) {
  const n = escapeRe(name), code = jsCodeText(repo, file);
  // `export default memo(X);`, `React.memo(X)`, `forwardRef(X)`, `observer(X)`: a wrapper whose first argument is the name.
  return new RegExp(`^\\s*export\\s+default\\s+${n}\\s*;?\\s*$|^\\s*export\\s+default\\s+[\\w$.]+\\s*\\(\\s*${n}\\s*[,)]|export\\s*\\{[^}]*\\b${n}\\b[^}]*\\}(?!\\s*from)|module\\.exports\\s*=\\s*(?:${n}\\b|\\{[^}]*\\b${n}\\b)|\\bexports\\.[\\w$]+\\s*=\\s*${n}\\b`, 'm').test(code);
}
// An object literal declared on one line, `const api = {` (also `Object.freeze({` and `({`).
const OBJ_DECL = /^\s*(export\s+)?(?:default\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:Object\.freeze\(\s*|\(\s*)?\{\s*$/;
// The object declaration whose braces are still open at line i (0-based): `{ at, name, exported }` or null.
function objectAt(lines, i) {
  for (let d = i - 1; d >= 0 && d >= i - 800; d--) {
    const m = OBJ_DECL.exec(lines[d]);
    if (!m) continue;
    let bal = 0, open = true;
    for (let j = d; j < i; j++) { bal += bracketBalance(lines[j]); if (bal <= 0) { open = false; break; } }
    if (open) return { at: d, name: m[2], exported: !!m[1] };
  }
  return null;
}
// The member of an object literal that holds line i: `{ object, member, at, exported }` (member '' when its key is
// no plain name: a spread, a computed key), or null outside an object or on its closing line.
// 2026-11-20 (fix round): which lines hold code, from the one reader of comments (codeLines), kept per file text. A
// comment line is a blank-free line with no code: // lines, /* */ lines and the inside of a block comment even when
// its lines have no leading star.
const codeMaps = new WeakMap();
function codeMapOf(lines) {
  let m = codeMaps.get(lines);
  if (!m) { m = codeLines(lines.join('\n')); codeMaps.set(lines, m); }
  return m;
}
function memberAt(lines, i) {
  if (!String(lines[i] || '').trim()) return null;
  const isCode = codeMapOf(lines);
  const isComment = (k) => Boolean(String(lines[k]).trim()) && !isCode[k];
  const o = objectAt(lines, i);
  if (!o) return null;
  let first = o.at + 1;
  while (first < lines.length && !String(lines[first]).trim()) first++;
  const mi = indent(lines[first]);
  if (indent(lines[i]) < mi) return null;
  // 2026-11-20 (promote-students task): a comment line (//, /* */, a JSDoc `*` line) is never a member key; one
  // above a member belongs to the member below it. It was taken as the key line, so the member had no name and
  // its callers read as unknown (size big).
  // 2026-11-20 (fix round): comment lines come from the code map, not a pattern: "*name(" is a generator member, and a
  // block comment whose lines have no leading star is still a comment.
  let from = i;
  if (isComment(i)) {
    let n = i + 1;
    while (n < lines.length && (!String(lines[n]).trim() || isComment(n))) n++;
    if (n < lines.length && indent(lines[n]) === mi && !/^\s*[\])}]/.test(lines[n])) from = n;
  }
  for (let k = from; k > o.at; k--) {
    if (!String(lines[k]).trim() || isComment(k) || indent(lines[k]) !== mi || /^\s*[\])}]/.test(lines[k])) continue;
    // 2026-11-20 (fix round): a quoted key ('get-x', "save") and a getter, setter, async or static member read as named members.
    const key = /^\s*(?:(?:static|async|get|set)\s+)*\*?\s*(?:([A-Za-z_$][\w$]*)|'([^']+)'|"([^"]+)")\s*(?::|\(|,|$)/.exec(lines[k]);
    return { object: o.name, member: key ? (key[1] || key[2] || key[3]) : '', at: k, exported: o.exported };
  }
  return null;
}
// The last line of the object member that starts on line `at`: the lines under it that are indented deeper.
function memberEnd(lines, at) {
  const mi = indent(lines[at]);
  let end = at;
  for (let k = at + 1; k < lines.length; k++) {
    if (!String(lines[k]).trim()) continue;
    if (indent(lines[k]) <= mi) break;
    end = k;
  }
  return end;
}
/**
 * Diff mode (2026-11-18): the code lines (codeOnly) of each whole function a change sits in or defines, one array per
 * function, so a content rule can read a changed line with the statements around it, as plan mode reads a named
 * function whole. [] for a language it cannot read or a hunk at the top level.
 */
function enclosingCode(repo, f) {
  if (!repo || !C_STYLE.test(f.name)) return [];
  const lines = fileText(repo, f.name).split(/\r?\n/), isCode = codeLines(lines.join('\n')), cs = CS.test(f.name);
  const seen = new Set(), out = [];
  const take = (at) => {
    if (at < 0 || seen.has(at)) return;
    seen.add(at);
    const to = definitionEnd(lines, at, isCode);
    out.push(lines.slice(at, to + 1).filter((_, k) => isCode[at + k]).map(codeOnly));
  };
  for (const h of f.hunks) {
    if (commentOnlyHunk(repo, f, h)) continue;
    const from = Math.max(0, h.start - 1), to = Math.min(lines.length, from + Math.max(h.count, 1));
    for (let i = from; i < to; i++) if (defNameAt(lines, i)) take(i);
    take(enclosingDef(lines, from, to, { wide: cs }).at);
  }
  return out;
}
/**
 * Plan mode with --names (2026-11-17): the functions whose callers are counted before code, in the shape
 * allChangedSymbols gives for a diff (`at`: the definition line, 0-based), so callers() counts both by one rule set.
 * One per planned file and name: a name defined in two planned files (a controller action and the service method it
 * calls) is two functions, each with its own callers. Several definitions of a name in one file (overloads) are one
 * function to a search by name, shared when any of them is. The file is named as git names it (`./a.ts` is `a.ts`),
 * since a caller's file is compared with it.
 */
function plannedSymbols(files) {
  const rows = new Map();
  for (const f of files) {
    const file = path.posix.normalize(f.name);
    for (const d of f.named || []) {
      const key = file + ':' + (d.object ? d.object + '.' : '') + d.name, had = rows.get(key);
      if (!had || (d.shared && !had.shared)) rows.set(key, { name: d.object ? d.object + '.' + d.name : d.name, ...(d.object ? { object: d.object, member: d.name } : {}), file, shared: d.shared, at: d.line - 1 });
    }
  }
  return [...rows.values()];
}

// A moved body is not a change (2026-11-13, PR #773: HomeworkLifecycle.MinuteOf became a one-line call to a new
// ApiInstant.MinuteOf holding the same code; counted as a change, such a method brings all its callers). Code is
// read as tokens: words, numbers, whole strings and single marks; spaces and comments are dropped.
const TOKEN = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?:\$@|@\$|\$|@)?"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|@?[A-Za-z_$][\w$]*|\d[\w.]*|=>|\?\.|\S/g;
const WORD = /^@?[A-Za-z_$][\w$]*$/;
const tokenize = text => [...String(text).matchAll(TOKEN)].filter(m => !/^(?:\s|\/[/*])/.test(m[0]));
function closing(tk, at) {
  const open = tk[at], close = { '(': ')', '[': ']', '{': '}' }[open];
  for (let k = at, d = 0; k < tk.length; k++) { if (tk[k] === open) d++; else if (tk[k] === close && --d === 0) return k; }
  return -1;
}
// Tokens split at their top-level commas (generic `<…>` counts as a bracket: `Dictionary<string, int> map`).
function splitTop(tk) {
  if (!tk.length) return [];
  const parts = [[]];
  let d = 0;
  for (const t of tk) {
    if (t === '(' || t === '[' || t === '{' || t === '<') d++; else if (t === ')' || t === ']' || t === '}' || t === '>') d--;
    if (t === ',' && d === 0) parts.push([]); else parts[parts.length - 1].push(t);
  }
  return parts;
}
// Parameter names: C# names a parameter last (`[FromBody] Dto request`, `this DateTime at`, `int x = 1`), JS and TS
// first (`...rest`, `value?: Date`). null for a parameter that has no plain name (a destructured one).
function parameterNames(tk, cs) {
  const names = [];
  for (let part of splitTop(tk)) {
    const eq = part.indexOf('=');
    if (eq >= 0) part = part.slice(0, eq);
    let name;
    if (cs) name = part.filter(t => WORD.test(t)).pop();
    else { let i = 0; while (part[i] === '.' || /^(?:public|private|protected|readonly|override)$/.test(part[i] || '')) i++; name = part[i]; }
    if (!name || !WORD.test(name)) return null;
    names.push(name);
  }
  return names;
}
// The function defined on line `at`: its parameter names, its signature (the tokens before its body), its body (the
// tokens inside its braces, or after `=>` up to its `;`) and the line its body ends on; null when it does not read
// as one (an interface member, a body that never closes).
function functionParts(lines, at, cs) {
  const name = defName(lines[at]);
  if (!name) return null;
  const text = lines.slice(at, at + 400).join('\n');
  const found = tokenize(text), tk = found.map(m => m[0]);
  const named = tk.indexOf(name);
  let p = named, q, params;
  if (p < 0) return null;
  while (p < tk.length && !['(', '=>', '{', ';'].includes(tk[p])) p++;
  if (tk[p] === '(') {
    const close = closing(tk, p);
    if (close < 0) return null;
    params = parameterNames(tk.slice(p + 1, close), cs);
    q = close + 1;
  } else if (tk[p] === '=>' && p - 1 > named && WORD.test(tk[p - 1])) { params = [tk[p - 1]]; q = p; } // `const f = a => …`
  if (!params) return null;
  // The body opens at the first `{` or `=>` after the parameters (a return type, `where` or `: base(…)` between).
  for (let d = 0; q < tk.length; q++) {
    if (d === 0 && (tk[q] === '{' || tk[q] === '=>')) break;
    if (tk[q] === '(') d++; else if (tk[q] === ')') d--; else if (tk[q] === ';' && d === 0) return null;
  }
  if (q >= tk.length) return null;
  const signature = tk.slice(0, q);
  if (tk[q] === '=>' && tk[q + 1] === '{') q++;
  const start = q + 1;
  let end = start;
  if (tk[q] === '{') end = closing(tk, q);
  else {
    for (let d = 0; end < tk.length; end++) {
      const t = tk[end];
      if (t === '(' || t === '[' || t === '{') d++;
      else if (t === ')' || t === ']' || t === '}') { if (--d < 0) break; }
      else if (t === ';' && d === 0) break;
    }
  }
  if (end < 0 || end >= tk.length) return null;
  return { params, signature, body: tk.slice(start, end), lastLine: at + (text.slice(0, found[end].index).match(/\n/g) || []).length };
}
// A body that only calls one function: `return X(args);`, `X(args);` or `=> X(args)`, X maybe qualified
// (`ApiInstant.MinuteOf`) or awaited. `{ callee: [words], args: [[tokens], …] }`, else null.
function delegateCall(body) {
  const b = body[body.length - 1] === ';' ? body.slice(0, -1) : body;
  let k = 0;
  if (b[k] === 'return') k++;
  if (b[k] === 'await') k++;
  if (!WORD.test(b[k] || '')) return null;
  const callee = [b[k++]];
  while (b[k] === '.' && WORD.test(b[k + 1] || '')) { callee.push(b[k + 1]); k += 2; }
  if (b[k] === '<') {
    const g = b.indexOf('>', k);
    if (g < 0 || b.slice(k, g).some(t => ['(', ')', ';', '{', '}'].includes(t))) return null;
    k = g + 1;
  }
  if (b[k] !== '(' || closing(b, k) !== b.length - 1) return null;
  return { callee, args: splitTop(b.slice(k + 1, -1)) };
}
// A body with its parameters numbered (a member name after `.` stays): the same code under other parameter names.
const canonical = (tk, params) => tk.map((t, i) => tk[i - 1] !== '.' && tk[i - 1] !== '?.' && params.includes(t) ? '\u0001' + params.indexOf(t) : t).join('\u0000');
// The C# and JS/TS functions this diff adds whole: definition and body all on added lines.
function addedFunctions(repo, files) {
  const out = [];
  for (const f of files) {
    if (KIND(f.name) !== 'code' || !(CS.test(f.name) || JS.test(f.name))) continue;
    const lines = fileText(repo, f.name).split(/\r?\n/), added = new Set();
    for (const h of f.hunks) for (let i = h.start - 1; i < h.start - 1 + h.count; i++) added.add(i);
    for (const i of added) {
      const name = defName(lines[i]);
      const parts = name ? functionParts(lines, i, CS.test(f.name)) : null;
      if (!parts) continue;
      let whole = true;
      for (let k = i; k <= parts.lastLine && whole; k++) whole = added.has(k);
      if (whole) out.push({ file: f.name, at: i, name, parts });
    }
  }
  return out;
}
/**
 * The file of the new function that the changed function on line `at` of f moved into, or ''. Moved: its signature
 * is unchanged; its new body only passes its own parameters, in order, to a function this diff adds whole; that
 * function's body is this function's old body (spaces, comments and parameter names aside); and the call reaches it
 * (C#: through its class, or within the same class; JS/TS: the same file, or a file this one imports). Anything
 * else is a change (2026-11-13).
 */
function movedTo(repo, f, at, added) {
  const cs = CS.test(f.name);
  if (!cs && !JS.test(f.name)) return '';
  const lines = fileText(repo, f.name).split(/\r?\n/), name = defName(lines[at]);
  const now = functionParts(lines, at, cs);
  const call = now && delegateCall(now.body);
  if (!call || call.args.length !== now.params.length || call.args.some((a, i) => a.length !== 1 || a[0] !== now.params[i])) return '';
  const callee = call.callee[call.callee.length - 1], qualifier = call.callee.slice(0, -1);
  const self = !qualifier.length || (qualifier.length === 1 && qualifier[0] === 'this');
  if (self && callee === name) return '';
  const old = oldText(repo, f).split(/\r?\n/), sig = now.signature.join('\u0000');
  let before = null;
  for (let i = 0; i < old.length && !before; i++) {
    if (defName(old[i]) !== name) continue;
    const p = functionParts(old, i, cs);
    if (p && p.signature.join('\u0000') === sig) before = p;
  }
  if (!before) return '';
  const body = canonical(before.body, before.params);
  for (const h of added()) {
    if (h.name !== callee || (h.file === f.name && h.at === at) || canonical(h.parts.body, h.parts.params) !== body) continue;
    if (cs) {
      const type = declaringType(fileText(repo, h.file).split(/\r?\n/), h.at).name;
      if (self ? h.file === f.name && type === declaringType(lines, at).name : qualifier[qualifier.length - 1] === type) return h.file;
    } else if (h.file === f.name ? self : importsFile(repo, f.name, h.file)) return h.file;
  }
  return '';
}

// The function line `at` (0-based) belongs to: the one it defines, else the one it sits in; '' at the top
// level (a module line, a class field, an attribute). For places.mjs (2026-11-12).
export function enclosingFunction(lines, at) {
  return defNameAt(lines, at) || enclosingDef(lines, at, at + 1, { wide: true }).name;
}

// 2026-11-22 (the review brief carries the code): the function line `at` (0-based) belongs to, with its span:
// { name, start, end } (0-based, end included), or null at the top level. The body ends where its curly braces
// close again; a body with no braces (`=> value;`, an expression-bodied C# member) ends at its first line that
// ends with `;` while every bracket is closed. A signature over several lines (CSharpier's `)` on its own line,
// then `{`) is part of the span. A one-line body (`function a() { return 1; }`) ends on its own line. A C# attribute
// line belongs to the member under it; a line inside an object literal's member (`save: (id) => { … }`) to that
// member (`api.save`).
const curlyCount = (line) => {
  const code = String(line || '').replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '').replace(/\/\/.*$/, '');
  let open = 0, close = 0;
  for (const c of code) { if (c === '{') open++; else if (c === '}') close++; }
  return { open, close };
};
export function functionSpan(lines, at) {
  let name = defNameAt(lines, at), start = name ? at : -1;
  if (!name) {
    const under = /^\s*\[/.test(String(lines[at] || '')) ? attributeTarget(lines, at) : -1;
    if (under >= 0 && defNameAt(lines, under)) { name = defNameAt(lines, under); start = under; }
  }
  if (!name) {
    const m = memberAt(lines, at);
    if (m && m.member) { name = `${m.object}.${m.member}`; start = m.at; }
  }
  if (!name) { const d = enclosingDef(lines, at, at + 1, { wide: true }); name = d.name; start = d.at; }
  if (!name || start < 0) return null;
  let curly = 0, all = 0, opened = false, end = start;
  for (let i = start; i < lines.length; i++) {
    const c = curlyCount(lines[i]);
    curly += c.open - c.close;
    all += bracketBalance(lines[i]);
    if (c.open > 0) opened = true;
    end = i;
    if (opened && curly <= 0) break;
    if (!opened && all <= 0 && /;\s*,?\s*$/.test(lines[i])) break;
  }
  return { name, start, end: Math.max(end, at) };
}

// A JavaScript or TypeScript export is reached only through an import of its own file. A same-named
// function in another file (each page's local `buildSchema`) or a word in a doc is not a caller
// (2026-11-09: 35 such hits sized a change whose two functions had one caller each "big"). An import
// counts only when its path resolves to the file: a relative path, or `@/` = `src/` of the nearest
// package folder, with or without the extension or `/index` (2026-11-12, audit C19: matching by base
// name made api/users.ts and types/users.ts share callers; Larkspur has 152 shared base names).
const JS = /\.[cm]?[jt]sx?$/i;
const JS_EXT = /\.[cm]?[jt]sx?$/i;
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const importsCache = new Map(), skipCache = new Map();
function packageDir(repo, file) {
  for (let dir = path.posix.dirname(file); dir && dir !== '.' && dir !== '/'; dir = path.posix.dirname(dir)) {
    if (fs.existsSync(path.join(repo, dir, 'package.json'))) return dir;
  }
  return '';
}
function resolveSpec(repo, from, spec) {
  let p;
  if (/^\.\.?(?:\/|$)/.test(spec)) p = path.posix.join(path.posix.dirname(from), spec);
  else if (spec.startsWith('@/')) p = path.posix.join(packageDir(repo, from), 'src', spec.slice(2));
  else return null;
  return p.replace(/\/$/, '').replace(JS_EXT, '');
}
// The repo paths (no extension) that a file's import, export-from, import() and require() specifiers name.
function importTargets(repo, file) {
  if (!importsCache.has(file)) {
    const out = new Set();
    for (const m of fileText(repo, file).matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"`]([^'"`\n]+)['"`]/gm)) {
      const p = resolveSpec(repo, file, m[1]);
      if (p) out.add(p);
    }
    importsCache.set(file, out);
  }
  return importsCache.get(file);
}
const importsFile = (repo, from, target) => {
  const t = target.replace(JS_EXT, '');
  for (const p of importTargets(repo, from)) if (p === t || p + '/index' === t) return true;
  return false;
};
// The files that reach `name` of `file`: the file itself, every file that imports it, and through one
// re-export (`export { name } from './file'`, a barrel) that file's importers.
export function reachingFiles(repo, file, name, candidates) {
  const targets = [file];
  const reach = new Set([file]);
  const reExport = new RegExp(`export\\s*(?:\\*|\\{[^}]*\\b${escapeRe(name)}\\b[^}]*\\})\\s*from`);
  for (let pass = 0; pass < 2; pass++) {
    for (const f of candidates) {
      if (reach.has(f) || !JS.test(f)) continue;
      if (!targets.some(t => importsFile(repo, f, t))) continue;
      reach.add(f);
      if (reExport.test(fileText(repo, f))) targets.push(f);
    }
  }
  return reach;
}
// 2026-11-17 (audit 4, repair round): JS/TS imports and re-exports read as statements from code text (comments
// left out), so a caller is followed through an alias (`{ validate as check }`, `{ validate: check }`), a default
// import, a namespace import and any chain of barrels (`export * from`, `export { validate as check } from`),
// found by the import PATH and not by the name, which a barrel importer that only uses the alias never contains.
const jsListCache = new Map(), stmtCache = new Map(), indexCache = new Map(), depsCache = new Map();
function jsFileList(repo) {
  if (!jsListCache.has(repo)) {
    jsListCache.set(repo, git(repo, ['-c', 'core.quotepath=off', 'ls-files', '--cached', '--others', '--exclude-standard'], { allowFail: true })
      .split(/\r?\n/).filter(f => f && JS.test(f) && !SKIP_PATH.test(f)));
  }
  return jsListCache.get(repo);
}
// The code of a file with comment-only lines blanked and the line structure kept (strings stay: an import path is one).
function jsCodeText(repo, file) {
  const text = fileText(repo, file), isCode = codeLines(text);
  return text.split(/\r?\n/).map((l, i) => isCode[i] ? l : '').join('\n');
}
function parseClause(clause, destructure) {
  const out = { imported: [], def: null, ns: null, star: false };
  let rest = clause;
  const ns = /\*\s*as\s+([\w$]+)/.exec(rest);
  if (ns) { out.ns = ns[1]; rest = rest.replace(ns[0], ' '); } else if (rest.includes('*')) { out.star = true; rest = rest.replace('*', ' '); }
  const br = /\{([^}]*)\}/.exec(rest);
  if (br) {
    for (const part of br[1].split(',')) {
      const p = part.trim().replace(/^type\s+/, '');
      const m = destructure ? /^([\w$]+)\s*(?::\s*([\w$]+))?/.exec(p) : /^([\w$]+)(?:\s+as\s+([\w$]+))?/.exec(p);
      if (m) out.imported.push({ name: m[1], local: m[2] || m[1] });
    }
    rest = rest.replace(br[0], ' ');
  }
  const d = /^\s*([\w$]+)\s*,?\s*$/.exec(rest);
  if (d) out.def = d[1];
  return out;
}
const normTarget = p => p.replace(JS_EXT, '').replace(/\/index$/, '');
// Every import, export-from and require / dynamic-import destructuring of a file:
// `{ kind, spec, target, from, to, imported: [{ name, local }], def, ns, star }` (lines 1-based).
function jsStatements(repo, file) {
  if (stmtCache.has(file)) return stmtCache.get(file);
  const code = jsCodeText(repo, file), out = [];
  const lineOf = i => code.slice(0, i).split('\n').length;
  const push = (m, kind, clause, spec, destructure) => {
    const p = resolveSpec(repo, file, spec);
    const from = lineOf(m.index);
    out.push({ kind, spec, target: p ? normTarget(p) : null, from, to: from + m[0].split('\n').length - 1, ...parseClause(clause, destructure) });
  };
  for (const m of code.matchAll(/(?<![\w$.])(import|export)\s+(type\s+)?([\w$\s{},*]*?)\s*from\s*(['"`])([^'"`\n]+)\4/g)) {
    if (!m[2]) push(m, m[1], m[3], m[5], false);
  }
  for (const m of code.matchAll(/(?<![\w$.])(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*(['"`])([^'"`\n]+)\2\s*\)/g)) push(m, 'require', `{${m[1]}}`, m[3], true);
  for (const m of code.matchAll(/(?<![\w$.])(?:const|let|var)\s+([\w$]+)\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*(['"`])([^'"`\n]+)\2\s*\)/g)) push(m, 'require', `* as ${m[1]}`, m[3], true);
  stmtCache.set(file, out);
  return out;
}
// Statements by the file they name, over all JS files of the repo.
function importIndex(repo) {
  if (!indexCache.has(repo)) {
    const index = new Map();
    for (const f of jsFileList(repo)) {
      for (const s of jsStatements(repo, f)) {
        if (!s.target) continue;
        if (!index.has(s.target)) index.set(s.target, []);
        index.get(s.target).push({ file: f, s });
      }
    }
    indexCache.set(repo, index);
  }
  return indexCache.get(repo);
}
function hasDefaultExport(repo, file, name) {
  const n = escapeRe(name);
  return new RegExp(`export\\s+default\\s+(?:async\\s+)?(?:function\\s*\\*?\\s*|class\\s+)${n}\\b|export\\s+default\\s+${n}\\s*;?\\s*$|export\\s+default\\s+[\\w$.]+\\s*\\(\\s*${n}\\s*[,)]|export\\s*\\{[^}]*\\b${n}\\s+as\\s+default\\b`, 'm').test(jsCodeText(repo, file));
}
/**
 * The files that reach `name` of `file` by an import PATH, through any chain of barrels:
 * `local` (file -> the names it binds it to: its own name, an alias, a default name) and
 * `ns` (file -> `{ ns, exported }` namespace imports: `ns.exported` is the use).
 */
export function followExport(repo, file, name) {
  const local = new Map(), nsMap = new Map(), seen = new Set(), queue = [{ file, exported: name }];
  if (hasDefaultExport(repo, file, name)) queue.push({ file, exported: 'default' });
  const add = (map, f, v) => { if (!map.has(f)) map.set(f, new Set()); map.get(f).add(v); };
  const index = importIndex(repo);
  while (queue.length) {
    const { file: t, exported: e } = queue.shift();
    const key = t + '\0' + e;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const { file: f, s } of index.get(normTarget(t)) || []) {
      if (f === file) continue;
      if (s.kind === 'export') {
        if (s.star && e !== 'default') queue.push({ file: f, exported: e });
        for (const im of s.imported) if (im.name === e) queue.push({ file: f, exported: im.local });
        continue;
      }
      for (const im of s.imported) if (im.name === e) add(local, f, im.local);
      if (s.def && e === 'default') add(local, f, s.def);
      if (s.ns) add(nsMap, f, JSON.stringify({ ns: s.ns, exported: e }));
    }
  }
  return { local, ns: new Map([...nsMap].map(([f, v]) => [f, [...v].map(x => JSON.parse(x))])), files: new Set([...local.keys(), ...nsMap.keys()]) };
}
// The package names a file's nearest package.json and the repo root one list (dependencies of every kind).
function dependencyNames(repo, file) {
  const names = new Set();
  for (const dir of new Set([packageDir(repo, file), ''])) {
    if (!depsCache.has(dir)) {
      let json = {};
      try { json = JSON.parse(fs.readFileSync(path.join(repo, dir, 'package.json'), 'utf8')); } catch { /* none */ }
      depsCache.set(dir, ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap(k => Object.keys(json[k] || {})));
    }
    for (const n of depsCache.get(dir)) names.add(n);
  }
  return names;
}
// An import path this search cannot follow: not relative, not `@/`, and neither a node built-in nor a package the
// project depends on (`~/rule`, `#rule`, `$lib/rule`, a tsconfig `paths` alias, a `baseUrl` path).
function unresolvablePath(repo, file, spec) {
  if (resolveSpec(repo, file, spec)) return false;
  if (spec.startsWith('node:')) return false;
  const pkg = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
  return !(builtinModules.includes(pkg) || dependencyNames(repo, file).has(pkg));
}

// The lines of a JS/TS file that name a symbol without calling it: import statements (all their lines),
// export lists and `export … from`, and `export default X;` (2026-11-12, audit C19: a component used in
// 4 files counted 12 "callers").
function jsSkipLines(repo, file) {
  if (!skipCache.has(file)) {
    const lines = fileText(repo, file).split(/\r?\n/), skip = new Set();
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*export\s+default\s+[A-Za-z_$][\w$.]*\s*;?\s*$/.test(lines[i])) { skip.add(i + 1); continue; }
      // 2026-11-18: `export default memo(Field);` names the component without using it.
      if (/^\s*export\s+default\s+[A-Za-z_$][\w$.]*\s*\(\s*[A-Za-z_$][\w$]*\s*\)\s*;?\s*$/.test(lines[i])) { skip.add(i + 1); continue; }
      if (!/^\s*(?:import\b(?!\s*\()|export\s+(?:type\s+)?(?:\*|\{))/.test(lines[i])) continue;
      // The statement runs to its closing brace, its `from '…'`, its `;` or, for `import './x'`, its path.
      for (let j = i; j < lines.length && j < i + 80; j++) {
        skip.add(j + 1);
        if (/[};]|\bfrom\s*['"`]|^\s*import\s+['"`]/.test(lines[j])) { i = j; break; }
      }
    }
    // A const { a: b } = require('./x') destructuring declares names; it does not call them.
    for (const s of jsStatements(repo, file)) if (s.kind === 'require') for (let l = s.from; l <= s.to; l++) skip.add(l);
    skipCache.set(file, skip);
  }
  return skipCache.get(file);
}

// C#: the type that declares the method on line `at` — the nearest class, record, struct or interface above
// it that is less indented — and the interfaces its declaration line lists. A method is reached through its
// type, so a C# caller sits in a file that names that type, I<Type> or one of those interfaces (2026-11-12,
// audit M6: LRK-843 changed AssignmentPublishRules.Apply, and the bare name `Apply` matched every other
// class's Apply: 18 "callers", sized big; it has 2).
const CS = /\.cs$/i;
const TYPE_DECL = /^\s*(?:(?:public|private|protected|internal|static|sealed|abstract|partial|readonly|ref|unsafe|file|new)\s+)*(?:class|record(?:\s+(?:class|struct))?|struct|interface)\s+([A-Za-z_]\w*)/;
export function declaringType(lines, at) {
  if (at == null || !lines[at]) return { name: '', names: [] };
  const depth = indent(lines[at]);
  for (let i = at - 1; i >= 0; i--) {
    const m = TYPE_DECL.exec(lines[i] || '');
    if (!m || indent(lines[i]) >= depth) continue;
    const bases = (/:\s*([^{]+)/.exec(lines[i].slice(m[0].length)) || ['', ''])[1].replace(/<[^<>]*>/g, '').split(/[\s,]+/).filter(b => /^I[A-Z]\w*$/.test(b));
    return { name: m[1], names: [...new Set([m[1], 'I' + m[1], ...bases])] };
  }
  return { name: '', names: [] };
}
// The C# types that derive from the given ones (a class or interface whose base list names one of them, generic
// arguments left out), with the interfaces each lists, through up to three levels (2026-11-18).
export function derivedTypeNames(repo, names) {
  const out = new Set(), known = new Set(names);
  let level = [...names];
  for (let pass = 0; pass < 3 && level.length; pass++) {
    const args = ['grep', '--untracked', '-n', '-w', '-I', '--no-color'];
    for (const n of level) args.push('-e', n);
    args.push('--', '*.cs');
    const next = new Set();
    for (const l of git(repo, args, { allowFail: true }).split(/\r?\n/)) {
      const m = /^.+?:\d+:(.*)$/.exec(l);
      const decl = m && TYPE_DECL.exec(m[1]);
      if (!decl) continue;
      const bases = (/:\s*([^{]+)/.exec(m[1].slice(decl[0].length)) || ['', ''])[1].replace(/<[^<>]*>/g, '').split(/[\s,]+/).filter(Boolean);
      if (!bases.some(b => level.includes(b))) continue;
      for (const t of [decl[1], ...bases.filter(b => /^I[A-Z]\w*$/.test(b))]) if (!known.has(t)) { known.add(t); out.add(t); }
      next.add(decl[1]);
    }
    level = [...next];
  }
  return [...out];
}
// An interface member's own declaration (`Task SaveAsync(int id);`) names the method without calling it.
const memberDecl = name => new RegExp(`^\\s*(?!(?:return|await|throw|yield|new|else|case|using|var|in|is|not|select|let|where|from|orderby|group|join|on|into)\\b)[A-Za-z_][\\w<>\\[\\],.? ]*?\\s${escapeRe(name)}\\s*(?:<[^>()]*>)?\\s*\\(`);

export function callers(repo, symbols) {
  // One search per name, however many files define it: a plan can name a function that two planned files each
  // define, and both rows read the same hits (2026-11-17). The hits are only filtered, never changed.
  const searched = new Map();
  const search = (name) => {
    // --untracked: a caller in a new file not yet added to git counts too (2026-11-12, audit C16).
    if (!searched.has(name)) searched.set(name, git(repo, ['grep', '--untracked', '-n', '-w', '-I', '--no-color', '-e', name], { allowFail: true }).split(/\r?\n/).filter(Boolean)
      .map(l => { const m = /^(.+?):(\d+):(.*)$/.exec(l); return m ? { file: m[1], line: Number(m[2]), text: m[3] } : null; })
      .filter(r => r && CODE.test(r.file) && !SKIP_PATH.test(r.file)));
    return searched.get(name);
  };
  return symbols.map(({ name, file, shared = true, at, object, member }) => {
    if (object) return memberCallers(repo, { name, file, object, member });
    const all = search(name);
    let rows = all.filter(r => (shared || r.file === file) && defName(r.text) !== name && !(at != null && r.file === file && r.line - 1 === at) && !/^\s*(?:\/\/|\*|#)/.test(r.text));
    let follow = null;
    if (shared && JS.test(file)) {
      follow = followExport(repo, file, name);
      const reach = new Set([...reachingFiles(repo, file, name, jsFileList(repo)), ...follow.files]);
      rows = rows.filter(r => reach.has(r.file));
    }
    // C#: only files that name the declaring type count, and a call through another type that declares the
    // same name (`HomeworkSettingsRules.Apply(`) is that type's. An extension method (`this` first
    // parameter) is called on any value, so it keeps the plain name search.
    // Another file whose own class declares a method of this name calls that method when it names it bare (or
    // through `this.`/`base.`), as C# binds it (2026-11-13, PR #773: the new ApiInstant.MinuteOf was charged with
    // the 14 bare MinuteOf( calls of HomeworkLifecycle and AssignmentPublishRules, each with its own MinuteOf: big).
    // The method's own file keeps every bare call.
    let others = null;
    const ownFiles = new Set();
    const defLines = CS.test(file) ? fileText(repo, file).split(/\r?\n/) : [];
    const type = shared ? declaringType(defLines, at) : { name: '', names: [] };
    const extension = type.name && /\(\s*this\s|^\s*this\s/.test(defLines[at] + '\n' + (defLines[at + 1] || ''));
    // A C# property with logic is read as `.Name`: its uses carry a value that need not name the declaring type
    // (`var s = list.First(); s.IsLate`), so the type-name filter is not applied to it (2026-11-18).
    const prop = !!type.name && (new RegExp('\\b' + escapeRe(name) + '\\s*(?:=>|\\{)').test(defLines[at] || '') || propHeaderName(defLines, at) === name);
    // A method of a base class is reached through the types that derive from it and their interfaces (2026-11-18).
    if (type.name && !extension) type.names = [...new Set([...type.names, ...derivedTypeNames(repo, type.names)])];
    if (type.name && !extension) {
      const names = new RegExp(`\\b(?:${type.names.map(escapeRe).join('|')})\\b`);
      const decl = memberDecl(name);
      // 2026-11-18 (repair round 3): a property read counts in a file that names the declaring type (or a type derived
      // from it, or its interface), as a method does; a same-named read of another type (User.IsActive) is not a caller.
      rows = rows.filter(r => r.file === file || (names.test(fileText(repo, r.file))
        && !(CS.test(r.file) && /\binterface\s+[A-Za-z_]/.test(fileText(repo, r.file)) && decl.test(r.text))));
      const otherTypes = new Set();
      for (const r of all) {
        if (!CS.test(r.file) || defName(r.text) !== name) continue;
        const t = declaringType(fileText(repo, r.file).split(/\r?\n/), r.line - 1).name;
        if (t && !type.names.includes(t)) { otherTypes.add(t); ownFiles.add(r.file); }
      }
      if (otherTypes.size) others = new RegExp(`\\b(?:${[...otherTypes].map(escapeRe).join('|')})\\s*\\.\\s*$`);
    }
    // Two calls on one line are two callers; a use inside a string or a trailing comment, a closing JSX tag
    // and a call through another type that declares the same name are none.
    const word = new RegExp('(?<![\\w$])' + name.replace(/[$]/g, '\\$') + '(?![\\w$])', 'g');
    const usesOf = r => {
      if (JS.test(r.file) && jsSkipLines(repo, r.file).has(r.line)) return 0;
      if (!(r.text.match(word) || []).length) return 1;
      const text = codeOnly(r.text);
      let n = 0;
      for (const m of text.matchAll(word)) {
        const before = text.slice(0, m.index);
        if (before.endsWith('</') || (others && others.test(before))) continue;
        if (prop && r.file !== file && !/\??\.\s*$/.test(before)) continue;
        if (r.file !== file && ownFiles.has(r.file) && (!/\.\s*$/.test(before) || /\b(?:this|base)\s*\.\s*$/.test(before))) continue;
        n++;
      }
      return n;
    };
    const counted = rows.map(r => ({ ...r, n: usesOf(r) })).filter(r => r.n > 0);
    // JS/TS: a caller that imports the name under another name (`{ validate as check }`, `{ validate: check }`
    // from a require or dynamic import, a default import, a barrel's `export { validate as check } from`) never
    // writes the name again, so the search above found only its import line. followExport finds those files by
    // their import path, through any chain of barrels, and the uses of each local name are counted here. A file
    // whose import statement names the function through a path this search cannot resolve, or that holds a
    // computed import / require while it uses the name, makes the count UNKNOWN, never zero (2026-11-17,
    // audit 4).
    const unresolved = [];
    if (shared && JS.test(file)) {
      const word = a => new RegExp(String.raw`(?<![\w$.])` + escapeRe(a) + String.raw`(?![\w$])`, 'g');
      const bare = (text, a) => word(a).test(text);
      const countLine = (f, lineText, i, matchers) => {
        const code = codeOnly(lineText);
        let n = 0;
        for (const [re, len] of matchers) n += [...code.matchAll(re)].filter(m => !code.slice(0, m.index).endsWith('</') && !/^\s*:/.test(code.slice(m.index + len(m)))).length;
        if (!n) return;
        const had = counted.find(r => r.file === f && r.line === i + 1);
        if (had) had.n += n; else counted.push({ file: f, line: i + 1, text: lineText, n });
      };
      for (const f of follow.files) {
        if (SKIP_PATH.test(f)) continue;
        const matchers = [];
        for (const a of follow.local.get(f) || []) if (a !== name && a !== 'default') matchers.push([word(a), m => m[0].length]);
        for (const { ns, exported } of follow.ns.get(f) || []) {
          if (exported === name || exported === 'default') continue;
          matchers.push([new RegExp(String.raw`(?<![\w$.])` + escapeRe(ns) + String.raw`\s*\.\s*` + escapeRe(exported) + String.raw`(?![\w$])`, 'g'), m => m[0].length]);
        }
        if (!matchers.length) continue;
        const skip = jsSkipLines(repo, f);
        fileText(repo, f).split(/\r?\n/).forEach((lineText, i) => { if (!skip.has(i + 1)) countLine(f, lineText, i, matchers); });
      }
      for (const f of new Set(all.map(r => r.file))) {
        if (f === file || follow.files.has(f) || !JS.test(f) || TEST_FILE.test(f) || SKIP_PATH.test(f)) continue;
        const codeLinesOf = jsCodeText(repo, f).split('\n').map(codeOnly);
        if (!codeLinesOf.some(l => bare(l, name))) continue;
        if (codeLinesOf.some(l => defName(l) === name)) continue;
        const text = jsCodeText(repo, f);
        const names = s => s.imported.some(im => im.name === name) || (s.ns && new RegExp(String.raw`(?<![\w$.])` + escapeRe(s.ns) + String.raw`\s*\.\s*` + escapeRe(name) + String.raw`(?![\w$])`).test(text));
        const bad = jsStatements(repo, f).some(s => s.target === null && unresolvablePath(repo, f, s.spec) && names(s))
          || codeLinesOf.some(l => /(?<![\w$.])(?:import|require)\s*\(\s*[^'"`\s)]/.test(l));
        if (bad) unresolved.push(f);
      }
    }
    const uses = list => list.reduce((n, r) => n + r.n, 0);
    const code = counted.filter(r => !TEST_FILE.test(r.file));
    // `places` (2026-11-22): every caller line with its repository path, for the review brief's code copy.
    const row = { name, file, count: uses(code), tests: uses(counted) - uses(code), where: code.slice(0, 6).map(r => (r.file === file ? path.basename(r.file) : r.file) + ':' + r.line), places: code.map(r => r.file + ':' + r.line) };
    if (unresolved.length) row.unresolved = unresolved;
    return row;
  });
}
// The uses of `object.member` (2026-11-18): in the object's own file and in every file that reaches the object by an
// import path, under the name the file binds it to (an alias, a default import, a namespace import). A member with no
// plain name (a spread, a computed key) has unknown callers: the row is unresolved, so it counts as more than 10.
function memberCallers(repo, { name, file, object, member }) {
  const row = { name, file, count: 0, tests: 0, where: [] };
  if (!member) { row.unresolved = [file]; return row; }
  const follow = followExport(repo, file, object), found = [];
  const use = (local, ns) => new RegExp(String.raw`(?<![\w$.])` + (ns ? escapeRe(ns) + String.raw`\s*\??\.\s*` + escapeRe(local) : escapeRe(local)) + String.raw`\s*\??\.\s*` + escapeRe(member) + String.raw`(?![\w$])`, 'g');
  // 2026-11-20 (fix round): a member with a quoted key is also used as obj['key']; that form is read on the line with its
  // strings kept (codeOnly blanks them), so the matcher is marked `raw`.
  const useKey = (local, ns) => Object.assign(new RegExp(String.raw`(?<![\w$.])` + (ns ? escapeRe(ns) + String.raw`\s*\??\.\s*` + escapeRe(local) : escapeRe(local)) + String.raw`\s*\??\.?\s*\[\s*['"]` + escapeRe(member) + String.raw`['"]\s*\]`, 'g'), { raw: true });
  const scan = (f, matchers) => {
    const skip = jsSkipLines(repo, f);
    fileText(repo, f).split(/\r?\n/).forEach((text, i) => {
      if (skip.has(i + 1)) return;
      const code = codeOnly(text), keep = text.replace(/\/\/.*$/, '');
      let n = 0;
      for (const re of matchers) n += [...(re.raw ? keep : code).matchAll(re)].length;
      if (n) found.push({ file: f, line: i + 1, n });
    });
  };
  scan(file, [use(object), useKey(object)]);
  for (const f of follow.files) {
    if (f === file || SKIP_PATH.test(f)) continue;
    const matchers = [...(follow.local.get(f) || [])].flatMap(a => [use(a), useKey(a)]);
    for (const { ns, exported } of follow.ns.get(f) || []) matchers.push(use(exported, ns), useKey(exported, ns));
    if (matchers.length) scan(f, matchers);
  }
  const sum = list => list.reduce((n, r) => n + r.n, 0);
  const code = found.filter(r => !TEST_FILE.test(r.file));
  row.count = sum(code);
  row.tests = sum(found) - row.count;
  row.where = code.slice(0, 6).map(r => (r.file === file ? path.basename(r.file) : r.file) + ':' + r.line);
  row.places = code.map(r => r.file + ':' + r.line);
  return row;
}
const SKIP_PATH = /(?:^|\/)(?:node_modules|dist|build|bin|obj|\.claude|\.agents|docs\/db)\//i;

// `plan`: the callers signal names its hit file:Function, as the other hits of a plan do (signals); a diff names
// the function alone.
export function decide(found, callerRows, files, { plan = false } = {}) {
  const logic = files.filter(f => KIND(f.name) === 'code' && !NOT_LOGIC.test(f.name) && !GENERATED.test(f.name));
  const lines = logic.reduce((n, f) => n + f.added.length + f.removed.length, 0);
  if (lines > 400 || logic.length > 30) found.set('split', [`${logic.length} code files, ${lines} lines`]);
  // An unresolved caller count counts as more than 10: unknown is never zero (2026-11-17, audit 4).
  const many = callerRows.filter(c => c.count > 10 || (c.unresolved && c.unresolved.length));
  if (many.length) found.set('callersMany', many.map(c => `${plan ? path.basename(c.file) + ':' : ''}${c.name} ×${c.unresolved && c.unresolved.length && c.count <= 10 ? '?' : c.count}`));
  let size = files.length && files.every(f => KIND(f.name) !== 'code' && !RE.infra.test(f.name) && !RE.lockfile.test(f.name) && !/package\.json$|\.csproj$/i.test(f.name)) ? 'tiny' : 'small';
  for (const key of found.keys()) if (SIZES.indexOf(SIGNALS[key].size) > SIZES.indexOf(size)) size = SIGNALS[key].size;
  return { size, lines, codeFiles: logic.length };
}

// The reviewers each size gets are the ones review-brief.mjs writes into launch.md: a tiny or small change
// gets ONE review, the Claude fresh eyes (user rule 2026-11-11). 2026-11-12: these lines still said "no
// reviewer" for tiny and three reviewers for small. 2026-11-12 (three sizes, user-approved): Medium also
// gets one review, with the full brief; the boss, the panel and the full round are for Big. 2026-11-25 (owner):
// Medium adds the other engine's review, launched together with the fresh eyes. 2026-11-28 (owner, batch c task 2):
// tiny and small get the two reviews too; Big has no Claude whole-diff seat (a Codex task keeps its own).
export function roles(size, found) {
  const seats = [...new Set([...found.keys()].map(k => SIGNALS[k].seat))];
  // 2026-11-18: no engine seat is named (a task runs on Claude or on Codex): "fresh eyes", "the other engine".
  const reviewers = 'reviewers: fresh eyes, the other engine';
  if (size === 'tiny' || size === 'small') return ['two reviews together: fresh eyes and the other engine', ...seats.map(s => '+ ' + s)];
  if (size === 'medium') return ['two reviews together: fresh eyes (full brief) and the other engine', ...seats.map(s => '+ ' + s)];
  return ['boss + expert panel before code (Pragmatist + a seat per open question)', ...seats.map(s => '+ ' + s), 'risk reviewer on the risk files', reviewers];
}

// A planned path as git spells it: Windows reads `src/Lib.ts` from `src/lib.ts`, but a caller's file is compared as
// text with the names git prints (2026-11-17, audit 5: a planned file in another letter case counted no caller).
function spelledByGit(repo, names) {
  const listed = git(repo, ['-c', 'core.quotepath=off', 'ls-files', '--cached', '--others', '--exclude-standard'], { allowFail: true }).split(/\r?\n/).filter(Boolean);
  const exact = new Set(listed), lower = new Map(listed.map(f => [f.toLowerCase(), f]));
  return names.map(n => { const c = path.posix.normalize(n); return exact.has(c) ? c : (lower.get(c.toLowerCase()) || n); });
}
// `names` (plan mode only): the names the places list searched; each one defined in a planned file is read whole
// and its callers are counted (plannedSymbols), as a diff counts the callers of each changed function.
// `range` ({ from, at }, in place of `base`): the range form of readDiff, sized as a diff.
// 2026-11-28 (owner, batch b task 2): the size of a diff is kept for the exact change set (kept.mjs: the working folder's
// tree, the base commit and its merge base with HEAD, the tools), so the checks, the one-job check and the review brief
// read one answer per change set instead of sizing it again. One changed byte is another change set. `fresh`: size it
// again and keep the new answer (for a caller that must not read a kept answer).
export function keptSizeKey(root, base) {
  const tree = workTreeId(root);
  const baseAt = git(root, ['rev-parse', '--verify', '--quiet', String(base) + '^{commit}'], { allowFail: true }).trim();
  const mergeBase = baseAt ? git(root, ['merge-base', baseAt, 'HEAD'], { allowFail: true }).trim() : '';
  const key = baseAt ? keyOf('size', tree, { base: baseAt, mergeBase }) : '';
  return { tree, key };
}
export function sizeTask({ repo, base, files: planned, names = null, range = null, fresh = false }) {
  const root = path.resolve(git(path.resolve(repo), ['rev-parse', '--show-toplevel']).trim());
  // A FOREIGN? change set (too many untracked files) is never hashed: the size below refuses it, as before.
  let foreign = true;
  try { foreign = Boolean(base && !range && !planned) && changeSet(root, base).foreign.length > 0; } catch { foreign = true; }
  const keep = base && !range && !planned && !foreign ? keptSizeKey(root, base) : null;
  if (keep && keep.key && !fresh) {
    const hit = readKept('size', root, keep.key);
    if (hit && hit.value && hit.value.size) return { ...hit.value, kept: { at: hit.at } };
  }
  const r = sizeTaskNow({ repo: root, base, files: planned, names, range });
  // Every answer has the same fields: `kept` is null when the answer was sized now.
  r.kept = null;
  // Review (batch b): a file that changed while it was sized gives an answer of other code than the key's tree: it is
  // kept only when the working folder is still that tree.
  if (keep && keep.key) keepIfSame('size', root, [[keep.key, r]], keep.tree);
  return r;
}
function clearCaches() {
  texts.clear();
  oldTexts.clear();
  importsCache.clear();
  skipCache.clear();
  jsListCache.clear(); stmtCache.clear(); indexCache.clear(); depsCache.clear(); hostedCache.clear();
}
// 2026-12-21 (owner, 1.6.5 item 4): "The LOOK lines go into the second look's brief as questions, and a big LOOK signal adds
// the risk-files seat to the first review on Small as well as on Medium." The LOOK lines of a plan alone, with no caller
// search: { key: ['<repo path>:Fn'] } for each LOOK-only signal found only in a named function of the planned files. The
// callers pick the big ones (bigLook). 2026-12-21 (Codex review of 1.6.5, finding 9): a key that another file sizes by its
// path is kept too, so a caller's file in an Auth/ folder never removes the question of the planned function.
export function planLook({ repo, files, names }) {
  const list = (Array.isArray(files) ? files : []).filter(Boolean), wanted = (Array.isArray(names) ? names : []).filter(Boolean);
  if (!list.length || !wanted.length) return {};
  const root = path.resolve(git(path.resolve(repo), ['rev-parse', '--show-toplevel']).trim());
  clearCaches();
  const planned = spelledByGit(root, list.map(n => String(n).replace(/\\/g, '/'))).map(name => ({ name, added: [], removed: [], hunks: [], named: KIND(name) === 'code' ? namedDefinitions(root, name, wanted) : [] }));
  return Object.fromEntries(signals(planned, { plan: true, repo: root }).lookAt);
}
function sizeTaskNow({ repo, base, files: planned, names = null, range = null }) {
  const root = path.resolve(git(path.resolve(repo), ['rev-parse', '--show-toplevel']).trim());
  clearCaches();
  const plan = !base && !range;
  const named = plan && names && names.length ? names : null;
  const extra = { renamed: [], binary: [], moved: [] };
  const pinned = range ? resolveRange(root, range) : null;
  const files = plan ? spelledByGit(root, planned.map(n => n.replace(/\\/g, '/'))).map(name => ({ name, added: [], removed: [], hunks: [], named: named && KIND(name) === 'code' ? namedDefinitions(root, name, named) : [] })) : readDiff(root, pinned || base, extra);
  if (pinned) pinned.workFolder = rangeWorkFolder(root, pinned, files);
  const found = signals(files, { plan, repo: root });
  // 2026-12-20 (Codex attack on PR 117): a migration or access file that was only moved, or that git calls binary, has no
  // changed line, so it gave no signal and lost the reviews of its risk. Its names count, the old one of a move too.
  for (const n of [...extra.binary, ...extra.moved].filter(n => KIND(n) === 'code')) for (const key of [...(RE.schemaPath.test(n) ? ['schema'] : []), ...(AUTH_FILE.test(n) ? ['access'] : [])]) {
    const list = found.get(key) || [], name = path.posix.basename(n);
    if (list.length < 3 && !list.includes(name)) found.set(key, [...list, name]);
  }
  const moved = [];
  const symbols = plan ? plannedSymbols(files) : allChangedSymbols(root, files, moved);
  const allRows = callers(root, symbols);
  const { size, lines, codeFiles } = decide(found, allRows, files, { plan });
  // Every function is analysed; only the printed rows are capped.
  // The rows that raised the callers signal are printed first, so the cap never hides the row that decided the size.
  const raised = c => c.count > 10 || (c.unresolved && c.unresolved.length);
  const callerRows = [...allRows.filter(raised), ...allRows.filter(c => !raised(c))].slice(0, MAX_SYMBOLS);
  let stack = null; try { stack = readStack(root); } catch { /* not fatal */ }
  const read = [...new Set(files.flatMap(f => (f.named || []).map(d => `${path.basename(f.name)}:${d.name}`)))];
  const unread = named ? named.filter(n => !files.some(f => (f.named || []).some(d => d.name === n))) : [];
  const tests = testsOnlyOf(root, files, extra);
  const r = { mode: plan ? 'plan' : 'diff', size, stack: stack && stack.line, signals: Object.fromEntries(found), roles: roles(size, found), callers: callerRows,
    moreSymbols: Math.max(0, allRows.length - MAX_SYMBOLS), moved, files: files.length, codeFiles, lines, renamed: extra.renamed, binary: extra.binary,
    names: named, read, unread, look: Object.fromEntries(found.look || []), lookAt: Object.fromEntries(found.lookAt || []),
    // 2026-11-19: every row, in the order the functions were analysed. `callers` above stays the printed, capped list.
    allCallers: allRows, testsOnly: tests.testsOnly, testsUsedBy: tests.usedBy, limits: [AFTER_SAVE_LIMIT] };
  if (pinned) r.range = pinned;
  return r;
}

// The range form reads each changed file's text, and searches callers, in the work folder. A changed file whose
// text there is not the <at> commit's would be read at the wrong lines: that is refused by name. Other tracked
// files that differ only make the caller search less exact: the answer carries `workFolder: false` and says so.
function rangeWorkFolder(root, pinned, files) {
  const differs = new Set(git(root, ['diff', '--name-only', '-z', pinned.at, '--']).split('\0').filter(Boolean));
  const wrong = files.map(f => f.name).filter(n => differs.has(n));
  if (wrong.length) throw new Error(`the work folder is not at ${pinned.at.slice(0, 10)} for ${wrong.slice(0, 3).join(', ')}${wrong.length > 3 ? ` and ${wrong.length - 3} more` : ''}: check that commit out, the range form reads the changed files from the work folder`);
  return differs.size === 0;
}

/**
 * Tests only (2026-11-19, owner rule 3: a change that touches only tests gets a light path). True when every
 * changed file is a test file by its name (TEST_FILE), pure renames (both names) and binary files too, and no
 * code that is not a test uses one of them. A file named like a test that other code imports (JS/TS, by its
 * import path) or whose types other code names (C#) is product code under a test name: `usedBy` lists
 * "<test file> ← <the file that uses it>" and the answer is false. Other languages are judged by name only.
 */
function testsOnlyOf(root, files, extra) {
  const names = [...new Set([...files.map(f => f.name), ...extra.binary, ...extra.renamed.flatMap(r => r.split(' → '))])];
  if (!names.length || !names.every(n => TEST_FILE.test(n))) return { testsOnly: false, usedBy: [] };
  const usedBy = usedByOtherCode(root, names);
  return { testsOnly: !usedBy.length, usedBy };
}
const stripExt = n => n.replace(/\.(?:d\.ts|[cm]?[jt]sx?)$/i, '');
// A test runner's own config names its setup files by path: that is the test run, not product code.
const TEST_CONFIG = /(?:^|\/)(?:vite|vitest|jest|playwright|karma|cypress|wdio)(?:\.[\w-]+)?\.config\.[cm]?[jt]s$|(?:^|\/)vitest\.workspace\.[cm]?[jt]s$/i;
function usedByOtherCode(root, names) {
  // What to search for: the import name of a JS/TS file (its base name with no extension), each type a C# file declares.
  const wanted = new Map();
  const want = (word, entry) => { if (!wanted.has(word)) wanted.set(word, []); wanted.get(word).push(entry); };
  for (const name of names) {
    if (JS.test(name)) want(stripExt(path.posix.basename(name)), { name, js: true });
    else if (CS.test(name)) for (const line of fileText(root, name).split(/\r?\n/)) { const m = TYPE_DECL.exec(line); if (m) want(m[1], { name, type: m[1] }); }
  }
  const out = new Set(), words = [...wanted.keys()].filter(Boolean);
  for (let i = 0; i < words.length; i += 100) {
    const args = ['grep', '--untracked', '-n', '-I', '--no-color', '-F'];
    for (const w of words.slice(i, i + 100)) args.push('-e', w);
    for (const l of git(root, args, { allowFail: true }).split(/\r?\n/)) {
      const m = /^(.+?):(\d+):(.*)$/.exec(l);
      if (!m || !CODE.test(m[1]) || TEST_FILE.test(m[1]) || SKIP_PATH.test(m[1]) || TEST_CONFIG.test(m[1])) continue;
      const [, file, , text] = m;
      for (const w of words.slice(i, i + 100)) {
        if (!text.includes(w)) continue;
        for (const e of wanted.get(w)) {
          if (e.js) {
            // An import path that leads to the file: a relative one resolved from the importing file, or an
            // aliased one (`@/tests/helpers`) whose folders are the end of the file's own path.
            if (!JS.test(file)) continue;
            const target = stripExt(e.name);
            for (const s of text.matchAll(/['"`]([^'"`\s]+)['"`]/g)) {
              const spec = stripExt(s[1]);
              const hit = spec.startsWith('.') ? [spec, spec + '/index'].some(p => path.posix.normalize(path.posix.join(path.posix.dirname(file), p)) === target)
                : spec.split('/').length > 2 && /\b(?:import|require|from)\b/.test(text) && ('/' + target).endsWith('/' + spec.split('/').slice(1).join('/'));
              if (hit) out.add(`${e.name} ← ${file}`);
            }
          } else if (CS.test(file) && new RegExp('(?<![\\w$])' + escapeRe(e.type) + '(?![\\w$])').test(codeOnly(text))) out.add(`${e.name} ← ${file}`);
        }
      }
    }
  }
  return [...out].sort();
}

export function format(r, was) {
  const out = [];
  if (r.stack) out.push('Stack: ' + r.stack);
  const why = Object.entries(r.signals).map(([k, w]) => `${SIGNALS[k].label} (${w.join(', ')})`);
  // 2026-11-19: a change of test files only says so (the tests-only path of the loop reads `testsOnly` in the JSON).
  out.push(`SIZE: ${r.size} (${r.mode}) — ${why.length ? why.join('; ') : r.size === 'tiny' ? (r.testsOnly ? 'tests only' : 'docs, tests, texts or styles only') : 'behavior code with no risk signal'}`);
  if (r.range) out.push(`  range: ${r.range.from.slice(0, 10)} → ${r.range.at.slice(0, 10)}${r.range.ancestor ? '' : ' (the first is not an ancestor of the second: the two trees are compared)'}${r.range.workFolder === false ? '; other files in the work folder differ from the second commit, callers were searched there' : ''}`);
  out.push('  roles: ' + r.roles.join('; '));
  // A plan can count one name in two planned files: each of those rows then carries its file (file:Function).
  const twice = c => r.callers.some(d => d !== c && d.name === c.name);
  const named = r.callers.filter(c => c.count || c.tests || (c.unresolved && c.unresolved.length)).map(c => `${twice(c) ? path.basename(c.file) + ':' : ''}${c.name} ×${c.unresolved && c.unresolved.length ? (c.count > 10 ? c.count : '?') : c.count}${c.unresolved && c.unresolved.length ? ` (not resolved: ${c.unresolved.join(', ')})` : ''}${c.tests ? ` (+${c.tests} in tests)` : ''}${c.where.length ? ' [' + c.where.join(', ') + ']' : ''}`);
  if (r.moreSymbols) named.push(`(+${r.moreSymbols} more ${r.mode === 'plan' ? 'named' : 'changed'} functions, all analysed; rows not printed)`);
  if (named.length) out.push('  callers: ' + named.join('; '));
  if (r.moved && r.moved.length) out.push('  moved, callers not counted: ' + r.moved.map(m => `${m.name} (${m.file} → ${m.to})`).join(', '));
  if (r.mode === 'plan' && !r.names) out.push('  hint: pass --names <the places list names> so the plan reads the code it will change');
  if (r.read && r.read.length) out.push('  read: ' + r.read.join(', '));
  // A name with no definition here was not read: a field or a text key, or a function in a file not planned.
  if (r.unread && r.unread.length) out.push('  not read (no definition in the planned files): ' + r.unread.join(', '));
  const look = Object.entries(r.look || {}).filter(([k]) => !(k in (r.signals || {})));
  if (look.length) out.push('  LOOK (not sized: the unchanged body of a named function; the check before the review judges the changed lines): ' + look.map(([k, w]) => `${SIGNALS[k].label} (${w.join(', ')})`).join('; '));
  if (r.mode === 'diff') out.push(`  files: ${r.files} (${r.codeFiles} code, ${r.lines} code lines changed)`);
  if (r.renamed && r.renamed.length) out.push('  renamed: ' + r.renamed.join(', '));
  if (r.binary && r.binary.length) out.push('  binary: ' + r.binary.join(', '));
  if (was && SIZES.indexOf(r.size) > SIZES.indexOf(was)) out.push(`SIZE GREW: ${was} → ${r.size}. Add before review: ${r.roles.join('; ')}`);
  // Batch b task 2: a kept answer says so.
  if (r.kept) out.push(`  kept: the same change set was sized at ${r.kept.at}; not sized again`);
  return out.join('\n');
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--json') { o.json = true; continue; }
    if (!['--repo', '--base', '--files', '--was', '--names', '--from', '--at'].includes(k) || argv[i + 1] === undefined) throw new Error('Unknown or empty option: ' + k);
    o[k.slice(2)] = argv[++i];
  }
  // The range form: --from and --at together. A --base given with them is not read (the brief's re-check passes
  // both): the range is between the two commits, whatever the base is.
  if (!o.from !== !o.at) throw new Error('--from and --at go together (two exact commits).');
  if (o.from && o.files) throw new Error('--from and --at size a real change, not planned --files.');
  if (!o.repo || (!o.from && !o.base === !o.files)) throw new Error('--repo and exactly one of --base or --files are required.');
  if (o.was && !SIZES.includes(o.was)) throw new Error('--was must be one of ' + SIZES.join(', ') + '.');
  // The real diff is read as it is; --names only tells a plan which code it will change.
  if (o.names !== undefined && (o.base || o.from)) throw new Error('--names goes with --files (plan mode), not with --base.');
  if (o.names !== undefined && !commaList(o.names).length) throw new Error('--names needs at least one name.');
  return o;
}
const commaList = s => s ? s.split(',').map(n => n.trim()).filter(Boolean) : null;

if (isMain(import.meta.url)) {
  try {
    const o = args(process.argv.slice(2));
    const r = sizeTask({ repo: o.repo, base: o.from ? undefined : o.base, files: commaList(o.files), names: commaList(o.names), range: o.from ? { from: o.from, at: o.at } : null });
    process.stdout.write((o.json ? JSON.stringify(r) : format(r, o.was)) + '\n');
    process.exitCode = o.was && SIZES.indexOf(r.size) > SIZES.indexOf(o.was) ? 1 : 0;
  } catch (error) {
    // FOREIGN? is no usage error: the shared line alone on stdout (one per folder), and once after "SIZE: " on
    // stderr, where the brief reads why a size check failed.
    if (error instanceof ForeignError) process.stdout.write(error.message + '\n');
    process.stderr.write('SIZE: ' + String(error.message).split('\n')[0] + (error instanceof ForeignError ? '\n' : '\nUsage: node size-check.mjs --repo <path> (--base <ref> | --from <commit> --at <commit> | --files <a,b,...> [--names <n1,n2,...>]) [--was <size>] [--json]\n'));
    process.exitCode = 2;
  }
}
