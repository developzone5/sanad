---
name: demo
description: Interactive, screen-shareable walkthrough of the Sanad framework. Shows a numbered menu of the skills; the user picks one and you render a short description plus a realistic example of what running it looks like, one card at a time. Presentation only — never create files, spawn agents, run git, or open PRs. Use when the user types /demo or wants to show/explain Sanad to a group.
disable-model-invocation: true
argument-hint: "[all | card number or skill name]"
---

<!-- Author: Eng. Mohammed Almutairi - Developzone.net -->

# /demo — guided Sanad walkthrough (for screen-share)

A paced, interactive tour that **shows people what Sanad is and what each skill looks like**. The user drives: print the menu, they pick a card, you render it, then offer the next.

**This is a presentation, NOT a run.** Make no tool calls: no files, subagents, git or shell commands, no PRs. Every "How it looks" block is a scripted illustration; render it verbatim. Never claim a real build, test or PR happened; to run something for real, point them at the real skill (`/gate`, `/ship`, …).

Loop order: **braintrust → gate → ship**. **`/sanad`** (card 0) runs the whole loop on one task in a single command.

## How to run it

1. Print the **Intro + menu** (below).
2. **Wait** for a number or skill name. Never dump all cards at once.
3. Render the matching **card** as scripted: box, "How it looks", one-line takeaway (`→`).
4. After each card, offer the next step in one line: `next`, a number/name to jump, or `menu`. `next` after cards 0–2 → the next card in loop order; after card 3 (`/ship`) → the **Outro**.
5. Always close on the **Outro**, the call to action, whether they walked 1→3 or jumped around.

Arguments:

- `/demo` → intro + menu, then wait.
- `/demo all` → the full deck in one response: cards 0→3, then the Outro. The one exception to one card per message: for a handout or scroll-through, not a live tour.
- `/demo <n>` or `/demo <name>` → jump to that card. Partial names count: `brain` → card 1.
- Anything else → one line ("Didn't catch that — pick a number.") and the menu again.

## Presentation rules

- **One card per message** (except `/demo all`), at talking pace.
- **Cards render inside a fenced code block, byte-for-byte.** The boxes are hand-aligned for a monospace font: never reflow, translate or decorate them; no emoji or commentary inside the fence.
- The **delete-your-own-comment** example is the through-line of the three loop cards: card 1 decides it, 2 proves it, 3 ships it. Point that out as you go.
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
  ▸ db impact?    yes — new column + hot query    (DB optimizer seated)
  ▸ /braintrust   → soft-delete + tombstone; index the filter column
  ▸ build         → migration + endpoint + tests
  ▸ /gate         → build clean · 5/5 tests · IDOR 404 · index proven
  ▸ ship?         → brief printed…  Approve the push?  ▌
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
  What    migration (DeletedAt) + DELETE endpoint + 5 tests + tombstone
  Why     soft-delete keeps threads (braintrust call); owner check server-side
  Proof   build clean · 5/5 tests · IDOR + double-delete negatives
  Blast   1 migration (add column) · rollback = drop column
  ──────────────────────────────────────────────────────────
  Pushing  feat/delete-comment  →  PR base: staging   (DRAFT)
  Approve the push?  ▌
```

→ a clear brief + draft PR you approve. Sanad never merges for you.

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

  under it all: CLAUDE.md — the always-on senior-engineer rulebook.
```
