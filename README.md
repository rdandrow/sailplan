# Sailplan

**Which agent setup should do this task?** An answer from measured results on your own
repos, or "not enough evidence" when there aren't enough.

> Status: **v1, first runs made.** The whole pipeline works and is tested. A pilot of 70 paid
> runs on five tasks showed that it works with real agents. Nearly every try passed, and five
> tasks are too few to compare setups, so every recommendation is currently "not enough evidence".

## How it works

1. **Mine** merged PRs that changed both code and tests.
2. **Check** each one in Docker: its tests must fail without the real change and pass with
   it, each run twice. Those tests become the hidden grader.
3. **Run** each agent setup on the code as it was before the PR. A setup is a model and
   effort level, and can add plugins (such as a skills kit, as it was before the PR),
   instructions, settings and the repo's own `.claude` files. Each run records which
   plugins and skills loaded, which skills the agent used, and what the repo's own code
   checks say about the change.
4. **Recommend** the cheapest setup that is shown to be good enough for that kind of task.
5. **Compare** setups: does a change to one help, hurt or make no real difference?
6. **Backtest**: would following the recommendations have beaten always using one setup?
   Would trying a cheap setup first, then a dearer one when it fails?

```sh
npm ci
npm run sailplan -- mine --repo rd-blog
npm run sailplan -- tasks --repo rd-blog
npm run sailplan -- run --repo rd-blog            # shows the plan and the cost limit only
npm run sailplan -- recommend "fix the login redirect" --repo rd-blog
npm run sailplan -- plan docs/example-plan.yaml   # scope a new project
npm run sailplan -- compare sonnet sonnet-kit     # does the kit help, or is it chance?
npm run sailplan -- --help
```

Needs Node 26, git and Docker. `gh` is optional, for drafting a task from its PR. A setup
with plugins reads them from a local clone (`../agent-skills-kit` for `sonnet-kit`).

## Running it for real (this uses paid API calls)

[docs/PLAN.md](docs/PLAN.md) says which runs come next and what each can cost. **Before the
first paid run** there says how to create the API key and how a Claude plan's monthly credits
can cover it. The command looks like this:

```sh
npm run sailplan -- run --repo rd-blog --task pr-126 --max-usd 30 --yes
```

`run` spends nothing without both `--max-usd` and `--yes`. It never starts a run that
could pass the limit, and Claude Code stops each run at `perRunCapUsd`. A stopped run
picks up where it left off. Ctrl-C records the current run before it stops: with its cost
if the agent had finished, and as a broken run at the full `perRunCapUsd`, marked as assumed,
if it was cut off, since Claude Code reports a cost only when it ends.

## What the answers mean

| Verdict | Meaning |
|---|---|
| **supported** | With 95% confidence, at most 10 points behind every dearer setup on pass rate, and cheaper, with no cheaper setup that could still turn out as good. Or: every cheaper setup is measurably worse |
| **leaning** | The best guess so far, but it could be chance. Evidence from another repo is never more than this |
| **not enough evidence** | Fewer than 8 tasks for every setup, or fewer than 8 that any two setups both tried. Gives the configured default and says so |

It uses the closest match that has enough tasks: same type, size and layer, then looser,
then the whole repo, then other repos. The answer always says which one it used.

`compare A B C` compares B and C with A, on the tasks both finished, with the
same number of tries each:

| Answer | Meaning |
|---|---|
| **helps**, **hurts** | It solved more, or fewer, tasks than A, by more than chance explains |
| **no real difference** | With 95% confidence, the gap is under 10 points either way |
| **can't tell yet** | Not enough evidence for any of the others |

At most about 5% of the time is any claim from one `compare` wrong, however many setups it
names: every claim is held to 5% divided by the number of comparisons. It can't know about
comparisons made in other commands. The range shown beside an answer is for that pair on its own.

`backtest` also estimates **trying a cheap setup first**, for each pair. The realistic
figure counts only failures a person would see without the hidden tests.

`results` also shows **code quality**: the issues each setup's changes added, by the repo's own
checks (for `rd-blog`: Pint, Prettier, ESLint, the type check and PHPStan), the warnings they
silenced, and their size next to the real change's. It's there to read, not to rank: it never
affects a pick, and isn't tested for chance.

- Only issues the starting code didn't have count, and none in the tests.
- A check that crashed says "not measured", never zero.
- The checkers' settings are put back as they were first, so a change can't loosen them.

## What keeps the results honest

- **No peeking.** The sandbox has no git history, no remote, and can reach only the model
  API. `rd-blog` is public, so otherwise an agent could read the real fix.
- **No marking its own work.** Grading uses a new sandbox, the PR's own tests, and only the
  agent's changes outside the test folders.
- **Broken runs aren't failures.** An API error is recorded as an error and tried again.
- **Old results expire.** Change a task, its instruction or a setup, and the results that
  described the old version are left out. When a clone needed to check a result's plugin
  commit is missing, the result still counts, and the answer says so.

## Known limits

- Passing the PR's tests isn't the same as good code. The quality checks catch what a tool
  can, and nothing here reads the code.
- An issue already in a file counts as new if the change renames that file. "Warnings
  silenced" counts comments that turn a check off, not other ways around one, such as a cast.
- An agent that removes lines from `.gitignore` can put built files in its change, which then
  doesn't apply, and the run fails.
- The instructions decide how fair a task is. A test can demand something the instruction
  forgot to say, which would fail every setup alike.
- "Try cheap first" combines separate runs: the dearer setup is assumed to start again from
  the original code. A failure counts as visible when it broke a test in a file the repo
  already had, even if the PR added that test to the file. A test that
  gave no result doesn't count, because a hidden test may have stopped it: an agent that
  breaks the tests so badly that they can't load is missed. So it can be off either way.
- `recommend` and `backtest` count a task as solved when most tries pass, however many tries
  each setup had. Give every setup the same `--repeats`; `compare` evens them out itself.
- A test that fails now and then can fail a right answer. A check runs the starting code and
  the real change twice each, and rejects the task if the two runs disagree on any test it
  would grade. The owner then checks again, or names the test in the repo's config
  (`leaveOut`) so grading ignores it. A test that disagreed once and then passes is still
  graded: later checks keep warning about it, and the owner decides. Two runs miss a test that
  fails rarely: `rd-blog` names one that did, and another could still be there.
- The models may have seen public repos like `rd-blog` in training.
- `type` and `size` from a sentence are guesses from keywords. Flags override them.
- All seven tasks added so far are bugfixes (going by their branch names), so the pilot
  says nothing about features.
- A task older than a setup's plugins can't run with that setup, and is skipped with the
  reason. So is a squashed PR when the plugins are taken as of the task, because git
  doesn't say when its work began. Each pair of setups is compared on the tasks both
  tried, so a kit setup is compared on fewer tasks than the others are with each other.
- Only Claude Code is supported. Another agent needs an adapter in `src/agents.ts`, its
  API host allowed, and its CLI in the image.

## Layout

`config/setups.yaml` (setups and limits), `config/repos/` (one YAML file and Dockerfile for
each repo), `data/tasks/` (tasks, instructions and checks), `data/runs.jsonl` (results),
`work/` (logs and transcripts, not for git), `src/` (tests sit beside the code), `scripts/`
(checks and the git hook).

`npm run check` (`scripts/check.sh`) runs every check: types, tests, ShellCheck,
`actionlint`, and scans for machine paths and private names. `npm run e2e` proves the
sandbox, grading and quality checks on real tasks, free. Licensed Apache-2.0.

## Similar tools

[Seatrial](https://github.com/seatrial-sh/seatrial),
[codeprobe](https://github.com/sjarmak/codeprobe) and
[self-bench](https://github.com/mupt-ai/self-bench) also test coding agents on your own
repo. The plan says what each does, what this does differently, and which ideas come from
Seatrial.
