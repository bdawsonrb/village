# Village

A Claude Code mod that shows your agent team as a village of little creatures in one terminal. The lead is the mayor, and each teammate is a villager with its own creature, colour and live status, working at a board of tasks.

When you run a team of agents in Claude Code, the work is spread over many conversations you can't see. Village puts it all in one place: who is working on what, who is stuck, what needs your answer, and what is done. It also gives the lead a short set of rules for running a team: check every task before closing it, write decisions down, and ask you before it merges.

## Requirements

- Claude Code v2.1.332 or later, the version Village is tested on.
- Agent teams switched on. Add `"CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": "1"` to the `env` object in `~/.claude/settings.json`, then restart Claude Code. The mod can't do this for you.
- A terminal about 144 columns wide, for the village to open by itself. Narrower, run `/village` to open it.
- macOS, if you want sound. Everything else works elsewhere.
- Optional: the [Codex CLI](https://github.com/openai/codex), signed in, and `jq`, if you turn on Codex as a second reviewer.

## Install

```
claude plugin marketplace add bdawsonrb/village
claude plugin install village@village
```

Restart Claude Code. To try it without installing, clone this repo and run `claude --plugin-dir ./mod`.

## Quick start

1. Start Claude Code in a git repo you work in.
2. Run `/village setup`. A short quiz asks how you want the team run and saves the answers to `.claude/village.local.json`, which is uncommitted, so nothing is added to your repo.
3. Run `/village lead` to turn the lead rules on. The lead now follows the team rules, and the board gains a CHECKING column.
4. Ask the lead for some work that suits a team, such as "split this refactor between two implementers and a reviewer".
5. Watch the village open when the first teammate spawns. Press a creature to see what it is doing, and answer anything under NEEDS YOU in the input box as usual.

## Settings

Settings live in `.claude/village.json` (shared with your team) or `.claude/village.local.json` (yours alone, read over the first). Every key is optional, and `/village setup` writes them for you.

| Key | Default | Meaning |
|---|---|---|
| `models` | `"standard"` | `standard`: sonnet implementers, opus reviewers, haiku for very small tasks. `haiku-first`: haiku first, climbing on failure. `custom`: your own routing file. Or one model name that every agent runs on. |
| `merge` | `"user"` | Who merges approved PRs. `user` asks you every time. `lead` lets the lead merge when it judges the work done. |
| `prs` | `"ask"` | `ask`: the lead asks before opening each PR. `auto`: implementers open their own. |
| `approvals` | `"dialog"` | `dialog`: Claude Code's permission dialog appears before the lead opens, edits or merges a PR or comments on GitHub, and teammates can't do those themselves. `rules`: no dialogs, and the lead follows `merge` and `prs`. |

By default the mod keeps its working files (`PLAN.md`, `DECISIONS.md`, `RUNLOG.md`, `REVIEWS.md`) in a gitignored `.village/` folder. With `state` set to `repo` it keeps them at the project root instead, where you can commit them.

## Commands

| Command | Does |
|---|---|
| `/village` | Opens or hides the village. |
| `/village setup` | The quiz above. |
| `/village lead` | Turns the lead rules on or off. They are off after every restart. |
| `/village board` | Every task in one list, grouped by state, with the evidence for each done task. |
| `/village sound` | Turns sound on or off. It starts off. |
| `/village still` | Turns motion off. |
| `/village view [full\|compact\|simple]` | Picks how the village draws the team. |

## Full reference

[`mod/README.md`](mod/README.md) covers every command, setting and safety guard, and the Codex review.

## Contributing

PRs are welcome. This repo is released from a private development repo, so a PR here is applied upstream and then closed, not merged, and your change arrives in the next release.

## Licence

MIT, see [`LICENSE`](LICENSE). Third-party notices are in [`THIRD_PARTY.md`](THIRD_PARTY.md).
