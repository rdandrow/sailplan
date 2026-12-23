import { byTask, summarize, toCells, type Policy } from "./recommend.ts";
import { notLoaded } from "./runner.ts";
import { gapBelow, pairedDifference, signTest, upperZ } from "./stats.ts";
import type { RunRecord, Setup } from "./types.ts";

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
  // not corrected for other comparisons, so not covered by ALPHA.
  diff: number;
  low: number;
  high: number;
  // How likely a gap this uneven is by chance alone.
  p: number;
  // How many comparisons the answer was corrected for: those with enough tasks.
  compared: number;
  cost: { baseline: number; setup: number };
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

// Does each setup solve more tasks than the baseline?
//
// "helps" and "hurts" come from McNemar's exact test. "no real difference" means the gap is
// shown to be under the margin both ways, by an interval and by an exact test. Every claim
// is held to ALPHA / comparisons, with no easing once another comparison has passed (Holm's
// method): the two kinds of claim share one error budget, and easing even one of them let
// an equal setup and one at the margin spend it twice, 6% to 7% in all over 500 to 800
// tasks. compare.test.ts simulates how often a claim is wrong.
export function compareSetups(runs: readonly RunRecord[], baseline: string, others: readonly string[], policy: Policy): Comparison[] {
  const pairs = others.map((setup) => {
    const on = byTask(toCells(countedRuns(runs, setup, baseline)));
    const results = [...on.values()].map((r) => [r.get(setup)!.passed, r.get(baseline)!.passed] as const);
    const count = (a: boolean, b: boolean) => results.filter(([x, y]) => x === a && y === b).length;
    const cost = (s: string) => summarize([s], on)[0]!.costPerTask;
    const [onlySetup, onlyBaseline] = [count(true, false), count(false, true)];
    return {
      setup, results, tasks: results.length, both: count(true, true), onlySetup, onlyBaseline, neither: count(false, false),
      p: signTest(onlySetup, onlyBaseline), cost: { baseline: cost(baseline), setup: cost(setup) },
    };
  });
  // Whether a pair has enough tasks doesn't depend on who solved them, so leaving the
  // others out of the correction can't favor a lucky result.
  const tested = pairs.filter((p) => p.tasks >= policy.minTasks);
  const margin = policy.marginPoints / 100;
  const level = ALPHA / tested.length;
  const uneven = new Set(tested.filter((p) => p.p <= level).map((p) => p.setup));

  return pairs.map(({ results, ...pair }) => {
    const { diff, low, high } = pairedDifference(results, upperZ(ALPHA / 2));
    const verdict = (): Verdict => {
      if (pair.tasks < policy.minTasks) return "can't tell yet";
      // The range has to agree with the test, so a claim is never shown beside one that
      // includes no difference at all.
      if (uneven.has(pair.setup) && low > 0) return "helps";
      if (uneven.has(pair.setup) && high < 0) return "hurts";
      const near = pairedDifference(results, upperZ(level));
      const { onlySetup: s, onlyBaseline: b, tasks: n } = pair;
      if (near.low > -margin && near.high < margin && gapBelow(s, b, n, margin) <= level && gapBelow(b, s, n, margin) <= level) return "no real difference";
      return "can't tell yet";
    };
    return { ...pair, verdict: verdict(), diff, low, high, compared: tested.length };
  });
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
