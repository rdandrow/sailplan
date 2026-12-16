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

- KC-1 [open] 2026-12-16 (kit-dev:project-profile): **Check installs** shows a plugin is
  installed and current, not that its skills load. A free, offline proof: run
  `claude -p --plugin-dir <plugin> --output-format stream-json --verbose` with an
  `ANTHROPIC_API_KEY` the API refuses, or with no network. Its first line
  (`"subtype":"init"`) lists each plugin with its version, every skill and every agent, and
  the request fails before anything is billed. Evidence: Sailplan plan step 1, Claude Code
  2.1.345 in a Docker sandbox: all five kit plugins, 17 skills and 3 agents listed, "Invalid
  API key", $0.
- KC-2 [open] 2026-12-16 (kit-dev:wrap-up): A handoff that tells the next session to copy
  something from another repo (a ruleset, a setting, a file) should say whether it was
  seen to exist, and when. Evidence: Sailplan's step 0 handoff said to offer "a ruleset
  like Keelson's"; `gh api` showed Keelson's `main` had no ruleset or branch protection, so
  the choice went back to the owner.
