import { mean, pairedDifference } from "./stats.ts";
import type { RunRecord, Traits } from "./types.ts";

export type Policy = { marginPoints: number; minTasks: number; default: string };
export type Query = Traits & { repo?: string };

// One task's results for one setup, with its repeats combined. visible: it failed, and most
// of its failed tries could be seen without the hidden tests.
export type Cell = Traits & { repo: string; task: string; setup: string; passed: boolean; visible: boolean; costUsd: number };

export type SetupSummary = { setup: string; passed: number; tasks: number; costPerTask: number; costPerSolved: number | null };

// A setup in a recommendation, with how the pick did on the same tasks.
export type Row = SetupSummary & { pick: { passed: number; costPerTask: number } };

export type Verdict = "supported" | "leaning" | "not enough evidence";

export type Recommendation = {
  verdict: Verdict;
  // With "not enough evidence" this is the configured default, not a finding.
  setup: string;
  why: string;
  evidence: string;
  tasks: number;
  // The evidence comes from a different repo than the one asked about.
  borrowed: boolean;
  // Each setup on the tasks it shares with the pick.
  table: Row[];
  // Setups with enough tasks, but too few in common with the others to compare.
  leftOut: string[];
};

// Combines repeats: a setup solves a task when it passes more than half of its tries.
export function toCells(records: readonly RunRecord[]): Cell[] {
  const groups = new Map<string, RunRecord[]>();
  for (const r of records) {
    if (r.outcome === "error") continue;
    const key = JSON.stringify([r.repo, r.task, r.setup]);
    const group = groups.get(key);
    if (group) group.push(r);
    else groups.set(key, [r]);
  }
  return [...groups.values()].map((group) => {
    const { repo, task, setup, type, size, layer } = group[0]!;
    const failed = group.filter((r) => r.outcome === "fail");
    const passed = (group.length - failed.length) * 2 > group.length;
    return {
      repo, task, setup, type, size, layer, passed,
      visible: !passed && failed.filter((r) => r.visible).length * 2 > failed.length,
      costUsd: mean(group.map((r) => r.costUsd)),
    };
  });
}

// The runs that recommend and backtest rest on: for each task, the same number of finished
// tries of every setup that tried it, the earliest first. A setup solves a task when most of
// its tries pass, so one with more tries would be held to a different standard: after a pass,
// a second try can only lose the task. compare does the same for each pair (countedRuns).
export function evenTries(runs: readonly RunRecord[]): RunRecord[] {
  const finished = runs.filter((r) => r.outcome !== "error").sort((x, y) => x.repeat - y.repeat);
  return [...Map.groupBy(finished, (r) => JSON.stringify([r.repo, r.task])).values()].flatMap((task) => {
    const bySetup = [...Map.groupBy(task, (r) => r.setup).values()];
    const tries = Math.min(...bySetup.map((s) => s.length));
    return bySetup.flatMap((s) => s.slice(0, tries));
  });
}

const taskKey = (c: Cell) => `${c.repo}/${c.task}`;

type Rows = ReadonlyMap<string, ReadonlyMap<string, Cell>>;

export function byTask(cells: readonly Cell[]): Rows {
  return new Map([...Map.groupBy(cells, taskKey)].map(([key, group]) => [key, new Map(group.map((c) => [c.setup, c]))]));
}

export const shared = (rows: Rows, a: string, b: string): Rows => new Map([...rows].filter(([, r]) => r.has(a) && r.has(b)));

// The setups that can be compared: each pair of them has tried enough of the same tasks.
// Two setups are only ever compared on tasks both tried, so nobody looks good for having
// been given the easy ones, and a setup that can't run some tasks (they're older than its
// plugins) doesn't cost the others their results there. Setups with the most tasks in
// common come first: the choice never looks at who did well.
export function comparable(rows: Rows, minTasks: number): { setups: string[]; leftOut: string[] } {
  const counts = new Map<string, number>();
  for (const r of rows.values()) for (const s of r.keys()) counts.set(s, (counts.get(s) ?? 0) + 1);
  const enough = [...counts].filter(([, n]) => n >= minTasks).map(([s]) => s).sort();
  if (enough.length < 2) return { setups: enough, leftOut: [] };
  const pairs = enough.flatMap((a, i) => enough.slice(i + 1).map((b) => ({ a, b, n: shared(rows, a, b).size })))
    .filter((p) => p.n >= minTasks).sort((x, y) => y.n - x.n);
  if (pairs.length === 0) return { setups: [], leftOut: enough };
  const setups = [pairs[0]!.a, pairs[0]!.b];
  for (const s of enough.filter((x) => !setups.includes(x)).sort((x, y) => counts.get(y)! - counts.get(x)!)) {
    if (setups.every((o) => shared(rows, s, o).size >= minTasks)) setups.push(s);
  }
  return { setups: setups.sort(), leftOut: enough.filter((s) => !setups.includes(s)) };
}

export function summarize(setups: readonly string[], rows: Rows): SetupSummary[] {
  return setups
    .map((setup) => {
      const row = [...rows.values()].flatMap((m) => m.get(setup) ?? []);
      const passed = row.filter((c) => c.passed).length;
      const total = row.reduce((sum, c) => sum + c.costUsd, 0);
      return { setup, passed, tasks: row.length, costPerTask: row.length ? total / row.length : 0, costPerSolved: passed ? total / passed : null };
    })
    .sort((a, b) => a.costPerTask - b.costPerTask || a.setup.localeCompare(b.setup));
}

type Versus = { diff: number; low: number; high: number; tasks: number; cheaper: boolean; saving: number };

// Setup a against setup b, on the tasks both tried.
function versus(rows: Rows, a: string, b: string): Versus {
  const both = shared(rows, a, b);
  const { diff, low, high } = pairedDifference([...both.values()].map((r) => [r.get(a)!.passed, r.get(b)!.passed] as const));
  const [first, second] = summarize([a, b], both); // cheapest first
  return { diff, low, high, tasks: both.size, cheaper: first!.setup === a, saving: 1 - first!.costPerTask / second!.costPerTask };
}

// Most wins against the others first. Each win is on shared tasks, so the order never
// rests on one setup having had easier tasks than another.
const ranked = (setups: readonly string[], wins: (a: string, b: string) => boolean) =>
  setups.map((s) => ({ s, n: setups.filter((o) => o !== s && wins(s, o)).length })).sort((x, y) => y.n - x.n || x.s.localeCompare(y.s)).map((x) => x.s);

// The setup with the best pass rate, and the cheaper one on a tie.
export function bestSingle(setups: readonly string[], rows: Rows): string | undefined {
  return ranked(setups, (a, b) => { const v = versus(rows, a, b); return v.diff > 0 || (v.diff === 0 && v.cheaper); })[0];
}

type Decision = { verdict: "supported" | "leaning"; setup: string; why: string };

function decide(setups: readonly string[], rows: Rows, policy: Policy): Decision {
  const best = bestSingle(setups, rows)!;
  if (setups.length === 1) {
    return { verdict: "leaning", setup: best, why: "It's the only setup with enough results, so there's nothing to compare it with." };
  }
  const margin = policy.marginPoints / 100;
  const points = (x: number) => `${Math.abs(x * 100).toFixed(0)} points`;
  const saving = (s: string, than: string) => `${(versus(rows, s, than).saving * 100).toFixed(0)}% cheaper per task than ${than}`;
  const order = ranked(setups, (a, b) => versus(rows, a, b).cheaper); // cheapest first

  // Cheap enough and good enough: shown to be at most the margin behind every dearer
  // setup. Leading so far isn't enough, because a short lead is often luck. Nor is it when
  // a cheaper setup is within the margin of everything dearer than itself so far: it may
  // only lack shared tasks.
  const within = (a: string, b: string) => -versus(rows, a, b).diff <= margin + 1e-9;
  const dearerThan = (s: string) => order.filter((o) => o !== s && versus(rows, s, o).cheaper);
  const couldDo = (s: string) => dearerThan(s).every((o) => within(s, o));
  for (const s of order) {
    const dearer = dearerThan(s);
    if (dearer.length === 0 || order.some((o) => o !== s && !dearer.includes(o) && couldDo(o))) continue;
    const worst = Math.min(...dearer.map((o) => versus(rows, s, o).low));
    if (worst > -margin) {
      return { verdict: "supported", setup: s, why: `${saving(s, dearer.at(-1)!)}, and at worst ${points(Math.min(0, worst))} behind on pass rate (the limit is ${policy.marginPoints}).` };
    }
  }
  const cheaper = order.filter((s) => s !== best && versus(rows, s, best).cheaper);
  const dearest = cheaper.length === setups.length - 1;
  if (dearest && cheaper.every((s) => versus(rows, s, best).high < 0)) {
    return { verdict: "supported", setup: best, why: "Every cheaper setup solved measurably fewer tasks." };
  }
  const close = cheaper.find((s) => within(s, best));
  if (close) {
    return { verdict: "leaning", setup: close, why: `${saving(close, best)} with a similar pass rate so far, but it could still be up to ${points(versus(rows, close, best).low)} behind.` };
  }
  return { verdict: "leaning", setup: best, why: "It solved the most tasks so far, but the gap to the others could still be chance." };
}

// The pick on every task it shares with another compared setup, and each other setup on
// the tasks it shares with the pick.
function tableFor(pick: string, setups: readonly string[], rows: Rows): Row[] {
  const row = (s: string, on: Rows): Row[] => {
    const [mine] = summarize([pick], on);
    return summarize([s], on).map((x) => ({ ...x, pick: { passed: mine!.passed, costPerTask: mine!.costPerTask } }));
  };
  if (setups.length === 1) return row(pick, rows);
  const others = setups.filter((s) => s !== pick);
  const own = new Map([...rows].filter(([, r]) => others.some((s) => r.has(s))));
  return [...row(pick, own), ...others.flatMap((s) => row(s, shared(rows, pick, s)))]
    .sort((a, b) => a.costPerTask - b.costPerTask || a.setup.localeCompare(b.setup));
}

type Level = { label: string; borrowed: boolean; keep: (c: Cell) => boolean };

// From the closest match to the loosest. The first level with enough tasks is used.
function levels(q: Query): Level[] {
  const shape = (c: Cell) => c.type === q.type && c.size === q.size;
  const inRepo: Level[] = q.repo === undefined ? [] : [
    { label: `${q.type}, ${q.size}, ${q.layer} tasks in ${q.repo}`, borrowed: false, keep: (c) => c.repo === q.repo && shape(c) && c.layer === q.layer },
    { label: `${q.type}, ${q.size} tasks in ${q.repo}`, borrowed: false, keep: (c) => c.repo === q.repo && shape(c) },
    { label: `${q.type} tasks in ${q.repo}`, borrowed: false, keep: (c) => c.repo === q.repo && c.type === q.type },
    { label: `all tasks in ${q.repo}`, borrowed: false, keep: (c) => c.repo === q.repo },
  ];
  return [
    ...inRepo,
    { label: `${q.type}, ${q.size} tasks in every repo`, borrowed: true, keep: shape },
    { label: `${q.type} tasks in every repo`, borrowed: true, keep: (c) => c.type === q.type },
    { label: "all tasks in every repo", borrowed: true, keep: () => true },
  ];
}

export function recommend(cells: readonly Cell[], q: Query, policy: Policy): Recommendation {
  for (const level of levels(q)) {
    const rows = byTask(cells.filter(level.keep));
    const { setups, leftOut } = comparable(rows, policy.minTasks);
    if (setups.length === 0) continue;
    const d = decide(setups, rows, policy);
    const table = tableFor(d.setup, setups, rows);
    // Results from other repos may not carry over, so they never count as proof.
    const capped = level.borrowed && d.verdict === "supported";
    return {
      ...d,
      verdict: capped ? "leaning" : d.verdict,
      why: capped ? `${d.why} These results come from other repos, so this is a lean at most.` : d.why,
      evidence: level.label,
      tasks: table.find((s) => s.setup === d.setup)!.tasks,
      borrowed: level.borrowed,
      table,
      leftOut,
    };
  }
  const tasks = new Set(cells.map(taskKey)).size;
  return {
    verdict: "not enough evidence",
    setup: policy.default,
    why: `Needs at least ${policy.minTasks} tasks tried by the same setups. ${policy.default} is the configured default, not a finding.`,
    evidence: `${tasks} task${tasks === 1 ? "" : "s"} with results`,
    tasks,
    borrowed: false,
    table: [],
    leftOut: [],
  };
}
