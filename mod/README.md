# Village

A Claude Code mod that shows a whole agent team in one terminal, drawn as a village. The lead runs the village, and each teammate or subagent has its own creature, colour and live status.

## What you see

- **The village pane:** a board of the team's tasks (TO DO, NEEDS YOU, DOING, CHECKING while the lead rules are on, and DONE, whose list is on the Board tab) above a villagers row of creatures, one per teammate, with subagents in an apprentices row below the villagers in a docked pane (a small figure in its parent's colour with its purpose, bowing out when done) and as a `∙∙ n sub` line under their parent otherwise. The villagers spread across the pane, and a docked pane with room draws them twice as big. Each creature's eyes show its mood: open and blinking while it runs, lids when it rests, round pupils when it asks you, `^` when it bows, turned toward the lead while its finished task waits to be checked, and grey with red `x` eyes when it failed. A card marked `gone` lost its owner mid-task (its owner's name turns grey), `↺n` means the task was reopened n times, and `try n` means the lead has struck it n-1 times. Press a creature to open its agent view, or the `board` button for the Board tab.
- **The band** above the prompt: progress through the tasks and the latest message between agents, with `! n needs you` first when something is waiting on you.
- **Needs you:** the lead's questions, permission dialogs, and "team is waiting for you" when the lead's turn ends with nobody else working, or "lead's turn failed" when it ended without an answer.
- **Sound:** a tone when something needs you and a chime when a batch of tasks is done (macOS terminals only), off until you turn it on with `/village sound`. Each new needs-you item is also sent as a notification through Claude Code's notification channels.
- **Log lines:** each cue writes a log line with the band's text, even when muted or with sound off, so Remote Control, which doesn't draw the band, still shows it.

## Commands

| Command | Does |
|---|---|
| `/village` | Opens or hides the village. It opens by itself when the first teammate spawns, if the terminal is at least 144 columns wide. Narrower, the band says "`/village` to show the village". |
| `/village watch <name>` | Shows one agent's prompts, replies and tool calls. |
| `/village board` | Opens the Board tab: every task in one list, grouped by state, with full subjects and the evidence for each done task. The `board` button in the village opens it too. |
| `/village meeting [topic]` | Opens the Meeting tab on the latest meeting, or on the one named, even with the village shown. Says so when there are no meetings. |
| `/village sound` | Turns sound on or off. It starts off. |
| `/village mute` | Silences sound and notifications, or lifts it. Sound still needs `/village sound`. |
| `/village still` | Turns motion off or on. Every state stays readable as text. |
| `/village view [full\|compact\|simple]` | Picks how the village draws the villagers. `full` is the creatures and board, and `simple` is one row per agent in seat order (name, state word, task, tokens, model) with needs-you lines above the rule, and it draws no motion. Under 28 columns the village draws `simple` whatever the view, and as a pane narrows `simple` drops its model column, then its tokens. `compact` keeps the full view's creatures and board but draws them at 1x with no apprentices row (a subagent reads as a count under its parent) and 4 board cards, so a big team takes the rows of a small one, and its motion follows `still` as usual. A bare `view` cycles through them. |
| `/village lead` | Turns the lead rules on or off (see below). Only you can run it, not the model. |
| `/village stats [file] [--since YYYY-MM-DD]` | Prints a table of the run log by model and effort: attempts, first-try success rate, strikes, failures, blocks, mean rounds and mean tokens, then a line giving the always-on context (the root `CLAUDE.md` with its imports, and the lead rules) in tokens. It reads the file given, or `RUNLOG.md` in the `.village/` folder of the main checkout. |
| `/village audit-docs` | Reads `CLAUDE.md`, `AGENTS.md` and nested copies of them, following `@` imports, and reports each file's lines and estimated tokens, backticked paths, `make` targets and `npm run` scripts that don't exist, and lines repeated across files. It never writes a file. |
| `/village setup` | Runs a short quiz that sets Village up for the repo (see Setup). Only you can run it, and not in an unattended loop, since it needs your answers. |
| `/village handover` | Has the lead write a briefing for its successor (open work, half-made decisions, teammates, instructions you gave only in chat) to a gitignored `.village/` folder, then compacts the conversation with it. Only you can run it. |

For development only: with `VILLAGE_DEV=1` in the environment, `/village scene <name>` loads a canned team state (`tree-pair`, `tree-four`, `meeting-long`, `meeting-rounds`, `apprentice-stall`, `apprentice-quiet`, `codex-harvest`, `handover`, `roster`, `crowd`), `/village scene next` steps it and `/village scene off` resets the village to the task list and roster and lets live events resume, so scenes are for a fresh session. A running Codex guest is dropped while a scene is on and does not return. Scenes cannot show the harvest card's roster lines, the run summary's cost line or the watchdog's wake, since those come from the live roster, the session's usage and a timer. While a scene is on, live writes to the values it holds are ignored, and the mod writes no run summary, run log lines or rules for it. Without the variable the command is an unknown subcommand.

`sound`, `mute`, `still`, `view` and `lead` survive reloads.

## The lead rules

Off by default. When on, the lead gets a short set of rules (answer teammates' questions first, check every task before closing it, write down decisions), and the board adds a CHECKING column: a task a teammate finishes waits there until the lead verifies it with a line of evidence. Only the lead can verify, and each verification is logged. When a run is all verified, the board shows a harvest card summarising it. When teammates' work collides, the lead can call a meeting: each attendee posts its position, and the lead gets them all in one message before it decides.

When the lead rules are on, the lead's rules row also carries the text of the protocol pieces the config selects, so the lead never has to read a file outside the project: `protocol/team.md` and `protocol/review.md` always, the models piece for `models` (none for `custom`), the routing file `.claude/village-routing.md` when the project has one (always for `custom`), `protocol/codex.md` only when `review.codex` is on, `protocol/unattended-integration.md` only when `unattended` is `integration-branch`, and `protocol/council.md` only when `council` is set and `lead.meetings` is on. The mod also registers two agent types, `village:implementer` and `village:code-reviewer`. They take build, test and check commands from the project's CLAUDE.md, and a project's own agents named `implementer` and `code-reviewer` stay usable beside them. Their models follow `models`: sonnet implementers under `standard` and `custom`, haiku implementers under `haiku-first`, and opus reviewers in every preset. A single-model setting gives both types that model, and the mod sets it on each spawn that names no model, except a resume, so a model named on a spawn still wins.

When an implementer marks a task completed, the mod runs the configured `gates` in that implementer's worktree and adds any failure to the implementer's own result as a note: the gate's name, command, the tail of its stderr and its `fix` line. A gate that runs past `timeoutMs` (default 5 minutes, at most 10 minutes) reads "gate timed out". It never blocks the update, and it logs "done-check off: no gates configured" once when there are no gates. Gates must be check-only commands, since they run on every completion.

While the lead rules are on, a watchdog on a 10-minute timer wakes the lead when a task's owner has had no tool call or turn for that long, once per stall. Teammates in panes of their own aren't watched.

While the lead rules are on, once the lead's context reaches 60%, the mod writes the hand-over briefing and compacts at the end of the lead's next turn, once per crossing.

## Install and setup

- Load it with `claude --plugin-dir <path to the mod folder>`.
- Agent teams need one step from you, since the mod can't switch them on. Add `"CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": "1"` to the `env` object of `~/.claude/settings.json`, or start Claude Code with that variable set. Without it, a named spawn runs as a one-shot subagent, not a teammate, and the mod logs that once per load.
- The mod turns on the task tools itself, so there is nothing to set for them. Without them the board stays empty.
- On machines whose managed settings seat a security plugin first, a mod hook's allow is dropped, but its ask and deny hold. So the approvals dialog and the guards work as usual. The Codex auto-allow doesn't, so Codex's read-only `review` calls go through the permission prompt. The "tool.check hook was skipped" notice can be ignored.

## Codex

With `review.codex` on, Codex is a second model family. It reviews every code PR without seeing the author's reasoning, and it can write a task's code when a haiku holds the task. Its runs show as a guest among the apprentices under the holder. Codex needs its CLI signed in, and the `bin/codex` wrapper needs `jq` for its usage line. Codex reads `AGENTS.md`, not CLAUDE.md. In default permission mode, a task run waits for your approval.

## Setup

`/village setup` works in any git repo, with nothing added to it first. Reading CI workflows for gates is Experimental. The mod detects what it can and the lead asks you the rest with a short quiz, so you only answer what detection left open. Run it again at any time: the quiz shows the current merged answers and changes only what you change.

- **Detected.** Setup checks for `PLAN.md` or `DECISIONS.md` where Claude Code runs (`state`), an installed `codex` (`review.codex`, skipped if absent), the default branch (`safety.protect`), and review bots named in `.github/workflows` (`review.bots`). The gate readout lists pre-commit hook IDs, all files in `githooks/`, and pixi tasks and Makefile targets with standard gate names such as `test`, `lint`, and `build`. It lists the workflow files and does not read their steps. It flags any `working-directory:` settings for manual review and shows line counts for `CLAUDE.md` and `AGENTS.md`.
- **Asked.** The quiz covers where the answers go, `state`, `models`, `merge`, `prs`, `approvals`, `unattended`, `review.codex`, `review.bots`, `safety.protect`, the agent-teams flag, and anything detection left open. The lead proposes gate commands, confirms them with you, and saves the list as `gates` in the chosen config file. The lead reads each listed CI workflow and proposes gates from its run steps as argv. The test command can get an allow rule in `.claude/settings.local.json`, so teammates run it without a prompt.
- **Where answers go:** `.claude/village.local.json` by default, which is uncommitted and overrides the committed file, so a repo that mustn't be tailored needs nothing committed. Choose `.claude/village.json` to share them with the team. If the answers match what is already set, nothing is written. The local file is added to `.gitignore` only when setup writes it and you agree.
- **Agent-teams flag:** offered in the project's `.claude/settings.local.json` `env` (the default) or in `~/.claude/settings.json`, and skipped if the flag is already set in the environment. Restart Claude Code afterwards for the flag to take effect.
- **How it writes:** setup is a prompt to the lead, which writes every file with its own Write and Edit tools, so each write shows you Claude Code's usual permission prompt. The mod writes no file itself. An existing config file is edited, keeping the keys the quiz doesn't ask about.
- **Refused:** outside a git repo (it says so and stops), and when run by anything but you, such as a scheduled loop.

## Configuration

The optional file `.claude/village.json` in the project holds the mod's settings, and an uncommitted `.claude/village.local.json` is read over it. Every key is optional. A missing file gives the defaults. A file that doesn't parse logs one line and uses the defaults, and a key of the wrong type logs one line naming it and uses that key's default. The project's CLAUDE.md wins over the mod's protocol on anything it says, so process preferences, such as a name pool, belong in CLAUDE.md, and model routing belongs in `models` and the routing file.

The local file overrides the committed one per nested key. Objects (`lead`, `review`, `safety`) merge key by key, and a scalar or a list in the local file replaces the committed value whole, so a local `safety.protect` list replaces the committed list. A missing local file changes nothing. A file that doesn't parse logs one line naming it, and the other file still applies. A local value that is the wrong type falls back to the committed value for that key, except `models`, `merge`, `prs`, `approvals` and `unattended`, which take their safe values, `standard`, `user`, `ask`, `dialog` and `off`. The local file is for per-user answers, so keep it out of git.

```json
{
  "lead": { "meetings": true, "strikes": true, "contract": true, "lean": { "reads": 3, "reportLines": 8 } },
  "state": "local",
  "review": { "codex": false, "bots": [] },
  "unattended": "off",
  "safety": { "protect": ["main", "master"] },
  "merge": "user",
  "models": "standard",
  "prs": "ask",
  "approvals": "dialog",
  "council": false,
  "view": "full"
}
```

The `lead` keys only act while the lead rules are on (`/village lead`).

| Key | Default | Meaning |
|---|---|---|
| `lead.meetings` | `true` | The lead and teammates can call a meeting. Off removes the meetings rule. |
| `lead.strikes` | `true` | The lead can record a strike on a task, and the board shows `try n`. Off removes the strikes rule. |
| `lead.contract` | `true` | Each agent the lead spawns directly gets the teammate contract added to its prompt. |
| `lead.lean.reads` | `3` | After this many Read, Grep and Glob calls in one turn, the lead gets a reminder to delegate. `0` turns it off. |
| `lead.lean.reportLines` | `8` | A teammate report longer than this logs a "long report" line. `0` turns it off. `"lean": false` sets both lean numbers to `0`. |
| `view` | `"full"` | `"full"`, `"compact"` or `"simple"`: the village's view until `/village view` picks one for the session, which then wins. Any other value logs one line and keeps the committed value. |
| `state` | `"local"` | `"repo"` or `"local"`, see State files. |
| `review.codex` | `false` | Turns on Codex as a second model family: a blind review on every code PR, and Codex as an optional author of a task's code. It adds the Codex rules piece, the `bin/codex` wrapper, and the auto-allow of the read-only `review` and `adversarial-review` subcommands. A task run (`task --write`) goes through the normal permission prompt. |
| `review.bots` | `[]` | A list of strings naming review bots that comment on PRs. Their findings are answered like a reviewer's. A non-string item logs one line and means none. |
| `models` | `"standard"` | How the lead picks each agent's model. `standard`: sonnet implementers, opus reviewers, haiku for very small mechanical tasks. `haiku-first`: haiku implementers following a written plan, climbing to sonnet and then opus on strikes. `custom`: only the routing file (see Model routing). A model name (`"opus"`, `"sonnet"`, `"haiku"` or `"fable"`) or a full `"claude-*"` id: every agent runs on it, and the mod sets it on each spawn that names no model, so a model named on a spawn still wins. Any other value, in either file, logs one line and means `standard`. |
| `merge` | `"user"` | `"user"` or `"lead"`: who merges approved PRs. `user` makes the lead ask before every merge. `lead` lets the lead merge when it judges the work done, main included. Any other value, in either file, logs one line and means `user`. Merging into the main branch in an unattended run is always the user's. |
| `prs` | `"ask"` | `"ask"`: the pair reviews the pushed branch before any PR opens, and the lead asks you before each one opens. Implementers push and report, and the lead opens the PR, putting the REVIEWS lines from Codex in its body. `"auto"`: implementers open their own PRs without asking. Any other value, in either file, logs one line and means `ask`. |
| `approvals` | `"dialog"` | `"dialog"`: the mod raises Claude Code's permission dialog, in every permission mode, for the lead's Bash calls that open, edit, close, reopen, ready or merge a PR, create, edit, close, reopen, delete or transfer an issue, comment on an issue, comment on or review a PR, or write through `gh api` to issues or pull requests. A teammate's call of any of these is refused with a message to hand it to the lead. Pushes are never guarded. `"rules"`: no dialogs, and the lead follows `merge`, `prs` and what you tell it. Under `unattended: "integration-branch"`, `dialog` stops the run at its first PR, since the dialog waits for you. Setup warns about this and keeps your answer. Any other value, in either file, logs one line and means `dialog`. |
| `gates` | `[]` | A list of `{ name, argv, timeoutMs?, fix? }`. `argv` is a list of words for a command run directly without a shell. A bad entry is dropped with a log line. A list in the local file replaces the committed one. |
| `unattended` | `"off"` | `"integration-branch"` or `"off"`. A repo opts into the overnight form by setting `"integration-branch"`. Any other value, in either file, logs one line and means `off`. The piece only applies in unattended runs (auto permission mode with `/loop`), and keeps work on an `overnight/<date>` branch, never touching main. |
| `safety` | `{ "protect": ["main", "master"] }` | An object whose `protect` lists the branches that pushes may not update or delete, or `false` to turn the safety guard off, which also lifts the deny on teammates' `gh pr merge`. |
| `council` | `false` | `true` adds the council piece, which runs a council of named advisors and a gatekeeper on the meeting channel, with the standing seats architect, simplifier and user advocate. An object `{ "seats": { "<seat>": "<what it argues for>" } }` sets the standing seats instead. A `seats` that isn't a non-empty map of text logs one line and keeps the committed council, or the standing seats when there is none. A valid council in the local file replaces the committed one whole. |

### Model routing

The preset piece for `models` (`models-standard.md`, `models-haiku-first.md` or `models-one.md`) loads into the lead's rules row. A routing file at `.claude/village-routing.md`, if the project has one, loads after it, and wins where the two differ. With `"models": "custom"` only the routing file loads. If it is missing, the lead asks how models should be picked, seeds the file from the preset closest to your answer, and shows it to you.

Tell the lead how models should be picked, and it writes the change to the routing file and shows you the change. When your additions grow until they rewrite most of a preset, it suggests switching to `custom`. Fable is never used unless you ask for it. What you tell the lead in a session overrides the settings for that session.

### Run cost on the harvest card

Experimental. The harvest card's THE RUN column gains ` run cost  $N.NN` after `asked you`. The figure is the session's spend since the run opened, so it covers the lead and its in-process teammates together. It is left out when the session's cost is unknown, when the host has no cost ledger, or when the cost falls below the start, as after a `/clear`. A run reopened after the harvest card takes a fresh reading when the harvest card shows again.

### Since-you-typed digest

Experimental. The village rule shows what changed since the person last typed a prompt in the terminal or over Remote Control: tasks finished (`+3 ✓`), strikes added and questions asked, with the local time of that prompt, as `─ 6 of 11 done · +3 ✓ 1 strike 2 asked since 02:14 ──── board ─`. Only non-zero counts show, and nothing shows when all are zero. A loop firing, a notification or a teammate's message does not count as typing. A reload keeps the counts. When the rule is too narrow for the digest it drops whole, and the done count stays.

### Quiet mark among the apprentices

Experimental. On the watchdog's 10-minute tick, a subagent with no move for the window gets `quiet` and the clock time of its last move in its apprentices caption, such as `<parent> · quiet 02:14`, in the warning colour. The mark never shows an age, and the subagent's next tool call or turn end clears it. It only applies while the lead rules are on, and a subagent inside one long tool call counts as moving. The mark wakes no one and stops nothing.

### Tokens in the agent view

Experimental. A teammate's agent view header shows `tokens 1.2M through last turn` (or `340K`), the same figure `/village stats` sums for its current task's attempt. The count restarts when a task is verified. The lead, a subagent and an agent with no tokens yet show nothing.

### Timeline in the run summary

Experimental. Each run summary has a `## Timeline` section after its tasks, with one line per owner, such as `- impl-1: draw 09:30-09:45, fix ?-09:20`. Each owner's tasks run in start order. A start is a task's first move to in progress, and an end is its move to done, cleared if the task is reopened. `?` marks a missing time, and the section is left out when no task has one.

### Loop warning

Experimental. When one agent, the lead included, makes the same tool call with the same input 5 times in a row, the mod logs `village: <name> repeated <tool> 5 times: <input>` once for that episode. A different call ends the episode, and a sixth repeat logs nothing more. Bash commands that start with `sleep` or contain `--watch` are skipped, since they wait by design. It only logs, so nothing is stopped, refused or woken. Polling that changes a little each time, such as a new PR number, never matches. A reload starts every count again.

### Stall wake quotes the last message

Experimental. The stall wake quotes the first 200 characters of the owner's last assistant message, marked as its words and not as instructions, so the lead can see what the stalled owner last said. It adds nothing when the owner has no assistant message or the read is refused.

### Strikes on the run summary line

Experimental. A task that has been struck ends its line in the run summary with `, N strikes, last: <reason>` (`1 strike` for one), and nothing is added at zero strikes.

### Open tasks in the hand-over briefing

Experimental. The hand-over briefing ends with `## Open tasks on the board`, one `#id subject (owner, column)` line for each task not done. It is written from the model, so a task the lead's answer forgot still reaches the successor.

### PR number per task

Experimental. The lead can give a task a pull request number with `metadata.pr` on a `TaskUpdate`, as a number or `#N`, and `null` clears it. Set it on the same update as `metadata.verified`, since the mod applies it to the task that update verifies. The run summary line shows `, PR #N` after the evidence, and the harvest card's DONE card shows a dim `#N` after the owner.

### Gate activity

Experimental. While the done-check gates run, the implementer's activity reads `gate: <name>` for each gate in turn, and returns to what it was after the last one.

### Look first in the run summary

Experimental. The run summary opens with a `## Look first` section above the villagers, with one line per task that has no check evidence or is struck, such as `- subject (owner): no check recorded, 2 strikes`.

## State files

The state files are `PLAN.md`, `DECISIONS.md`, `RUNLOG.md` and `REVIEWS.md`, with the same names in both modes:

- `"state": "local"` (default): the files live in `.village/` at the main checkout's root, so teammates in linked worktrees share them. The folder holds its own `.gitignore` with `*`, so nothing shows in `git status`. Turning the lead rules on makes the folder, its `.gitignore` and the four files, each empty if it was missing.
- `"state": "repo"`: the files are committed at the repo root.

The mod appends the run log itself, one line per verified task or strike, to `.village/RUNLOG.md`, in both modes. The tokens on a line are `in/out/cr/cw`, summed over the holder's turns, its reviewers' turns and its Codex task's usage line. The rounds on a line are the `CHANGES` verdicts the mod saw from `village:code-reviewer` agents, used when `metadata.rounds` is not set. In `repo` mode a records PR can copy those lines into the committed `RUNLOG.md`. Hand-over briefings and run summaries also go in `.village/`.

When a run first reaches the harvest card, the mod logs `harvest: still alive: <name> (<status>), ...` for active in-process teammates and `harvest: unchecked in panes: <name> (<status>), ...` for teammates in terminal panes. Both lines omit teammates reported as `completed`, `killed`, or `failed`. A pane can still report `running` or `idle` after it closes. The mod omits empty lines and logs each line at most once per run, even across reloads. It also writes the run summary, a markdown summary of the run (villagers, tasks with their evidence, duration and tree), to `.village/runs/YYYY-MM-DD-HHMMSS.md`. When the host supplies cost data, `Cost: $N.NN (session total)` follows the duration and covers the whole session up to that harvest card. The folder's `.gitignore` keeps the run summary out of git in both state modes, and the card's "copy summary" button copies it.

## Safety

For every agent, the mod's safety guard refuses Bash commands that skip hooks (`--no-verify` or `commit -n`), change `core.hooksPath`, force-push (`-f`, `--force`, `--force-with-lease` or a `+refspec`), or push in a way that updates or deletes a protected branch, including a push with no destination (or `HEAD` or `@`) while a protected branch is checked out. A teammate's `gh pr merge` is refused as well, and the lead's merge is never refused. A refused command gets a message naming the reason. The guard is a second line behind git hooks, not a complete parser. Unusual spellings, such as nested `sh -c` strings, can pass, and the project's own git hooks still catch those. A plugin that runs before the mod can skip its hooks, so the guard holds only when the mod's `tool.call` hook runs. `"safety": false` turns the guard off.

The approvals guard is separate from `safety`. With `"approvals": "dialog"`, a `tool.check` hook on `Bash` raises Claude Code's permission dialog before the lead runs any of the commands the `approvals` row lists, and refuses a teammate's call of one with a message to hand it to the lead. Pushes are never guarded. `"safety": false` does not turn the approvals guard off, and `"approvals": "rules"` does.

## What your project supplies

The mod supplies how to run a team. The project supplies how to build and check its code:

- Build, test and lint commands in its `CLAUDE.md`. The registered agents read them there. With none, they find the commands in the repo themselves.
- Its own quality gate (for example CI) and git hooks. The mod does not replace them, and the safety guard refuses attempts to bypass them.
- Nothing else is needed: no `village.json`, no agent files, no scripts.

## Known limits

- Answering questions and permission dialogs from the village isn't possible. Answer in the input box as usual.
- In auto permission mode, permission items are paused, because the mode settles asks without a dialog, except a hook's own ask, such as the approvals guard's, which always waits for a person. The mode is read from the last agent spawn, so switching modes takes effect at the next spawn.
- A teammate running in its own terminal pane keeps its last known status after the pane closes.
- In auto permission mode, a `bin/codex review` call can be denied, and the review then carries on with Claude alone.

## Usage readout

On a subscription, the mod logs one line the first time each window the engine reports (the five-hour and seven-day windows, or a gateway's spend limit) passes 50, 70, 85 or 95% used, with the window's reset time, and the watchdog's wake text carries the current figures. When the engine reports no windows, as off a subscription, nothing is logged.
