# Choose the task engine

## The owner's setting first; ask only when none is set

The engine comes from `git config --get sanad.engine` (`claude` or `codex`, any scope; any other value counts as not set). When set, a new task uses it with one line (`ENGINE: <engine> — from the owner's setting`; `sanad.mjs start` prints it) and no question.

Codex is optional. It is on this machine when `codex` is on PATH and the Codex home (`~/.codex`) exists. When it is not and no `sanad.engine` is set, the engine is Claude with no question, and `sanad.mjs start` prints one line: `ENGINE: claude — Codex is not on this machine; not asked`.

When not set and Codex is here, before a new actionable task (implementation, review, workflow edit, docs work or standalone braintrust), ask **"Which engine for this task?"** Offer **the current chat engine first, marked Recommended**, then the other one. Use the host's choice tool when available; only without one, ask the same short question in text. The recommendation is not consent: wait for the reply before dependent work; read-only orientation may continue.

An explicit `engine=codex`, `engine=claude` or clear natural-language choice answers it. A bare "yes" accepts the offered default. Never infer the engine from a model named for comparison, a quoted prompt, the repo name or an unrelated task. If the host is unknown, offer both with no default. Questions, status requests and corrections in an active task reuse its choice; a new task gets a new choice. Delegated children inherit their task's engine and never ask or reroute.

Save `engine`, `host`, model/effort and the answered choice in the task record, and carry them through `/braintrust`, `/gate`, `/ship`, compaction, resumptions and handoffs. A requested mid-task switch keeps completed evidence and decisions; stop or collect owned work first, then resume only unfinished work. Never fall back to the other provider because of quota, timeout or missing tools: report it as a blocker with no safe default and ask (one of the few stops allowed in the middle of a task).

## Role assignments

**Every Codex role uses `xhigh`, including routing, explanations, mechanical work and re-checks.** The braintrust `effort=` dial only sizes the panel; it never changes Codex reasoning effort.

| Role | Claude | Codex (the newest model of the tier in the account) |
|---|---|---|
| Main executor | existing Claude session; Opus (newest) for behavior code | current Codex-family session / xhigh; a new launch runs on the default of `~/.codex/config.toml` |
| Boss / extra gap reviewer | `sanad:routing-boss`: Fable (newest) / xhigh | `sanad-boss`: Astra / xhigh |
| Pass A, risk files | `sanad:independent-reviewer`: Opus (newest) / xhigh | `sanad-risk-reviewer`: Astra / xhigh |
| Pass B, whole diff (Big; a Codex task only) | `sanad:routine-reviewer`: Sonnet (newest) / xhigh — no task round launches it; the reviewer test and the PC 2 `review` role still do | `sanad-reviewer`: Sol / xhigh |
| Re-check after a fix | `sanad:recheck-reviewer`: Sonnet (newest) / high | `sanad-reviewer`: Sol / xhigh |
| Second look (`siblings.mjs`) | `sanad:second-look`: Opus (newest) / high | `sanad-expert`: Astra / xhigh |
| Note check (`note-check.mjs`) | `sanad:note-checker`: Opus (newest) / high | `sanad-expert`: Astra / xhigh |
| Deep-risk expert (Architect, Skeptic, Database, Security, Authenticity, Client state, added domain) | `sanad:braintrust-expert`: Opus (newest) / xhigh | `sanad-expert`: Astra / xhigh |
| Practical expert (Pragmatist, Performance, Product, Test designer) | `sanad:braintrust-expert-sonnet`: Sonnet (newest) / high | `sanad-practical-expert`: Sol / xhigh |
| Mechanical worker / test-only items / narrow fact or evidence chore | `sanad:sonnet-worker`: Sonnet (newest) / medium | `sanad-worker`: Sol / xhigh |
| Second reviewer (no Codex) | `sanad:second-reviewer`: Fable (newest) / xhigh | — |
| Second reviewer, no Fable | `sanad:second-reviewer-sonnet`: Sonnet (newest) / xhigh | — |

**The second reviewer.** On a Claude task with no Codex on the machine, the other engine's seat is the second reviewer: a fresh `claude -p` process, never the model that writes the code. It runs on Fable, or on Sonnet when the account has no Fable or Fable writes the code there; when no other model is left, the review is blocked, never given to the writer. The writer is kept for the whole task in `writer.json` in the notes folder (`models.mjs writer <notes dir>`), so a later probe of the account cannot change it. Its brief (`<out>-second.md`) holds only the ticket, the full diff and the report shape. Its job: find the bug, then try to break the work. Its reports are `second-review.md` and `second-bigfix-<r>.md`; the seat's name stays `other engine`. Where Codex is installed, Codex stays the other engine.

**Models the account has.** `models.mjs` knows the account's models: from `<state>/models.json`, written by `models.mjs probe` (one tiny call per family) or by `models.mjs drop <engine> <model>` after a launch was refused for its model. A Claude role whose family the account lacks runs on the next family of its fallback order, never Haiku: fable → opus → sonnet; opus → fable → sonnet; sonnet → opus → fable. Launch lines name the model they picked (`, model <alias>` or `--model <alias>`). A probe call that timed out or hit a passing error (overloaded, rate limit, network) saves nothing: the list before stays, and the next start asks again. A Codex role whose model id is not in the account's list passes no `-m`, so Codex uses its own default, and one line says so. Unknown models (no file): every role keeps its pinned family.

**The newest model of the tier.** The Codex column names a tier (Astra, Sol), never a version. A Codex role runs on the newest model of its tier that the account has: `models.mjs` reads the account's Codex list (`codex debug models`) at most once a day, keeps it in `<state>/codex-models.json` with the date, and picks, among the models of that tier that are listed (not hidden) and support xhigh, the highest version (6.3 > 6.2 > 6 > 5.6). The effort stays xhigh. Each Codex launch in a plan carries one line that names the model used: `CODEX MODEL: sanad-boss -> gpt-6.3-astra (newest astra in the account list, xhigh)`. When the list cannot be read, the role keeps the pinned `model` line of its `~/.codex/agents/<role>.toml` (`... (pinned: list unreadable)`); when that is missing too, the launch passes no `-m` and Codex uses its own default (`... (Codex default: no pinned model)`). A new session's default is the `model` line of `~/.codex/config.toml`. No rule file, script or launch command names a Codex version. Every Claude role names a family alias (`fable`, `opus`, `sonnet`), and the alias is always the newest model of that family, here and on the remote; no file names a Claude version.

Bosses, experts and reviewers are read-only and spawn no children. A worker gets exact files/commands and returns its diff/evidence to the main executor; it never owns behavior changes or publishing.

## Activate the real runtime

- **Claude host + Claude choice:** use the pinned `${CLAUDE_PLUGIN_ROOT}/agents/*.md` types, launched as `sanad:<name>`. Keep Claude's medium routing/teaching and xhigh implementation effort. Verify the actual model in run metadata.
- **Codex host + Codex choice:** use the pinned `~/.codex/agents/sanad-*.toml` roles where supported. If the native spawn tool takes a model, not an agent type, read the role file and pass its instructions, explicit `model`, `reasoning_effort: "xhigh"` and fresh context (`fork_turns: "none"`), with the compact assignment/evidence pack, not the conversation. Keep the agent ID and completion result. Read-only roles use a read-only sandbox when supported; otherwise their assignment forbids edits and state-changing commands. Never widen the host permission boundary.
- **Choice differs from the current host:** a prompt cannot change providers. Hand off the whole task to the selected engine before implementation or delegation: a native handoff if available, else a small handoff file (verbatim ask, selected engine, workspace, current stage, approved decisions, evidence paths). Give the user the verified CLI launch command in the same workspace, with a prompt to read that file as one safely quoted argument. New Codex launches use `codex -c 'model_reasoning_effort="xhigh"'` (no `-m`); Claude launches use `claude`. No hidden autonomous session, never two executors on the same files. State that the handoff is pending until the chosen engine starts.

Config changes apply to new sessions/agents, not a running parent. Verify the parent's runtime effort through the host's controls; if it is not xhigh, use a supported control or tell the user the exact switch. Never claim a label, frontmatter or config edit changed the running model. A model the account lacks follows the fallback order above, and the launch line names the model it picked; a required effort that is not available is incomplete, never a silent downgrade.

The review launch plan follows the task's engine: `review-brief.mjs --engine claude|codex` writes `launch.md` with the engine in its first lines (a Codex task's reviewers are `codex exec` launches of the `sanad-*` roles; Claude is the other engine on a Big task, as a `claude -p --agent sanad:independent-reviewer` line; a Claude task with no Codex here gets the second reviewer's `claude -p --agent sanad:second-reviewer` line). The first run's `--engine` is saved in `engine.txt` in the notes folder; later runs keep it and refuse a different value. Each Codex seat gets its role by name in the prompt and `-m` with the newest model of its tier (above), else the model read from its `.toml`; when neither is known, the line passes no model and the plan says so. `orca-launch.sh --engine codex` is refused: remote launches support Claude tasks only.

Claude's hooks do not run in Codex. A Codex task follows the steps `sanad.mjs next` prints, and `sanad.mjs ready` is its check: every required item, done or not, from the saved records. Codex keeps the same reviews, source-bound verification and approval explicitly; never fabricate a Claude tool event or receipt. Cross-provider review under a Claude executor is not this mode: hand off the complete task.
