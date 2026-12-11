---
name: braintrust
effort: xhigh
description: Convene independent specialists and a separate boss using the task's selected Claude or Codex engine. Use for a Sanad-selected panel or an explicit braintrust request. All Codex roles and panel advisors use xhigh, except the Claude practical seats (high); the deliberation dial selects seat count and risk coverage, not runtime effort.
argument-hint: "<question> [engine=claude|codex] [effort=low|medium|high|xhigh|max] [advisors=N]"
---

<!-- Author: Eng. Mohammed Almutairi - Developzone.net -->

# /braintrust - shared workflow entrypoint

Canonical workflow: [braintrust/SKILL.md](${CLAUDE_PLUGIN_ROOT}/skills/braintrust/SKILL.md).

Read that file in full first: it is the one procedure for Claude and Codex, so this entrypoint holds no copy. Resolve its relative references against its own folder; load sibling workflow skills from ${CLAUDE_PLUGIN_ROOT}/skills/.

If the canonical file or a resource it needs cannot be read, report the exact missing path and stop the dependent stage. Never use an older copy or invent a success.

Host adaptation: use the task engine selected under Sanad and the role/model/runtime rules in ${CLAUDE_PLUGIN_ROOT}/skills/sanad/reference/engines.md, kept through this stage; all Codex roles stay xhigh. Use only available native tools; collect real completion with saved agent IDs. A different engine needs a real handoff, never a prompt-only provider switch. Claude hooks do not run in Codex: apply the same review, verification and approval rules by hand, without claiming automatic enforcement. User instructions and repository rules keep their normal precedence.
