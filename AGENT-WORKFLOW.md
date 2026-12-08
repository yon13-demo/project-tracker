# Agent workflow — who plans, builds and reviews

Three agents, one repo. They never talk to each other directly; they hand work over through files in the repo and through you.

| Role | Tool and model | Does | Never does |
|---|---|---|---|
| Planner | Claude Code, Sonnet 5.5 (Opus 5.5 for C2, E2, G1) | Reads `REWORK-PLAN.md` and the step, writes `briefs/<step>.md` | Edits code |
| Builder | Claude Code, Opus 5.5 | Reads the brief, builds on the feature branch, runs tests, commits | Reviews its own work as the final check; runs live migrations without your approval |
| Reviewer | `agy.exe`, Gemini 4 Hydrogen (High) | Reads the brief and the diff, writes `reviews/<step>.md` | Rewrites the code |
| You | | Approve the brief, check the real app or TV, tick the step | |

The reviewer runs a different model family from the other two. That is the point: keep it that way.

## One step, five moves

1. **Brief.** New Sonnet chat: "Read REWORK-PLAN.md and AGENT-WORKFLOW.md. Write briefs/<step>.md for step <step>." You read it and approve or change it.
2. **Build.** New Opus chat: "Read REWORK-PLAN.md, AGENT-WORKFLOW.md and briefs/<step>.md. Do the step. Stop when the acceptance checks pass." It commits on `feat/project-hours` (or a worktree branch) and does not push.
3. **Review.** Open `agy.exe` on the repo: "Read briefs/<step>.md and run `git diff <base>..HEAD`. Follow the review rules in AGENT-WORKFLOW.md. Write reviews/<step>.md." It writes findings only.
4. **Fix.** Back to the Opus chat: "Read reviews/<step>.md. Fix every finding marked MUST. Say why for any you skip." Then review again once. After 2 fix rounds, stop and bring it to you.
5. **Check and tick.** You open the real app or the TV, confirm, and tick the step in `REWORK-PLAN.md`. Opus updates the docs before the final commit.

## Review rules (give these to `agy.exe`)

- Check the diff against the acceptance list in the brief, one item at a time: PASS, FAIL or CANNOT TELL, with the file and line.
- Then look for what the brief did not list: secrets or keys, files that should not be committed (workbooks, `.mpp`, `.env`), missing tests, changes outside the brief's scope, SQL that differs from the Excel rule it copies.
- Mark each finding MUST (blocks the step) or SHOULD (note only). Do not edit any file except `reviews/<step>.md`.
- If you cannot verify something from the diff, say so; do not guess.

## Brief format

Goal in one sentence. Scope: files and tables expected to change. Out of scope. Acceptance checks (observable pass or fail). Tests to run. Open questions for the builder to settle by reading the repo first.

## Approval gates (you, not an agent)

- Anything run on the live Supabase (G1).
- Any push or merge to main (G2).
- Buying the DHTMLX PRO licence and adding its key.
- Deleting files.

## Step ownership

| Step | Brief by | Built by | Reviewed by `agy` | Your part |
|---|---|---|---|---|
| A1 commit | not needed (brief exists) | Opus | Yes: secrets, workbooks, commit grouping | say "commit it" |
| A2 DHTMLX | | | | buy PRO, add key |
| A3 docs | not needed | Opus | No | |
| B1 alias table and screen | Sonnet | Opus | Yes | add name pairs |
| B2 names through the alias | Sonnet | Opus | Yes | |
| B3 Irsyad and Tito | Sonnet | Opus | Yes | |
| C1b apply MPP rules | | | | PM |
| C2 import wizard | Opus | Opus | Yes, strict | |
| C3, C4 baseline, sync, sub-tasks | Sonnet | Opus | Yes | |
| C5 end-to-end test | Sonnet | Opus | Yes | look at TV slides 4 and 6 |
| D1 to D3 | Sonnet | Opus | Yes | |
| E2, E3 snapshots and changes | Opus | Opus | Yes: SQL against Excel cell for cell | |
| E4 PDF | Sonnet | Opus | Yes | open the PDF |
| F1 storyboard | Sonnet | | | approve scenes |
| F2 to F5 TV | Sonnet | Opus | Yes | watch it on the TV |
| G1 live migrations | Opus | Opus prepares | Yes | approve each live run |
| G2, G3 | Sonnet | Opus | Yes | approve merge |

## Order

Start C1b (the PM) on day one, because it is the longest wait. While the PM works: A1, then B1, B2, B3. When the corrected XML comes back: C2.
