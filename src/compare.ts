import { byTask, summarize, toCells, type Policy } from "./recommend.ts";
import { notLoaded } from "./runner.ts";
import { gapBelow, pairedDifference, signTest, upperZ } from "./stats.ts";
import type { Looks, RunRecord, Setup } from "./types.ts";

export type { Looks };

// The chance of any wrong claim in one command, however many comparisons it makes.
const ALPHA = 0.05;

export type Verdict = "helps" | "hurts" | "no real difference" | "can't tell yet";

// One setup against the baseline, on the tasks both tried.
export type Comparison = {
  setup: string;
  verdict: Verdict;
  tasks: number;
  both: number;
  onlySetup: number;
  onlyBaseline: number;
  neither: number;
  // The setup's pass rate minus the baseline's, and its 95% range for this pair on its own:
  // not corrected for other comparisons or for looks, so not covered by ALPHA.
  diff: number;
  low: number;
  high: number;
  // How likely a gap this uneven is by chance alone.
  p: number;
  // How many comparisons the answer was corrected for: those with enough tasks, or with
  // looks every setup named.
  compared: number;
  cost: { baseline: number; setup: number };
  // The runs all of the above rest on.
  counted: RunRecord[];
  // Only with looks. from: the task count of the look the answer comes from, or null when no
  // look has given one. reached: looks made so far. next: the task count of the next look, or
  // null after the last. finished: tasks both setups have finished, including any since the
  // last look, which nothing above counts.
  look?: { from: number | null; reached: number; of: number; next: number | null; finished: number };
};

// The runs a comparison of two setups rests on: for each task, the same number of finished
// tries of each, the earliest first. A setup solves a task when most of its tries pass, so
// with more tries than the other it would be held to a different standard.
export function countedRuns(runs: readonly RunRecord[], a: string, b: string): RunRecord[] {
  const finished = runs.filter((r) => (r.setup === a || r.setup === b) && r.outcome !== "error").sort((x, y) => x.repeat - y.repeat);
  return [...Map.groupBy(finished, (r) => JSON.stringify([r.repo, r.task])).values()].flatMap((task) => {
    const [first, second] = [a, b].map((s) => task.filter((r) => r.setup === s)) as [RunRecord[], RunRecord[]];
    const tries = Math.min(first.length, second.length);
    return [...first.slice(0, tries), ...second.slice(0, tries)];
  });
}

// For looks: the tasks both setups have finished that many tries of, each with the runs that
// count, in the order the tasks were finished. runs: in the order they were saved, as loadRuns
// gives them. What a look reads must never change afterwards, or reading it again would be
// one more look. So a task's first tries to be saved count and later ones never do, and a
// task that finishes later can't get in front of one that's been read. A run's start time
// (at) won't do for that: of two run commands working at once, the one that began first
// can save last.
function finishedTasks(runs: readonly RunRecord[], a: string, b: string, tries: number): RunRecord[][] {
  const finished = runs.map((run, saved) => ({ run, saved })).filter(({ run: r }) => (r.setup === a || r.setup === b) && r.outcome !== "error");
  return [...Map.groupBy(finished, ({ run: r }) => JSON.stringify([r.repo, r.task])).values()].flatMap((task) => {
    const [first, second] = [a, b].map((s) => task.filter(({ run }) => run.setup === s).slice(0, tries)) as [typeof task, typeof task];
    if (first.length < tries || second.length < tries) return [];
    const counted = [...first, ...second];
    return [{ counted: counted.map((c) => c.run), done: Math.max(...counted.map((c) => c.saved)) }];
  }).sort((x, y) => x.done - y.done).map((t) => t.counted);
}

// The share of ALPHA each look may spend. They add up to 1, so the chance of a wrong claim at
// any look is at most ALPHA whatever the results have in common (the union bound). A look's
// share grows with the square of its task count: an early look can only catch a big gap,
// which needs little, and "no real difference" needs most of it at the end. With equal
// shares, two equal setups (80%) got that answer 48% of the time by 200 tasks, against 68%.
export function lookShares(lookAt: readonly number[]): number[] {
  const total = lookAt.reduce((sum, n) => sum + n * n, 0);
  return lookAt.map((n) => (n * n) / total);
}

export type Pair = readonly [setup: boolean, baseline: boolean];

// One test of one pair, with every claim held to the level given.
function verdictAt(results: readonly Pair[], level: number, margin: number): Verdict {
  const n = results.length;
  const s = results.filter(([x, y]) => x && !y).length;
  const b = results.filter(([x, y]) => !x && y).length;
  if (signTest(s, b) <= level) {
    // The range has to agree with the test, so a claim is never shown beside one that
    // includes no difference at all.
    const { low, high } = pairedDifference(results, upperZ(ALPHA / 2));
    if (low > 0) return "helps";
    if (high < 0) return "hurts";
  }
  const near = pairedDifference(results, upperZ(level));
  if (near.low > -margin && near.high < margin && gapBelow(s, b, n, margin) <= level && gapBelow(b, s, n, margin) <= level) return "no real difference";
  return "can't tell yet";
}

// A pair's answer from its looks. results: one entry for each task, in the order the tasks
// were finished. from: the task count of the look the answer comes from. reached: looks made.
export function atLooks(results: readonly Pair[], lookAt: readonly number[], compared: number, margin: number): { verdict: Verdict; from: number | null; reached: number } {
  const shares = lookShares(lookAt);
  const reached = lookAt.filter((n) => n <= results.length).length;
  let from: number | null = null, verdict: Verdict = "can't tell yet";
  for (let k = 0; k < reached; k++) {
    const v = verdictAt(results.slice(0, lookAt[k]!), (ALPHA * shares[k]!) / compared, margin);
    if (v !== "can't tell yet") [from, verdict] = [lookAt[k]!, v];
  }
  return { verdict, from, reached };
}

// Does each setup solve more tasks than the baseline?
//
// "helps" and "hurts" come from McNemar's exact test. "no real difference" means the gap is
// shown to be under the margin both ways, by an interval and by an exact test. Every claim
// is held to ALPHA / comparisons, with no easing once another comparison has passed (Holm's
// method): the two kinds of claim share one error budget, and easing even one of them let
// an equal setup and one at the margin spend it twice, 6% to 7% in all over 500 to 800
// tasks. compare.test.ts simulates how often a claim is wrong.
//
// With looks, a pair is tested only when it reaches each task count in lookAt, on the tasks
// finished by then, and that look is held to its share of ALPHA / comparisons. The answer is
// the latest look's that claims anything: runs made after a claim can't take it back by
// leaving the next look unsure, only by claiming something else. Without looks there is one
// test, on every task, which is safe only if nobody acts on it and then gathers more.
export function compareSetups(runs: readonly RunRecord[], baseline: string, others: readonly string[], policy: Policy, looks?: Looks): Comparison[] {
  const describe = (setup: string, counted: RunRecord[]) => {
    const on = byTask(toCells(counted));
    const results = [...on.values()].map((r) => [r.get(setup)!.passed, r.get(baseline)!.passed] as const);
    const count = (a: boolean, b: boolean) => results.filter(([x, y]) => x === a && y === b).length;
    const cost = (s: string) => summarize([s], on)[0]!.costPerTask;
    const [onlySetup, onlyBaseline] = [count(true, false), count(false, true)];
    const { diff, low, high } = pairedDifference(results, upperZ(ALPHA / 2));
    return {
      results,
      shown: {
        setup, tasks: results.length, both: count(true, true), onlySetup, onlyBaseline, neither: count(false, false), diff, low, high,
        p: signTest(onlySetup, onlyBaseline), cost: { baseline: cost(baseline), setup: cost(setup) }, counted,
      },
    };
  };
  const margin = policy.marginPoints / 100;

  if (looks) {
    // Every setup named, not only those with enough tasks yet: one that reaches its first
    // look later would otherwise be tested at a level the earlier looks never allowed for.
    const compared = others.length;
    return others.map((setup) => {
      const tasks = finishedTasks(runs, setup, baseline, looks.tries);
      const solved = (task: RunRecord[], s: string) => toCells(task).find((c) => c.setup === s)!.passed;
      const { verdict, from, reached } = atLooks(tasks.map((t) => [solved(t, setup), solved(t, baseline)] as const), looks.lookAt, compared, margin);
      const { shown } = describe(setup, tasks.slice(0, from ?? (reached ? looks.lookAt[reached - 1]! : tasks.length)).flat());
      return { ...shown, verdict, compared, look: { from, reached, of: looks.lookAt.length, next: looks.lookAt[reached] ?? null, finished: tasks.length } };
    });
  }

  const pairs = others.map((setup) => describe(setup, countedRuns(runs, setup, baseline)));
  // Whether a pair has enough tasks doesn't depend on who solved them, so leaving the
  // others out of the correction can't favor a lucky result.
  const compared = pairs.filter((p) => p.shown.tasks >= policy.minTasks).length;
  return pairs.map(({ results, shown }) => ({
    ...shown, compared,
    verdict: shown.tasks < policy.minTasks ? "can't tell yet" : verdictAt(results, ALPHA / compared, margin),
  }));
}

// Every way setup b differs from setup a. Its name and whether it's enabled don't count.
export function differences(a: Setup, b: Setup): string[] {
  const plugins = (s: Setup) => {
    const p = s.plugins;
    return p && `${p.names.join(", ")} from ${p.repo} (${p.branch}, ${p.dir}), ${p.at === "task" ? "as of each task" : `at ${p.at.slice(0, 12)}`}`;
  };
  const parts = (s: Setup): Record<Exclude<keyof Setup, "name" | "enabled">, string | undefined> => ({
    agent: s.agent, model: s.model, effort: s.effort, plugins: plugins(s), instructions: s.instructions,
    settings: s.settings && JSON.stringify(s.settings), repoFiles: s.repoFiles?.join(", "), command: s.command,
  });
  const [before, after] = [parts(a), parts(b)];
  return (Object.keys(before) as (keyof typeof before)[])
    .filter((k) => before[k] !== after[k])
    .map((k) => `${k}: ${before[k] ?? "none"} → ${after[k] ?? "none"}`);
}

// Why a comparison may say little about a setup's plugins, or null. runs: every run of the
// setup, the broken ones included, since a run whose plugins didn't load is recorded as
// broken. counted: its runs that the comparison rests on.
export function loadedNote(s: Setup, runs: readonly RunRecord[], counted: readonly RunRecord[]): string | null {
  if (!s.plugins || runs.length === 0) return null;
  const names = s.plugins.names;
  const loaded = runs.filter((r) => notLoaded(s, r).length === 0);
  if (loaded.length === 0) return `${s.name}'s plugins never loaded together in any of its ${runs.length} runs, so nothing here is about them.`;
  // An agent can call a skill as "plugin:skill", or by its short name.
  const own = (r: RunRecord) => (r.skills ?? []).filter((k) => names.some((n) => k.startsWith(`${n}:`)));
  const used = counted.some((r) => r.skillsUsed.some((u) => names.some((n) => u.startsWith(`${n}:`)) || own(r).some((k) => k.endsWith(`:${u}`))));
  if (counted.length && !used) return `${s.name}'s plugins loaded, but no run compared here used one of their skills. Any difference may come from something else.`;
  const missing = runs.length - loaded.length;
  return missing ? `${s.name}'s plugins didn't all load in ${missing} of its ${runs.length} runs. Those are left out as broken.` : null;
}
