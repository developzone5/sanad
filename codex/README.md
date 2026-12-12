# Codex setup

Codex is optional. Without it on the machine, a Claude task's other-engine review is Claude's second reviewer (Fable, or Sonnet when the account has no Fable; never Opus): see [engines.md](../skills/sanad/reference/engines.md).

Sanad uses one canonical workflow in the plugin's `${CLAUDE_PLUGIN_ROOT}/skills/`. The files in `codex/skills/` are Codex entrypoints that read those procedures. The six `codex/agents/sanad-*.toml` files define the Codex roles; every role pins xhigh.

## Where the files go

The setup step places them: `node <plugin root>/scripts/setup.mjs`. It also runs by itself at the start of a Claude session when something is missing.

| Plugin source | Placed at |
|---|---|
| `codex/skills/*` | `~/.agents/skills/` |
| `codex/agents/sanad-*.toml` | `~/.codex/agents/` |
| Keys of `config.example.toml` | merged into `~/.codex/config.toml` |

Codex has no plugin variable, so the setup step replaces each literal `${CLAUDE_PLUGIN_ROOT}` in the copied files with the absolute plugin root. Change the files here, in the plugin, not the placed copies.

`config.example.toml` is a minimal example, not a replacement for personal configuration. The setup step merges its keys into the existing top-level and `[agents]` sections, with no duplicate tables. Never publish a copied personal config.

Keep the current task's repository instructions. If Codex does not already enter Sanad, explicitly invoke the Sanad skill or add a pointer to the canonical workflow in the project's instructions; do not overwrite an existing `AGENTS.md`.

## Runtime and evidence

Follow [engines.md](../skills/sanad/reference/engines.md) for supported launch controls and role assignments. Confirm xhigh and the selected model in actual runtime metadata. If the host cannot activate a required role, report the gap; do not silently lower effort or change providers.

Claude hooks do not run automatically in Codex. Codex must collect real review results, verification evidence and publishing approval explicitly. Configuration changes apply to new sessions; editing a file does not switch the running parent.
