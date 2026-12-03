# Models: standard

Which model each agent gets. The person's routing file, where the rules row carries one after this piece, wins over it.

| Role | Model |
|---|---|
| Implementer | sonnet |
| Reviewer, code | opus |
| Reviewer, docs and records | haiku, with a checklist |
| Scout | haiku |
| Architect | opus |

- Sonnet takes most implementation. Opus takes design-uncertain, cross-cutting or concurrency work, and probes of engine behaviour the types don't state.
- Very small mechanical tasks, such as a rename, a one-line config value or a worktree cleanup, go to haiku. A haiku holds that one task and never takes a second.
- Fable is never used unless the person asks for it, and no ladder climbs to it.

## Effort

| Work | Effort |
|---|---|
| Sonnet and opus implementers | `high` |
| Haiku on a small mechanical task | `low` |
| Haiku holding a task Codex writes (it only passes the plan on and runs the gates) | `low` |
| Planners | `high` |
| Code pair reviews on opus | `medium` |
| Other code reviews and the fresh final pass | `high` |
| Docs and records reviews | `medium` |
| Scouts and cleanup | `low` |
| Open-ended design | `high` |

Opus never goes above `high`. A big final review or audit, such as a whole-branch audit or the last review before a branch goes to the user, runs as a fresh agent on opus at `high`, except the fresh final pass on a PR, which `codex.md` may give to Codex.

## Ladder

First strike, a fresh teammate on the same model. Second strike, one model higher: haiku to sonnet, sonnet to opus. Opus failing twice goes to the user.
