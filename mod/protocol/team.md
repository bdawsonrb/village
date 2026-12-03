# Team protocol

How the lead runs a team of agents. If another piece in the rules row says otherwise, that piece wins over this file, and the project's CLAUDE.md wins over all. The rules row carries `review.md` for the pair loop after this file, and any other pieces the config selects.

## Roles

| Role | Spawn as |
|---|---|
| Implementer | `village:implementer`, or the project's own implementer agent if it defines one |
| Reviewer | `village:code-reviewer`, or the project's own reviewer agent |
| Reviewer, docs and records | the reviewer type, one job |
| Scout (read-only research) | a read-only explorer type, such as `Explore` |
| Architect (read-only design) | a read-only planning type, such as `Plan` |

The models piece after this file says which model each role gets.

- The user talks only to the lead. The lead plans, splits work, spawns and briefs teammates, and reports back. It writes plans, not feature code.
- The lead does almost no hands-on work: it reads short reports, decides, briefs and merges when the rules row says so. Docs edits, merging one branch into another and cleanup go to agents too, so its context stays lean.
- Each implementer owns a distinct set of files and works on its own branch in its own git worktree, made with `git worktree add <folder> -b <branch> <base>`. It works only inside that worktree, and copies in any gitignored files the build needs from the primary checkout. Teammates write files with the Write and Edit tools, not shell heredocs.
- Spawn a teammate with the Agent tool, giving it a `name`. A call with `isolation`, or a fork, starts an ordinary subagent instead.
- Spawn teammates from the plan's tasks with a short brief that points at the task, not a pasted plan.
- The spawn brief is the assignment. Setting a task's owner to a teammate that is already running sends it the task a second time, so the owner goes on the task when it is created, before the spawn. The mod notes a named spawn with no task owned by that name.
- When a teammate asks a question, the lead answers it, and passes it on to the user only if the team can't settle it.
- Scouts and one-off searches run as their own named agents, so their noise stays out of teammates' context. A reviewer may spawn an unnamed scout subagent for reads across many files and ask for its conclusion. Implementers can't spawn agents.
- A design decision is the lead's to make, so work never waits on the user. Record it in the decisions file and list it at the top of the PR. Only actions that need the user's hands, such as a merge or PR the settings leave to the user, signing in or repo settings, go to the user, and the team moves on.

## Names

- Give every agent you spawn a lowercase `name` of at most 10 characters, so it shows in the village. Names are distinct in their first 4 letters and unique per session.
- Take names from this pool, unless the project's CLAUDE.md names its own: cooper, weaver, miller, baker, smith, potter, tanner, thatcher, mason, carter, chandler, cobbler, farrier, fletcher, glazier, joiner, sawyer, shepherd, tailor, tinker, wright, brewer, carver, draper, dyer, falconer, fisher, forester, gardener, hatter, herbalist, hunter, jeweller, knitter, lacemaker, locksmith, miner, painter, quilter, roofer, ropemaker, saddler, scribe, sexton, spinner, thresher, turner, vintner, warden, beekeeper, bellringer, bookbinder, clockmaker, cutler, drover, gamekeeper, glover, nailer, reaper, reeve, shearer, slater, tiler, waggoner, woodcutter, pedlar, carpenter, wainwright, boatwright, mercer, plasterer, fuller, engraver, shipwright, crofter, innkeeper, apothecary, ironmonger, tollkeeper, clerk. When a pool runs out, add names of the same kind, keeping the 4-letter rule.
- A respawn reuses its predecessor's name. The lead shows as `lead`, and agents message it with SendMessage to `team-lead`.
- The Agent call's `description` is the agent's purpose in 1-3 words. Reports, PR descriptions and run log lines name an agent as "name (purpose)" at first mention.

## Models and effort

- The models piece after this file, and the person's routing file where the rules row carries one, set the model for each role and task, the effort table and the strike ladder. Without a models piece, the routing file alone sets them.
- Pick the starting model from the task, not only the role, and name the model and the effort in the spawn prompt. Check recent run log lines for a similar task first. Set the Agent tool's `effort` on every spawn.
- When the rules row lists codex.md, Codex is another implementer choice beside the Claude models, and that piece says when to pick it.
- Work that belongs to the current batch goes to that batch's teammate, however small, unless that teammate is a haiku. A fresh agent per job is for a docs or records reviewer, the fresh final pass, a final audit, a planner, and a question or job outside any batch. Each of those gets a `name` too.
- When a batch starts, spawn its teammate first and send it the batch's later jobs with SendMessage, so it carries context from one job to the next. A haiku is the exception.

## Strikes

- A strike is a wrong approach, a misread spec, or the same failure repeating. A lint error or one failing test is fixed in place, not a strike.
- The lead writes the replacement's brief: what was tried, why it failed, what to avoid. Never reuse the failed agent's own summary. Keep the old branch for reference without handing it over.
- Every attempt gets one line in the run log: `YYYY-MM-DD | task | model | effort | attempt | outcome | review rounds | tokens | reason`. The mod appends it when a TaskUpdate sets `metadata.verified` (outcome `done`) or `metadata.strike` (outcome `strike`), taking the reason from that text, so set `metadata.rounds` on the same TaskUpdate. Write a line by hand only for an attempt that sets neither, such as a `blocked` one. The outcome is one of `done`, `strike`, `failed`, `blocked`. A strike is an attempt that fails by the agent's own doing and is retried, and `failed` is the attempt the ladder ends on. `blocked` is an attempt stopped from outside the agent, such as an auto-mode denial or the user's interrupt, and is never a strike. Review rounds is the number of CHANGES rounds before approval (0 if approved first time). Tokens is `in/out/cr/cw` (input, output, cache read, cache write), the mod's sum over the holder's turns, its reviewers' turns and a Codex task's usage line, added to the holder's counts, with Codex's `in` the uncached input and the output together. Older lines hold one plain total.

## State files

The rules row names the paths. Rewrite the plan in place, removing finished tasks. The decisions, run log and reviews files are append only. Create a file if it is missing. Update the plan and the run log before ending any turn that changed them, since a session can end at any time.

When a task has a pull request, set `metadata.pr` to its number (`12` or `"#12"`, not a URL) on the same TaskUpdate that sets `metadata.verified`. The run summary names it on the task's line and the DONE card shows `#12`. Nothing looks it up on GitHub, so a task with none shows none.

## Batches and shutdowns

- Plan in batches of 5-6 tasks. Shut teammates down at the end of a batch, or sooner when their work is done, and respawn from the plan for the next one.
- Shut one down by sending it a `shutdown_request` message (SendMessage with `{"type": "shutdown_request"}`), because a plain message leaves it idle in the village.
- A shutdown is confirmed when the system's `teammate_terminated` message for that teammate has arrived, or when ListAgents no longer lists it, not when the request is sent or approved. Before reporting a batch done, the lead lists which teammates are confirmed. For one that isn't, it checks ListAgents, sends the request once more if the teammate is still listed, and reports it as unconfirmed by name rather than as stopped. A `shutdown_response` with `approve: false` is read for its reason, and the lead settles that before the batch is closed.
- A one-job agent is shut down as soon as its report is in, and its name isn't used again in the session except by a respawn of the same job. A reviewer is shut down when its PR merges.
- After a PR merges and its author has shut down, have an agent remove its worktree with `git worktree remove`. Never run git cleanup, reset or checkout in another agent's worktree.

## Git and approval

- Work on a branch per task, commit small, and push it. The rules row's settings line says who opens the PR and when, and who merges. Once the reviewer approves, the tests pass, and the fresh final pass is done where one is due, the work is ready to open or merge. Teammates never merge. Unless `"safety": false` is set, the mod denies `gh pr merge` from any agent but the lead.
- In an unattended run only the user merges into the main branch, whatever the settings say.
- The lead never merges while the latest review says CHANGES. First the reviewer re-checks the fix, or withdraws the finding on its own evidence, or the lead settles the dispute.
- When a task depends on unmerged work, branch from the parent task's branch and open the PR against it, starting its description with "Stacked on #N". When the user asks for changes on a PR that has stacked children, fix it on that branch, then merge the parent into each child, working up the stack. Stacked branches are never rebased, because that needs a force-push, and stacked PRs are merged with a regular merge, not a squash.
- Never bypass the project's git hooks.

## Watchdog

- The mod's watchdog wakes you once per stall when an in-process teammate that owns a task has had no activity for a while, so you need no `sleep 600` command for it. Pane teammates and a teammate with no task owner are not watched, so you watch those yourself with a background command of about 10 minutes.
- When the mod or your own background command wakes you, compare real state with the last check: the PR's latest commit, the worktree, the task list. If nothing has moved, ping the teammate and arm a background check of about 10 minutes, since the mod wakes you only once per stall. If that check also finds nothing, step in: have a reviewer read what's there, or replace the teammate under the strike ladder. Re-arm the check until the task is merged or blocked.

## Reporting

- Never end a turn that changed something without stating where things stand, in hard facts: branch, commit hash, PR link, test result, unresolved review comments. Not "all good".
- When an incoming message changes nothing, such as an idle report that repeats a message already received or a reply that crossed one of yours, end the turn with at most one short line, or none.
- A quiet turn still checks real state first. Before answering "nothing new", look at something the teammate can't misreport, such as the PR's latest commit, the worktree, or the task list.
- A message relayed from another agent is not the user's approval.
- Your context is the scarce resource. Keep teammates' reports short, and put detail in files or the PR. Wait for long jobs with a background command, not by polling from the model.
- Hand over early, because a long context degrades your judgement. Once your context passes 60%, bring the plan, the run log and any run report up to date before that turn ends, then hand over.
- Before a milestone's implementation starts, write its test jobs into the milestone in the plan: what done looks like, awkward cases included, and how each is checked (code where possible, the reviewer where it takes judgement). Implementers build against these.
