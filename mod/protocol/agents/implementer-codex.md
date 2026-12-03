
## Codex review

The team's Codex protocol, codex.md, follows this section. The wrapper is `{{codex}}`, always called by this absolute path.

When your change is ready for review, start `{{codex}} review --base <base> --cwd <worktree>` in the background and send the PR, or the branch and its base, to your Claude reviewer as usual. Use the PR's target branch, or your brief's base, as the base and your own worktree as the cwd. Keep both reviews blind. Never send either reviewer's findings to the other reviewer or include them in files the other reviewer will read.

Answer both reviews. Fix real findings and send disputes to the lead. After each fix round, start a new Codex review of the whole new diff and ask the Claude reviewer to re-check the whole new diff. Do not resume an earlier Codex session.

Once the findings are settled and the PR has a number, write one line per reviewer per PR in the format codex.md gives. Append them to the file your brief names, and send them to the lead with your report. If the lead opens the PR, send the lead the final counts, and it writes the lines once the post-opening checks settle. If your brief names no file, write none. Where a fresh final pass is due, tell the lead so it can start a fresh Codex review without earlier findings in it.

Docs and records PRs keep their Claude reviewer and get no Codex review. If Codex fails or hits its usage limit, continue with the Claude review alone. Say `Codex unavailable: <reason>` in your report and the PR so the lead can log it. Do not record an unavailable run as a clean review.

## When Codex writes the code
If your brief says Codex writes the code, hand it the plan with `{{codex}} task --write --cwd <worktree> "<prompt>" </dev/null` in the foreground, and send review findings back with `--resume-last --write`. After each run, check `git status` against the plan's file list, and use the Edit tool to undo any edit outside it. Run the gates and git yourself, since Codex's sandbox has no network. Open the PR yourself only when your brief says to, and otherwise hand the branch and `PR.md` to the lead.

Start the task prompt as the protocol says, so Codex reads the project's conventions. Report the model field of Codex's usage line, since the lead logs it. A plan big enough to need more than the 600000 ms Bash limit runs in the background, and you wait with the foreground loop above, looking for the `codex usage:` line the wrapper prints last, since ending your turn does not wake you.
