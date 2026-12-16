---
name: demo
description: Interactive, screen-shareable walkthrough of the Sanad framework. Shows a numbered menu of the skills and a new machine's first day; the user picks one and you render a short description plus a realistic example of what running it looks like, one card at a time. Presentation only — never create files, spawn agents, run git, or open PRs. Use when the user types /demo or wants to show/explain Sanad to a group.
disable-model-invocation: true
argument-hint: "[all | card number or skill name]"
---

<!-- Author: Eng. Mohammed Almutairi - Developzone.net -->

# /demo — guided Sanad walkthrough (for screen-share)

A paced, interactive tour that **shows people what Sanad is and what each skill looks like**. The user drives: print the menu, they pick a card, you render it, then offer the next.

**This is a presentation, NOT a run.** Make no tool calls: no files, subagents, git or shell commands, no PRs. Every "How it looks" block is a scripted illustration; render it verbatim. Never claim a real build, test or PR happened; to run something for real, point them at the real skill (`/gate`, `/ship`, …).

Loop order: **braintrust → gate → ship**. **`/sanad`** (card 0) runs the whole loop on one task in a single command. Cards 4–8 show a new machine's first day: the welcome, the machine check, the stack check, the update notice and the PR link without the GitHub CLI.

## How to run it

1. Print the **Intro + menu** (below).
2. **Wait** for a number or skill name. Never dump all cards at once.
3. Render the matching **card** as scripted: box, "How it looks", one-line takeaway (`→`).
4. After each card, offer the next step in one line: `next`, a number/name to jump, or `menu`. `next` after cards 0–7 → the next card by number; after card 8 → the **Outro**.
5. Always close on the **Outro**, the call to action, whether they walked 0→8 or jumped around.

Arguments:

- `/demo` → intro + menu, then wait.
- `/demo all` → the full deck in one response: cards 0→8, then the Outro. The one exception to one card per message: for a handout or scroll-through, not a live tour.
- `/demo <n>` or `/demo <name>` → jump to that card. Partial names count: `brain` → card 1, `welcome` → card 4, `machine` → card 5, `stack` → card 6, `update` → card 7, `gh` → card 8.
- Anything else → one line ("Didn't catch that — pick a number.") and the menu again.

## Presentation rules

- **One card per message** (except `/demo all`), at talking pace.
- **Cards render inside a fenced code block, byte-for-byte.** The boxes are hand-aligned for a monospace font: never reflow, translate or decorate them; no emoji or commentary inside the fence.
- The **delete-your-own-comment** example is the through-line of the loop cards: card 1 decides it, 2 proves it, 3 ships it, and card 8 opens its PR on a machine without the GitHub CLI. Point that out as you go.
- Questions mid-tour: answer in one or two lines, then re-offer `next | menu`.
- Narrate in the audience's language (Arabic or English); the cards stay verbatim.
- Never fake a "live" run: an invented pass is what Sanad exists to prevent. Asked if the output is real, say it is a scripted illustration and point at the real skill.

---

## Intro + menu

```
  سند SANAD — the loop. each card = one link in the chain.
  nothing ships until every link is checked.

   0  /sanad       one task → the whole loop
   1  /braintrust  many helpers → one answer
   2  /gate        prove it builds and passes
   3  /ship        explain it → draft PR (never prod)

  a new machine, first day:
   4  welcome      a short hello, once, in your language
   5  machine      checks Node.js and Git, offers the install
   6  stack        proven stack? if not, finds its commands
   7  update       one line when a newer version is out
   8  no gh        the PR as a browser link
```

Then ask: *“Pick a number (or say `all`).”*

---

## Cards

### 0 · /sanad — run the loop

```
┌─ 0 · /sanad — run the loop ──────────────────────┐
│ Hand it one task. It runs the whole chain:       │
│ decide → build → prove → ask before the push.    │
└──────────────────────────────────────────────────┘
```

**How it looks** — you type: `/sanad let users delete their own comment`

```
  ▸ size: big, experts plan first — delete rights + a new column · places: 3
  ▸ checked: 2 facts confirmed, 0 not sure yet
  ▸ /braintrust   → soft-delete + "[deleted]"; owner check on the server
  ▸ built: 4 files changed, 5 tests pass
  ▸ red: the 5 new tests fail on the old code
  REVIEW: PASS
  GATE: PASS
  Pushing feat/delete-comment → PR base staging. Approve?  ▌
```

→ one command runs every link — and the push still waits for you.

---

### 1 · /braintrust — decide

```
┌─ 1 · /braintrust — decide ───────────────────────┐
│ A few Claude helpers argue, each from a          │
│ different view. Then ONE clear answer.           │
└──────────────────────────────────────────────────┘
```

**How it looks** — you type: `/braintrust soft-delete or hard-delete a comment?`

```
  Pragmatist  Hard delete is one statement. Ship it.
  Architect   Soft-delete keeps threads intact + the filter clean.
  Skeptic     Hard loses the audit trail — and check owner (IDOR).
  Data/scale  Deleted rows pile up; index the filter or lists rot.
  Product     "Delete" should vanish — show "[deleted]", not text.
  ───────────────────────────────────────────────────────────
  Decision    Soft-delete + tombstone; enforce ownership server-side
              (404 if not owner), index the filter column. (Architect
              + Product lead; Skeptic's IDOR + audit points fold in.)
```

→ five views settle a tough choice → one answer, not a guess.

---

### 2 · /gate — verify

```
┌─ 2 · /gate — verify ─────────────────────────────┐
│ Run the full check. Show the real output —       │
│ never a guessed pass. No output = no claim.      │
└──────────────────────────────────────────────────┘
```

**How it looks** — you type: `/gate`

```
  $ dotnet build   → Build succeeded. 0 Warnings, 0 Errors
  $ dotnet test    → Passed!  5 tests
     ✓ owner deletes own   → 204, hidden
     ✓ not owner           → 404                    (security/IDOR)
     ✓ anonymous           → 401
     ✓ unknown id          → 404
     ✓ double delete       → second is 404
```

→ really correct: it builds, tests pass, and the IDOR test passes.

---

### 3 · /ship — push

```
┌─ 3 · /ship — push ───────────────────────────────┐
│ Explain the change, then open a DRAFT PR         │
│ to staging. Never main/prod. Asks first.         │
└──────────────────────────────────────────────────┘
```

**How it looks** — you type: `/ship`

```
  What I changed and why
    soft-delete for comments (DeletedAt) + DELETE endpoint + 5 tests;
    it keeps threads whole; the owner check runs on the server
  How I checked it
    build clean · 5/5 tests · IDOR + double-delete negatives
  Risk       1 migration (add column) · rollback = drop column
  Not done   the browser check is yours
  ──────────────────────────────────────────────────────────
  Pushing feat/delete-comment → PR base staging (DRAFT). Approve?  ▌
```

→ a clear brief + draft PR you approve. Sanad never merges for you.

---

### 4 · welcome — the first message

```
┌─ 4 · welcome — the first message ────────────────┐
│ On a new machine, your first message gets a      │
│ short welcome, once, in the language you wrote.  │
└──────────────────────────────────────────────────┘
```

**How it looks** — on a new machine you type: `add a filter for closed orders`

```
  Sanad is on.
  What it does:
  - finds every place your request touches;
  - shows a short plan before any code;
  - proves a fix with a test that fails before and passes after;
  - independent reviewers check the change;
  - tries the changed page in a browser;
  - never pushes without your yes.
  How to start: write the task, or give a Jira ticket.
  Who reviews here: Claude reviewers (Opus and Sonnet),
                    Codex as the second engine on big tasks.
  A second task at the same time: claude -w <name>
  Jira: give the ticket key.
  ──────────────────────────────────────────────────────────
  Now, the filter for closed orders…
```

→ said once per machine; then it answers your message as usual.

---

### 5 · machine check — Node.js and Git

```
┌─ 5 · machine check — Node.js and Git ────────────┐
│ Every new session checks both. One missing?      │
│ It offers the official install, runs it on yes.  │
└──────────────────────────────────────────────────┘
```

**How it looks** — a new Windows PC with Git but no Node.js:

```
  Node.js is missing on this PC (Git is here).
  Sanad needs Node.js 20 or newer. The official install:
    winget install OpenJS.NodeJS.LTS
  Run it now?  ▌
```

→ the check itself needs no Node.js; nothing installs without your yes.

---

### 6 · stack check — the first task in a repo

```
┌─ 6 · stack check — the first task in a repo ─────┐
│ Says if Sanad has playbooks for your stack.      │
│ If not: finds the test and build commands in     │
│ project files, then CI, then the usual ones;     │
│ runs them once, saves them for this machine.     │
│ Asks you only when none works, and then once.    │
└──────────────────────────────────────────────────┘
```

**How it looks** — a proven stack:

```
  Stack: .NET 9 · EF Core 9 · MySQL 8.4 · React 19 + Vite 7 · tests: xUnit, Vitest · proven
```

A stack with no playbook:

```
  Stack: no known stack files · not proven — the first task finds and tries the test and build commands
  PROJECT commands: test: go test -race ./... (from .github/workflows/ci.yml job test step "Test") · build: go build ./... (from usual command for Go (go.mod))
```

→ no question when a command works; one question per repo and machine only when none does.

---

### 7 · update — a newer version is out

```
┌─ 7 · update — a newer version is out ────────────┐
│ One line at session start, once per version.     │
│ You choose when to update.                       │
└──────────────────────────────────────────────────┘
```

**How it looks** — the line at session start, then the update you run:

```
  A newer Sanad is out. To update:
    claude plugin marketplace update sanad
    claude plugin update sanad@sanad
  then restart Claude Code.
```

→ one line, once per version; the update is your call.

---

### 8 · no gh — the PR as a link

```
┌─ 8 · no gh — the PR as a link ───────────────────┐
│ No GitHub CLI on this machine? It is optional.   │
│ You push, then open the PR from a browser link.  │
└──────────────────────────────────────────────────┘
```

**How it looks** — after your yes to the ship brief (card 3):

```
  1. Push the checked commit, then let the branch follow it:
       git -C <repo> push origin <commit id>:refs/heads/feat/delete-comment
       git -C <repo> branch --set-upstream-to=origin/feat/delete-comment feat/delete-comment
  2. Open this link, paste the PR text, and choose
     "Create draft pull request":
       https://github.com/<owner>/<repo>/compare/staging...feat/delete-comment?expand=1
```

→ no gh needed; the PR still opens as a draft, by you.

---

## Outro

```
  That's the chain:  decide → check → push.
  every link checked → it ships.  one bad link → it stops.

  try it on your own change:
    /sanad       one task → the whole loop, end to end
    /braintrust  "<your hard design question>"
    /gate        prove the change works
    /ship        explain it → DRAFT PR to staging

  on a new machine, one command, then a new session:
    claude plugin install sanad --marketplace developzone5/sanad

  under it all: CLAUDE.md — the always-on senior-engineer rulebook.
```
