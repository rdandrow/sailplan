# Sailplan

A command-line tool that recommends which coding-agent setup (model, effort level,
skills and instructions) should do a task, from measured runs on the owner's own repos.
It mines merged PRs into tasks, runs setups on them in a sandbox, grades them with the
PR's own hidden tests, and backtests its picks. See `README.md` for how it works, and
`docs/PLAN.md` for the plan, which is the current source of work.

## Layout

- `src/`: TypeScript, run directly by Node 26 (`.nvmrc`), which strips the types. `tsc`
  only type-checks, so code may use only syntax that can be erased (no `enum`,
  `namespace` or parameter properties). Tests sit beside the code as `*.test.ts` and use
  `node:test`. `src/cli.ts` is the command; `src/sandbox.ts` the Docker sandbox;
  `src/grade.ts` the grader; `src/agents.ts` the agent adapters; `src/extras.ts` what a
  setup adds (plugins as of each task, instructions, settings, the repo's `.claude` files),
  installed under `/opt/sailplan` or kept out of the agent's change.
- `src/quality.ts` reads the output of a repo's quality checks and counts what a change
  added. `config/repos/` lists the checks, and `src/grade.ts` runs them, in a sandbox of
  their own.
- `src/e2e.ts` and `src/e2e-quality.ts` (`npm run e2e` runs both): prove the sandbox,
  grading and quality checks on real tasks, with no model called; Claude Code loads the kit with a key the API refuses. Needs Docker, and
  clones of the target repo and of agent-skills-kit beside this one, so it runs locally,
  never in CI.
- `config/setups.yaml`: the setups, the spending limits and the looks for stopping early. `config/repos/`: one YAML file
  and one Dockerfile for each target repo.
- `data/tasks/<repo>/<id>/`: each task (`task.yaml`), its instruction
  (`instruction.md`) and its check result (`check.json`). `data/runs.jsonl`: results.
- `work/`: logs, transcripts and scratch notes. Gitignored: never commit it.
- `scripts/check.sh`: run it before every commit. It checks for machine paths, scans for
  private names, runs ShellCheck, `actionlint` on the workflows, the type check and the
  tests. A missing tool is a warning locally and an error in CI.
- `scripts/scan-terms.sh`: the private-name scan, reading the gitignored
  `.forbidden-terms`. It fails closed.
- `scripts/hooks/pre-push`, installed by `scripts/install-hooks.sh`: scans every commit
  the remote doesn't have yet, then runs `check.sh` on each pushed tip.
  `scripts/pre-push.test.ts` and `scripts/scan-terms.test.ts` test them.
- `.github/workflows/ci.yml`: **`Sailplan checks`** runs `scripts/check.sh` on Ubuntu.
- `.claude/settings.json`: enables agent-skills-kit's `kit-dev`, `kit-ci` and
  `kit-testing`, asks before pushes and PR changes, and allows `scripts/check.sh` and
  `npm test` without asking. `.claude/project-profile.md` holds this repo's facts for the
  kit's skills; `.claude/kit-candidates.md` lessons from here that could improve the kit.
- `.claude/skills/`: procedures only this repo needs. `setup-change` covers adding or
  changing a setup in `config/setups.yaml`, `task-add` turning a PR into a task with a
  fair instruction, `pipeline-change` a change to how tasks are built, graded or
  measured for quality,
  `claim-change` any code that says one setup is better, worse or the same, and
  `format-change` a new field in a file the tool reads or writes.
- Keep dependencies few. Each new one needs a reason in its PR.
- Licensed Apache-2.0 (`LICENSE`, `NOTICE`).

## Rules

1. **Never spend without the owner's go-ahead.** Don't run `run` with `--yes`, don't
   ask for or handle an API key, and don't start any paid step in the plan until the
   owner says so for that step.
2. **Target repos are only read.** Sailplan reads them through git and never writes to
   them, their branches or their remotes.
3. **Graders stay hidden from agents.** An agent never sees the PR's tests, the real
   fix, the repo's history or the internet. A change that could leak any of them into
   the sandbox needs a test that shows it doesn't.
4. **A claim needs the statistics behind it.** Every "helps", "hurts" or "better" says
   how many tasks, the uncertainty, and how many comparisons were made. With too little
   evidence, say "not enough evidence".
5. **Never name private repos, employers or people** in commits, PRs or files. This
   repo is public.
6. **Every change to how the tool behaves goes through the `kit-dev:work-step` skill,**
   however small (a one-line rule, a changed default): load it before the first edit. Use
   the skill in `.claude/skills/` for that kind of change as well, if there is one.

## Before opening a PR

Adapted from agent-skills-kit's `CLAUDE.md` (**Before opening a PR**), which has the
reasoning behind each step.

**Once per clone:** run `npm ci` and `scripts/install-hooks.sh`, and create
`.forbidden-terms` (one private name per line). Never bypass the hook with
`git push --no-verify`; fix the commit instead. A first push to a new remote is
scanned from the root commit.

1. `scripts/check.sh` passes locally. CI can't run the private-name scan, so local runs
   and the pre-push hook are the only places it runs. New behavior gets tests, and each
   new test is shown to fail when the behavior is broken.
2. A change to the sandbox, grading or task building also passes `npm run e2e`.
3. **Check it against the tool.** Every command, flag, API or library behavior the
   branch relies on is confirmed against the tool's `--help`, docs or source. Mark
   anything unconfirmed as "unverified".
4. `/code-review` on `origin/main...HEAD`, after a `git fetch`: `high` for code,
   scripts, CI or policy changes; `medium` for docs only. Never `max` or `ultra` unless
   the owner asks. Verify each finding before fixing it.
5. **Search the repo for the same topic** (`git grep -n`) and make the other files
   agree, the plan's status lines included.
6. **The PR's test plan** records the checks run, what was checked against the tool,
   the review level, each finding and how it was resolved, and the consistency search.
7. **Scan the PR title and body before posting them.** Write the body to a file and run
   `scripts/scan-terms.sh <body-file>`, and pipe the title to `scripts/scan-terms.sh -`.
   The same goes for issue and release text.
8. CI (`Sailplan checks`) is green on the latest commit before merge. A ruleset on `main`
   requires it and a PR; the owner can bypass it.

Push, open PRs and create GitHub repos only with the owner's approval.
