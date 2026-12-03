# Codex on the team

Codex is OpenAI's coding agent. When `review.codex` is on, the team uses it as a second model family: an independent reviewer on every code PR, and optionally as the author of a task's code. If the project's CLAUDE.md conflicts with this file, CLAUDE.md wins.

## Calling Codex

Call the wrapper by its absolute path, `<plugin root>/bin/codex`. Never rely on a relative path, since the permission rule that lets the read-only subcommands run without a dialog matches the plugin's own path.

```
bin/codex review --base <base> --cwd <worktree>                           # read-only review of a branch
bin/codex adversarial-review --base <base> --cwd <worktree> <focus>       # read-only, the focus is the prompt
bin/codex task --write --cwd <worktree> "<prompt>" </dev/null             # edits files in the worktree
bin/codex task --write --resume-last --cwd <worktree> "<follow-up>" </dev/null   # follows up the worktree's last task
```

- Codex works in the folder given by `--cwd`: always your own worktree, never another agent's or the lead's checkout. `--write` runs it in a workspace-write sandbox with no network, so the agent that called it pushes the branch, and opens the PR when its brief says to.
- Run each call as the bare command shown, with no `cd`, `&&`, `;` or trailing `echo` around it, since a wrapped command matches no permission rule and asks the person. `--cwd` sets the folder, and the usage line carries the exit status.
- Every run ends with one line, for example `codex usage: 589K tokens (539K cached) · 5h 2% · week 0% · exit 0`. Keep it for the report.
- Run reviews in the background and wait with a foreground loop on the output, not by polling from the model.
- Only `review` and `adversarial-review` are allowed without a prompt, and only when `review.codex` is on and the command has no shell operators. `task` goes to the normal permission decision.

## Two blind reviewers on every code PR

- When the change is ready for review, the implementer starts `bin/codex review --base <base> --cwd <worktree>` in the background, with the PR's target branch, or the brief's base, as the base, and sends the PR, or the branch and its base, to its Claude reviewer as usual.
- The two reviews stay blind. Never send either reviewer's findings to the other, and never put them in a file the other reviewer reads.
- The implementer answers both reviews. A finding is real if it is fixed, or if a dispute over it is settled in its favour. The lead settles disputes between the reviewers, or between a reviewer and the implementer.
- After each fix round, start a new Codex review of the whole new diff and ask the Claude reviewer to re-check the whole new diff. Never resume an earlier Codex review.
- Where a fresh final pass is due, the lead starts a Codex review in the background, with no wrapper agent and no earlier findings, since Codex never saw the earlier rounds. It does so only while Codex's 5-hour window is under 70% on the last usage line. Otherwise a fresh agent runs the pass on the model and effort the models piece or routing file gives a final review, and each such fallback is logged, so the cost of the order shows in the data.
- Skip the blind Codex review on a PR whose task was spawned at `low` effort on a mechanical change, and say "Codex skipped: low effort" in the PR. The effort is the lead's one content call at spawn and the run log records it, which a per-PR judgement of "mechanical" would not.
- Docs and records PRs keep their Claude reviewer and get no Codex review.
- Under `prs: ask` the PR does not exist yet when the review finishes, so text this section asks to go in the PR goes in the implementer's report, and the lead puts it in the PR body when it opens the PR. Under `prs: auto` the implementer puts it in the PR it opens.

### The REVIEWS line

Once the findings are settled, the implementer writes one line per reviewer per PR in the format below. Under `prs: ask` it puts `pending` in the PR column and sends the lines in its report. The lead then fills in the number and puts them in the PR body when it opens the PR. Under `prs: auto` it puts them in the PR body it opens. It appends them to a file only when its brief names one, and never adds a line per round or rewrites an existing one.

```
date | PR | author model | reviewer model | findings | real | also found by the other
```

`also found by the other` counts this reviewer's real findings that the other reviewer raised too. The implementer marks the overlap, since it reads both reviews.

### Codex unavailable

If Codex fails or hits its usage limit, the Claude review carries on alone. The implementer says `Codex unavailable: <reason>` in its report and in the PR, so the lead can log it. An unavailable run is never recorded as a clean review. Where a fresh final pass was due, a new named agent runs it instead, and the lead logs the reason.

## Codex as the implementer

### When a task goes to Codex

Give a task to Codex when it has a complete written plan that the implementer could follow, its files can be edited without the network, and the gates run outside Codex's sandbox. Keep design-uncertain, concurrency and engine-probe work off Codex. When several tasks qualify, alternate between the implementer the models piece or routing file gives and Codex so `/village stats` can compare them. Use that implementer instead when the project's CLAUDE.md says so, when the last usage line shows the 5-hour window nearly full, or when Codex has failed the task once. After two CHANGES rounds on a Codex-written task, the holder makes the remaining fixes itself or the lead moves the task to that implementer, because the 5-hour window is checked only at spawn while each resume reruns a growing session.

When the lead spawns the holder, its brief says that Codex writes the code, names the plan, the worktree and the base branch, and names the reviews file. The rules row gives the reviews path. In `repo` state that path sits in the main checkout, so the brief names the file with the same name in the holder's worktree, and the lines go in the PR. In `local` state the brief uses the row's absolute path.

### How the holder works

- A named implementer on the model and effort the models piece or routing file give mechanical work, at `low` effort where they give none, holds the task and uses Codex as its subagent for the code. It makes the worktree, passes the plan to `bin/codex task --write`, and runs the gates, the rig shots, git, the push and the pair's messages itself, and hands over the PR the way its brief says, as `agents/implementer.md` step 5 does. It does not write feature code.
- Codex reads `AGENTS.md`, not `CLAUDE.md`. Start every task prompt with "Follow the conventions in CLAUDE.md and AGENTS.md where they exist.", then the plan, then the plan's file list and "Edit only these files."
- Review findings go back to Codex with `--write --resume-last`, since each call sets its own sandbox and a resume without `--write` is read-only.
- After each Codex run, check `git status` against the plan's file list and undo any edit outside it with the Edit tool.
- Run the gates and anything needing the network or the terminal yourself, since Codex's sandbox can't reach them.
- The lead sets `metadata.model` to `codex/<model>` on the TaskUpdate that verifies or strikes the task, using the model field of the usage line the holder reports, for example `codex/gpt-5.4`, and ends the verified or strike text with that usage line, since the text becomes the run log reason. The mod adds the Codex usage line's tokens to the holder's own on the run log line. The usage line for a resumed task counts the whole session, so it grows with each follow-up.
- A Codex strike moves the task to a fresh implementer on the model the models piece or routing file gives, then up its ladder.
- Codex-written code gets both reviewers too.
