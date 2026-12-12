---
name: sanad
effort: xhigh
description: "Entry point for every user request. Take the engine from the owner's setting sanad.engine; only when none is set and Codex is installed, ask once per new task for Claude or Codex (no Codex: Claude, not asked), recommending the current chat engine. Route bounded work directly and uncertain or sensitive work through the selected engine. All Codex roles use xhigh; preserve verification and publishing approval."
argument-hint: "<task> [engine=claude|codex] [effort=low|medium|high|xhigh|max]"
---

<!-- Author: Eng. Mohammed Almutairi - Developzone.net -->

# /sanad - shared workflow entrypoint

Canonical workflow: [sanad/SKILL.md](${CLAUDE_PLUGIN_ROOT}/skills/sanad/SKILL.md).

Read that file in full first: it is the one source of workflow instructions for Claude and Codex. Resolve its relative references against its own directory, and load sibling workflow skills from ${CLAUDE_PLUGIN_ROOT}/skills/.

If the canonical file or a required referenced resource cannot be read, report the exact missing path and stop the dependent stage. Never use an older copy or invent a successful result.

Host adaptation (engine, roles, handoff, no Claude hooks in Codex): ${CLAUDE_PLUGIN_ROOT}/skills/sanad/reference/engines.md. All Codex roles stay xhigh. User instructions and repository rules keep their normal precedence.
