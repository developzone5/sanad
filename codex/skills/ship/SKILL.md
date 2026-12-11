---
name: ship
description: Walk the change through the teach-back brief, then push to staging and open a DRAFT PR — never main/master/prod. Use when the user types /ship or asks to push, open a PR, or ship the change. Stops for explicit approval before pushing.
---

<!-- Author: Eng. Mohammed Almutairi - Developzone.net -->

# /ship - shared workflow entrypoint

Canonical workflow: [ship/SKILL.md](${CLAUDE_PLUGIN_ROOT}/skills/ship/SKILL.md).

Read that file in full before applying this skill. It is the single source of workflow instructions for Claude and Codex; this entrypoint deliberately contains no duplicate procedure. Resolve its relative references against its own directory, and load sibling workflow skills from ${CLAUDE_PLUGIN_ROOT}/skills/.

If the canonical file or a required referenced resource cannot be read, report the exact missing path and stop the dependent stage. Do not silently use an older copy or invent a successful result.

Host adaptation: the task's engine, roles, models and runtime follow ${CLAUDE_PLUGIN_ROOT}/skills/sanad/reference/engines.md; all Codex roles stay xhigh. Claude hooks do not run in Codex: apply the same review, verification and approval rules explicitly, never claiming automatic enforcement.
