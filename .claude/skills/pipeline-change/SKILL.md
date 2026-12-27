---
name: pipeline-change
description: Change how Sailplan builds a task's sandbox, grades an agent's work or measures its quality (src/sandbox.ts, src/grade.ts, src/quality.ts, src/junit.ts, src/extras.ts, the prompt in src/agents.ts, a repo's Dockerfile or its config in config/repos/). Use before editing any of them, so the grader stays hidden from agents and no check or result from the old pipeline is mixed with the new.
---

Results only compare when every run was built and graded the same way, and only mean
something while an agent can't see or change what grades it (`CLAUDE.md` rule 3).

1. **Name what changes.** Does it change the starting code an agent gets, what it can
   reach, the prompt, how its change is read back, or how that change is tested? Say
   which in the PR.
2. **Raise `PIPELINE`** in `src/config.ts` when tasks are built or graded differently.
   Every task check and every result then stops counting, and `tasks` shows each task as
   "has changed since it was checked". Not needed for a change that can't alter any
   check or grade (a log message, a refactor with identical output): say so in the PR.
   A change to a repo's Dockerfile, `overlay`, `strip`, `env`, `services`, `prepare` or
   `tests` already changes its tasks' check hash (`checkInputs`); its other fields don't.
   A test added to `leaveOut` changes it only for the tasks whose test files hold that test.
3. **Keep the grader hidden.** After the change, an agent still can't see the PR's
   tests, the real fix, git history, a remote or the internet, and its own edits to
   the tests or anything outside its change can't reach grading. A change that touches
   one of these adds a check to `src/e2e.ts` that fails if it leaks.
4. **Test both directions.** Unit tests for the logic, each shown to fail when the
   behavior is broken. Then `npm run e2e` (free: no model is called) must still pass:
   doing nothing fails, deleting the tests fails, and the real change passes.
5. **Re-check every task** when `PIPELINE` or a repo's build changed:
   `npm run -s sailplan -- check --repo rd-blog` (free, but slow: several minutes a task,
   longer the first time). Every task that passed before must pass again; if one
   doesn't, find out why before going on. Commit the new `check.json` files.
   After raising `PIPELINE`, do this before step 4's `npm run e2e`: its quality part
   compares with PR 126's `check.json`, and fails on a check from the old pipeline.
6. **A quality check** (`quality` in `config/repos/`, `src/quality.ts`, `measureTree` in
   `src/grade.ts`) never changes a grade, so it needs no new `PIPELINE`. `qualityInputs`
   covers the repo's config; raise `QUALITY` in `src/config.ts` when the code measures or
   counts differently. Tasks then ask for a re-check, and results that were paid for stay.
   - Run the real tool first on clean code, a mistake, a file it can't parse, and settings
     it can't read or that are missing. Copy those outputs into `src/quality.test.ts`.
     A crash can look clean: Pint prints an empty file list for PHP it can't parse, and
     one syntax error makes `tsc` list no type errors at all. If the output can't show
     that it checked, plant a known mistake, as the type check's command does.
   - Accept only output the reader fully understands, with the exit code that goes with
     it. Everything else is "not measured", with the reason.
   - Name the tool's settings file in `settings` and in the command, and add a loosened
     version to `src/e2e-quality.ts`, which must still find the mistake.
7. **Keep the docs in step.** The README's **What keeps the results honest** and
   **Known limits**, and the plan step the change belongs to.
