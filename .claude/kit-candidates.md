# Kit candidates

<!--
General lessons from this repo that could improve the shared kit skills. The
work-step and wrap-up skills add them; the kit's harvest step reads them, brings each one into the
kit without project names, and reports the new status of each line it decided.
They live here, not in the project profile, so the skills that read the profile
don't read this list too.

Format, one lesson per entry:
  - KC-<n> [<status>] YYYY-MM-DD (<target>): <lesson>. Evidence: <commit/PR/what happened>
An entry that runs longer goes on over lines indented under it (a second paragraph
too, after a blank line, indented the same); an unindented line is read as a
malformed entry of its own. Two lessons are two entries, even from one incident:
an entry has one status, and the kit may take one lesson and decline the other.

<target> is the kit skill the lesson would change (kit-dev:run-locally). For a
procedure or guidance no kit skill holds, it is "new: <plugin>:<name>", the skill it
could become, and the lesson names the local skill it lives in here, if there is one
(.claude/skills/<name>/).

<n> counts up in this file: the next ID is one more than the highest here. Two
branches can pick the same number at once; the harvest renumbers the later line.
Status is one of:
  open               waiting for a harvest
  covered kit#<PR>   the kit took it in that PR
  deferred           the kit is waiting on a condition the harvest named (a
                     decision, a prototype, usage data). The harvest's report
                     says which, and the kit keeps the date it looks again
  declined           the kit won't take it; it stays a note for this repo
A covered line shrinks to
  - KC-<n> [covered kit#<PR>] YYYY-MM-DD (<target>): <one-line summary>
with no Evidence part: the kit now holds the lesson. If it named a local skill, the
summary keeps that path ("Local skill: .claude/skills/<name>/."), and the local
skill is deleted once this repo has the kit's. Deferred and declined lines keep
their evidence (a later harvest weighs it again, and a declined line stays this
repo's note). Never delete a line, so its ID isn't reused. Lines in the older
format (no ID) are still read; they get IDs when a harvest's report is applied.
-->

- KC-1 [covered kit#86] 2026-12-16 (kit-dev:project-profile): project-profile Check installs points to the no-cost startup check
- KC-2 [covered kit#86] 2026-12-16 (kit-dev:wrap-up): wrap-up handoff: say whether it was seen to exist, and when
- KC-3 [open] 2026-12-22 (kit-dev:work-step): Step 4 says to probe a plan's claim about how a
  platform behaves. A plan's words for a kind of **data** need the same: before building on
  a category the plan names, list the real records that fall in it. Evidence: Sailplan's
  plan counted a broken "test that passed before" as something a person would notice. A
  ten-line script over the stored task checks showed that in one task all five such tests
  were in a file the PR itself added, so nobody had them. The rule was changed before any
  code was written.
- KC-4 [open] 2026-12-22 (kit-dev:run-locally): The skill covers apps that serve something,
  and a command-line tool has no ready check. For one, run the changed command and read
  its whole output, with invented data in a throwaway project root when no real data
  exists yet, on the empty, too-little and bad-argument cases too. Evidence: Sailplan's
  `compare` passed every test, and its first real output said "can't tell yet" beside a
  range that left out zero, which reads as a contradiction.
- KC-5 [open] 2026-12-22 (new: kit-testing:statistical-claims): Code that says one thing is
  better than another (an A/B result, a benchmark, an eval) needs its own procedure: write
  down when each claim is false, compare pairs, give all claims one error budget, then
  simulate the rate of false claims and the power, and keep that as a seeded test. Lives
  here as `.claude/skills/claim-change/`. Evidence: Sailplan plan step 3. Correcting two
  kinds of claim separately looks right and can double the error rate; the simulation
  covers mixes where that would show. The first simulation still missed real rates of 100%
  against 90%, where a standard interval was wrong 7% of the time; `/code-review` found it,
  so the procedure lists the extremes to cover.
- KC-6 [open] 2026-12-23 (kit-dev:audit-pr): Section 4's table has no row for a claim that
  rests on a simulation or a benchmark ("wrong at most 5% of the time"). Rerunning the
  author's grid confirms it; the audit should run inputs the grid leaves out: larger sizes,
  and mixes of the cases each tested alone. Evidence: Sailplan PR 4 claimed at most 5.2%
  over 330 combinations; one equal setup beside one at the margin, at 500 to 800 tasks,
  gave 6% to 7%, after three review rounds. Fits KC-5's procedure too.
- KC-7 [open] 2026-12-23 (kit-ci:quality-gates): Add a section on reading a checker's output
  from a script (counting new issues, a baseline diff). A crash can look like a clean
  result, so run the real tool on a file it can't parse and on settings it can't read, and
  accept only output that is fully understood, with the exit code that goes with it.
  Evidence: Sailplan plan step 4. Pint's JSON lists no files when PHP doesn't parse, and
  says so only on stderr; PHPStan's JSON is a short list with "Result is incomplete" on
  stderr; `tsc` with no config prints its help and exits 1, and with one syntax error lists
  no type errors (`/code-review` found that one). Planting one known mistake and requiring
  the checker to report it settles whether it really checked; reading error numbers didn't. Also restore the checker's
  settings from the base before measuring a change, or the change can loosen them.
- KC-8 [open] 2026-12-23 (kit-dev:run-locally): Test how a command-line tool stops, with real
  signals sent to its whole process group, at each stage of its work. Two traps: `npm run`
  passes Ctrl-C on, so the tool gets it twice about a millisecond apart, and child commands get
  it too, so work cut short can be read as a finished result. Evidence: Sailplan plan step 4.
  A second-signal "quit now" handler passed its tests and would have quit on every first
  Ctrl-C under npm, before recording what a paid run cost. `/code-review` found it.
