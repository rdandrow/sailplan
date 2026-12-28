---
name: claim-change
description: Add or change anything in Sailplan that says one setup is better, worse, the same or good enough (src/stats.ts, src/compare.ts, src/recommend.ts, src/backtest.ts, src/simulate.ts, their verdicts and the wording the CLI prints), including stopping early. Use before editing any of them, so every claim has a known error rate, shown by simulation, and says what it rests on.
---

A wrong "helps" costs more than a "can't tell yet": the owner acts on it, and it may be
published (`CLAUDE.md` rule 4).

1. **Write down each claim and when it's false**, as real pass rates, before any code.
   "Helps" is false when the real gap is 0 or less; "no real difference" when it's
   `marginPoints` or more. A gap between the two makes neither false.
2. **Compare only on tasks both setups tried**, paired task by task (`shared` in
   `src/recommend.ts`). Fewer than `minTasks` of them gives no claim.
3. **Give every claim one shared error budget.** Count the comparisons and the looks at the
   data, and correct for both. Don't correct two kinds of claim separately, each at 5%:
   together they can reach 10%. Leave a comparison out of the count only for a reason that
   doesn't depend on who passed. A method that eases later tests once earlier ones pass
   (Holm's) is safe only when one kind of claim is made: beside a second kind, the eased
   share comes on top of what that kind spends.

   **When the data is looked at more than once** (`stopEarly`, `atLooks` in
   `src/compare.ts`):
   - Fix the looks before the runs, in config, and give each a share of the budget that
     adds up to all of it. Measure what a way of sharing costs before choosing it: equal
     shares stopped far-apart setups a little sooner and cut "no real difference" from 71%
     to 48%.
   - A look must read data that never changes afterwards, or reading it again is one more
     look nobody counted. Fix the order (by when a result was saved, not when its run
     began: two commands can overlap) and the number of tries, so a later run can't get
     into an earlier look.
   - Count every comparison named, from the first look on. A count that grows as setups get
     enough tasks tests the late ones at a level the earlier looks never allowed for.
   - Say which look's answer stands when two looks disagree, and simulate that rule.
4. **Simulate the error rate, and make it a test.** Use invented results with known pass
   rates and a fixed seed, and count a trial as wrong if any claim in it is false. Cover:
   - every claim at the edge where it becomes false: equal rates, and gaps of exactly the
     margin, both ways
   - rates of exactly 0% and 100% against the margin, at every count from 25 to 60: normal
     intervals are too narrow there, so back them with an exact test
   - setups with different numbers of tries on a task
   - several comparisons at once, with some equal and some at the margin
   - with looks: the runs stopped at the first claim, and the runs made anyway, each trial
     wrong if either is; looks close together around 25 to 60 tasks, and far apart
   - from 10 to 800 tasks: the worst rate is often in the middle, and for one equal setup
     beside others at the margin it was at 500 to 800

   The test allows 5% plus what chance adds over its trials. Then run once with several
   times the trials, and put the worst rate in the PR.
5. **Simulate the power too**: how often it finds a real gap. A test that never claims
   anything passes step 4. For stopping early, also how many tasks are run before it stops,
   beside one test at the last look (`simulateLooks` in `src/simulate.ts`).
6. **Check formulas against a published value**, not one this code produced.
7. **Word it so it can't be read as more than it is.** Say how many tasks, the range, and
   how many comparisons. A range printed beside a claim is a claim too: say what it
   covers, and with looks that stopping on a clear result overstates it. A range that leaves out 0 beside "can't tell yet" looks like a
   contradiction, so read the real output with invented results (the profile's **Run →
   Quirks** says how). Label a number no test stands behind, such as a cost gap, as measured
   only.
8. **Keep the docs in step**: the README's **What the answers mean**, and the plan step.
