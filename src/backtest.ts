import { bestSingle, byTask, comparable, recommend, type Cell, type Policy } from "./recommend.ts";
import { pairedDifference } from "./stats.ts";

export type Scored = { name: string; passed: number; tasks: number; costPerTask: number };
export type Backtest = {
  tasks: number;
  strategies: Scored[];
  // How many tasks the recommender had no evidence for, and used the default.
  abstained: number;
  verdict: string;
};

// Does following the recommendations beat always using one setup? Each task is held
// out in turn: the recommender and the "best single setup" baseline both choose from
// the other tasks only, then are scored on the one they haven't seen. Both choose among
// the setups that tried that task, since a setup can't run one older than its plugins.
export function backtest(cells: readonly Cell[], policy: Policy): Backtest {
  const all = byTask(cells);
  const setups = [...new Set(cells.map((c) => c.setup))].sort();
  // With one result there's nothing to choose between. And a task the default hasn't tried
  // can't be scored when the default is what the recommender falls back to.
  const held = [...all].filter(([, row]) => row.size >= Math.min(2, setups.length) && (row.has(policy.default) || !setups.includes(policy.default)));
  const picks = new Map<string, Cell[]>();
  const add = (name: string, cell: Cell) => picks.set(name, [...(picks.get(name) ?? []), cell]);
  let abstained = 0;

  for (const [key, row] of held) {
    const any = row.values().next().value!;
    const rest = cells.filter((c) => `${c.repo}/${c.task}` !== key && row.has(c.setup));
    const fallback = row.get(policy.default) ?? any;

    const r = recommend(rest, any, policy);
    if (r.verdict === "not enough evidence") abstained++;
    add("recommender", row.get(r.setup) ?? fallback);

    // A setup with hardly any results shouldn't be the one to beat, unless all are like that.
    const others = byTask(rest);
    const group = [policy.minTasks, 1].map((n) => comparable(others, n).setups).find((g) => g.length > 0) ?? [];
    const single = bestSingle(group, others);
    add("best single setup", (single === undefined ? undefined : row.get(single)) ?? fallback);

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

  return { tasks: held.length, strategies, abstained, verdict: judge(picks, strategies, abstained, policy) };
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
