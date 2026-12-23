import assert from "node:assert/strict";
import { test } from "node:test";
import { compareSetups as compareRuns, countedRuns, differences, loadedNote, type Verdict } from "./compare.ts";
import { cells, policy, record, setups } from "./fixtures.ts";
import type { Cell } from "./recommend.ts";
import { gapBelow, seeded, signTest, upperZ } from "./stats.ts";
import type { RunRecord, Setup } from "./types.ts";

const runsOf = (cs: readonly Cell[]): RunRecord[] => cs.map((c) => record({ ...c, outcome: c.passed ? "pass" : "fail" }));
const compareSetups = (cs: readonly Cell[], ...rest: [string, string[], typeof policy]) => compareRuns(runsOf(cs), ...rest);

const ones = (n: number) => "1".repeat(n);
const zeros = (n: number) => "0".repeat(n);
const one = (a: string, b: string) => compareSetups([...cells("cheap", a, 1), ...cells("kit", b, 3)], "cheap", ["kit"], policy)[0]!;

test("the sign test matches binomial tables", () => {
  // Two-sided, from the binomial distribution with p = 1/2: 2 * (1 + 10) / 1024 and 2 * 1 / 64.
  assert.ok(Math.abs(signTest(1, 9) - 22 / 1024) < 1e-12);
  assert.ok(Math.abs(signTest(6, 0) - 2 / 64) < 1e-12);
  assert.equal(signTest(0, 0), 1);
  assert.equal(signTest(5, 5), 1);
  assert.ok(signTest(1500, 1000) < 1e-20 && signTest(1500, 1000) > 0, "large counts don't underflow");
});

test("the normal cut-offs match published tables", () => {
  for (const [p, z] of [[0.05, 1.6449], [0.025, 1.96], [0.005, 2.5758], [0.0005, 3.2905]] as const) assert.ok(Math.abs(upperZ(p) - z) < 1e-4, `${p}`);
});

test("the exact margin test matches the binomial where it reduces to one", () => {
  // Nothing solved by only one setup: if the gap were really 10 points, that has chance 0.9 ** n.
  assert.ok(Math.abs(gapBelow(0, 0, 25, 0.1) - 0.9 ** 25) < 1e-12);
  // One task only the first solved: 0.9 ** 45 + 45 * 0.1 * 0.9 ** 44.
  assert.ok(Math.abs(gapBelow(1, 0, 45, 0.1) - (0.9 ** 45 + 4.5 * 0.9 ** 44)) < 1e-12);
  assert.ok(gapBelow(20, 20, 400, 0.1) < 0.001 && gapBelow(30, 0, 200, 0.1) > 0.5);
});

test("the exact margin test matches a brute-force sum when both setups win some tasks", () => {
  const factorial = (n: number): number => (n < 2 ? 1 : n * factorial(n - 1));
  for (const [a, b, n, margin] of [[1, 1, 8, 0.1], [2, 1, 12, 0.2], [0, 3, 10, 0.1]] as const) {
    const chance = (x: number, y: number, q: number) =>
      (factorial(n) / (factorial(x) * factorial(y) * factorial(n - x - y))) * (q + margin) ** x * q ** y * (1 - 2 * q - margin) ** (n - x - y);
    // The likeliest rate for b, by trying them all.
    let q = 0;
    for (let i = 0; i <= 100_000; i++) { const t = (i / 100_000) * (1 - margin) / 2; if (chance(a, b, t) > chance(a, b, q)) q = t; }
    let sum = 0;
    for (let x = 0; x <= n; x++) for (let y = 0; x + y <= n; y++) if (x - y <= a - b) sum += chance(x, y, q);
    assert.ok(Math.abs(gapBelow(a, b, n, margin) - sum) < 1e-4, `${a} ${b} ${n}: ${gapBelow(a, b, n, margin)} ${sum}`);
  }
});

test("perfect scores need enough tasks before they count as no real difference", () => {
  assert.equal(one(ones(28), ones(28)).verdict, "can't tell yet"); // 0.9 ** 28 = 5.2%
  assert.equal(one(ones(29), ones(29)).verdict, "no real difference");
});

test("setups are compared on equal numbers of finished tries", () => {
  const run = (setup: string, i: number, repeat: number, outcome: RunRecord["outcome"]) => record({ setup, task: `t${i}`, repeat, outcome });
  // Both solve every first try. Only the kit has a second, and it always fails.
  const extra = Array.from({ length: 30 }, (_, i) => [run("cheap", i, 1, "pass"), run("kit", i, 1, "pass"), run("kit", i, 2, "fail")]).flat();
  assert.deepEqual([compareRuns(extra, "cheap", ["kit"], policy)[0]!.both, compareRuns(extra, "cheap", ["kit"], policy)[0]!.onlyBaseline], [30, 0]);
  // A broken try isn't a finished one.
  assert.equal(compareRuns([run("cheap", 1, 1, "error"), run("kit", 1, 1, "pass")], "cheap", ["kit"], policy)[0]!.tasks, 0);
  assert.equal(countedRuns(extra, "cheap", "kit").length, 60);
  // Which try broke doesn't matter: each still has one that finished. The earliest is kept,
  // whatever order they were stored in.
  const broken = [run("cheap", 1, 1, "pass"), run("cheap", 1, 2, "error"), run("kit", 1, 3, "fail"), run("kit", 1, 1, "error"), run("kit", 1, 2, "pass")];
  assert.deepEqual(countedRuns(broken, "cheap", "kit").map((r) => [r.setup, r.repeat]), [["cheap", 1], ["kit", 2]]);
});

test("each of the four answers is given when it should be", () => {
  const helps = one(zeros(12) + ones(18), ones(30));
  assert.deepEqual([helps.verdict, helps.tasks, helps.both, helps.onlySetup, helps.onlyBaseline, helps.neither], ["helps", 30, 18, 12, 0, 0]);
  assert.ok(helps.low > 0 && helps.low < 0.4 && helps.high > 0.4);
  const hurts = one(ones(30), zeros(12) + ones(18));
  assert.deepEqual([hurts.verdict, hurts.onlyBaseline, hurts.onlySetup], ["hurts", 12, 0]);
  assert.ok(Math.abs(hurts.low + helps.high) < 1e-9, "the same data the other way round gives the mirrored answer");
  const same = one(ones(100), ones(100));
  assert.equal(same.verdict, "no real difference");
  assert.equal(one(ones(20), "0" + ones(19)).verdict, "can't tell yet");
});

test("a range that leaves out no difference isn't enough when the exact test disagrees", () => {
  const r = one(zeros(5) + ones(4), ones(9)); // 5 to 0: p = 0.0625
  assert.ok(r.low > 0 && r.p > 0.05);
  assert.equal(r.verdict, "can't tell yet");
});

test("too few shared tasks never gives an answer, however lopsided", () => {
  const r = one(zeros(7), ones(7));
  assert.deepEqual([r.verdict, r.tasks, r.compared], ["can't tell yet", 7, 0]);
});

test("setups are compared only on tasks both tried", () => {
  const r = compareSetups([...cells("cheap", zeros(30) + ones(10), 1), ...cells("kit", ones(10), 3).map((c, i) => ({ ...c, task: `t${30 + i}` })), ...cells("kit", zeros(9), 9, { task: "kit-only" })], "cheap", ["kit"], policy)[0]!;
  assert.deepEqual([r.tasks, r.both, r.verdict, r.cost], [10, 10, "can't tell yet", { baseline: 1, setup: 3 }]);
});

test("a result that would count alone doesn't when it's one of many comparisons", () => {
  const data = [...cells("cheap", zeros(6) + ones(24), 1), ...["a", "b", "c", "d"].flatMap((s) => cells(s, s === "a" ? ones(30) : zeros(6) + ones(24), 1))];
  assert.equal(compareSetups(data, "cheap", ["a"], policy)[0]!.verdict, "helps"); // 6 to 0: p = 0.031
  const [a] = compareSetups(data, "cheap", ["a", "b", "c", "d"], policy);
  assert.deepEqual([a!.verdict, a!.compared], ["can't tell yet", 4]);
});

test("a result isn't held to an easier standard because another comparison passed", () => {
  // Against cheap, a wins 12 tasks to 0 (p = 0.0005) and b wins 6 to 0 (p = 0.031). With two
  // comparisons each has to pass 2.5%. Easing b to 5% once a has passed (Holm's method) would
  // add to what "no real difference" may spend, and the two together passed 5%.
  const data = [...cells("cheap", zeros(12) + ones(18), 1), ...cells("a", ones(30), 1), ...cells("b", ones(6) + zeros(6) + ones(18), 1)];
  assert.equal(compareSetups(data, "cheap", ["b"], policy)[0]!.verdict, "helps");
  assert.deepEqual(compareSetups(data, "cheap", ["a", "b"], policy).map((c) => c.verdict), ["helps", "can't tell yet"]);
});

// Invented results with known pass rates. One draw per task is shared by every setup half
// the time, so a hard task is hard for everyone, as in simulate.ts.
function invent(random: () => number, tasks: number, rates: Record<string, number>): Cell[] {
  return Array.from({ length: tasks }, (_, i) => {
    const difficulty = random();
    return Object.entries(rates).map(([setup, rate]) => cells(setup, (random() < 0.5 ? difficulty : random()) < rate ? "1" : "0", 1, { task: `t${i}` })[0]!);
  }).flat();
}

// True when the claim is false for these real pass rates.
function wrong(v: Verdict, base: number, rate: number): boolean {
  const gap = rate - base;
  return v === "helps" ? gap <= 1e-9 : v === "hurts" ? gap >= -1e-9 : v === "no real difference" ? Math.abs(gap) >= policy.marginPoints / 100 - 1e-9 : false;
}

function falseClaims(tasks: number, base: number, others: number[], trials: number): number {
  const random = seeded(11);
  const names = others.map((_, i) => `s${i}`);
  let bad = 0;
  for (let t = 0; t < trials; t++) {
    const data = invent(random, tasks, { base, ...Object.fromEntries(names.map((n, i) => [n, others[i]!])) });
    if (compareSetups(data, "base", names, policy).some((c, i) => wrong(c.verdict, base, others[i]!))) bad++;
  }
  return bad / trials;
}

test("simulated: a claim is wrong no more than about 5% of the time, for one comparison or many", () => {
  // Each row holds real pass rates: equal ones, where "helps" and "hurts" are wrong, gaps of
  // exactly the margin, where "no real difference" is, and both at once.
  const cases: [number, number[]][] = [
    [0.5, [0.5]], [0.8, [0.8]], [0.95, [0.95]], [0.8, [0.7]], [0.8, [0.9]], [0.5, [0.4]],
    [0.7, [0.7, 0.7, 0.7, 0.7, 0.7]], [0.8, [0.7, 0.7, 0.7]], [0.8, [0.8, 0.7]], [0.8, [0.8, 0.8, 0.7, 0.9]], [0.7, [0.7, 0.3, 0.3]],
    [1, [0.9]], [0.9, [1]], [0, [0.1]], [0.1, [0]], [1, [1, 0.9]],
  ];
  for (const [base, others] of cases) for (const tasks of [10, 25, 30, 45, 60, 100, 300]) {
    const rate = falseClaims(tasks, base, others, 1000);
    // 5%, plus what chance adds over 1000 trials (about two standard errors).
    assert.ok(rate <= 0.065, `${tasks} tasks, ${base} against ${others.join(", ")}: ${rate}`);
  }
});

test("simulated: an equal setup beside ones at the margin doesn't spend the 5% twice", () => {
  // One kind of claim can be wrong about the equal setup and another about those at the
  // margin, so the two budgets add. It shows only with several hundred tasks: with Holm's
  // easing these came to 6% to 7%.
  for (const [tasks, others] of [[600, [0.5, 0.4]], [800, [0.5, 0.4, 0.4, 0.6, 0.6]]] as const) {
    const rate = falseClaims(tasks, 0.5, [...others], 1000);
    assert.ok(rate <= 0.065, `${tasks} tasks, 0.5 against ${others.join(", ")}: ${rate}`);
  }
});

test("simulated: big gaps and equal setups are found once there are enough tasks", () => {
  const random = seeded(5);
  const share = (tasks: number, rate: number, v: Verdict) =>
    Array.from({ length: 300 }, () => compareSetups(invent(random, tasks, { base: 0.5, s: rate }), "base", ["s"], policy)[0]!.verdict).filter((x) => x === v).length / 300;
  assert.ok(share(60, 0.8, "helps") > 0.8);
  assert.ok(share(60, 0.2, "hurts") > 0.8);
  assert.ok(share(500, 0.5, "no real difference") > 0.8);
});

const kit: Setup = {
  ...setups.setups[0]!, name: "kit", settings: { a: 1 }, repoFiles: [".claude"],
  plugins: { repo: "../kit", branch: "main", dir: "plugins", names: ["kit-dev", "kit-ci"], at: "task" },
};

test("every way two setups differ is listed, and nothing they share", () => {
  const [cheap, strong] = [setups.setups[0]!, setups.setups[1]!];
  assert.deepEqual(differences(cheap, { ...cheap, name: "other", enabled: false }), []);
  assert.deepEqual(differences(cheap, strong), ["model: m1 → m2", "effort: none → high"]);
  assert.deepEqual(differences(cheap, kit), [
    "plugins: none → kit-dev, kit-ci from ../kit (main, plugins), as of each task", 'settings: none → {"a":1}', "repoFiles: none → .claude",
  ]);
  assert.deepEqual(differences(kit, { ...kit, plugins: { ...kit.plugins!, at: "c".repeat(40) }, instructions: "x.md" }), [
    "plugins: kit-dev, kit-ci from ../kit (main, plugins), as of each task → kit-dev, kit-ci from ../kit (main, plugins), at cccccccccccc", "instructions: none → x.md",
  ]);
});

test("a kit that never loaded, or that no run used, is pointed out", () => {
  const all = ["kit-dev@1.0.0", "kit-ci@1.0.0"];
  const skills = ["kit-dev:work-step", "built-in"];
  const note = (s: Setup, runs: RunRecord[], counted = runs.filter((r) => r.outcome !== "error")) => loadedNote(s, runs, counted);
  const used = record({ setup: "kit", plugins: all, skills, skillsUsed: ["kit-dev:work-step"] });
  const unused = record({ setup: "kit", plugins: all, skills, skillsUsed: ["built-in"] });
  assert.equal(note(kit, [used]), null);
  assert.equal(note(setups.setups[0]!, [record()]), null, "a setup with no plugins has nothing to load");
  assert.equal(note(kit, []), null, "no runs, so nothing is known");
  assert.match(note(kit, [record({ setup: "kit", outcome: "error" })])!, /never loaded .* in any of its 1 run/);
  assert.match(note(kit, [used, record({ setup: "kit", outcome: "error", plugins: ["kit-dev@1.0.0"] })])!, /didn't all load in 1 of its 2 runs/);
  assert.match(note(kit, [unused])!, /no run compared here used/);
  assert.match(note(kit, [{ ...used, outcome: "error" }, unused])!, /no run compared here used/, "only a broken run used one");
  assert.match(note(kit, [used, unused], [unused])!, /no run compared here used/, "only a run on another task used one");
  assert.equal(note(kit, [used], []), null, "no run was compared, so there's nothing to say about their skills");
  assert.equal(note(kit, [record({ setup: "kit", plugins: all, skills, skillsUsed: ["work-step"] })]), null, "a skill called by its short name");
});
