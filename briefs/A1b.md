# Brief A1b — move the getSession() fallback out of feat/project-hours

**Goal:** the login fallback (`getSession()` when `getUser()` fails for a moment) lives on its own branch `fix/session-fallback`, and `feat/project-hours` no longer contains it.

**Why:** the reviewer of A1 noted that commit `48698d5` changes the main Weave login (`app/page.tsx`, function `load`) as a side effect of the Project Hours Explorer. It is a separate fix and must be merged to main on its own, without waiting for Project Hours.

**State at the time of writing (the step was done by hand on 7 Dec 2026; this brief lets the pipeline verify it)**
- `fix/session-fallback` exists, one commit `4cffb7f` on top of `origin/main` (`41cf474`). Local `main` is behind `origin/main`; the branch was cut from `origin/main` on purpose.
- `feat/project-hours` has commit `b8b4ca6`, which removes the fallback again (`getUser()` only).

**Scope**
- Files: `app/page.tsx` only, on both branches.
- Docs: `REWORK-PLAN.md` (this step), `briefs/A1b.md`.

**Out of scope**
- Pushing either branch, opening a pull request, merging (G2).
- Changing the `/proyek` header link or any other part of `commit 48698d5`.
- Deleting any file.

**Acceptance checks**
1. `git diff origin/main fix/session-fallback --stat` lists only `app/page.tsx`, and the change is the `getSession()` fallback in `load()` (about 8 lines added, 2 removed).
2. `git log origin/main..fix/session-fallback` shows exactly one commit.
3. On `feat/project-hours`, `load()` in `app/page.tsx` calls `supabase.auth.getUser()` once and has no `getSession()` fallback inside `load()`. Other `getSession` uses in the file are untouched.
4. `git diff 48698d5~1 HEAD -- app/page.tsx` on `feat/project-hours` still shows the `phAccess` state, its `useEffect`, and the `/proyek` header link (the Explorer part is intact).
5. `npm test` passes on `feat/project-hours`. Nothing else on that branch changed because of this step.
6. The working branch is `feat/project-hours` and the working tree is clean at the end.

**Tests to run**
- `npm test` (vitest). The SQL tests are not affected; run `scripts/test-ph-sql.sh` only if Docker is already running.

**Open questions for the builder**
- None expected. If an acceptance check fails, fix it with a new commit on the right branch (switch back to `feat/project-hours` before finishing). Do not rewrite or force-push history.

**Reviewer focus (`agy`):** the two diffs, that nothing but `app/page.tsx` moved, that the Explorer part of `app/page.tsx` survived on `feat/project-hours`, and that no branch was pushed.
