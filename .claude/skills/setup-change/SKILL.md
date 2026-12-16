---
name: setup-change
description: Add or change an agent setup in config/setups.yaml (its model, effort, plugins, instructions, settings or repoFiles), or the limits there (perRunCapUsd, timeoutMinutes, claudeCodeVersion). Use before editing that file, so compared setups stay fair and no result is mixed up with an older setup's.
---

A setup's results are only worth comparing with another's when the two differ in what
the comparison is about, and only while the setup is unchanged.

1. **Know what sets results aside.** `setupHash` in `src/config.ts` covers the agent,
   model, effort, command, `plugins`, the *text* of the `instructions` file, `settings`
   and `repoFiles`, plus `claudeCodeVersion`, `perRunCapUsd` and `timeoutMinutes`. Change
   any of it and that setup's old results no longer count; the last three set aside
   every Claude Code setup's. A setup with plugins files each result under the plugin
   commit too (`runSetupHash` in `src/extras.ts`), so with `at: task` a change to the
   plugin repo's history sets aside only the tasks whose commit moved. Say which in the PR.
2. **Change one thing between compared setups.** Setups meant to be compared (plan
   decision 3: `sonnet` and `sonnet-kit`) share model, effort, `settings` and `repoFiles`. List every
   remaining difference in the PR, and make sure it's the one being measured.
3. **Plugins as of each task.** The kit comparison uses `at: task` (decision 1). A fixed
   commit is only for a deliberate "today's kit" setup, named so.
4. **Read the plan, spend nothing.** `npm run -s sailplan -- run --repo rd-blog` (never
   with `--yes`) prints each task skipped for each setup, with the reason, the plugin
   commit each other task gets, and the worst case cost. If it warns that a commit is the
   newest in the local clone, pull that repo and look again. Put the new worst case in the PR when it changes.
5. **Prove it loads.** A change to `plugins`, `instructions`, `settings` or `repoFiles`
   also passes `npm run e2e`, which starts Claude Code with the first setup that has
   plugins and a key the API refuses.
6. **Keep the docs in step.** A change that alters what a plan decision says goes in
   `docs/PLAN.md`'s Decisions in the same PR; the comment above `setups:` says why the
   shared settings are there.
