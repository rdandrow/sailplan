#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parse } from "yaml";
import { backtest } from "./backtest.ts";
import { guessTraits } from "./classify.ts";
import { compareSetups, countedRuns, differences, loadedNote, type Comparison } from "./compare.ts";
import { leftOutNowhere, loadCheck, loadRepo, loadRuns, loadSetups, loadTask, loadTasks, qualityInputs, saveCheck, saveTask, taskDir, taskHash, UserError } from "./config.ts";
import { lastFiled, pluginNote, repoFilesProblem, resultState, unavailable } from "./extras.ts";
import { checkTask, earlierUnstable } from "./grade.ts";
import { draftInstruction, mine } from "./mine.ts";
import { summarizeQuality, unmeasured } from "./quality.ts";
import { recommend, summarize, toCells, type Cell, type Recommendation } from "./recommend.ts";
import { notReady, pending, requireKey, runAll, worstCase } from "./runner.ts";
import { buildImage, closeAll, onCtrlC, stop, stopping } from "./sandbox.ts";
import { simulate } from "./simulate.ts";
import { LAYERS, SIZES, TYPES, QUALITY_TOOLS, type CheckResult, type Quality, type RepoConfig, type RunRecord, type Setup, type Traits } from "./types.ts";

const HELP = `sailplan: which agent setup should do this task?

Build the evidence
  mine --repo R                     list merged PRs that could become tasks
  add --repo R --pr N               turn one into a task, with a draft instruction
  check --repo R [--task pr-N]      prove its tests work, with and without the real change (free)
  tasks --repo R                    list the tasks and what each still needs
  run --repo R [--task ID] [--setup NAME] [--repeats N] [--max-usd X --yes]
                                    run the agents. Shows the plan and cost limit only,
                                    unless given both --max-usd and --yes

Use it
  recommend "what you want done" [--repo R] [--type T] [--size S] [--layer L] [--json]
  plan FILE.yaml [--repo R]         a pick for each feature of a project
  results [--repo R]                pass rate, cost and code quality of each setup
  compare A B [C...] [--repo R]     does B (or C) solve more tasks than A, or is it chance?
  backtest [--repo R]               do the picks beat always using one setup, and would
                                    trying a cheaper one first?
  simulate [--cheap-pass 0.7 --strong-pass 0.8 --cheap-cost 1 --strong-cost 3]
                                    how many tasks a comparison needs (invented data)

Types: ${TYPES.join(", ")}. Sizes: ${SIZES.join(", ")}. Layers: ${LAYERS.join(", ")}.`;

const { values: flags, positionals } = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        repo: { type: "string" }, pr: { type: "string" }, task: { type: "string", multiple: true }, setup: { type: "string", multiple: true },
        repeats: { type: "string", default: "1" }, "max-usd": { type: "string" }, yes: { type: "boolean", default: false },
        type: { type: "string" }, size: { type: "string" }, layer: { type: "string" }, json: { type: "boolean", default: false },
        "cheap-pass": { type: "string", default: "0.7" }, "strong-pass": { type: "string", default: "0.8" },
        "cheap-cost": { type: "string", default: "1" }, "strong-cost": { type: "string", default: "3" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
})();

const say = (s = "") => console.log(s);
const usd = (n: number | null) => (n === null ? "none solved" : `$${n.toFixed(2)}`);

function need(name: "repo" | "pr"): string {
  const v = flags[name];
  if (!v) throw new UserError(`--${name} is required`);
  return v;
}

function number(name: string, value: string | undefined, min: number, max = Infinity): number {
  const n = Number(value);
  if (value === undefined || value === "" || !Number.isFinite(n) || n < min || n > max) throw new UserError(`--${name} must be a number from ${min}${max === Infinity ? " up" : ` to ${max}`}`);
  return n;
}

function oneOf<T extends string>(what: string, value: unknown, options: readonly T[]): T | undefined {
  if (value === undefined) return undefined;
  if (!options.includes(value as T)) throw new UserError(`${what} must be one of: ${options.join(", ")}`);
  return value as T;
}

function table(rows: string[][]): void {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  for (const r of rows) say("  " + r.map((c, i) => c.padEnd(widths[i]!)).join("  ").trimEnd());
}

// Results that describe the tasks and setups as they are now.
function evidence(repoName?: string): { cells: Cell[]; runs: RunRecord[]; stale: number; errors: number; unchecked: number } {
  const config = loadSetups();
  const setups = new Map(config.setups.map((s) => [s.name, s]));
  // Each run's state, worked out once for each task, setup and stored hash.
  const states = new Map<string, "current" | "stale" | "unchecked">();
  const runs = loadRuns().filter((r) => !repoName || r.repo === repoName);
  const matched = runs.filter((r) => {
    const key = [r.repo, r.task, r.taskHash, r.setup, r.setupHash].join("|");
    let state = states.get(key);
    if (!state) {
      state = "stale";
      const setup = setups.get(r.setup);
      try {
        const [task, repo] = [loadTask(r.repo, r.task), loadRepo(r.repo)];
        if (setup && taskHash(task, repo) === r.taskHash) state = resultState(r.setupHash, setup, config, task, repo);
      } catch (e) { if (!(e instanceof UserError)) throw e; /* the task or repo config is gone */ }
      states.set(key, state);
    }
    return state !== "stale";
  });
  const isUnchecked = (r: RunRecord) => states.get([r.repo, r.task, r.taskHash, r.setup, r.setupHash].join("|")) === "unchecked";
  const last = new Set(lastFiled(matched.filter(isUnchecked)));
  const kept = matched.filter((r) => !isUnchecked(r) || last.has(r));
  // The free pipeline check isn't an agent, so it's never a candidate.
  const real = kept.filter((r) => config.setups.find((s) => s.name === r.setup)!.agent !== "command");
  return { cells: toCells(real), runs: real, stale: runs.length - kept.length, errors: real.filter((r) => r.outcome === "error").length, unchecked: last.size };
}

function unusedLeaveOut(repo: RepoConfig): void {
  for (const n of leftOutNowhere(repo, loadTasks(repo.name))) say(`Warning: leaveOut names a test in a file that no task tests, so it does nothing: ${n}`);
}

function noteUnchecked(n: number): void {
  if (n) say(`\n${n} results counted without checking their plugin commit: the plugin repo or the target repo isn't cloned here, or can't be read.`);
}

const policy = () => { const c = loadSetups(); return { marginPoints: c.marginPoints, minTasks: c.minTasks, default: c.default }; };

function traitsFor(text: string, given: { type?: unknown; size?: unknown; layer?: unknown }, where: string): { traits: Traits; because: string[] } {
  const guess = guessTraits(text);
  const set = { type: oneOf(`${where} type`, given.type, TYPES), size: oneOf(`${where} size`, given.size, SIZES), layer: oneOf(`${where} layer`, given.layer, LAYERS) };
  const traits = { type: set.type ?? guess.traits.type, size: set.size ?? guess.traits.size, layer: set.layer ?? guess.traits.layer };
  const keys = ["type", "size", "layer"] as const;
  return { traits, because: keys.map((k, i) => (set[k] ? `${k} ${set[k]}: you said so` : guess.because[i]!)) };
}

function show(r: Recommendation): void {
  say(`${r.verdict === "not enough evidence" ? `Not enough evidence. Default: ${r.setup}` : `Use ${r.setup} (${r.verdict})`}`);
  say(`  Why: ${r.why}`);
  say(`  Evidence: ${r.evidence}${r.table.length ? `, ${r.tasks} tasks` : ""}`);
  if (r.table.length) {
    say();
    // Setups that ran different tasks: each row then needs the pick's score on its own tasks.
    const uneven = new Set(r.table.map((s) => s.tasks)).size > 1;
    table([["setup", "solved", "cost per task", "cost per solved task", ...(uneven ? [`${r.setup} on the same tasks`] : [])],
      ...r.table.map((s) => [s.setup, `${s.passed}/${s.tasks}`, usd(s.costPerTask), usd(s.costPerSolved), ...(uneven ? [`${s.pick.passed}/${s.tasks}, ${usd(s.pick.costPerTask)}`] : [])])]);
    if (uneven) say(`\n  The setups ran different tasks, so compare each row only with ${r.setup}'s score at its end.`);
  }
  if (r.leftOut.length) say(`\n  Not compared: ${r.leftOut.join(", ")} (too few tasks in common with the others).`);
}

const points = (x: number) => { const n = Math.round(x * 100) || 0; return `${n > 0 ? "+" : ""}${n}`; };

function showComparison(c: Comparison, baseline: string): void {
  const n = `${c.tasks} task${c.tasks === 1 ? "" : "s"}`;
  const range = `between ${points(c.low)} and ${points(c.high)} points (95% range for this pair on its own)`;
  const why: Record<Comparison["verdict"], string> = {
    helps: `It solved more of the ${n} than ${baseline}. The real gap is ${range}.`,
    hurts: `It solved fewer of the ${n} than ${baseline}. The real gap is ${range}.`,
    "no real difference": `Over ${n}, the real gap is shown to be under ${policy().marginPoints} points either way.`,
    "can't tell yet": c.tasks < policy().minTasks
      ? `Not enough evidence: both tried ${n}, and it takes at least ${policy().minTasks}.`
      // The test is stricter than the range, which can leave out 0 when the test doesn't pass.
      : c.low > 0 || c.high < 0 ? `Not enough evidence: it solved ${c.diff > 0 ? "more" : "fewer"} of the ${n}, but a split like this could still be chance.`
      : `Not enough evidence: over ${n}, the real gap could be anywhere ${range}.`,
  };
  say(`${c.setup} against ${baseline}: ${c.verdict}`);
  say(`  ${why[c.verdict]}`);
  if (c.tasks === 0) return;
  say(`  Solved by both ${c.both}, only ${c.setup} ${c.onlySetup}, only ${baseline} ${c.onlyBaseline}, neither ${c.neither}. A split this uneven comes up by chance ${c.p < 0.001 ? "less than 0.1%" : `${(c.p * 100).toFixed(1)}%`} of the time${c.compared > 1 ? ", before allowing for the number of comparisons" : ""}.`);
  const change = c.cost.baseline > 0 ? ` (${points(c.cost.setup / c.cost.baseline - 1)}%)` : "";
  say(`  Cost per task: ${baseline} ${usd(c.cost.baseline)}, ${c.setup} ${usd(c.cost.setup)}${change}. As measured, not tested for chance.`);
}

const LABELS = { pint: "Pint", prettier: "Prettier", eslint: "ESLint", types: "type check", phpstan: "PHPStan" } as const;

// A task's own quality checks: what the starting code has already, and what the real change adds.
function showQuality(q: NonNullable<CheckResult["quality"]>): void {
  for (const tool of QUALITY_TOOLS) {
    const [b, r] = [q.before[tool], q.real.checks[tool]];
    if (!b || !r) continue;
    say(`  ${LABELS[tool]}: ${"why" in b ? `NOT MEASURED on the starting code (${b.why})` : `${b.issues.length} issues before, ${r.added === null ? `NOT MEASURED with the real change (${r.why})` : `${r.added} added by the real change`}`}`);
  }
}

// Whether a stored measurement was made the way it would be made now.
function currentQuality(r: RunRecord): Quality | null {
  try {
    return r.quality && r.quality.inputs === qualityInputs(loadTask(r.repo, r.task), loadRepo(r.repo)) ? r.quality : null;
  } catch (e) { if (!(e instanceof UserError)) throw e; return null; }
}

function showQualityTable(runs: readonly RunRecord[]): void {
  const finished = runs.filter((r) => r.outcome !== "error" && r.quality);
  const measured = finished.flatMap((r) => { const q = currentQuality(r); return q ? [{ setup: r.setup, q }] : []; });
  if (measured.length) {
    const rows = [...Map.groupBy(measured, (m) => m.setup)].map(([name, ms]) => ({ name, s: summarizeQuality(ms.map((m) => m.q)) }));
    const tools = QUALITY_TOOLS.filter((t) => rows.some((r) => r.s.checks[t]));
    say("\nQuality of the changes, solved or not. Issues the starting code didn't have, in how many runs:\n");
    table([["setup", "runs", ...tools.map((t) => LABELS[t]), "warnings silenced", "size"], ...rows.map(({ name, s }) => [name, String(s.runs), ...tools.map((t) => {
      const c = s.checks[t];
      if (!c) return "doesn't apply";
      return [c.measured ? `${c.added} in ${c.measured}` : "", c.notMeasured ? `${c.notMeasured} not measured` : ""].filter(Boolean).join(", ");
    }), String(s.silenced), s.size === null ? "-" : `${s.size.toFixed(1)}x`])]);
    say("\nSize: the middle run's changed source lines, next to the real change's. None of this is tested for\nchance, and none of it affects a pick. Setups that ran different tasks can't be compared on it.");
    const changed = rows.reduce((n, r) => n + r.s.settingsChanged, 0);
    if (changed) say(`${changed} ${changed === 1 ? "run" : "runs"} changed a checker's settings. The original settings were used to measure.`);
  }
  if (finished.length > measured.length) say(`\nRuns left out of the quality table, because theirs was measured in an older way: ${finished.length - measured.length}.`);
}

const commands: Record<string, () => Promise<void> | void> = {
  async mine() {
    const repo = loadRepo(need("repo"));
    const all = await mine(repo);
    const good = all.filter((c) => !c.problem);
    say(`${good.length} of ${all.length} merged PRs could become tasks:\n`);
    table([["PR", "type", "size", "layer", "lines", "tests", "title"], ...good.map(({ task: t, lines }) => [`#${t.pr}`, t.type, t.size, t.layer, String(lines), String(t.testFiles.length), t.title.slice(0, 70)])]);
    say("\nLeft out:");
    const reasons = Map.groupBy(all.filter((c) => c.problem), (c) => c.problem!.replace(/ \(.*/, ""));
    for (const [why, cs] of reasons) say(`  ${cs.length} ${why}: ${cs.map((c) => `#${c.task.pr}`).join(" ")}`);
  },

  async add() {
    const repo = loadRepo(need("repo"));
    const pr = number("pr", need("pr"), 1);
    const c = (await mine(repo)).find((x) => x.task.pr === pr);
    if (!c) throw new UserError(`No merged PR #${pr} on ${repo.branch}`);
    if (c.problem) throw new UserError(`PR #${pr} can't be a task: ${c.problem}`);
    if (existsSync(taskDir(repo.name, c.task.id))) throw new UserError(`${c.task.id} already exists`);
    saveTask(c.task, await draftInstruction(repo, c));
    say(`Added ${c.task.id}. Next: rewrite ${taskDir(repo.name, c.task.id)}/instruction.md, then run check.`);
  },

  async check() {
    const repo = loadRepo(need("repo"));
    const config = loadSetups();
    const ids = flags.task ?? loadTasks(repo.name).map((t) => t.id);
    if (ids.length === 0) throw new UserError("No tasks yet. Use add first.");
    let bad = 0;
    unusedLeaveOut(repo);
    for (const id of ids) {
      const task = loadTask(repo.name, id);
      say(`${id}: ${task.title}\n  building its image (slow the first time)`);
      const earlier = loadCheck(task);
      const r = await checkTask(await buildImage(task, repo, config.claudeCodeVersion), task, repo, (s) => say(`  ${s}`));
      r.unstableEarlier = earlierUnstable(earlier, r);
      saveCheck(task, r);
      if (!r.ok) bad++;
      say(`  ${r.ok ? "OK" : `REJECTED: ${r.reason}`} (${r.failToPass.length} tests prove the change, ${r.passToPass.length} guard what worked, ${r.unstable.length} unstable, ${r.leftOut.length} left out)`);
      if (r.unstableEarlier.length) say(`  Warning: ${r.unstableEarlier.length} of its tests disagreed in an earlier check and are still graded (${r.unstableEarlier.slice(0, 3).join(", ")}${r.unstableEarlier.length > 3 ? ", ..." : ""}). Name in the repo's leaveOut any that fails on code that's right. check.json lists them.`);
      if (r.quality) {
        showQuality(r.quality);
        if (unmeasured(r.quality).length) { bad++; say("  Not ready: a quality check couldn't be measured. Its log is in work/logs/."); }
      }
    }
    if (bad) process.exitCode = 1;
  },

  tasks() {
    const repo = loadRepo(need("repo"));
    const tasks = loadTasks(repo.name);
    if (tasks.length === 0) return say("No tasks yet. Use mine, then add.");
    unusedLeaveOut(repo);
    table([["task", "type", "size", "layer", "tests", "status", "title"], ...tasks.map((t) => {
      const c = loadCheck(t);
      return [t.id, t.type, t.size, t.layer, c ? String(c.failToPass.length + c.passToPass.length) : "-", notReady(t, repo) ?? "ready", t.title.slice(0, 60)];
    })]);
  },

  async run() {
    const repo = loadRepo(need("repo"));
    const config = loadSetups();
    const repeats = number("repeats", flags.repeats, 1, 20);
    if (!Number.isInteger(repeats)) throw new UserError("--repeats must be a whole number");
    const chosen = flags.task ? flags.task.map((id) => loadTask(repo.name, id)) : loadTasks(repo.name);
    const setups = flags.setup
      ? flags.setup.map((n) => config.setups.find((s) => s.name === n) ?? (() => { throw new UserError(`No setup named ${n}`); })())
      : config.setups.filter((s) => s.enabled);
    for (const s of setups) { const problem = repoFilesProblem(s, repo); if (problem) throw new UserError(problem); }
    const ready = chosen.filter((t) => { const why = notReady(t, repo); if (why) say(`Skipping ${t.id}: it ${why}`); return !why; });
    for (const t of ready) for (const s of setups) { const why = unavailable(s, t, repo); if (why) say(`Skipping ${t.id} with ${s.name}: ${why}`); }
    for (const t of ready) for (const s of setups) { const note = pluginNote(s, t, repo); if (note) say(`${t.id} with ${s.name}: ${note}`); }
    const trials = pending(ready, setups, repeats, loadRuns(), config, repo);
    if (trials.length === 0) return say("Nothing to run.");
    const worst = worstCase(trials, config);
    say(`${trials.length} runs: ${ready.length} tasks, setups ${setups.map((s) => s.name).join(", ")}, up to ${repeats} tries each.`);
    say(worst ? `Cost: at most about $${worst.toFixed(2)} ($${config.perRunCapUsd} cap for each run), billed to your API key.` : "Cost: none. No model is called.");
    if (worst && (!flags.yes || flags["max-usd"] === undefined)) return say("\nNothing was run. To spend money, add --max-usd X --yes.");
    const maxUsd = worst ? number("max-usd", flags["max-usd"], 0.01) : 0;
    requireKey(trials);
    const r = await runAll(trials, repo, config, maxUsd, say);
    say(`\n${r.ran} of ${trials.length} runs done, $${r.spent.toFixed(2)} spent.${r.stopped ? ` Stopped early: ${r.stopped}.` : ""}`);
  },

  recommend() {
    const text = positionals.slice(1).join(" ").trim();
    if (!text && !(flags.type && flags.size && flags.layer)) throw new UserError('Describe the task, for example: recommend "fix the login redirect"');
    if (flags.repo) loadRepo(flags.repo);
    const { traits, because } = traitsFor(text, flags, "--");
    const { cells, stale, unchecked } = evidence();
    const r = recommend(cells, { ...traits, ...(flags.repo ? { repo: flags.repo } : {}) }, policy());
    if (flags.json) return say(JSON.stringify({ traits, because, staleRuns: stale, uncheckedRuns: unchecked, ...r }, null, 2));
    show(r);
    say(`\n  Read as: ${because.join("; ")}`);
    if (stale) say(`  ${stale} older runs left out: their task or setup has changed since.`);
    noteUnchecked(unchecked);
  },

  plan() {
    const file = positionals[1];
    if (!file || !existsSync(file)) throw new UserError("Give a plan file, for example: plan docs/example-plan.yaml");
    const doc = parse(readFileSync(file, "utf8")) as { features?: unknown } | null;
    if (!Array.isArray(doc?.features) || doc.features.length === 0) throw new UserError(`${file} needs a list called features`);
    if (flags.repo) loadRepo(flags.repo);
    const { cells, unchecked } = evidence();
    let total = 0, unknown = 0;
    const rows = doc.features.map((f: unknown, i) => {
      const item = typeof f === "string" ? { name: f } : (f as Record<string, unknown> | null);
      if (typeof item?.["name"] !== "string") throw new UserError(`${file}: feature ${i + 1} needs a name`);
      const { traits } = traitsFor(item["name"], item, `${file}: feature ${i + 1}`);
      const r = recommend(cells, { ...traits, ...(flags.repo ? { repo: flags.repo } : {}) }, policy());
      const cost = r.table.find((s) => s.setup === r.setup)?.costPerTask;
      if (cost === undefined) unknown++; else total += cost;
      return [item["name"].slice(0, 50), `${traits.type} ${traits.size} ${traits.layer}`, r.setup, r.verdict, cost === undefined ? "unknown" : usd(cost)];
    });
    table([["feature", "read as", "use", "verdict", "cost per try"], ...rows]);
    say(`\n${unknown === rows.length ? "No cost estimate: there are no results to base one on." : `About ${usd(total)} for one try at each${unknown ? `, not counting ${unknown} with no evidence` : ""}.`}`);
    if (!flags.repo) say("A new project has no history of its own, so any evidence here comes from other repos.");
    noteUnchecked(unchecked);
  },

  results() {
    const { cells, runs, stale, errors, unchecked } = evidence(flags.repo);
    if (cells.length === 0) return say("No results yet. Use run.");
    const rows = [...Map.groupBy(cells, (c) => c.setup)].flatMap(([s, cs]) => summarize([s], new Map(cs.map((c) => [`${c.repo}/${c.task}`, new Map([[s, c]])]))));
    table([["setup", "solved", "cost per task", "cost per solved task"], ...rows.map((s) => [s.setup, `${s.passed}/${s.tasks}`, usd(s.costPerTask), usd(s.costPerSolved)])]);
    if (new Set(rows.map((r) => r.tasks)).size > 1) say("\nThe setups haven't all tried the same tasks, so don't compare these rows directly.");
    if (errors || stale) say(`\nLeft out: ${errors} broken runs, ${stale} from older versions of a task or setup.`);
    showQualityTable(runs);
    noteUnchecked(unchecked);
  },

  compare() {
    const names = positionals.slice(1);
    if (names.length < 2) throw new UserError("Name the setup to compare with, then one or more others, for example: compare sonnet sonnet-kit");
    if (new Set(names).size < names.length) throw new UserError("Name each setup once");
    if (flags.repo) loadRepo(flags.repo);
    const config = loadSetups();
    const chosen = names.map((n) => {
      const s = config.setups.find((x) => x.name === n);
      if (!s) throw new UserError(`No setup named ${n}`);
      if (s.agent === "command") throw new UserError(`${n} isn't an agent, so there's nothing to compare`);
      return s;
    });
    const [base, ...others] = chosen as [Setup, ...Setup[]];
    const { runs, stale, errors, unchecked } = evidence(flags.repo);
    const results = compareSetups(runs, base.name, others.map((s) => s.name), policy());
    results.forEach((c, i) => {
      if (i) say();
      showComparison(c, base.name);
      const ways = differences(base, others[i]!);
      say(`  They differ in: ${ways.length ? "" : "nothing but the name"}`.trimEnd());
      for (const w of ways) say(`    ${w}`);
      if (ways.length > 1) say("  More than one thing differs, so this can't say which of them made the difference.");
      const counted = countedRuns(runs, base.name, c.setup);
      for (const s of [base, others[i]!]) {
        const own = (rs: RunRecord[]) => rs.filter((r) => r.setup === s.name);
        const note = loadedNote(s, own(runs), own(counted));
        if (note) say(`  WARNING: ${note}`);
      }
    });
    const compared = results[0]!.compared;
    if (compared) say(`\n${compared} comparison${compared === 1 ? "" : "s"} made, so the chance that ${compared === 1 ? "a" : "any"} "helps", "hurts" or "no real difference" here is wrong is at most about 5%. Comparisons made in other commands aren't counted.`);
    const left = [errors ? `${errors} broken runs` : "", stale ? `${stale} from older versions of a task or setup` : ""].filter(Boolean);
    if (left.length) say(`\nLeft out, for all setups: ${left.join(", ")}.`);
    noteUnchecked(unchecked);
  },

  backtest() {
    const { cells, unchecked } = evidence(flags.repo);
    const b = backtest(cells, policy());
    if (b.tasks) table([["strategy", "solved", "cost per task"], ...b.strategies.map((s) => [s.name, `${s.passed}/${s.tasks}`, usd(s.costPerTask)])]);
    if (b.abstained) say(`\nNo evidence for ${b.abstained} of ${b.tasks} tasks, so the default was used.`);
    if (b.unscored) say(`\n${b.unscored} more tasks left out: there's no evidence for them, and the default has no result there.`);
    say(`${b.tasks ? "\n" : ""}${b.verdict}`);
    if (b.strategies.some((s) => s.tasks !== b.tasks)) say("\nSome setups haven't tried every task, so compare only rows with the same number of tasks.");
    if (b.escalations.length) {
      const cell = (e: { passed: number; costPerTask: number }, tasks: number) => `${e.passed}/${tasks}, ${usd(e.costPerTask)}`;
      say("\nTrying a cheaper setup first, then a dearer one from the same start if it fails (solved, cost per task):\n");
      table([["first", "then", "always the second", "realistic: only visible failures noticed", "if every failure were noticed", "failures visible"],
        ...b.escalations.map((e) => [e.first, e.then, cell(e.alwaysThen, e.tasks), cell(e.visibleOnly, e.tasks), cell(e.everyFailure, e.tasks), `${e.visible} of ${e.failures}`])]);
      say("\nVisible: it ran out of time or money, changed nothing, doesn't build, or made a test the\nrepo already had fail (one that couldn't run isn't counted). These are estimates from separate runs, and none of the gaps is tested for chance.");
    }
    noteUnchecked(unchecked);
  },

  simulate() {
    const p = policy();
    const base = {
      cheapPass: number("cheap-pass", flags["cheap-pass"], 0, 1), strongPass: number("strong-pass", flags["strong-pass"], 0, 1),
      cheapCost: number("cheap-cost", flags["cheap-cost"], 0), strongCost: number("strong-cost", flags["strong-cost"], 0), trials: 1000, seed: 1,
    };
    say(`Invented data. If the cheap setup really solved ${base.cheapPass * 100}% and the strong one ${base.strongPass * 100}%, the answer would be:\n`);
    const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
    table([["tasks", "cheap, supported", "strong, supported", "leaning", "not enough"], ...[5, 10, 20, 30, 50, 100, 200].map((tasks) => {
      const r = simulate({ ...base, tasks }, p);
      return [String(tasks), pct(r.supportedCheap), pct(r.supportedStrong), pct(r.leaning), pct(r.none)];
    })]);
  },
};

// The command is left to finish, so a run that was paid for is still recorded and nothing is
// left in Docker. With its containers gone it can't take long, but it isn't waited for forever.
const ctrlC = onCtrlC();
process.on("SIGINT", () => {
  const act = ctrlC(Date.now());
  if (act === "exit") process.exit(130);
  if (act === "ignore") return;
  console.error("\nStopping and removing containers... (Ctrl-C again to quit without waiting)");
  setTimeout(() => process.exit(130), 60_000).unref();
  void stop();
});

const command = positionals[0];
if (flags.help || !command) say(HELP);
else if (!Object.hasOwn(commands, command)) { console.error(`Unknown command: ${command}\n\n${HELP}`); process.exitCode = 2; }
else {
  try {
    await commands[command]!();
  } catch (e) {
    if (!(e instanceof UserError)) await closeAll();
    if (!stopping()) console.error(e instanceof UserError ? e.message : e);
    process.exitCode = 1;
  }
  if (stopping()) { await stop(); process.exit(130); }
}
