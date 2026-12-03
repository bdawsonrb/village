# Models: haiku-first

Which model each agent gets. The person's routing file, where the rules row carries one after this piece, wins over it.

| Role | Default model |
|---|---|
| Implementer | haiku, with a written plan |
| Reviewer | by complexity (see below) |
| Reviewer, docs and records | haiku |
| Scout (read-only research) | haiku |
| Architect (read-only design) | opus |

- Haiku is the default, with a written plan. Sonnet takes work that needs judgement a plan can't capture. Opus takes design-uncertain, cross-cutting or concurrency work, and probes of engine behaviour the types don't state.
- Haiku is far cheaper per token than sonnet, so a haiku task can fail several times before it costs one sonnet attempt. The planner's tokens and each failed attempt's review count against that. Haiku is also faster, so a failed attempt and a retry often finish before one sonnet attempt would.
- Before a haiku task, a fresh planner (sonnet, or opus for design-heavy work) writes the plan into the brief: the files to change and the change in each, the tests to add and how each fails first, the commands to run, and what done looks like. Haiku follows the plan and reports where it had to depart from it.
- A haiku agent holds one task. It may stay alive for that task's review fixes and follow-ups, but it never takes a second task, because a haiku carrying an earlier task's context is too easily steered by it. The next task gets a fresh haiku with its own plan.
- Reviews follow the change's complexity: haiku with a checklist, as a fresh agent per job, for docs and records, opus at `medium` for code pair reviews, and opus for lifecycle or state that must hold across a run, concurrency, and engine behaviour the types don't state. A big final review or audit, such as a whole-branch audit or the last review before a branch goes to the user, always runs as a fresh agent on opus at `high`, except the fresh final pass on a PR, which `codex.md` may give to Codex.
- Fable is never used unless the person asks for it, and no ladder climbs to it.

## Effort

| Work | Effort |
|---|---|
| Sonnet and opus implementers | `high` |
| Haiku following a detailed plan | `high` |
| Haiku on the most mechanical changes (a rename, a one-line config value, a worktree cleanup) | `low` |
| Haiku holding a task Codex writes (it only passes the plan on and runs the gates) | `low` |
| Haiku with judgement left to it (finding callers, a stale step, diagnosing a failing test) | `medium` |
| Planners | `high` |
| Code pair reviews on opus | `medium` |
| Other code reviews and the fresh final pass | `high` |
| Docs and records reviews | `medium` |
| Scouts and cleanup | `low` |
| Open-ended design | `high` |

Opus never goes above `high`.

## Ladder

- Ladder for a haiku start: first strike, a fresh haiku with the plan corrected for what went wrong. Second strike, sonnet. Third strike, opus. An opus failure then goes straight to the user, since three cheaper attempts have already failed.
- Ladder for a task that starts on sonnet or opus: first strike, a fresh teammate on the same model. Second strike, one model higher. Opus failing twice goes to the user.
