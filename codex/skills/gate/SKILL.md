---
name: gate
description: Run your Definition-of-Done and security gate against the current change, now, with real quoted command output. Use when the user types /gate, asks to "run the gate", "prove it works", or "verify before I ship", or before declaring a task done.
argument-hint: "[scope — defaults to the current diff]"
---

<!-- Author: Eng. Mohammed Almutairi - Developzone.net -->

# /gate - shared workflow entrypoint

Canonical workflow: [gate/SKILL.md](${CLAUDE_PLUGIN_ROOT}/skills/gate/SKILL.md).

Read that file in full before applying this skill. It is the single source of workflow instructions for Claude and Codex; this entrypoint deliberately contains no duplicate procedure. Resolve its relative references against its own directory, and load sibling workflow skills from ${CLAUDE_PLUGIN_ROOT}/skills/.

If the canonical file or a required referenced resource cannot be read, report the exact missing path and stop the dependent stage. Do not silently use an older copy or invent a successful result.

Host adaptation: the task's engine, roles, models and runtime follow ${CLAUDE_PLUGIN_ROOT}/skills/sanad/reference/engines.md; all Codex roles stay xhigh. Claude hooks do not run in Codex: apply the same review, verification and approval rules explicitly, never claiming automatic enforcement.
