import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeCommand, readClaude } from "./agents.ts";
import { guessTraits, sizeOf, typeOf } from "./classify.ts";
import { setups } from "./fixtures.ts";
import { compare, score, visibleFailure, type Graded } from "./grade.ts";
import { parseJunit } from "./junit.ts";

const graded = (results: Record<string, boolean>, extra: Partial<Graded> = {}): Graded => ({ prepared: true, applied: true, log: "", results: new Map(Object.entries(results)), ...extra });

test("JUnit reports from Pest and Vitest are read", () => {
  const r = parseJunit(`<testsuites><testsuite name="x">
    <testcase name="it a &gt; b &amp; &quot;c&quot;" file="tests/A.php::it a" time="1"/>
    <testcase name="fails" file="tests/A.php::fails"><failure type="x">a &lt; b</failure></testcase>
    <testcase classname="tests/b.test.ts" name="page &gt; works" time="0.1">
    </testcase>
    <testcase classname="tests/b.test.ts" name="later"><skipped/></testcase>
    <testcase classname="tests/b.test.ts" name="throws"><error/></testcase>
  </testsuite></testsuites>`);
  assert.deepEqual([...r], [
    ['tests/A.php::it a > b & "c"', true], ["tests/A.php::fails", false],
    ["tests/b.test.ts::page > works", true], ["tests/b.test.ts::later", false], ["tests/b.test.ts::throws", false],
  ]);
});

test("a name used twice passes only if both tests pass", () => {
  const r = parseJunit('<testcase name="a" file="f"/><testcase name="a" file="f"><failure/></testcase><testcase name="a" file="f"/>');
  assert.deepEqual([...r], [["f::a", false]]);
});

test("a check sorts tests into proof, guards and unstable", () => {
  const c = compare(graded({ old: true, fixed: false, flaky: false, broken: false }), graded({ old: true, fixed: true, added: true, flaky: true, broken: false }), graded({ old: true, fixed: true, added: true, flaky: false, broken: false }));
  assert.deepEqual(c, { ok: true, reason: "", failToPass: ["added", "fixed"], passToPass: ["old"], unstable: ["flaky"] });
});

test("a check rejects tests that can't tell a solution from nothing", () => {
  const same = graded({ a: true });
  assert.match(compare(same, same, same).reason, /already passes without the change/);
  const none = graded({ a: false });
  assert.match(compare(none, none, none).reason, /none of its tests pass/);
  assert.match(compare(graded({}, { prepared: false }), same, same).reason, /starting code doesn't build/);
  assert.match(compare(none, graded({}, { applied: false }), same).reason, /doesn't apply/);
});

test("an attempt has to pass the proof and not break the guards", () => {
  const check = { inputs: "", ok: true, reason: "", failToPass: ["new"], passToPass: ["old"], unstable: ["flaky"] };
  assert.deepEqual(score(check, graded({ new: true, old: true, flaky: false })), { passed: 2, total: 2, broke: [], reason: "all required tests pass" });
  assert.match(score(check, graded({ new: true, old: false })).reason, /1 of 2 required tests fail, 1 of which passed before/);
  assert.equal(score(check, graded({})).passed, 0);
  assert.match(score(check, graded({}, { prepared: false })).reason, /doesn't build/);
});

test("a failure is visible only if a person without the hidden tests would see it", () => {
  const check = { inputs: "", ok: true, reason: "", failToPass: ["tests/a.php::new"], passToPass: ["tests/a.php::old", "tests/added.php::guard"], unstable: [] };
  const seen = (results: Record<string, boolean>, extra: Partial<Graded> = {}) => {
    const g = graded(results, extra);
    return visibleFailure(g, score(check, g), new Set(["tests/a.php"]));
  };
  const all = { "tests/a.php::new": true, "tests/a.php::old": true, "tests/added.php::guard": true };
  assert.equal(visibleFailure(graded({}, { prepared: false }), score(check, graded({}, { prepared: false })), new Set()), true, "it doesn't build, even with no older test to break");
  assert.equal(seen({ ...all, "tests/a.php::old": false }), true, "it broke a test the repo already had");
  assert.equal(seen({ ...all, "tests/a.php::new": false }), false, "only the PR's new test fails");
  assert.equal(seen({ ...all, "tests/added.php::guard": false }), false, "the broken test is in a file the PR added");
  assert.equal(seen({}, { prepared: false, applied: false }), false, "a patch that doesn't apply is our problem, not something a person sees");
  assert.equal(seen({}), false, "the runner wrote no report, perhaps because of a hidden test");
  assert.equal(seen(all), false, "it passed");
});

const line = (o: object) => JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 1.5, num_turns: 9, ...o });

test("Claude Code's result is read from the last line", () => {
  const a = readClaude(`{"type":"system"}\n${line({})}\n`, 0, false, 5);
  assert.deepEqual([a.status, a.costUsd, a.costMeasured, a.turns], ["finished", 1.5, true, 9]);
});

test("hitting a limit is the agent's failure, and a broken run isn't", () => {
  assert.equal(readClaude(line({ subtype: "error_max_budget_usd", is_error: true }), 1, false, 5).status, "stopped");
  assert.equal(readClaude(line({ is_error: true, result: "Invalid API key" }), 1, false, 5).status, "error");
  assert.equal(readClaude("", 1, false, 5).status, "error");
});

test("a run cut off before it reports a cost is assumed to have used its cap", () => {
  const a = readClaude('{"type":"assistant"}\n{"type":"result","total_', 137, true, 5);
  assert.deepEqual([a.status, a.costUsd, a.costMeasured], ["stopped", 5, false]);
});

test("the Claude Code command carries the model, effort and cap", () => {
  assert.match(claudeCommand(setups.setups[1]!, 5), /--model m2 --effort high .*--max-budget-usd 5 /);
  assert.doesNotMatch(claudeCommand(setups.setups[0]!, 5), /--effort/);
});

test("task types come from the branch, then the words, and say why", () => {
  assert.equal(typeOf("Add a thing", "fix/thing").type, "bugfix");
  assert.equal(typeOf("Split the editor").type, "refactor");
  assert.deepEqual(typeOf("Fix the login redirect"), { type: "bugfix", because: 'it says "Fix"' });
  assert.deepEqual([sizeOf(100), sizeOf(101), sizeOf(401)], ["S", "M", "L"]);
  assert.deepEqual(guessTraits("Add settings pages with API endpoints").traits, { type: "feature", size: "M", layer: "fullstack" });
});
