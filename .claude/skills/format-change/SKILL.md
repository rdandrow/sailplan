---
name: format-change
description: Add a field to a file Sailplan reads or writes (config/setups.yaml, config/repos/<repo>.yaml, the plan file, task.yaml, check.json, data/runs.jsonl) or to `recommend --json`. Use before editing the types in src/types.ts or the checks in src/config.ts for any of them, so files written before the change still load, a mistyped value is refused, and no paid result is set aside by accident.
---

None of these files has a version (the profile's **Stack → Published formats**), so a new
field has to work with every file that exists already.

1. **Say what a file without the field means, and make that what the tool did before.**
   Type it optional in `src/types.ts`, with a comment that says what missing means.
   `check.json` and `data/runs.jsonl` are read without any checks, and older lines never
   get the field: `stopEarly` missing means one test of every task, as before it existed.
2. **Decide whether it changes what a run or a check is.** If it does, it belongs in a hash
   in `src/config.ts` (`setupHash`, `checkInputs`, `qualityInputs`) and sets paid results
   aside: go through `setup-change` or `pipeline-change`, and say what it sets aside before
   doing it. If it only changes how results are read (a margin, the looks), keep it out of
   every hash, and say in the file's comment that it sets nothing aside.
3. **Check a field people write by hand** where the file is loaded (`loadSetups`,
   `loadRepo`, `plan` in `src/cli.ts`), with `need`, so a bad value is refused with the file
   and the problem. Inside a new mapping, refuse keys it doesn't have: a mistyped key would
   otherwise do nothing and say nothing, which matters most for a setting that limits
   spending or decides a claim. Fill in a default there, so the rest of the code never sees
   the field half-set.
4. **Test it in "bad config is refused with the file and the problem"**
   (`src/runner.test.ts`): the file without the field, the default, and one bad value for
   each rule. Show that each can fail (the profile's **Test → Mutation testing**).
5. **An example in the file is part of the format.** A commented-out example gets a test
   that takes the comment mark off and loads it, as `stopEarly`'s has.
6. **Ask the owner before renaming or removing a field, or changing what an existing one
   means.** Stored files would be read wrongly without an error. This skill covers adding.
7. **Keep the docs in step:** the comment in the file, the type's comment, the profile's
   **Published formats**, and the README where it describes the file or the output.
