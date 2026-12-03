# Unattended run protocol

This is the `integration-branch` form of an unattended run, a run with nobody watching that opens PRs against an integration branch. The user starts you in auto permission mode, keeps the machine awake, and runs `/loop continue from the plan`. The plan file named in the rules row holds the tasks. Read it at the start of each wake-up.

## Branches

- If the settings line says approvals is dialog, every PR and merge waits for a person's dialog, so this form can't run. Add that to Needs the user and stop before any branch step.
- An unattended run never touches the main branch. Main means the repo's default branch.
- Check the current branch. If it is an `overnight/*` branch whose PR into main has been merged or closed, pull main and move back onto it first.
- If it is an `overnight/*` branch with no PR, or with an open one, stay on it for every later wake-up, past midnight included.
- Otherwise this is a new run. Pull main, create `overnight/YYYY-MM-DD` from it with today's date (add `-2` if that name is taken), and move onto it.
- Treat the integration branch as main everywhere else in this protocol. Teammates branch from it, and their PRs go against it. Merge each approved PR into it with a merge commit, then pull it. The lead does this whatever the rules row's merge and prs settings say, since choosing this pattern opts into it. The lead also opens each teammate's PR against the integration branch itself, whatever `prs` says, since nobody is there to answer the ask. The integration PR into main is always the user's to merge. The merge setting applies to attended sessions.
- Once the first sub-PR is merged into the integration branch, open one PR from it into main if none exists. Title it "Overnight work for the user's review", and list every sub-PR in merge order.
- In this form, only the user merges into main.

## Work

- On each wake-up, take the next unblocked task in the plan file, including tasks that stack on unmerged PRs.
- Every teammate brief repeats the branch rule above, because teammates read this protocol too.
- Make design decisions yourself, so work never waits on the user. Record each one in the decisions file, and list it under "Decisions made" at the top of the PR.
- Items that need the user's hands, such as merging into main, signing in, or changing repo settings, go under `Needs the user` in the plan file. Then the team moves on to other work.
- Run the live checks you can yourself. Capture the output or the screen as text or an image, and record each result in the plan file with what you saw.
- Put only checks a person must judge, such as sound, taste, or anything a text or image capture cannot settle, under a `Live checks for the user` heading. When the user runs them with you, record each result there and remove the item.
- A probe goes on a branch like any other change.
- Before the turn ends, report where things stand in the plan file.

## Blocked work and the user

- When auto mode denies an action, log it in the run log as an attempt of the blocked task, with the outcome `blocked`.
- Add the step it blocks to the `Needs the user` list in the plan file, then move on. Do not retry the action another way.
- A message from the mod asking you to pass on a meeting message it could not send is not a denied action of yours. Forward it word for word.
- Send a push notification with the PushNotification tool whenever you add an item to `Needs the user`. If the tool is not available, skip it.
- When the user messages during an unattended `/loop`, ask whether they are back for the session before you stop the loop. A brief check-in is not a return.

When running unattended under `/loop`, nobody is there to answer, so a turn that ends with only text stops the work until the next wake-up. Four kinds of early stop to avoid are a summary that announces the next step but doesn't take it, an offer to carry on unless the user prefers otherwise, a list of decisions for the user when none of them blocks the rest of the work, and a stop to report because a milestone is done. Put status notes and your recommendations in the same message as your next tool call. End the turn only when every next step waits on a teammate's message, a background job you armed, or an item under `Needs the user`. The confirmation rules for risky or destructive actions still apply.
