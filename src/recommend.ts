import { mean, pairedDifference } from "./stats.ts";
import type { RunRecord, Traits } from "./types.ts";

export type Policy = { marginPoints: number; minTasks: number; default: string };
export type Query = Traits & { repo?: string };

// One task's results for one setup, with its repeats combined.
export type Cell = Traits & { repo: string; task: string; setup: string; passed: boolean; costUsd: number };

export type SetupSummary = { setup: string; passed: number; tasks: number; costPerTask: number; costPerSolved: number | null };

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
  table: SetupSummary[];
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
    return {
      repo, task, setup, type, size, layer,
      passed: group.filter((r) => r.outcome === "pass").length * 2 > group.length,
      costUsd: mean(group.map((r) => r.costUsd)),
    };
  });
}

const taskKey = (c: Cell) => `${c.repo}/${c.task}`;

// Only tasks that every compared setup tried, so nobody looks good for having been
// given the easy ones. Setups with too few tasks are left out of the comparison.
export function comparable(cells: readonly Cell[], minTasks: number): { setups: string[]; byTask: Map<string, Map<string, Cell>> } {
  const counts = Map.groupBy(cells, (c) => c.setup);
  const setups = [...counts].filter(([, c]) => c.length >= minTasks).map(([s]) => s).sort();
  const byTask = new Map<string, Map<string, Cell>>();
  for (const [key, group] of Map.groupBy(cells, taskKey)) {
    const row = new Map(group.map((c) => [c.setup, c]));
    if (setups.length > 0 && setups.every((s) => row.has(s))) byTask.set(key, row);
  }
  return { setups, byTask };
}

export function summarize(setups: readonly string[], byTask: ReadonlyMap<string, ReadonlyMap<string, Cell>>): SetupSummary[] {
  return setups
    .map((setup) => {
      const row = [...byTask.values()].map((m) => m.get(setup)!);
      const passed = row.filter((c) => c.passed).length;
      const total = row.reduce((sum, c) => sum + c.costUsd, 0);
      return { setup, passed, tasks: row.length, costPerTask: row.length ? total / row.length : 0, costPerSolved: passed ? total / passed : null };
    })
    .sort((a, b) => a.costPerTask - b.costPerTask || a.setup.localeCompare(b.setup));
}

// The setup with the best pass rate, and the cheaper one on a tie.
export function bestSingle(table: readonly SetupSummary[]): SetupSummary | undefined {
  return [...table].sort((a, b) => b.passed - a.passed || a.costPerTask - b.costPerTask)[0];
}

type Decision = { verdict: "supported" | "leaning"; setup: string; why: string };

function decide(setups: readonly string[], byTask: ReadonlyMap<string, ReadonlyMap<string, Cell>>, policy: Policy): Decision {
  const table = summarize(setups, byTask); // cheapest first
  const best = bestSingle(table)!;
  if (table.length === 1) {
    return { verdict: "leaning", setup: best.setup, why: "It's the only setup with enough results, so there's nothing to compare it with." };
  }
  const margin = policy.marginPoints / 100;
  const rows = [...byTask.values()];
  const points = (x: number) => `${Math.abs(x * 100).toFixed(0)} points`;
  const against = (a: string, b: string) => pairedDifference(rows.map((r) => [r.get(a)!.passed, r.get(b)!.passed] as const));
  const saving = (s: SetupSummary, than: SetupSummary) => `${((1 - s.costPerTask / than.costPerTask) * 100).toFixed(0)}% cheaper per task than ${than.setup}`;

  // Cheap enough and good enough: shown to be at most the margin behind every dearer
  // setup. Leading so far isn't enough, because a short lead is often luck.
  for (const [i, s] of table.entries()) {
    const dearer = table.slice(i + 1);
    if (dearer.length === 0) break;
    const worst = Math.min(...dearer.map((o) => against(s.setup, o.setup).low));
    if (worst > -margin) {
      return { verdict: "supported", setup: s.setup, why: `${saving(s, dearer.at(-1)!)}, and at worst ${points(Math.min(0, worst))} behind on pass rate (the limit is ${policy.marginPoints}).` };
    }
  }
  const cheaper = table.slice(0, table.findIndex((s) => s.setup === best.setup));
  const dearest = cheaper.length === table.length - 1;
  if (dearest && cheaper.every((s) => against(s.setup, best.setup).high < 0)) {
    return { verdict: "supported", setup: best.setup, why: "Every cheaper setup solved measurably fewer tasks." };
  }
  const close = cheaper.find((s) => (best.passed - s.passed) / best.tasks <= margin);
  if (close) {
    return { verdict: "leaning", setup: close.setup, why: `${saving(close, best)} with a similar pass rate so far, but it could still be up to ${points(against(close.setup, best.setup).low)} behind.` };
  }
  return { verdict: "leaning", setup: best.setup, why: "It solved the most tasks so far, but the gap to the others could still be chance." };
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
    const { setups, byTask } = comparable(cells.filter(level.keep), policy.minTasks);
    if (byTask.size < policy.minTasks) continue;
    const d = decide(setups, byTask, policy);
    // Results from other repos may not carry over, so they never count as proof.
    const capped = level.borrowed && d.verdict === "supported";
    return {
      ...d,
      verdict: capped ? "leaning" : d.verdict,
      why: capped ? `${d.why} These results come from other repos, so this is a lean at most.` : d.why,
      evidence: level.label,
      tasks: byTask.size,
      borrowed: level.borrowed,
      table: summarize(setups, byTask),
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
  };
}
