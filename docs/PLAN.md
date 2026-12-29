# Sailplan: v1 plan

*A sail plan is the set of sails a ship carries, changed to suit the wind. Sailplan does the
same for coding agents: it picks the setup that suits the task.*

Status: **steps 0 to 6 done** (2026-12-23), and the flaky test is out of the grading
(2026-12-26). The first 14 paid runs were made on the 5.5 models (2026-12-27) and are set aside.
The pilot on the 5.6 models is done (2026-12-28) and passes its "go on" test (**Paid runs**, B).
Step 7 is done (2026-12-28), and with it every build step; `recommend` and `backtest` now count
every setup on the same number of tries. A failed grade names its tests, in the run's result and
its log, and `run` refuses a setup or a task named twice, which it would have paid for twice.
PR 112's instruction says which form methods to keep to (all 2026-12-29); it's a draft again
until the owner has read it. Next are the two other tasks that may have the same trap, due before the next
paid runs of each, reading literal text in a test report, due before the second repo's first
check, and the second repo
(**Follow-ups**). No paid step starts until the owner says so.

## The question

**Which agent setup should do this task, and does a change to my setup pay for itself?** A
setup is the model, its effort level, and the skills and instructions it's given.

**Goal:** a tool the owner uses, and a public example of how it was built and what
it found. It doesn't need other users to succeed.

## Similar tools, and what's different here

Checked on 2026-12-15. All three are small, with 4 to 35 GitHub stars.

| Tool | What it does | How far it was checked |
|---|---|---|
| [Seatrial](https://github.com/seatrial-sh/seatrial) | Compares agent setups before and after a change, with tasks from commits, statistics and CI checks, on Claude Code and Codex. The closest to this | README and docs read, not run |
| [codeprobe](https://github.com/sjarmak/codeprobe) | Turns merged PRs into tasks and ranks setups | 0.14.0 run on a copy of `rd-blog`: refused, no PHP support |
| [self-bench](https://github.com/mupt-ai/self-bench) | Hosted: finds the best models for a repo, with tests written by a paid agent | README and code layout read, not run |

Sailplan aims to go **deeper, not broader**, and doesn't try to match every feature:

- A pick for **one task**, which says "not enough evidence" when that's true.
- A **backtest** of its own picks against always using one setup.
- An estimate of **trying a cheap setup first**, then escalating.
- Tasks that run the **full app with its real database**, with the internet blocked so an
  agent can't look up the real fix.
- Skills tested **as they were before each PR**, so they can't contain its lessons.
- **Published findings** about agent-skills-kit, whatever they are.

Ideas taken from Seatrial, to be credited in the README: stopping early when a result is
clear, correcting for many comparisons, and running as a check on PRs.

## What exists

Mining, checking, the sandbox, grading, `recommend`, `plan`, `compare`, `backtest` (with
"try cheap first" estimates), `simulate`, quality checks beside the results, and stopping
early at looks fixed in advance (off until the owner sets the looks).
Setups can load plugins, instructions, settings and the repo's own `.claude` files, and
`sonnet-kit` is set up as decisions 1 and 3 describe. Seven tasks pass their checks, and
four have a finished instruction: PRs 38, 107, 113 and 126. PR 112's was reworded and waits for
the owner's read.
Real agents have made 84 runs: 14 on the 5.5 models, set aside, and 70 on the 5.6 models. Of
those 70, PR 112's 15 are set aside too, since its instruction changed (2026-12-29); 55 count.

## Decisions

| # | Decision | Why |
|---|---|---|
| 1 | Test the kit **as it was just before work on each PR began** (step 2 says how that's found) | The kit's lessons come from real work, probably including these PRs. Today's kit could hold hints |
| 2 | **Calibrate first**: one task, three setups, $10 cap for each run, $30 at most. Then one cap for every setup | Hitting the cap counts as a failure, and the kit does more work in each run |
| 3 | The kit setup is **Sonnet plus all five plugins**, compared with plain Sonnet | It's what `rd-blog` uses, and only the kit differs: every enabled setup gets the repo's own `.claude` files (decided 2026-12-16) |
| 4 | Pay for runs with the **monthly API credits** in the owner's Claude Ultra plan, through an API key | $200 a month covers the $140 ceiling of a pilot with one try each (B says what 5 tries can cost) and leaves the plan's weekly usage alone |
| 5 | Quality checks are shown beside the pass rate and **don't change the pick** | Nobody has shown yet that they predict anything |
| 6 | The name is **Sailplan**: one word, and `sailplan` for the repo, package and command | It describes picking a setup to suit the conditions. Free on npm and PyPI on 2026-12-15. A company called SailPlan makes software for shipping fleets. Trademarks weren't checked. Loadline was dropped because it sounds like load testing |
| 7 | Start with a **git repo whose first commit is v1**, renamed, with the usual project files | So every later change can be reviewed and undone |

## Build steps

None of these costs money or needs an API key. Each one ends with its own tests passing.

0. **Repo and first commit.** *Done 2026-12-15.* Rename the package, command, environment variable and Docker
   labels to `sailplan`; add the usual project files (license, `CLAUDE.md`, checks, hooks,
   CI); then make one initial commit. Creating the GitHub repo needs the owner's go-ahead.
   *Done when* `scripts/check.sh` and the end-to-end test pass, and no old name is left.
1. **Prove the kit loads in the sandbox.** *Done 2026-12-16.* Start Claude Code with an
   invalid key and read its startup message.
   *Done when* that message lists the five plugins and their skills. *If it can't*, stop
   and rethink the kit comparison before building more.
   *Found:* Claude Code 2.1.345 loads each plugin with `--plugin-dir`, and its first
   `stream-json` line (`init`) lists the plugins, all 17 kit skills and the kit's 3 agents.
   The API refuses the key, so nothing is spent. `npm run e2e` repeats this check.
2. **Setups with skills and instructions.** *Done 2026-12-16.* A setup can name plugins from a local repo (at
   a fixed commit, or as of each task), extra instructions, settings, and the repo's own
   `.claude` files from the task's base commit. Each run records which skills it loaded.
   *Done when* plugin files never appear in an agent's patch, a change to a setup's
   plugins sets its old results aside, and a task older than the kit is skipped with a
   reason (PR 38).
   *Decided:* "as of each task" means the plugin repo's last first-parent commit before
   work on the task's PR began: the earliest of its base commit, the commit its branch
   left from, and its commits' author dates. The base alone can be later than the PR's
   work (PR 112 was rebased onto it), which would let in kit changes made during the PR.
   A PR merged as one commit (squashed) has only its merge date, so it's skipped for the
   kit. `run` shows the commit each task gets, and warns when it's the newest in the local
   clone, which may need a pull. A result is filed under the plugin commit it ran with.
   Every enabled setup gets all of the repo's `.claude` files except its settings files,
   which would try to download the kit, and the same settings instead. A run whose setup
   names plugins that didn't all load is recorded as broken, not failed.
3. **`compare A B`.** *Done 2026-12-22.* The two setups on the same tasks: solved by both, one or neither,
   cost, and whether the difference could be chance. It lists every way the setups differ,
   and warns when the kit never loaded. When it makes several comparisons at once, it
   corrects for that, so one lucky result doesn't look real.
   *Done when* it answers "helps", "hurts", "no real difference" or "can't tell yet", and
   simulated data shows it's wrong no more than about 5% of the time when it claims
   something, with one comparison or many.
   *Decided:* the first setup named is the baseline, and each other one is compared with
   it. "Helps" and "hurts" use McNemar's exact test. "No real
   difference" means the gap is shown to be under `marginPoints` both ways, by an interval
   and an exact test (the interval alone was wrong 7% of the time near 100%). Every claim is
   held to 5% divided by the number of comparisons, with no easing once another comparison
   has passed. Holm's method, which eases "helps" and "hurts" that way, was tried first: with
   one setup equal to the baseline and others exactly at the margin, the two kinds of claim
   each spent their share, and a claim was wrong 6% to 7% of the time over 500 to 800 tasks. Pairs with fewer than `minTasks` shared tasks aren't
   tested. Each task counts the same number of finished tries for both setups: a task is solved when most tries pass, so
   unequal tries would hold the two to different standards.
   *Found:* over 22 mixes of real pass rates and 10 to 800 tasks, 4,000 trials each, a
   claim was wrong at most 5.1% of the time. That includes the mixes that broke Holm's
   method, also tried with setups that share no luck on a task.
4. **Quality checks.** *Done 2026-12-23.* Pint, Prettier, ESLint, the type check and PHPStan, counting only
   issues the untouched code didn't have. Also warnings silenced, and the size of the
   change next to the real one. PHPStan applies only to PR 126: the other ready tasks
   predate it.
   *Done when* each check finds a deliberate mistake, and a check that crashes shows as
   "not measured", never as zero issues.
   *Decided:* they run in a new sandbox of their own, so they can't affect a grade, and have
   their own hash, so changing one later doesn't set paid results aside. `check` measures
   the untouched code and the real change, and no run starts until every check that applies has been
   measured. A run is saved once it's graded, before its quality is measured, so stopping
   then loses nothing that was paid for. The checkers'
   settings are put back as they were first, so an agent can't loosen them. Issues in the
   tests don't count: an agent's edits to tests are left out, so an old test may not match
   its code. `results` shows them for every change, solved or not.
   *Found:* a crash can look clean. Pint lists no files when it can't parse one, and
   PHPStan gives a short list; both say so only on stderr. One syntax error makes the type
   check skip every type error, so its command plants one, and counts nothing unless that
   one is found. All three show as "not measured".
5. **"Try cheap first, then escalate" in the backtest.** *Done 2026-12-22, before step 4,
   which it doesn't depend on.* Two estimates from the same runs:
   every failure noticed, and only those a person would see without the hidden tests (it
   ran out of time or money, changed nothing, doesn't build, or broke a test that passed
   before).
   *Done when* both are shown for each pair of setups, the second labeled as the realistic
   one.
   *Decided:* each run records whether its failure was visible. A broken test counts only if
   its file was in the starting code: PR 38's five "passed before" tests are all in a file
   that PR added, so nobody had them. A test with no result doesn't count, since a hidden test
   may have stopped it. The second setup starts again from the original code,
   and both runs are paid for.
6. **Run every task's check and the end-to-end test again.** *Done 2026-12-23.* Steps 2 and 4
   change how tasks are built and measured. This is the last step before paid runs.
   *Found:* all seven tasks pass with the same tests as before, after one re-check had moved a
   flaky test in PR 110 (see **Before the first paid run**). In every one, the untouched
   code has no issues in the checks that apply, and the real change adds none.
7. **Stop early when the answer is clear.** *Done 2026-12-28.* Check the
   results at a few points fixed in advance, and skip the remaining runs once they settle
   the question. Looking more often makes a false result likelier, so the threshold has to
   allow for it.
   *Done when* simulated data shows false results stay at about 5%, and how many runs it
   saves.
   *Decided:* the looks are numbers of tasks, fixed in `config/setups.yaml` (`stopEarly`),
   not a flag on one `run`: C's runs are spread over several commands and months. With them
   set, `compare` tests a pair only when both setups have finished that many tasks, on those
   tasks alone, in the order their results were saved, with a fixed number of tries each (1
   unless `tries` says otherwise). So what a look read never changes, and reading it again
   isn't another look. The time a run began won't do for the order: of two `run` commands
   working at once, the one that began first can save last (`/code-review` found this). Each look is held to its share of 5% divided by the setups named. The
   shares add up to 5%, so the limit holds whatever the looks have in common, and a look's
   share grows with the square of its task count. Equal shares were tried: with looks at 50,
   100 and 200 tasks, far-apart setups stopped at 62 tasks on average and not 76, but two
   equal setups (80%) got "no real difference" 48% of the time and not 68% (74% with one look at
   200; 4,000 trials each). The answer is the latest look's that claims anything.
   `run --stop-early A` ends a setup's runs at its first claim against `A`, or after its last
   look, and makes no run of `A` on a task that no setup still compared with it can run,
   nor of another setup on a task that `A` can't run. Every setup named counts as a comparison from the start: counting only those with
   enough tasks, as `compare` does without looks, would test a late setup at a level the
   earlier looks never allowed for. It's off until the owner sets the looks (**Paid runs**,
   C).
   *Found:* over 49 mixes of real pass rates, one to five comparisons and eight sets of looks
   from 8 to 400 tasks, 4,000 trials each, a claim was wrong at most 3.8% of the time,
   whether the runs stopped at the first claim or went on. What it saves depends on the
   truth. With looks at 50, 100 and 200 tasks, against one test at 200 (4,000 trials each):

   | If the truth is | Tasks run, on average | A right answer, with looks | With one test at 200 |
   |---|---|---|---|
   | One setup is far better (80% against 50%) | 76 of 200 | 100% | 100% |
   | Both nearly always pass (98%) | 114 of 200 | 99% | 99% |
   | A 10-point gap (80% against 70%) | 182 of 200 | 64% | 68% |
   | Both are equally good (80%) | 199 of 200 | 68% | 74% |

   So looks save runs when setups are far apart or the tasks are easy, and cost a few points
   of answers when they aren't. With looks at 30, 60 and 100 the first row stops at 60 tasks.

## Before the first paid run

**A flaky test no longer fails good work.** *Done 2026-12-26.* `rd-blog`'s "it generates
unique slugs for duplicate titles" reads two posts back in no set order, and expects one.
It failed once in step 6's three re-checks, on PR 110's untouched code, and never in 240 runs on
its own. PRs 112 and 113 were graded with it too, so one unlucky run would have counted a right
answer as wrong. A check now runs the starting code twice, as it does the real change, and
is rejected if two runs disagree on any test it would grade: a flaky test and a run that
broke look the same, and a test dropped silently would come back at the next check. That
would rarely catch this one, so `leaveOut` in `config/repos/rd-blog.yaml` names it, and
grading ignores it.
Naming a test there sets aside only the tasks that test its file, and `check` and `tasks`
say when a name matches nothing. A test that disagreed in one check stays listed in the
task's `check.json`, with a warning at each later check that grades it, until
it's named or the owner deletes that file.
*Found:* all seven tasks pass again. PRs 110, 112 and 113 each lose that one guard test, no
other test moved, and no test's two runs disagreed.

The owner does these **after step 6 and before calibration**. Nothing earlier needs them.

1. **Review the five `instruction.md` files** in `data/tasks/rd-blog/`. Claude wrote them,
   and an unfair one would skew the results.
   Each was checked against its PR's hidden tests on 2026-12-26, and reworded where a
   reasonable solution would have failed a test or the text gave a cause away. The owner's
   read of those changes is this item, and merging PR 7, which makes them, completes it.
2. **Link a Console organization** on claude.ai: Settings > Billing > API credits > Link
   organization. This needs seven days on the plan. Only one can be linked, and changing it
   later means contacting support, so choose with care.
3. **Check that the credit has arrived** in that organization, and that auto-reload is off
   and it holds no purchased credits. Requests then stop when the credit runs out, and no
   card is charged.
4. **Create an API key** in that same organization. A key from any other one is billed
   normally.
5. **Set it in the terminal that will do the runs**, as `ANTHROPIC_API_KEY`. Don't save it
   in this project or paste it into a chat. Delete the key when the runs are done.

How the credits work, as read on 2026-12-15
([Monthly API credits](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans)):
$200 each billing cycle on Ultra, with no rollover. They cover `claude -p` run with a key
from the linked organization, and everything else using that organization's keys draws on
the same $200. Check the page again before linking.

## Paid runs

Every ceiling below is the most the runs could use, not an estimate, and comes out of the
monthly credit.

`recommend` and `backtest` count every setup on the same number of finished tries of a task
(done 2026-12-28), as `compare` does for each pair, so runs with `--repeats` above 1 can be
relied on in all three. B's pilot on the 5.6 models was run before that, by the owner's decision.

**A. Calibration.** PR 126 with Sonnet, Opus and Sonnet with the kit: 3 runs, **$30 at
most**. It's the one ready task where all five quality checks apply.

- No run reaches $10: keep that cap. These three runs count toward the pilot.
- One does: stop and choose a new cap. These runs are then out of date and are repeated.

Also check that the 30-minute limit is long enough, and that the kit's skills were used.

*Found 2026-12-26, on the 5.5 models:* the three runs cost $0.18 to $1.13 and took 0.9 to 3.4
minutes, so the cap and the time limit are far off. The kit's plugins loaded, and none of its
skills was used. The setups then moved to the 5.6 models, and Claude Code to a version that
knows them, which sets these runs aside. So A is run again.

**B. Pilot.** Five tasks with Sonnet and Opus, and four with the kit: 14 runs once each. At
a $10 cap that is **$140 at most, including calibration**, so it fits in one month's credit
if little else uses it. Otherwise, split it over two billing cycles. If A shows a lower cap
is safe, lowering it means repeating A's three runs.

*Found 2026-12-27, on the 5.5 models:* all 14 runs finished, none broke, and they cost $9.88
together. Four failed. Two were PR 113, where `opus` and `sonnet-kit` broke the same test that
the starting code already had, about the warning the blog cache logs. That test's fake cache has
only `remember()`, and both replaced it with `get()` and `put()`. Both saw the test fail and left
it, because the instruction says to leave tests whose mocks lack something the change needs. So
the task was at fault: the instruction now says to keep `remember()`. The name `CachesBlogData`
is back in its heading too, by the owner's decision, but both had found that file without it. The
other two were the agent's fault, both `sonnet`: in PR 38 it gave a route a name that Fortify
already uses, which broke the build, and in PR 126 its caches weren't cleared when a user was
renamed through the same object that created it. No kit skill was used in any of the four kit
runs. Five tasks are not enough evidence to compare the setups.

*Decided 2026-12-27:* the pilot on the 5.6 models runs with 5 tries of each task and setup, 70
runs, on credit that expires that day. At the $10 cap that is **$700 at most**, more than a
month's credit, so `--max-usd` has to be set to what the credit holds: no run starts that could
pass it. The limit counts only the command it's given to. A pilot started again picks up where it
stopped but counts from $0, so lower `--max-usd` to the credit that's left each time. The pilot was
ahead of the follow-up on repeats, which was done on 2026-12-28. `compare` already
evened tries out.

*The question:* do real PRs make fair tasks, and what does a run cost? Read every failure in
`work/runs/` and decide whether the agent or the task was at fault.

*Go on if* at least 4 of 5 tasks are fair, broken runs are rare, and the cost per run is one
worth paying 100 times.

*Found 2026-12-28, on the 5.6 models:* all 70 runs finished and none broke. They cost $78.04
together. This is described, not tested for chance: five tasks are not enough evidence to
compare the setups.

| Setup | Tries passed | Cost of a run | Longest run |
|---|---|---|---|
| `sonnet` | 25 of 25 | $0.44 to $0.78 | 4.9 min |
| `opus` | 25 of 25 | $0.82 to $2.33 | 7.1 min |
| `sonnet-kit` | 19 of 20 | $0.77 to $1.44 | 8.2 min |

- **The "go on" test passes.** Every setup solved every task it was given, no run broke, and one
  try of a task with all three setups costs about $3.30. Four of the five tasks are fair even with
  PR 112 counted as unfair (see the one failure, below).
- **These tasks are too easy to tell the setups apart.** 69 of 70 tries passed, so more tries on
  them would show nothing. C needs tasks that some setup fails, not only more tasks.
- **Tries mostly agree.** Of the 14 pairs of task and setup, one had tries that disagreed.
- **The one failure was the task's fault.** It was PR 112 with `sonnet-kit`, try 3; the other four
  tries passed. The log didn't name the test or what it said (it does since 2026-12-29), so the saved patch was graded
  again, twice, with the same result: `EditConflict.test.ts`, "does the same when the form uploads
  an image", which the starting code passed. To show the server's errors after an image upload, the
  patch calls `form.setError()`, which that test's fake form doesn't have. With that one line
  setting the errors directly instead, all 429 tests pass. The agent saw the test fail and left it,
  because the instruction says to leave tests whose mocks lack something the change needs: the same
  trap as PR 113's on the 5.5 models. The instruction was changed on 2026-12-29: it says to show `form.errors.published_at`, and which
  form methods the pages may call. PR 12's audit found the same trap in the two composables the
  page tests replace, so it also says to use only what each page already takes from those. It's marked a draft until the owner has read it, so no run uses it before then. That set aside PR 112's 15 results, which cost $18.72.
- **The kit's skills are used now.** 19 of the 20 `sonnet-kit` runs used `kit-dev:work-step`, and
  2 used `kit-testing:review-tests`. On the four tasks both did, a `sonnet-kit` run cost $1.08 on average
  and a `sonnet` run $0.63.
- **The cap and the time limit are far off.**

**C. Enough tasks to say something.** From `simulate` (invented data, 10-point margin):

| If the truth is | Tasks for a "supported" answer most of the time |
|---|---|
| One setup is far better (80% against 50%) | about 20 |
| Both are equally good (80%) | about 100 |
| A 10-point gap (80% against 70%) | about 100 |

Step 7 is done, and off until the owner sets the looks. **Before C's first run, the owner
chooses `stopEarly` in `config/setups.yaml`** (`simulate --look-at` shows what a choice
saves), once it's known how many tasks C can have, and leaves it alone from the first look
on. Run C with `run --stop-early` and the baseline's name. Spread these runs over several
months to stay within the credit. A, above, shows how many fit in one.

`rd-blog` has 13 candidates, 9 of them newer than the kit. So it can show only big gaps,
and **can't settle whether the kit pays off.** That needs the second repo below.

**D. The result worth publishing.** "Picking by task beats one setup", "just use one setup"
and "the kit doesn't pay for itself" are all worth writing up. Include the method, the
limits, and how it compares with the tools above. Transcripts hold code and tool output, so
read anything before publishing it.

## Known limits

- The kit is tested **unattended**. Its steps for asking questions, opening PRs and
  checking in a browser can't work in the sandbox, so part of its value won't show.
- Testing the kit as of each PR measures it over time, not today's version.
- `rd-blog`'s `CLAUDE.md` tells every agent to use the kit's skills. The setups without the
  kit can't, so part of any gap could be that instruction misleading them, not the kit
  helping.
- `rd-blog`'s `docs/ROADMAP.md`, which every agent can read, describes the bugs behind all
  five of the pilot's tasks, sometimes with the fix. Every setup sees the same text, so it's fair
  between them, but the tasks are easier than their instructions make them look.
- The pilot covers only bugfixes, and only Claude models.

## Follow-ups

| Follow-up | Pick it up when | Notes |
|---|---|---|
| **Second repo**: `qa-evidence-toolkit` | The pilot passes B's "go on" test | **Required for an answer about the kit.** Up to 19 candidate PRs, mostly features. First count how many are newer than the kit |
| **Learning from everyday work** | Keelson's event log records real sessions | Free evidence, but weaker: harder tasks tend to go to stronger models. Feeds Keelson steps 6.4 and 6.5 |
| **Non-coding tasks** with a checkable answer | The triage module in `qa-evidence-toolkit` is being built | Likely far cheaper per run, so 100 tasks becomes affordable |
| **Narrow stand-ins in other tasks' tests** | Before the next paid runs of PRs 107 and 113, with the owner's go-ahead | PR 112's trap could be in two more ready tasks, whose instructions also say to leave some failing tests. PR 107's page tests give the form only `post()` and `reset()`. PR 113's give it `clearErrors()`, `transform()` and `post()` or `put()`, with `setError()` on the edit page alone, and its instruction names only `setError`. Neither failed a run on the 5.6 models. Naming the calls in an instruction sets that task's results aside: 30 between the two now, and more for every run made before it's done, so waiting only costs more. PR 126 can stay as it is: its cache test has fakes with only `remember()` or only `flush()`, but its instruction doesn't say to leave failing tests, and the starting code has that test, so an agent can see it fail and fix its change. Rewording it would set aside 15 good results. Goes through `task-add` |
| **Read literal text in a test report** as text | Before the second repo's first check | `src/junit.ts` looks for `<failure`, `<error`, `<skipped` and `</testcase>` inside CDATA too, so a passing test that printed `<error>` there would be graded as failed. The Vitest and Pest reports read so far escape such text instead, so `rd-blog` isn't affected. Goes through `pipeline-change`, and can change a grade. PR 11's audit found it |
| **A second agent**, such as Codex | The second repo is done | Needs an adapter, its API host allowed, and its CLI in the image |

| **A check on PRs** that change the kit's skills | `compare` has given a useful answer about the kit | Runs a small set of tasks before and after, with a spending limit |

Not planned: a web dashboard, live routing, or a general directory of AI tools.
