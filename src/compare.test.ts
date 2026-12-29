import assert from "node:assert/strict";
import { test } from "node:test";
import { compareSetups as compareRuns, countedRuns, differences, loadedNote, lookShares, type Looks, type Verdict } from "./compare.ts";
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

// Results in the order they finished: one task a minute, the baseline first.
const timed = (setup: string, results: string, from = 0): RunRecord[] =>
  [...results].map((r, i) => record({ setup, task: `t${from + i}`, outcome: r === "1" ? "pass" : "fail", at: new Date(Date.UTC(2026, 0, 1, 0, from + i, setup === "cheap" ? 0 : 1)).toISOString() }));
const looked = (cheap: string, kit: string, looks: Looks, more: RunRecord[] = []) =>
  compareRuns([...timed("cheap", cheap), ...timed("kit", kit), ...more], "cheap", ["kit"], policy, looks)[0]!;
const twice: Looks = { lookAt: [30, 60], tries: 1 };

test("later looks get more of the 5%, and the shares add up to all of it", () => {
  assert.deepEqual(lookShares([30, 60]), [0.2, 0.8]);
  assert.deepEqual(lookShares([50]), [1]);
  const shares = lookShares([20, 45, 70, 100]);
  assert.ok(Math.abs(shares.reduce((a, b) => a + b, 0) - 1) < 1e-12 && shares.every((s, i) => i === 0 || s > shares[i - 1]!));
});

test("with looks, nothing is claimed before the first one, however lopsided", () => {
  const r = looked(zeros(29), ones(29), twice);
  assert.deepEqual([r.verdict, r.tasks, r.look], ["can't tell yet", 29, { from: null, reached: 0, of: 2, next: 30, finished: 29 }]);
  assert.equal(compareRuns([...timed("cheap", zeros(29)), ...timed("kit", ones(29))], "cheap", ["kit"], policy)[0]!.verdict, "helps", "without looks it is");
});

test("a look is held to its share of the 5%, and reads only the tasks finished by then", () => {
  // 6 tasks to 0 has p = 0.031: enough for one look at everything, not for a fifth of 5%.
  assert.equal(compareRuns([...timed("cheap", zeros(6) + ones(24)), ...timed("kit", ones(30))], "cheap", ["kit"], policy)[0]!.verdict, "helps");
  assert.equal(looked(zeros(6) + ones(24), ones(30), twice).verdict, "can't tell yet");
  // 8 to 0 has p = 0.008. Five more tasks the kit lost have finished since, and wait for the next look.
  const r = looked(zeros(8) + ones(22) + ones(5), ones(30) + zeros(5), twice);
  assert.deepEqual([r.verdict, r.tasks, r.onlySetup, r.onlyBaseline, r.look], ["helps", 30, 8, 0, { from: 30, reached: 1, of: 2, next: 60, finished: 35 }]);
  assert.equal(r.counted.length, 60);
});

test("an answer given at one look stands when the next can't tell, and gives way to one that can", () => {
  const first = zeros(10) + ones(20);
  const fades = looked(first + ones(30), ones(30) + zeros(6) + ones(24), twice); // 10 to 6 by the second look
  assert.deepEqual([fades.verdict, fades.tasks, fades.look?.from, fades.look?.next], ["helps", 30, 30, null]);
  const turns = looked(first + ones(30), ones(30) + zeros(30), twice); // 10 to 30
  assert.deepEqual([turns.verdict, turns.tasks, turns.look?.from], ["hurts", 60, 60]);
  const none = looked(ones(70), zeros(4) + ones(66), twice); // 0 to 4: neither a gap nor the lack of one
  assert.deepEqual([none.verdict, none.tasks, none.look], ["can't tell yet", 60, { from: null, reached: 2, of: 2, next: null, finished: 70 }]);
});

test("a look counts a task once both setups have finished the fixed number of tries, in the order they finished", () => {
  const run = (setup: string, i: number, repeat: number, minute: number, outcome: RunRecord["outcome"] = "pass") =>
    record({ setup, task: `t${i}`, repeat, outcome, at: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString() });
  const looks: Looks = { lookAt: [8, 16], tries: 2 };
  // Tasks 1 to 8 finish in minutes 10 to 17. Task 0 is first by name, but the kit's second try of it comes last.
  const eight = Array.from({ length: 8 }, (_, i) => [run("cheap", i + 1, 1, 10 + i), run("cheap", i + 1, 2, 10 + i), run("kit", i + 1, 1, 10 + i), run("kit", i + 1, 2, 10 + i)]).flat();
  const late = [run("cheap", 0, 1, 0, "fail"), run("cheap", 0, 2, 0, "fail"), run("kit", 0, 1, 0)];
  const before = compareRuns([...late, ...eight], "cheap", ["kit"], policy, looks)[0]!;
  assert.deepEqual([before.tasks, before.both, before.look?.finished], [8, 8, 8]);
  // It was saved last, though it began first: another run command, working at the same time.
  // A run's place is where it was saved, since its start time could put it into a look already read.
  const after = compareRuns([...late, ...eight, run("kit", 0, 2, 0)], "cheap", ["kit"], policy, looks)[0]!;
  assert.deepEqual([after.tasks, after.both, after.look?.finished], [8, 8, 9], "the look at 8 still reads the same 8");
  // A broken try isn't a finished one, and a third try is never read.
  const third = compareRuns([...eight, ...eight.filter((r) => r.setup === "kit" && r.repeat === 1).map((r) => ({ ...r, repeat: 3, at: "2026-01-02T00:00:00.000Z", outcome: "fail" as const }))], "cheap", ["kit"], policy, looks)[0]!;
  assert.deepEqual([third.both, third.counted.length], [8, 32]);
  assert.equal(compareRuns(eight.map((r) => (r.setup === "kit" && r.repeat === 2 ? { ...r, outcome: "error" as const } : r)), "cheap", ["kit"], policy, looks)[0]!.look?.finished, 0);
});

test("tasks with the same id in two repos count as two tasks, with looks and without", () => {
  const both = ["app", "other"].flatMap((repo) => [...timed("cheap", ones(15)), ...timed("kit", ones(15))].map((r) => ({ ...r, repo })));
  assert.deepEqual([compareRuns(both, "cheap", ["kit"], policy, twice)[0]!.tasks, compareRuns(both, "cheap", ["kit"], policy, twice)[0]!.look?.reached], [30, 1]);
  // Without looks: the kit tried only app's, so the other repo's runs can't stand in for them.
  const kitInOne = both.filter((r) => r.setup === "cheap" || r.repo === "app").reverse();
  assert.equal(compareRuns(kitInOne, "cheap", ["kit"], policy)[0]!.tasks, 15);
});

test("with looks, every setup named counts as a comparison, even one with no tasks yet", () => {
  const runs = [...timed("cheap", zeros(8) + ones(22)), ...timed("kit", ones(30))]; // p = 0.008, against 1% for the first look
  assert.equal(compareRuns(runs, "cheap", ["kit"], policy, twice)[0]!.verdict, "helps");
  // A setup that reaches its first look later would otherwise be tested at a level the first never paid for.
  assert.deepEqual(compareRuns(runs, "cheap", ["kit", "other"], policy, twice).map((c) => [c.verdict, c.compared]), [["can't tell yet", 2], ["can't tell yet", 2]]);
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

// The same invented results as runs, finished in task order, read at each look in turn as
// `run --stop-early` does. stopped: each setup's answer if its runs end at its first claim.
// all: its answer if every run is made anyway. ran: the tasks it ran before stopping.
function atEachLook(data: readonly Cell[], names: string[], looks: Looks): { stopped: Verdict[]; all: Verdict[]; ran: number[] } {
  const minute = (c: Cell) => Number(c.task.slice(1));
  const runs = data.map((c) => record({ ...c, outcome: c.passed ? "pass" : "fail", at: new Date(Date.UTC(2026, 0, 1, 0, minute(c))).toISOString() }));
  const stopped: Verdict[] = names.map(() => "can't tell yet");
  const ran = names.map(() => looks.lookAt.at(-1)!);
  let all: Verdict[] = [];
  for (const n of looks.lookAt) {
    all = compareRuns(runs.filter((r) => Number(r.task.slice(1)) < n), "base", names, policy, looks).map((c) => c.verdict);
    all.forEach((v, i) => { if (stopped[i] === "can't tell yet" && v !== "can't tell yet") [stopped[i], ran[i]] = [v, n]; });
  }
  return { stopped, all, ran };
}

function falseClaimsWithLooks(looks: Looks, base: number, others: number[], trials: number): number {
  const random = seeded(13);
  const names = others.map((_, i) => `s${i}`);
  let bad = 0;
  for (let t = 0; t < trials; t++) {
    const data = invent(random, looks.lookAt.at(-1)!, { base, ...Object.fromEntries(names.map((n, i) => [n, others[i]!])) });
    const { stopped, all } = atEachLook(data, names, looks);
    // Wrong either way counts: nobody knows in advance whether the runs will stop.
    if ([...stopped, ...all].some((v, i) => wrong(v, base, others[i % others.length]!))) bad++;
  }
  return bad / trials;
}

test("simulated: with looks, a claim is wrong no more than about 5% of the time, stopped early or not", () => {
  const edges: [number, number[]][] = [[0.5, [0.5]], [0.8, [0.8]], [0.95, [0.95]], [0.8, [0.7]], [0.8, [0.9]], [0.5, [0.4]]];
  // Rates of exactly 0% and 100% against the margin, where a normal interval is too narrow.
  const ends: [number, number[]][] = [[1, [0.9]], [0.9, [1]], [0, [0.1]], [0.1, [0]], [1, [1, 0.9]]];
  const several: [number, number[]][] = [[0.8, [0.8, 0.7]], [0.5, [0.5, 0.4, 0.6]], [0.7, [0.7, 0.7, 0.7]]];
  const plans: [number[], [number, number[]][]][] = [
    [[10, 20, 40], [...edges, ...ends, ...several]],
    [[30, 60, 100], [...edges, ...ends, ...several]],
    [[25, 30, 35, 40, 45, 50, 55, 60], ends], // a look at every few counts where the ends go wrong
    [[100, 200, 400], [[0.8, [0.8]], [0.8, [0.7]], [0.5, [0.5, 0.4]]]],
  ];
  for (const [lookAt, cases] of plans) for (const [base, others] of cases) {
    const rate = falseClaimsWithLooks({ lookAt, tries: 1 }, base, others, 1000);
    assert.ok(rate <= 0.065, `looks at ${lookAt.join(", ")}, ${base} against ${others.join(", ")}: ${rate}`);
  }
});

test("simulated: with looks, an equal setup beside one at the margin stays within the 5% over many tasks", () => {
  const rate = falseClaimsWithLooks({ lookAt: [200, 500, 800], tries: 1 }, 0.5, [0.5, 0.4], 500);
  assert.ok(rate <= 0.07, `${rate}`); // 5%, plus about two standard errors over 500 trials
});

test("simulated: looks still find big gaps and equal setups, and stop a big gap's runs early", () => {
  const random = seeded(5);
  const looks: Looks = { lookAt: [50, 100, 200], tries: 1 };
  const outcome = (rate: number, v: Verdict) => {
    const trials = Array.from({ length: 300 }, () => atEachLook(invent(random, 200, { base: 0.5, s: rate }), ["s"], looks));
    return { share: trials.filter((t) => t.stopped[0] === v).length / 300, ran: trials.reduce((sum, t) => sum + t.ran[0]!, 0) / 300 };
  };
  const helps = outcome(0.8, "helps");
  assert.ok(helps.share > 0.95 && helps.ran < 100, `${helps.share} ${helps.ran}`);
  assert.ok(outcome(0.2, "hurts").share > 0.95);
  // Equal setups need nearly every task: one look at 200 gave this answer about half the time.
  const same = outcome(0.5, "no real difference");
  assert.ok(same.share > 0.25 && same.ran > 150, `${same.share} ${same.ran}`);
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
