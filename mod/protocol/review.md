# Review protocol

How an implementer and a reviewer work a PR together. If another piece the rules row lists says otherwise, such as `codex.md` on who runs the fresh final pass, that piece wins over this file, and the project's CLAUDE.md wins over all.

## The pair

- Each code change gets an implementer and a reviewer as a pair, on its PR, or on its pushed branch before a PR opens. The reviewer is a named teammate, starts fresh for that PR, and is shut down when the PR merges. It never carries over to another PR.
- If the rules row lists review bots, their comments on the PR are findings too. The implementer answers each like a reviewer's finding, fixing the real ones and answering the rest with its reason, and the reviewer reads the bots' comments as part of the re-check. A change reviewed on its branch before its PR opens gets the same check before the PR merges.
- The reviewer's model comes from the models piece or the routing file.
- The pair talk directly. The implementer sends the PR, or the branch and its base, to the reviewer, the reviewer sends findings back, the implementer fixes them, and the reviewer re-checks. The lead hears only the verdict, a strike or a dispute.
- Each re-check reads the whole new diff, not just the reviewer's own findings.
- The reviewer ends with a verdict, APPROVE or CHANGES, and lists each finding with the file and line.
- A PR that changes behaviour is checked against the project's docs: the reviewer confirms the feature list or docs the project keeps were updated in the same PR.

## Findings and disputes

- The implementer fixes each real finding and answers the rest with its reason.
- A reviewer never withdraws a finding because the implementer argued with it. It may withdraw one on its own evidence that the finding was wrong, and it says what that evidence is.
- A dispute the reviewer isn't persuaded out of goes to the lead, who settles it.
- The lead never merges while the latest review says CHANGES.
- When a review round changed code, the change gets one fresh review pass at the end, started by the lead as a new agent with no earlier findings. A PR with no CHANGES round, or only docs fixes, skips it.

## Strikes

- At fix round 3, and at a strike, the lead asks what check would have caught the problem, names the project's check and puts it in the next brief.
- An implementer that fails to fix the same finding twice is a strike. The lead replaces it under the ladder in the models piece or routing file, writing the replacement's brief itself.
- The review rounds, meaning the number of CHANGES rounds before approval, go into `metadata.rounds` on the TaskUpdate that closes the attempt, which the run log line takes them from.
