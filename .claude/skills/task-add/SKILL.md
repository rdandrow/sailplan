---
name: task-add
description: Turn a merged PR of a target repo into a Sailplan task (mine, add, write a fair instruction, check, hand to the owner for review), or rewrite a task's instruction. Use before adding any task to data/tasks/ or editing an instruction.md, so every task is fair to every setup and gives nothing away.
---

A task is only as fair as its instruction. An unfair one fails every setup alike, or
helps one, and the results then measure the instruction, not the setups.

1. **Pick a candidate.** `npm run -s sailplan -- mine --repo <repo>` lists merged PRs that
   changed code and tests, and why each other one was left out. Prefer PRs newer than
   the kit when the kit comparison needs tasks: `run` skips a task older than a setup's
   plugins (plan decision 1), and a PR merged as one commit (squashed).
2. **Add it.** `npm run -s sailplan -- add --repo <repo> --pr <n>` writes `task.yaml` and a
   draft `instruction.md` from the PR's description (needs `gh`). The draft describes the
   solution. It must be rewritten before any agent sees it.
3. **Rewrite the instruction as a request.** Read the PR's tests
   (`git -C ../<repo> diff <base> <solution> -- <testFiles>`), then write what a person
   would ask for:
   - the behavior wanted, and the problem it fixes as a user would see it;
   - every name, route, message or value the tests check, exactly as they check it.
     A test that needs something the instruction doesn't say fails every setup alike;
   - nothing about how it was done, which files changed, or what was tested. No code
     from the fix, no "the bug was in X";
   - only what the PR's tests check. Leave out extras the PR also did;
   - if the real change breaks existing tests, a line saying that those which contradict it, or
     lack something it needs, can be left failing, and that any other failure is a real
     problem. To find out, run the starting code's own tests with the real change applied:
     `check` doesn't, because it puts the PR's tests in first. Don't ask for them to be
     updated: that's never graded, and a run that hits its limits fails without being graded.
     Then look for the opposite: a graded test whose mock allows only one way of doing it (a
     fake cache with only `remember()`). That line tells an agent to leave such a test failing,
     so name the call it needs. PR 113 failed two setups this way. Read every stand-in in
     those tests, whole modules (`vi.mock`) too: a helper added to a module a test replaces is
     missing there, which PR 112's instruction didn't say until an audit found it.

   `data/tasks/rd-blog/pr-126/instruction.md` is the model: numbered parts, each the
   behavior and the names the tests rely on. Keep `type`, `size` and `layer` in
   `task.yaml` as `add` guessed them unless they're plainly wrong.
4. **Check it, for free.** `npm run -s sailplan -- check --repo <repo> --task pr-<n>` runs
   the PR's tests without and with the real change, twice each. It must say OK, with at least
   one test that proves the change. A rejected task stays out; don't loosen the check.
   If it's rejected because two runs disagreed on a test, or warns that one did in an
   earlier check, read the logs in `work/logs/` before checking again (a new check
   replaces them), and tell the owner: only they add a test to the repo's `leaveOut`.
5. **Leave it a draft.** Keep `instruction: draft` in `task.yaml`. Only the owner sets
   it to `ready` after reading it (the plan's **Before the first paid run**, item 1).
   Changing an instruction later changes the task's hash, so its old results no longer
   count.
6. **Record it.** Update the plan's **What exists** counts and the README's task notes
   (all bugfixes so far) in the same PR. The PR lists each task, its check result, and
   any test the instruction had to name something for.
