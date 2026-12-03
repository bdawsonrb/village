# Changelog

## 0.1.0

First release.

- A village pane showing the team's tasks on a board (TO DO, NEEDS YOU, DOING, CHECKING, DONE) above a row of villagers, one per teammate, with subagents shown beneath as apprentices.
- A band above the prompt with progress and the latest message between agents, and a needs-you list for questions and permission dialogs.
- Lead rules (`/village lead`) for running a team: check every task before closing it, call meetings when work collides, record decisions, and a watchdog that wakes the lead when a task stalls.
- Settings for models, merges, PRs and approvals, set up with `/village setup`, including a guard that asks you before the lead opens or merges a PR.
- A safety guard against skipped hooks, force-pushes and pushes to protected branches.
- Optional Codex review as a second model family, and optional sound on macOS.
- A run log, a run summary per run and a hand-over briefing for long sessions.
