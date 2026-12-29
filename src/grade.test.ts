import assert from "node:assert/strict";
import { test } from "node:test";
import { claudeCommand, readClaude } from "./agents.ts";
import { guessTraits, sizeOf, typeOf } from "./classify.ts";
import { repo, setups, task } from "./fixtures.ts";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkTests, compare, earlierUnstable, noteScore, resultsNote, score, visibleFailure, type Graded } from "./grade.ts";
import { junitWhy, parseJunit } from "./junit.ts";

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

test("what a failed test said is read from the report, and a long one keeps its start and its end", () => {
  const long = Array.from({ length: 40 }, (_, i) => `at frame ${i}`).join("\n");
  const why = junitWhy(`<testsuite>
    <testcase name="passes" file="tests/A.php::passes"/>
    <testcase classname="tests/b.test.ts" name="shows it"><failure message="form.setError is not a function" type="TypeError">TypeError: form.setError is not a function
 ❯ onError resources/js/Edit.vue:331:22 &lt;anonymous&gt;</failure></testcase>
    <testcase name="fails" file="tests/A.php::fails"><failure type="x"><![CDATA[Failed asserting that 404 is 200.]]></failure></testcase>
    <testcase classname="tests/b.test.ts" name="throws"><error message="${"x".repeat(400)}">${long}</error></testcase>
    <testcase classname="tests/b.test.ts" name="later"><skipped/></testcase>
    <testcase classname="tests/b.test.ts" name="bare"><failure/></testcase>
  </testsuite>`);
  assert.deepEqual([...why.keys()], ["tests/b.test.ts::shows it", "tests/A.php::fails", "tests/b.test.ts::throws", "tests/b.test.ts::later", "tests/b.test.ts::bare"]);
  // The message isn't repeated when the body starts with it.
  assert.deepEqual(why.get("tests/b.test.ts::shows it"), ["TypeError: form.setError is not a function", "❯ onError resources/js/Edit.vue:331:22 <anonymous>"]);
  assert.deepEqual(why.get("tests/A.php::fails"), ["Failed asserting that 404 is 200."]);
  const cut = why.get("tests/b.test.ts::throws")!;
  // The end is where a runner says which line of the test failed.
  assert.deepEqual([cut.length, cut[0]!.length, cut[1], cut[18], cut[19], cut[20], cut.at(-1)], [24, 200, "at frame 0", "at frame 17", "...", "at frame 36", "at frame 39"]);
  assert.deepEqual([why.get("tests/b.test.ts::later"), why.get("tests/b.test.ts::bare")], [["skipped"], []]);
});

test("a message of several lines is logged once, line by line, with the place it failed", () => {
  // Vitest writes the whole message into the attribute, line breaks and all, and again in the body.
  const message = "expected spy to be called with arguments: [ 'a' ]\n\nReceived:\n\n  1st call:\n\n  [\n-   'a'\n+   'b'\n  ]";
  const why = junitWhy(`<testcase classname="t.test.ts" name="calls"><failure message="${message}" type="AssertionError">AssertionError: ${message}\n ❯ t.test.ts:12:17</failure></testcase>`).get("t.test.ts::calls")!;
  assert.deepEqual(why, ["AssertionError: expected spy to be called with arguments: [ 'a' ]", "Received:", "1st call:", "[", "-   'a'", "+   'b'", "]", "❯ t.test.ts:12:17"]);
  // For a spy, Vitest colors the message and not the output. XML can't hold the escape
  // character, so only the rest of each color code is left. Copied from a real report.
  const colored = "expected &quot;vi.fn()&quot; to be called with arguments: [ &apos;a&apos; ][90m\n\nReceived:\n\n[1m  1st vi.fn() call:\n\n[22m[2m  [[22m\n[32m-   &quot;a&quot;,[90m\n[31m+   &quot;b&quot;,[90m\n[2m  ][22m\n[39m[90m\n\nNumber of calls: [1m1[22m\n[39m";
  const plain = "AssertionError: expected &quot;vi.fn()&quot; to be called with arguments: [ &apos;a&apos; ]\n\nReceived:\n\n  1st vi.fn() call:\n\n  [\n-   &quot;a&quot;,\n+   &quot;b&quot;,\n  ]\n\n\nNumber of calls: 1\n\n ❯ t.test.ts:8:58";
  assert.deepEqual(junitWhy(`<testcase classname="t" name="n"><failure message="${colored}" type="AssertionError">\n${plain}\n</failure></testcase>`).get("t::n"),
    ['AssertionError: expected "vi.fn()" to be called with arguments: [ \'a\' ]', "Received:", "1st vi.fn() call:", "[", '-   "a",', '+   "b",', "]", "Number of calls: 1", "❯ t.test.ts:8:58"]);
  // Text that only looks like a color code is left in what's shown.
  assert.deepEqual(junitWhy('<testcase classname="t" name="n"><failure message="rate(x[5m])">other</failure></testcase>').get("t::n"), ["rate(x[5m])", "other"]);
  assert.deepEqual(junitWhy('<testcase classname="t" name="n"><failure message="rate(x[5m])">Error: rate(x[5m])</failure></testcase>').get("t::n"), ["Error: rate(x[5m])"]);
  // A message the output doesn't repeat is kept, each of its lines on its own.
  assert.deepEqual(junitWhy('<testcase classname="t" name="n"><failure message="one\ntwo">three</failure></testcase>').get("t::n"), ["one", "two", "three"]);
  // Only the lines the output repeats are dropped: here it repeats the first and not the second.
  assert.deepEqual(junitWhy('<testcase classname="t" name="n"><failure message="AssertionError: assert 1 == 2&#10; +  where 1 = f()">/w/test_x.py:5: AssertionError: assert 1 == 2</failure></testcase>').get("t::n"),
    ["+  where 1 = f()", "/w/test_x.py:5: AssertionError: assert 1 == 2"]);
  // A line that's only the end of one in the output isn't repeated there.
  assert.deepEqual(junitWhy('<testcase classname="t" name="n"><failure message="b&#10;1&#10;2">got ab&#10;line 31&#10;total: 2</failure></testcase>').get("t::n"), ["b", "1", "2", "got ab", "line 31", "total: 2"]);
  // A diff longer than the test above's still ends with the place it failed.
  const diff = Array.from({ length: 30 }, (_, i) => `- line ${i}`).join("\n");
  const long = junitWhy(`<testcase classname="t" name="n"><failure message="${diff}">AssertionError: ${diff}\n ❯ t.test.ts:12:17</failure></testcase>`).get("t::n")!;
  assert.deepEqual([long.length, long[0], long[19], long.at(-1)], [24, "AssertionError: - line 0", "...", "❯ t.test.ts:12:17"]);
  // Nothing is cut from one that fits.
  const fits = Array.from({ length: 24 }, (_, i) => `at ${i}`);
  assert.deepEqual(junitWhy(`<testcase classname="t" name="n"><error>${fits.join("\n")}</error></testcase>`).get("t::n"), fits);
});

test("a test that failed more than once says each of its failures", () => {
  // As Vitest writes a test whose body and afterEach both threw. expect.soft gives several too.
  const why = junitWhy(`<testcase classname="t" name="n">
    <failure message="body broke" type="Error">\nError: body broke\n ❯ t.test.ts:9:115\n</failure>
    <failure message="hook broke" type="Error">\nError: hook broke\n ❯ t.test.ts:9:50\n</failure>
  </testcase>`);
  assert.deepEqual(why.get("t::n"), ["Error: body broke", "❯ t.test.ts:9:115", "Error: hook broke", "❯ t.test.ts:9:50"]);
  // So does a name used twice, where both tests failed.
  assert.deepEqual(junitWhy('<testcase classname="t" name="n"><failure>one</failure></testcase><testcase classname="t" name="n"><error>two</error></testcase>').get("t::n"), ["one", "two"]);
  // A skipped test of the same name doesn't take the place of what the failed one said.
  assert.deepEqual(junitWhy('<testcase classname="t" name="n"><failure>one</failure></testcase><testcase classname="t" name="n"><skipped/></testcase>').get("t::n"), ["one", "skipped"]);
});

test("text a report marks as literal is left as written, and nothing in a report can break the reading of it", () => {
  const cdata = (text: string) => junitWhy(`<testcase classname="t" name="n"><failure>before &amp; <![CDATA[${text}]]> &lt;after&gt;</failure></testcase>`).get("t::n");
  assert.deepEqual(cdata('expected "&lt;b&gt;" to equal "<b>"'), ['before & expected "&lt;b&gt;" to equal "<b>" <after>']);
  // Not a character: String.fromCodePoint would throw, and a grade must not be lost to a log line.
  assert.deepEqual(cdata("bad &#9999999999; here"), ["before & bad &#9999999999; here <after>"]);
  assert.deepEqual(junitWhy('<testcase classname="t" name="n"><failure message="&#9999999999; &#x110000;">&#xFFFFFFFF;</failure></testcase>').get("t::n"), ["&#9999999999; &#x110000;", "&#xFFFFFFFF;"]);
  assert.deepEqual([...parseJunit('<testcase classname="t" name="&#9999999999;"><failure/></testcase>')], [["t::&#9999999999;", false]]);
});

test("literal text (CDATA) in a report is never read as its markup", () => {
  const report = (body: string) => `<testcase classname="t" name="first">${body}</testcase><testcase classname="t" name="second"/>`;
  const read = (body: string) => { const xml = report(body); return [[...parseJunit(xml).values()], junitWhy(xml).get("t::first")]; };
  // A passing test that printed markup, as each tag the reader looks for.
  for (const printed of ["<error>x</error>", "<failure>", "<skipped/>", "</testcase>", '<testcase classname="t" name="fake"><failure/></testcase>'])
    assert.deepEqual(read(`<system-out><![CDATA[${printed}]]></system-out>`), [[true, true], undefined], printed);
  // A failure is still one, and says all it said, not what the test printed.
  assert.deepEqual(read("<system-out><![CDATA[<error>printed</error>]]></system-out><failure><![CDATA[got </failure> & </testcase> &lt;]]></failure>"), [[false, true], ["got </failure> & </testcase> &lt;"]]);
  // XML writes a literal "]]>" as two sections.
  assert.deepEqual(read("<failure><![CDATA[a ]]]]><![CDATA[> b]]></failure>"), [[false, true], ["a ]]> b"]]);
  // One that never ends isn't literal text, so the tests in it still count.
  assert.deepEqual(read("<failure><![CDATA[cut off</failure>")[0], [false, true]);
});

test("a name used twice passes only if both tests pass", () => {
  const r = parseJunit('<testcase name="a" file="f"/><testcase name="a" file="f"><failure/></testcase><testcase name="a" file="f"/>');
  assert.deepEqual([...r], [["f::a", false]]);
});

test("a check sorts tests into proof and guards", () => {
  const before = graded({ old: true, fixed: false, broken: false });
  const after = graded({ old: true, fixed: true, added: true, broken: false });
  assert.deepEqual(compare([before, before], [after, after]), { ok: true, reason: "", failToPass: ["added", "fixed"], passToPass: ["old"], unstable: [], leftOut: [] });
});

test("a test whose two runs disagree rejects the check and is named, on the starting code or the real change", () => {
  const before = graded({ old: true, fixed: false, t: true });
  const after = graded({ old: true, fixed: true, t: true });
  const off = (g: Graded) => graded({ ...Object.fromEntries(g.results), t: false });
  assert.equal(compare([before, before], [after, after]).ok, true);
  for (const c of [compare([before, off(before)], [after, after]), compare([off(before), before], [after, after]), compare([before, before], [after, off(after)]), compare([before, before], [off(after), after])]) {
    assert.deepEqual([c.ok, c.unstable], [false, ["t"]]);
    assert.match(c.reason, /^1 of its tests passed in one run and not the other \(t\): check it again, and name in the repo's leaveOut/);
  }
  assert.equal(compare([before, off(before)], [off(after), off(after)]).ok, true, "a test the real change doesn't pass isn't graded, so its runs don't matter");
});

test("one broken run rejects the check, so a task isn't graded without its guards", () => {
  const names = ["fixed", "g1", "g2", "g3", "g4"];
  const all = (pass: (n: string) => boolean) => graded(Object.fromEntries(names.map((n) => [n, pass(n)])));
  const [before, after, broken] = [all((n) => n !== "fixed"), all(() => true), all(() => false)];
  const c = compare([before, broken], [after, after]);
  assert.deepEqual([c.ok, c.unstable], [false, ["g1", "g2", "g3", "g4"]]);
  assert.match(c.reason, /^4 of its tests passed in one run and not the other \(g1, g2, g3, \.\.\.\)/);
  assert.match(compare([before, before], [broken, after]).reason, /^5 of its tests/);
});

test("a test the repo's config leaves out isn't used for grading, however steady it looked", () => {
  const before = graded({ old: true, fixed: false, known: true });
  const after = graded({ old: true, fixed: true, known: true });
  const c = compare([before, before], [after, after], ["known", "not in this task"]);
  assert.deepEqual([c.failToPass, c.passToPass, c.unstable, c.leftOut], [["fixed"], ["old"], [], ["known"]]);
  assert.match(compare([before, before], [after, after], ["fixed"]).reason, /already passes without the change/, "leaving out the only proof leaves none");
});

test("a check runs the starting code twice and the real change twice, and leaves out what the repo names for this task", async () => {
  const patch = Buffer.from("the real change");
  const calls: string[] = [], said: string[] = [];
  // other.test.js isn't one of this task's test files, so its test isn't left out: the check's hash wouldn't show it.
  const c = await checkTests(task, { ...repo, leaveOut: ["tests/a.test.js::known", "tests/a.test.js::mistyped", "tests/other.test.js::elsewhere"] }, patch, (s) => said.push(s), async (p, logName) => {
    calls.push(`${p === patch ? "real" : p} ${logName}`);
    // known fails only in the second run of the starting code.
    return graded({ old: true, "tests/other.test.js::elsewhere": true, fixed: p !== null, "tests/a.test.js::known": calls.length !== 2 });
  });
  assert.deepEqual(calls, ["null app-pr-1-before-1.log", "null app-pr-1-before-2.log", "real app-pr-1-after-1.log", "real app-pr-1-after-2.log"]);
  assert.deepEqual(c, { ok: true, reason: "", failToPass: ["fixed"], passToPass: ["old", "tests/other.test.js::elsewhere"], unstable: [], leftOut: ["tests/a.test.js::known"] });
  assert.deepEqual(said.filter((s) => s.startsWith("note")), ["note: leaveOut names a test that isn't among this task's tests, so nothing is left out for it: tests/a.test.js::mistyped"]);
});

test("a test that disagreed in an earlier check stays on record until it's left out", () => {
  const check = (unstable: string[], unstableEarlier?: string[]) => ({ inputs: "", ok: false, reason: "", failToPass: [], passToPass: [], unstable, leftOut: [], ...(unstableEarlier ? { unstableEarlier } : {}) });
  assert.deepEqual(earlierUnstable(undefined, { unstable: [], leftOut: [] }), []);
  assert.deepEqual(earlierUnstable(check(["b", "a"]), { unstable: [], leftOut: [] }), ["a", "b"], "checking again and passing doesn't clear them");
  assert.deepEqual(earlierUnstable(check([], ["a", "b"]), { unstable: [], leftOut: [] }), ["a", "b"], "nor does a third check");
  assert.deepEqual(earlierUnstable(check(["a"], ["b", "c"]), { unstable: ["c"], leftOut: ["a"] }), ["b"], "one named in leaveOut is settled, and one that disagrees now is listed as that");
});

test("a check rejects tests that can't tell a solution from nothing", () => {
  const same = graded({ a: true });
  assert.match(compare([same, same], [same, same]).reason, /already passes without the change/);
  const none = graded({ a: false });
  assert.match(compare([none, none], [none, none]).reason, /none of its tests pass/);
  assert.match(compare([graded({}, { prepared: false }), none], [same, same]).reason, /starting code doesn't build/);
  assert.match(compare([none, graded({}, { prepared: false })], [same, same]).reason, /starting code doesn't build/);
  assert.match(compare([none, none], [graded({}, { applied: false }), same]).reason, /doesn't apply/);
});

test("a run that never got to its tests rejects the check, but says nothing about any test", () => {
  const before = graded({ old: true, fixed: false });
  const after = graded({ old: true, fixed: true });
  const [unbuilt, unapplied] = [graded({}, { prepared: false }), graded({}, { prepared: false, applied: false })];
  for (const [b, a, reason] of [
    [[unbuilt, before], [after, after], /starting code doesn't build/], [[before, unbuilt], [after, after], /starting code doesn't build/],
    [[before, before], [unbuilt, after], /real change doesn't build/], [[before, before], [after, unbuilt], /real change doesn't build/],
    [[before, before], [unapplied, after], /doesn't apply/], [[before, before], [after, unapplied], /doesn't apply/],
  ] as [[Graded, Graded], [Graded, Graded], RegExp][]) {
    const c = compare(b, a);
    assert.match(c.reason, reason);
    assert.deepEqual([c.ok, c.unstable], [false, []], "or every later check would warn about all of them");
  }
});

test("a run that never got to its tests doesn't hide a test whose other two runs disagree", () => {
  const before = graded({ t: true, fixed: false }), after = graded({ t: true, fixed: true });
  const unbuilt = graded({}, { prepared: false });
  const off = (g: Graded) => graded({ ...Object.fromEntries(g.results), t: false });
  assert.deepEqual(compare([unbuilt, before], [after, off(after)]).unstable, ["t"]);
  assert.deepEqual(compare([before, off(before)], [after, unbuilt]).unstable, ["t"]);
  assert.deepEqual(compare([before, off(before)], [unbuilt, after]).unstable, ["t"]);
});

test("an attempt has to pass the proof and not break the guards", () => {
  const check = { inputs: "", ok: true, reason: "", failToPass: ["new"], passToPass: ["old"], unstable: ["flaky"], leftOut: [] };
  assert.deepEqual(score(check, graded({ new: true, old: true, flaky: false })), { passed: 2, total: 2, broke: [], failed: [], reason: "all required tests pass" });
  assert.match(score(check, graded({ new: true, old: false })).reason, /1 of 2 required tests fail, 1 of which passed before/);
  assert.equal(score(check, graded({})).passed, 0);
  assert.match(score(check, graded({}, { prepared: false })).reason, /doesn't build/);
});

test("a failed grade names the tests that failed, and which gave no result", () => {
  const check = { inputs: "", ok: true, reason: "", failToPass: ["a::new"], passToPass: ["a::old", "b::one", "b::two", "b::three"], unstable: ["a::flaky"], leftOut: ["a::left"] };
  const one = score(check, graded({ "a::new": true, "a::old": false, "b::one": true, "b::two": true, "b::three": true, "a::flaky": false, "a::left": false, "a::extra": false }));
  // Only required tests: not one left out, one that's unstable, or one the check never saw.
  assert.deepEqual(one.failed, ["a::old"]);
  assert.equal(one.reason, "1 of 5 required tests fail, 1 of which passed before: a::old");
  // A file that didn't load gives no results, which isn't the same as tests that ran and failed.
  const many = score(check, graded({ "a::new": false, "a::old": true }));
  assert.deepEqual(many.failed, ["a::new", "b::one (no result)", "b::three (no result)", "b::two (no result)"]);
  assert.equal(many.reason, "4 of 5 required tests fail, 3 of which passed before: a::new, b::one (no result), b::three (no result), ...");
  assert.deepEqual(score(check, graded({}, { prepared: false })).failed, [], "nothing ran, so no test is named");
  assert.deepEqual(score(check, graded({}, { applied: false })).failed, [], "nothing ran, so no test is named");

  const dir = mkdtempSync(join(tmpdir(), "sailplan-log-"));
  const log = join(dir, "run.log");
  writeFileSync(log, "$ tests\n");
  noteScore(log, many);
  assert.equal(readFileSync(log, "utf8"), "$ tests\n\n4 of 5 required tests fail, 3 of which passed before:\n  a::new\n  b::one (no result)\n  b::three (no result)\n  b::two (no result)\n");
  writeFileSync(log, "");
  noteScore(log, score(check, graded({ "a::new": true, "a::old": true, "b::one": true, "b::two": true, "b::three": true })));
  assert.equal(readFileSync(log, "utf8"), "\nall required tests pass\n");
  rmSync(dir, { recursive: true });
  noteScore(join(dir, "gone", "run.log"), many); // a log that can't be written doesn't cost the run its grade
});

test("the log says what each results file held, since some runners print nothing about a failure", () => {
  assert.equal(resultsNote(new Map([["a::x", true], ["a::z", false], ["a::y", false]])), "Results file: 3 tests, 2 failed or skipped:\n  a::y\n  a::z\n");
  assert.equal(resultsNote(new Map([["a::x", true], ["a::z", false], ["a::y", false]]), new Map([["a::z", ["TypeError: no", "at x"]], ["a::x", ["never shown"]]])),
    "Results file: 3 tests, 2 failed or skipped:\n  a::y\n  a::z\n      TypeError: no\n      at x\n");
  assert.equal(resultsNote(new Map([["a::x", true]])), "Results file: 1 tests, 0 failed or skipped.\n");
  assert.equal(resultsNote(new Map()), "Results file: 0 tests, 0 failed or skipped.\n", "a file with no tests in it was still written");
  assert.equal(resultsNote(null), "No results file: the runner stopped before it wrote one, so none of its tests passed.\n");
});

test("a failure is visible only if a person without the hidden tests would see it", () => {
  const check = { inputs: "", ok: true, reason: "", failToPass: ["tests/a.php::new"], passToPass: ["tests/a.php::old", "tests/added.php::guard"], unstable: [], leftOut: [] };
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
