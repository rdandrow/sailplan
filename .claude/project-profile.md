# Project profile

<!--
Read by agent-skills-kit skills and agents (every kit plugin).
Facts about THIS repo only: commands, ports, paths, conventions. The workflows
and guidance live in the kit's skills. Keep the headings; write "n/a" for anything that doesn't apply
rather than deleting the section, so skills can tell "not applicable" from
"not filled in yet".
-->

## Stack

TypeScript on Node 26 (`.nvmrc`), run directly by stripping types, with no build step;
Bash for the repo scripts and the git hook. A command-line tool (`src/cli.ts`), one
package, npm. One runtime dependency: `yaml`. It runs Docker (sandboxes, image builds)
and git (reading target repos); `gh` is optional, for drafting a task from its PR.

- **Published formats:** no schema files, and no version field in any format. The types are
  in `src/types.ts`; the checks and the readers and writers are in `src/config.ts`
  - Files people write: `config/setups.yaml` (`SetupsConfig`), `config/repos/<repo>.yaml`
    (`RepoConfig`), and the plan file `plan` reads (its example, `docs/example-plan.yaml`,
    is its only doc; `plan` in `src/cli.ts` checks it). Bad config is refused with the
    file and the problem. Tests: `src/runner.test.ts` and `src/extras.test.ts` for
    `setups.yaml` (its `stopEarly` too, and the example of it in the file),
    `src/runner.test.ts` for a repo file's `leaveOut` and `quality`; none for its other
    fields or the plan file
  - Files the tool writes and reads back: `data/tasks/<repo>/<id>/task.yaml` (`Task`) and
    `check.json` (`CheckResult`), and `data/runs.jsonl` (`RunRecord`, one JSON object a
    line, only ever added to; a run is added once graded and again with its quality, and
    `loadRuns` keeps the last). `check.json` and
    `runs.jsonl` are read without checking their fields, so a new field is missing from
    older ones
  - Output other programs can read: `recommend --json` (built in `src/cli.ts`; no doc, and
    a test of `triesLeftOut` only, in `src/runner.test.ts`)
  - What stands in for a version: hashes in `src/config.ts`. A changed task, setup or repo
    build sets old checks and results aside, and `PIPELINE` is raised when tasks are built
    or graded differently (`.claude/skills/pipeline-change/`). They don't cover a changed
    field in the files themselves: `.claude/skills/format-change/` covers adding one, and
    says to ask before renaming or removing one

## Run

- **Start:** nothing to serve. The CLI runs and exits: `npm run -s sailplan -- --help`;
  `npm run -s sailplan -- tasks --repo rd-blog` lists tasks and their check status.
  **Never** `run ... --yes`: it calls paid models (`CLAUDE.md` rule 1)
- **Ready check:** n/a (no server)
- **Port:** n/a
- **Status / stop:** n/a (nothing stays running). A run that's interrupted leaves
  containers and networks labelled `sailplan=1`: `docker ps -a --filter label=sailplan=1`
- **Services:** Docker Desktop must be running for `check`, `run` and `npm run e2e`.
  Images are tagged `sailplan/<repo>:<task>-<hash>`, one per task, several GB in all
  (remove with `docker image rm`). Target repos are read from a clone beside this one
  (`path` in `config/repos/<repo>.yaml`, e.g. `../rd-blog`)
- **Production build:** none: `tsc` only type-checks
- **Worktree setup:** `npm ci` is enough. `scripts/scan-terms.sh` reads the main clone's
  `.forbidden-terms`, so don't copy it; the git hooks are shared by every worktree.
  Setups with plugins read them from a clone beside this one (`../agent-skills-kit`).
  `work/` (logs, transcripts) is per checkout and gitignored
- **Quirks:** code may use only syntax Node can erase: no `enum`, `namespace` or
  parameter properties (the type check refuses them). `SAILPLAN_ROOT` points the code
  at another project root (the tests use it). To see `compare` or `backtest` with results
  before any exist, point it at a throwaway copy of `config/` and `data/` and append
  invented runs there with `appendRun`: never write them to this repo's `data/runs.jsonl`.
  Give each run its task's and setup's real hashes (`taskHash`, `setupHash` in
  `src/config.ts`), or it's left out as out of date; for a look at a handful of tasks, lower
  `minTasks` in the copy
- **Images:** one per task, built on this machine for its own platform and never pushed (no
  registry). `config/repos/<repo>.Dockerfile` gives `sailplan/<repo>:<task>-<hash>-deps`;
  `buildImage` in `src/sandbox.ts` adds the starting git commit on top and drops `-deps`
  from the tag. `npm run -s sailplan -- check --repo <repo> --task <task>` builds it, and
  so do `run` and `npm run e2e`. The only test of the image itself is `npm run e2e`, as
  the image's own user (`agent`, uid 1000). Base images are pinned by tag, not digest

## Test

- **Baseline (all gates):** `scripts/check.sh`: machine paths, the private-name scan,
  ShellCheck, actionlint, the type check and every unit test. Locally a missing
  ShellCheck or actionlint is only a warning, so read the output
- **Unit / one test:** `npm test`; one file: `node --test src/grade.test.ts`; by name:
  `node --test --test-name-pattern="<text>" <file>`
- **Scoped runs:** n/a (single package)
- **E2E:** `npm run e2e` (`src/e2e.ts rd-blog pr-38`): builds the task's image, starts a
  sandbox, and checks the network block, grading and its log, and that the kit loads (with a key the
  API refuses, so nothing is spent). Then `src/e2e-quality.ts rd-blog pr-126` checks that
  each quality check finds a deliberate mistake and that a crashed one isn't measured. PR
  126 is the only ready task with PHPStan. Needs Docker, `../rd-blog` and `../agent-skills-kit`,
  so it's local only. `scripts/pre-push.test.ts` runs the hook and
  `check.sh` end to end in a throwaway clone with local remotes
- **Types / lint / format:** `npm run typecheck` (strict, see `tsconfig.json`);
  ShellCheck and actionlint run inside `scripts/check.sh`. No TypeScript linter, no
  formatter, no baseline file
- **Generated code:** n/a
- **Mutation testing:** no tool. Break the behavior by hand to show a new test can fail
- **Test locations:** next to the code, `*.test.ts` in `src/` and `scripts/`

## Plan

- **Source of work:** `docs/PLAN.md`
- **Picking the next item:** the first build step not marked done, in order. Paid runs
  (A to D) start only with the owner's go-ahead for each, after the owner's **Before
  the first paid run** list. Stop and ask when a step depends on an open decision
- **Done when:** the step's *Done when* line in the plan; mark it done and update the
  plan's status line in the same PR
- **Conventions skill:** n/a. The rules are in `CLAUDE.md`
- **Local skills:** `.claude/skills/setup-change/` (adding or changing a setup),
  `.claude/skills/task-add/` (a PR into a task, with a fair instruction),
  `.claude/skills/pipeline-change/` (how tasks are built or graded),
  `.claude/skills/claim-change/` (what the tool may claim, and the statistics behind it) and
  `.claude/skills/format-change/` (a new field in a file the tool reads or writes)

## Branching

- **Base branch:** `main`
- **Branch names:** `feature/<slug>`, `fix/<slug>`, `chore/<slug>`, `docs/<slug>`
- **Merge method:** merge commits. The owner merges
- **Stacked PRs:** none so far; ask first
- **PR body:** Summary, then the test plan `CLAUDE.md` lists (**Before opening a PR**,
  step 6). Scan the title and body with `scripts/scan-terms.sh` before posting (step 7).
  The repo is public: never name private repos, employers or people
- **Audit fixes:** the audited PR's own branch. A problem found outside the audited diff gets its own
  small PR in the same session when fixing it changes no grade, sets no result aside and needs no
  decision; only the rest goes in the plan's **Follow-ups**. Audits kept leaving small ones there

## Browser

- **Harness:** n/a (no web pages)
- **URLs / accounts:** n/a
- **Viewports / themes:** n/a
- **Stale-build guard:** n/a
- **PR screenshots:** n/a
- **Tool quirks:** n/a

## CI

- **Workflows:** `.github/workflows/ci.yml`, on PRs and pushes to `main`: `Sailplan
  checks` runs `scripts/check.sh` on Ubuntu (unit tests only, no Docker), in a little over
  two minutes (the simulations in `src/compare.test.ts` take most of it)
- **Required checks:** `Sailplan checks`. The `main` ruleset (made 2026-12-15) requires
  it and a PR, and blocks force-pushes and deletion; repo admins can bypass it
- **Artifacts:** n/a
- **Lighthouse / perf budgets:** n/a
- **CI quirks:**
  - The private-name scan can't run on GitHub (`.forbidden-terms` is gitignored). It
    runs in local checks and the pre-push hook only
  - `npm run e2e` doesn't run in CI: it needs Docker and a clone of the target repo

## Dependencies

- **Package managers / lockfiles:** npm (`package-lock.json`)
- **Upgrade policy:** Dependabot, monthly: actions in one group, dev minor and patch
  updates in another, each major on its own. Each new dependency needs a reason in its PR
- **Held packages:** none
- **Tooling traps:** Dependabot doesn't bump the `actionlint` pin in `ci.yml`: change its
  version and checksum together, by hand. The Claude Code version sandboxes install is
  `claudeCodeVersion` in `config/setups.yaml`; nothing bumps it, and changing it
  sets the `claude-code` setups' old results aside (`setupHash` in `src/config.ts`)

## Audit

- **Gates:** **Test → Baseline**, plus `npm run e2e` when the diff touches the sandbox,
  grading, task building or a repo's Dockerfile. Name it as not run if Docker isn't up
- **Lenses:**
  - Anything that could let an agent see the grader, the real fix, git history or the
    internet (`CLAUDE.md` rule 3)
  - Any path that could spend money without `--max-usd` and `--yes` (rule 1)
  - A claim backed by a simulated error rate: simulate it again on mixes and task counts
    the PR's own grid leaves out, with more trials. PR 4's audit found 6% to 7% against a
    promised 5%, with one equal setup beside others at the margin over 500 to 800 tasks
  - Stopping: send a real Ctrl-C through `npm run` with a free setup just as each sandbox
    appears (the agent's, the grader's, the quality checks'), not only part way through its
    work, and look for any loop or wait that has no stop check. PR 5's audit found a run
    lost when the grader's sandbox was still waiting for its database
  - A record carried from one check or run to the next: feed it a run that failed before it
    had results, and an entry that no longer applies, and read what later ones say. PR 6's
    audit found one failed build recorded as every test being flaky
  - A task's instruction: run the starting code's own tests with the real change applied, and
    grade the real change with one edit for each thing the instruction was made to say. PR 7's
    audit found 22 visible tests broken where the PR said four
  - A cause given for a failed run: read its patch, its grading log and what the agent said about
    the failing test. PR 8's audit found an instruction reworded for a cause that wasn't the one
  - A rule that skips or stops paid runs: run the real command with only the agent stubbed
    (`runStubbed` in `src/runner.test.ts`), with each setup in turn as the baseline, one that
    can't run every task among them. PR 10's audit found paid runs that no look could read
  - A reader of a tool's report: have the real tool, in a task's image, write the awkward cases (two
    failures in one test, a hook that throws, a name used twice, colored output) and read those. PR
    11's audit found failures lost and logged twice that reports written by hand didn't show
- **Probes:** a scratch script in the scratchpad that imports `src/*.ts` by absolute
  path, with `SAILPLAN_ROOT` set to a throwaway copy of the project
- **Report:** always post it, as a PR comment headed "Audit report", once the owner has
  answered its decisions. The owner's standing go-ahead (2026-12-28) covers this comment and
  its CI update, not pushes or edits to the PR body. Scan it with `scripts/scan-terms.sh` first
