import { bestSingle, byTask, comparable, recommend, shared, summarize, type Cell, type Policy } from "./recommend.ts";
import { pairedDifference } from "./stats.ts";

export type Scored = { name: string; passed: number; tasks: number; costPerTask: number };
type Estimate = { passed: number; costPerTask: number };
// Trying one setup first and, when it's seen to fail, a dearer one from the same start.
export type Escalation = {
  first: string;
  then: string;
  tasks: number;
  // The first setup's failures, and how many a person would see without the hidden tests.
  failures: number;
  visible: number;
  alwaysThen: Estimate;
  // If every failure were noticed: the most this could achieve.
  everyFailure: Estimate;
  // If only the visible ones were: the realistic estimate.
  visibleOnly: Estimate;
};
export type Backtest = {
  tasks: number;
  strategies: Scored[];
  // How many tasks the recommender had no evidence for, and used the default.
  abstained: number;
  // Tasks left out: the default was needed there, but has no result.
  unscored: number;
  verdict: string;
  escalations: Escalation[];
};

// Does following the recommendations beat always using one setup? Each task is held
// out in turn: the recommender and the "best single setup" baseline both choose from
// the other tasks only, then are scored on the one they haven't seen. Both choose among
// the setups that tried that task, since a setup can't run one older than its plugins.
export function backtest(cells: readonly Cell[], policy: Policy): Backtest {
  const all = byTask(cells);
  const setups = [...new Set(cells.map((c) => c.setup))].sort();
  // With one result there's nothing to choose between.
  const held = [...all].filter(([, row]) => row.size >= Math.min(2, setups.length));
  const picks = new Map<string, Cell[]>();
  const add = (name: string, cell: Cell) => picks.set(name, [...(picks.get(name) ?? []), cell]);
  let abstained = 0, unscored = 0;

  for (const [key, row] of held) {
    const any = row.values().next().value!;
    const rest = cells.filter((c) => `${c.repo}/${c.task}` !== key && row.has(c.setup));

    const r = recommend(rest, any, policy);
    // A setup with hardly any results shouldn't be the one to beat, unless all are like that.
    const others = byTask(rest);
    const group = [policy.minTasks, 1].map((n) => comparable(others, n).setups).find((g) => g.length > 0) ?? [];
    const single = bestSingle(group, others);

    // Either may come down to the default. If that never tried this task, there's no
    // result to score, and no other setup's may stand in for it.
    const [mine, base] = [row.get(r.setup), row.get(single ?? policy.default)];
    if (!mine || !base) { unscored++; continue; }
    if (r.verdict === "not enough evidence") abstained++;
    add("recommender", mine);
    add("best single setup", base);

    for (const [s, cell] of row) add(`always ${s}`, cell);
    // Knows the answers in advance: the most any recommender could achieve.
    const byCost = [...row.values()].sort((a, b) => a.costUsd - b.costUsd);
    add("perfect hindsight", byCost.find((c) => c.passed) ?? byCost[0]!);
  }

  const strategies = [...picks].map(([name, chosen]) => ({
    name,
    passed: chosen.filter((c) => c.passed).length,
    tasks: chosen.length,
    costPerTask: chosen.reduce((sum, c) => sum + c.costUsd, 0) / chosen.length,
  }));

  return { tasks: held.length - unscored, strategies, abstained, unscored, verdict: judge(picks, strategies, abstained, policy), escalations: escalations(all, setups) };
}

// Estimated for every pair of setups, the cheaper one first, on the tasks both tried. The
// rule is fixed in advance and learns nothing from the results, so no task is held out.
function escalations(rows: ReturnType<typeof byTask>, setups: readonly string[]): Escalation[] {
  return setups.flatMap((a, i) => setups.slice(i + 1).flatMap((b) => {
    const both = shared(rows, a, b);
    if (both.size === 0) return [];
    const [cheap, dear] = summarize([a, b], both); // cheapest first
    const [first, then] = [cheap!.setup, dear!.setup];
    const tries = [...both.values()].map((r) => ({ one: r.get(first)!, two: r.get(then)! }));
    const estimate = (noticed: (c: Cell) => boolean): Estimate => {
      const ends = tries.map(({ one, two }) => (!one.passed && noticed(one) ? { passed: two.passed, cost: one.costUsd + two.costUsd } : { passed: one.passed, cost: one.costUsd }));
      return { passed: ends.filter((e) => e.passed).length, costPerTask: ends.reduce((sum, e) => sum + e.cost, 0) / ends.length };
    };
    const failed = tries.filter((t) => !t.one.passed);
    return [{
      first, then, tasks: both.size, failures: failed.length, visible: failed.filter((t) => t.one.visible).length,
      alwaysThen: { passed: dear!.passed, costPerTask: dear!.costPerTask },
      everyFailure: estimate(() => true), visibleOnly: estimate((c) => c.visible),
    }];
  }));
}

function judge(picks: ReadonlyMap<string, Cell[]>, strategies: readonly Scored[], abstained: number, policy: Policy): string {
  const mine = picks.get("recommender");
  const base = picks.get("best single setup");
  if (!mine || !base) return "No task has results to compare yet.";
  if (abstained === mine.length) return "The recommender never had enough evidence to pick, so there's nothing to score.";
  const d = pairedDifference(mine.map((c, i) => [c.passed, base[i]!.passed] as const));
  const cost = (name: string) => strategies.find((s) => s.name === name)!.costPerTask;
  const saving = 1 - cost("recommender") / cost("best single setup");
  const margin = policy.marginPoints / 100;
  if (d.low > 0) return "The recommender solved measurably more tasks than the best single setup.";
  if (d.high < 0) return "The recommender solved measurably fewer tasks than the best single setup. Don't use it.";
  if (d.low > -margin) {
    if (saving > 0.005) return `The recommender kept the pass rate within ${policy.marginPoints} points and cost ${(saving * 100).toFixed(0)}% less.`;
    return "The recommender did no better than always using the best single setup. Just use that.";
  }
  return `Can't tell yet: over ${d.n} tasks the recommender could be up to ${Math.abs(d.low * 100).toFixed(0)} points worse.`;
}
