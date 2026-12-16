import { bestSingle, comparable, recommend, summarize, type Cell, type Policy } from "./recommend.ts";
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
// the other tasks only, then are scored on the one they haven't seen.
export function backtest(cells: readonly Cell[], policy: Policy): Backtest {
  const { setups, byTask } = comparable(cells, 1);
  const picks = new Map<string, Cell[]>();
  const add = (name: string, cell: Cell) => picks.set(name, [...(picks.get(name) ?? []), cell]);
  let abstained = 0;

  for (const [key, row] of byTask) {
    const any = row.values().next().value!;
    const rest = cells.filter((c) => `${c.repo}/${c.task}` !== key);
    const fallback = row.get(policy.default) ?? any;

    const r = recommend(rest, any, policy);
    if (r.verdict === "not enough evidence") abstained++;
    add("recommender", row.get(r.setup) ?? fallback);

    const others = new Map([...byTask].filter(([k]) => k !== key));
    const single = bestSingle(summarize(setups, others));
    add("best single setup", (single && row.get(single.setup)) ?? fallback);

    for (const s of setups) add(`always ${s}`, row.get(s)!);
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

  return { tasks: byTask.size, strategies, abstained, verdict: judge(picks, strategies, abstained, policy) };
}

function judge(picks: ReadonlyMap<string, Cell[]>, strategies: readonly Scored[], abstained: number, policy: Policy): string {
  const mine = picks.get("recommender");
  const base = picks.get("best single setup");
  if (!mine || !base) return "No task has results from every setup yet.";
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
