import assert from "node:assert/strict";
import { test } from "node:test";
import { backtest } from "./backtest.ts";
import { cells, policy, record, traits } from "./fixtures.ts";
import { evenTries, recommend, toCells } from "./recommend.ts";
import { simulate, simulateLooks } from "./simulate.ts";
import { pairedDifference, wilson } from "./stats.ts";

const q = { ...traits, repo: "app" };
const ones = (n: number) => "1".repeat(n);

test("the Wilson interval matches the published example (81 of 263, 95% two-sided)", () => {
  const { low, high } = wilson(81, 263, 1.96);
  assert.ok(Math.abs(low - 0.2553) < 0.0005 && Math.abs(high - 0.3662) < 0.0005, `${low} ${high}`);
});

test("a few ties don't look like proof that two setups are equal", () => {
  const ties = (n: number) => pairedDifference(Array.from({ length: n }, () => [true, true] as const)).low;
  assert.ok(ties(5) < -0.3);
  assert.ok(ties(24) < -0.1);
  assert.ok(ties(25) > -0.1);
});

test("the paired difference is the same size either way round", () => {
  const pairs = [[true, false], [true, true], [false, false], [true, true], [false, true], [true, false]] as const;
  const ab = pairedDifference(pairs);
  const ba = pairedDifference(pairs.map(([a, b]) => [b, a] as const));
  assert.ok(Math.abs(ab.low + ba.high) < 1e-12 && Math.abs(ab.diff + ba.diff) < 1e-12);
});

test("too few tasks gives no pick, only the default", () => {
  const r = recommend([...cells("cheap", ones(7), 1), ...cells("strong", ones(7), 3)], q, policy);
  assert.equal(r.verdict, "not enough evidence");
  assert.equal(r.setup, "strong");
  assert.deepEqual(r.table, []);
});

test("a short run of equal results is a lean, and a long one is supported", () => {
  const at = (n: number) => recommend([...cells("cheap", ones(n), 1), ...cells("strong", ones(n), 3)], q, policy);
  assert.deepEqual([at(10).verdict, at(10).setup], ["leaning", "cheap"]);
  assert.deepEqual([at(30).verdict, at(30).setup], ["supported", "cheap"]);
});

test("leading on both cost and pass rate isn't enough by itself", () => {
  const r = recommend([...cells("cheap", "1111111110", 1), ...cells("strong", "1111111100", 3)], q, policy);
  assert.deepEqual([r.verdict, r.setup], ["leaning", "cheap"]);
});

test("the dearer setup is supported once the cheap one is measurably worse", () => {
  const r = recommend([...cells("cheap", "0".repeat(15) + ones(15), 1), ...cells("strong", ones(30), 3)], q, policy);
  assert.deepEqual([r.verdict, r.setup], ["supported", "strong"]);
});

test("setups are only compared on tasks they all tried", () => {
  // strong also tried ten hard tasks that cheap never saw, and failed them all.
  const hard = cells("strong", "0".repeat(10), 9).map((c) => ({ ...c, task: `hard-${c.task}` }));
  const r = recommend([...cells("cheap", ones(10), 1), ...cells("strong", ones(10), 3), ...hard], q, policy);
  assert.equal(r.tasks, 10);
  assert.equal(r.table.find((s) => s.setup === "strong")!.passed, 10);
});

test("a setup that can't run older tasks doesn't cost the others their evidence there", () => {
  const two = [...cells("cheap", ones(30), 1), ...cells("strong", ones(30), 3)];
  for (const n of [1, 8]) {
    const all = [...two, ...cells("kit", ones(n), 2)];
    const b = backtest(all, policy);
    assert.equal(b.tasks, 30, `${n} kit results`);
    assert.equal(b.strategies.find((s) => s.name === "always kit")!.tasks, n);
    assert.equal(recommend(all, q, policy).tasks, 30);
  }
  // Too few kit results to say cheap is as good as the kit, so it's a lean, not a claim.
  const r = recommend([...two, ...cells("kit", ones(8), 2)], q, policy);
  assert.deepEqual([r.verdict, r.setup], ["leaning", "cheap"]);
  assert.deepEqual(r.table.map((s) => [s.setup, s.tasks]), [["cheap", 30], ["kit", 8], ["strong", 30]]);
});

test("easy tasks only one setup could run don't make it look better", () => {
  // The kit solved 8 of its ten easy tasks. Strong solved all ten, then failed twenty
  // hard ones the kit never saw: 8/10 against 10/30, but strong did better where both ran.
  const r = recommend([...cells("kit", "1111111100", 1), ...cells("strong", ones(10) + "0".repeat(20), 2)], q, policy);
  assert.deepEqual([r.verdict, r.setup], ["leaning", "strong"]);
});

test("each row shows how the pick did on the same tasks", () => {
  const r = recommend([...cells("kit", "1111111100", 1), ...cells("strong", ones(30), 2)], q, policy);
  const row = (name: string) => r.table.find((s) => s.setup === name)!;
  assert.deepEqual([row("kit").passed, row("kit").tasks, row("kit").pick], [8, 10, { passed: 10, costPerTask: 2 }]);
});

test("a dearer setup isn't supported while a cheaper one is as good where both ran", () => {
  // Cheap ties strong on all 30 shared tasks, but shares only 8 with the kit.
  const run = (setup: string, from: number, to: number, cost: number) => cells(setup, ones(to), cost).slice(from);
  const r = recommend([...run("cheap", 0, 30, 1), ...run("strong", 0, 60, 3), ...run("kit", 22, 60, 5)], q, policy);
  assert.deepEqual([r.verdict, r.setup], ["leaning", "cheap"]);
});

test("a cheap setup too far behind the best doesn't stop the middle one being supported", () => {
  // 88, 96 and 100 of 100: cheap is close to mid, but not to strong, so it can't be the pick.
  const three = [...cells("cheap", "0".repeat(12) + ones(88), 1), ...cells("mid", "0".repeat(4) + ones(96), 2), ...cells("strong", ones(100), 10)];
  const r = recommend(three, q, policy);
  assert.deepEqual([r.verdict, r.setup], ["supported", "mid"]);
});

test("the backtest never scores another setup's result as the default's", () => {
  const all = [...cells("cheap", ones(6), 1), ...cells("strong", ones(5), 3), ...cells("kit", ones(6), 2)];
  const b = backtest(all, policy); // strong is the default, and has no result for the sixth task
  assert.deepEqual([b.tasks, b.unscored], [5, 1]);
  assert.equal(b.strategies.find((s) => s.name === "recommender")!.costPerTask, 3);
});

test("the backtest keeps tasks the default hasn't tried when it isn't needed there", () => {
  const b = backtest([...cells("cheap", ones(40), 1), ...cells("kit", ones(40), 2), ...cells("strong", "1", 3)], policy);
  assert.deepEqual([b.tasks, b.unscored, b.abstained], [40, 0, 0]);
});

test("a setup with too few tasks in common with the others is left out, and named", () => {
  const apart = cells("kit", ones(9), 2).map((c) => ({ ...c, task: `k-${c.task}` }));
  const r = recommend([...cells("cheap", ones(30), 1), ...cells("strong", ones(30), 3), ...apart], q, policy);
  assert.deepEqual([r.verdict, r.setup, r.leftOut], ["supported", "cheap", ["kit"]]);
});

test("the closest matching evidence with enough tasks is used", () => {
  const both = (extra: object) => [...cells("cheap", ones(8), 1, extra), ...cells("strong", ones(8), 3, extra)];
  const other = both({ type: "feature" }).map((c) => ({ ...c, task: `f-${c.task}` }));
  assert.match(recommend([...both({}), ...other], q, policy).evidence, /^bugfix, M, backend tasks in app$/);
  assert.match(recommend(other, q, policy).evidence, /^all tasks in app$/);
});

test("evidence from other repos is never more than a lean", () => {
  const all = [...cells("cheap", ones(40), 1, { repo: "other" }), ...cells("strong", ones(40), 3, { repo: "other" })];
  for (const query of [q, traits]) {
    const r = recommend(all, query, policy);
    assert.equal(r.verdict, "leaning");
    assert.equal(r.borrowed, true);
  }
});

test("repeats are combined by majority, and broken runs are ignored", () => {
  const [cell] = toCells([
    record({ outcome: "pass", costUsd: 1 }), record({ outcome: "pass", costUsd: 2, repeat: 2 }), record({ outcome: "fail", costUsd: 3, repeat: 3 }),
    record({ outcome: "error", costUsd: 99, repeat: 4 }),
  ]);
  assert.deepEqual([cell!.passed, cell!.costUsd], [true, 2]);
  assert.equal(toCells([record({ outcome: "pass" }), record({ outcome: "fail", repeat: 2 })])[0]!.passed, false);
  assert.deepEqual(toCells([record({ outcome: "error" })]), []);
});

test("every setup is counted on the same number of tries of a task", () => {
  const run = (setup: string, i: number, repeat: number, outcome: "pass" | "fail" | "error") => record({ setup, task: `t${i}`, repeat, outcome, costUsd: setup === "cheap" ? 1 : 3 });
  // Both solve every first try. Only strong has a second, and it always fails: counted on
  // both, strong has passed 1 of 2, which isn't most of them, while cheap is judged on one.
  const runs = Array.from({ length: 10 }, (_, i) => [run("strong", i, 2, "fail"), run("cheap", i, 1, "pass"), run("strong", i, 1, "pass")]).flat();
  assert.equal(toCells(runs).filter((c) => c.setup === "strong" && c.passed).length, 0);
  const even = evenTries(runs);
  assert.deepEqual([even.length, even.every((r) => r.repeat === 1), toCells(even).filter((c) => c.passed).length], [20, true, 20]);
  assert.equal(backtest(toCells(even), policy).strategies.find((s) => s.name === "always strong")!.passed, 10);
  // A broken try isn't a finished one, so the next that finished takes its place.
  const broken = [run("cheap", 1, 1, "error"), run("cheap", 1, 2, "pass"), run("cheap", 1, 3, "pass"), run("strong", 1, 1, "fail"), run("strong", 1, 2, "error")];
  assert.deepEqual(evenTries(broken).map((r) => `${r.setup} ${r.repeat}`).sort(), ["cheap 2", "strong 1"]);
  // Tasks with the same id in two repos are evened apart: strong's one try is of the other repo's.
  const apart = [run("cheap", 1, 1, "pass"), run("cheap", 1, 2, "pass"), { ...run("strong", 1, 1, "pass"), repo: "other" }];
  assert.equal(evenTries(apart).length, 3);
  // A task only one setup tried keeps every try: there's nobody to be even with.
  assert.equal(evenTries([run("cheap", 1, 1, "pass"), run("cheap", 1, 2, "pass"), run("strong", 2, 1, "pass")]).length, 3);
});

test("a setup that is truly worse by the margin is rarely called supported", () => {
  for (const tasks of [10, 30, 100]) {
    const r = simulate({ tasks, cheapPass: 0.7, strongPass: 0.8, cheapCost: 1, strongCost: 3, trials: 2000, seed: 7 }, policy);
    assert.ok(r.supportedCheap <= 0.075, `${tasks} tasks: ${r.supportedCheap}`);
  }
});

test("a setup that is truly much worse is never called supported", () => {
  const r = simulate({ tasks: 30, cheapPass: 0.4, strongPass: 0.9, cheapCost: 1, strongCost: 3, trials: 500, seed: 7 }, policy);
  assert.equal(r.supportedCheap, 0);
  assert.ok(r.supportedStrong > 0.9);
});

test("simulated looks show what stopping early saves, and what it costs in answers", () => {
  const far = { cheapPass: 0.5, strongPass: 0.8, trials: 300, seed: 3 };
  const [looks, once] = [simulateLooks(far, policy, [50, 100, 200]), simulateLooks(far, policy, [200])];
  assert.ok(looks.helps > 0.95 && looks.tasks < 100, `${looks.helps} ${looks.tasks}`);
  assert.deepEqual([once.helps, once.tasks], [1, 200]);
  const same = { ...far, strongPass: 0.5 };
  // Sharing the 5% between looks leaves less for the last one.
  assert.ok(simulateLooks(same, policy, [50, 100, 200]).same < simulateLooks(same, policy, [200]).same);
  assert.equal(simulateLooks({ ...far, cheapPass: 0.8, strongPass: 0.5 }, policy, [50, 100, 200]).helps, 0);
});

test("the backtest finds a saving that depends on the kind of task", () => {
  // cheap handles every bugfix, and no feature.
  const bugs = [...cells("cheap", ones(40), 1), ...cells("strong", ones(40), 3)];
  const features = [...cells("cheap", "0".repeat(40), 1, { type: "feature" }), ...cells("strong", ones(40), 3, { type: "feature" })].map((c) => ({ ...c, task: `f-${c.task}` }));
  const b = backtest([...bugs, ...features], policy);
  const get = (name: string) => b.strategies.find((s) => s.name === name)!;
  assert.equal(get("recommender").passed, 80);
  assert.equal(get("recommender").costPerTask, 2);
  assert.equal(get("best single setup").costPerTask, 3);
  assert.match(b.verdict, /cost 33% less/);
});

test("the backtest says so when one setup would have done just as well", () => {
  const b = backtest([...cells("cheap", ones(40), 1), ...cells("strong", ones(40), 3)], policy);
  assert.match(b.verdict, /Just use that/);
});

test("the backtest can't be won by seeing the answer: each task is held out", () => {
  // Eight tasks is the minimum, so with one held out there is never enough evidence.
  const b = backtest([...cells("cheap", ones(8), 1), ...cells("strong", ones(8), 3)], policy);
  assert.equal(b.abstained, 8);
  assert.match(b.verdict, /never had enough evidence/);
});

test("trying the cheap setup first is estimated two ways: every failure noticed, and only the visible ones", () => {
  // Ten tasks: cheap solves six. A person would see two of its four failures. Strong solves
  // all but the last, one of those two.
  const cheap = cells("small", ones(6) + "0000", 1).map((c, i) => ({ ...c, visible: i >= 8 }));
  const strong = cells("big", ones(9) + "0", 3);
  // The dearer one is listed first and its name sorts first, so the order must come from the costs.
  const [e, ...more] = backtest([...strong, ...cheap], policy).escalations;
  assert.deepEqual(more, []);
  assert.deepEqual([e!.first, e!.then, e!.tasks, e!.failures, e!.visible], ["small", "big", 10, 4, 2]);
  assert.deepEqual(e!.alwaysThen, { passed: 9, costPerTask: 3 });
  assert.deepEqual(e!.everyFailure, { passed: 9, costPerTask: (10 * 1 + 4 * 3) / 10 });
  assert.deepEqual(e!.visibleOnly, { passed: 7, costPerTask: (10 * 1 + 2 * 3) / 10 });
});

test("escalation is estimated for each pair, on the tasks both tried", () => {
  const all = [...cells("cheap", ones(10), 1), ...cells("mid", ones(10), 2), ...cells("strong", ones(4), 3), ...cells("apart", "1", 1, { task: "x" }), ...cells("mid", "1", 2, { task: "x" })];
  const pairs = backtest(all, policy).escalations.map((e) => [e.first, e.then, e.tasks]);
  assert.deepEqual(pairs, [["apart", "mid", 1], ["cheap", "mid", 10], ["cheap", "strong", 4], ["mid", "strong", 4]]);
});

test("with repeats, a failure counts as visible when most of the failed tries were", () => {
  const tries = (...visible: boolean[]) => toCells(visible.map((v, i) => record({ outcome: "fail", visible: v, repeat: i + 1 })))[0]!.visible;
  assert.deepEqual([tries(true), tries(true, false), tries(true, true, false)], [true, false, true]);
  assert.equal(toCells([record({ outcome: "fail", visible: true }), record({ repeat: 2 }), record({ repeat: 3 })])[0]!.visible, false, "it solved the task, so there's nothing to see");
});

test("the backtest handles having no results", () => {
  assert.match(backtest([], policy).verdict, /No task has results/);
  assert.deepEqual(backtest([], policy).escalations, []);
});
