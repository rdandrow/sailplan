import assert from "node:assert/strict";
import { test } from "node:test";
import { repo } from "./fixtures.ts";
import { changeOf, combine, newIssues, outsideTests, read, summarizeQuality, unmeasured, type Measured } from "./quality.ts";
import type { Quality, QualityTool } from "./types.ts";

// Each output below was copied from the real tool in rd-blog's sandbox, then shortened.
const out = (code: number, stdout: string, stderr = "", timedOut = false) => ({ code, stdout: Buffer.from(stdout), stderr, timedOut });
const pint = (files: string[]) => JSON.stringify({ about: "PHP CS Fixer", files: files.map((name) => ({ name })), time: { total: 0 }, memory: 0 });
const eslint = (messages: object[]) => JSON.stringify([{ filePath: "/work/resources/js/zz.ts", messages, suppressedMessages: [{ ruleId: "x", severity: 2, message: "quiet" }] }]);
const stan = (messages: object[], errors: string[] = []) => JSON.stringify({ totals: { errors: errors.length, file_errors: messages.length }, files: messages.length ? { "/work/app/Zz.php": { errors: messages.length, messages } } : [], errors });
const issues = (tool: QualityTool, r: ReturnType<typeof out>) => { const m = read(tool, r); assert.ok("issues" in m, `not measured: ${"why" in m && m.why}`); return m.issues; };
const notMeasured = (tool: QualityTool, r: ReturnType<typeof out>, why: RegExp) => { const m = read(tool, r); assert.ok("why" in m, `counted as ${JSON.stringify(m)}`); assert.match(m.why, why); };

test("each tool's clean result is no issues", () => {
  assert.deepEqual(issues("pint", out(0, pint([]))), []);
  assert.deepEqual(issues("prettier", out(0, "")), []);
  assert.deepEqual(issues("eslint", out(0, eslint([]))), []);
  assert.deepEqual(issues("types", out(0, "")), []);
  assert.deepEqual(issues("phpstan", out(0, stan([]), "Note: Using configuration file /work/phpstan.neon.\n")), []);
});

test("each tool's issues are read, with the file and without the line number", () => {
  assert.deepEqual(issues("pint", out(1, pint(["app/Zz.php"]))), [{ file: "app/Zz.php", what: "not formatted" }]);
  assert.deepEqual(issues("prettier", out(1, "resources/js/zz.ts\nresources/js/zz.vue\n")).map((i) => i.file), ["resources/js/zz.ts", "resources/js/zz.vue"]);
  assert.deepEqual(issues("eslint", out(1, eslint([{ ruleId: "prefer-const", severity: 2, message: "Use const.", line: 2 }, { ruleId: null, fatal: true, severity: 2, message: "Parsing error" }]))),
    [{ file: "resources/js/zz.ts", what: "prefer-const: Use const." }, { file: "resources/js/zz.ts", what: "error: Parsing error" }]);
  assert.deepEqual(issues("types", out(2, "resources/js/zz.ts(1,7): error TS2322: Type 'string' is not assignable.\n  Because of this.\n")),
    [{ file: "resources/js/zz.ts", what: "TS2322: Type 'string' is not assignable." }]);
  assert.deepEqual(issues("phpstan", out(1, stan([{ message: "Undefined property.", line: 4, identifier: "property.notFound" }]))),
    [{ file: "app/Zz.php", what: "property.notFound: Undefined property." }]);
});

test("a crashed check is not measured, never zero issues", () => {
  // Pint lists no files when it can't parse one, and says so only on stderr.
  notMeasured("pint", out(1, pint([]), "  ERROR /work/app/Zz.php: Parse error: syntax error"), /Parse error/);
  notMeasured("pint", out(1, pint(["app/A.php"]), "  ERROR /work/app/Zz.php: Parse error: syntax error"), /Parse error/);
  notMeasured("pint", out(1, "\n  The configuration file [/work/pint.json] is not valid JSON.\n"), /not valid JSON/);
  notMeasured("prettier", out(2, "", '[error] Invalid configuration for file "/work/resources/css/app.css":'), /Invalid configuration/);
  notMeasured("prettier", out(2, "resources/js/a.ts\n", "[error] resources/js/zz.ts: SyntaxError: Variable declaration expected."), /SyntaxError/);
  notMeasured("eslint", out(2, "", "\nOops! Something went wrong! :(\n"), /went wrong/);
  notMeasured("eslint", out(0, "[]"), /no files/);
  notMeasured("types", out(1, "Version 5.9.3\ntsc: The TypeScript Compiler - Version 5.9.3\n"), /Version 5\.9\.3/);
  notMeasured("types", out(1, "a.ts(1,7): error TS2322: No.\nTypeError: x is not a function\n"), /TypeError/);
  notMeasured("types", out(2, "error TS18003: No inputs were found in config file.\n"), /No inputs/);
  notMeasured("phpstan", out(1, "", "Application bootstrap failed"), /bootstrap failed/);
  notMeasured("phpstan", out(1, stan([], ["Internal error: boom"])), /boom/);
  notMeasured("phpstan", out(1, stan([{ message: "Undefined property.", identifier: "property.notFound" }], ["Internal error: boom"])), /^Internal error: boom/);
  // With a syntax error PHPStan stops early: the count is only part of the issues.
  notMeasured("phpstan", out(1, stan([{ message: "Syntax error", identifier: "phpstan.parse" }]), "⚠️  Result is incomplete because of severe errors. ⚠️"), /incomplete/);
});

test("a syntax error means types weren't checked, since tsc stops there", () => {
  const syntax = "resources/js/syn.ts(1,7): error TS1134: Variable declaration expected.\n";
  notMeasured("types", out(2, syntax), /syntax error.*syn\.ts: TS1134/);
  notMeasured("types", out(2, "a.tsx(1,7): error TS17008: JSX element 'a' has no corresponding closing tag.\n"), /syntax error/);
  // Some errors about types have such numbers too. Beside any other, types were checked.
  assert.equal(issues("types", out(2, "a.ts(1,2): error TS1117: Same name.\na.ts(1,7): error TS2322: No.\n")).length, 2);
  assert.equal(issues("types", out(2, "a.ts(1,2): error TS18047: Possibly null.\n")).length, 1);
});

test("an issue in a PHP trait counts once, however many classes use it", () => {
  const use = (...names: string[]) => out(1, JSON.stringify({ totals: {}, errors: [], files: Object.fromEntries(names.map((n) => [`/work/app/T.php (in context of class App\\${n})`,
    { errors: 2, messages: [3, 9].map((line) => ({ message: `Access to an undefined property App\\${n}::$missing.`, line, identifier: "property.notFound" })) }])) }));
  const two = issues("phpstan", use("UseA", "UseB"));
  assert.deepEqual(two, [3, 9].map(() => ({ file: "app/T.php", what: "property.notFound: Access to an undefined property (the class using it)::$missing." })), "two mistakes, on two lines");
  assert.deepEqual(newIssues(two, issues("phpstan", use("Another", "UseA", "UseB"))), [], "using the trait in one more class adds none");
});

test("for every tool, no output with a bad exit, a kill or a timeout is not measured", () => {
  for (const tool of ["pint", "prettier", "eslint", "types", "phpstan"] as const) {
    notMeasured(tool, out(1, ""), /exit 1/);
    notMeasured(tool, out(137, ""), /exit 137/);
    notMeasured(tool, out(127, "", "command not found"), /command not found/);
    notMeasured(tool, out(1, "", "", true), /timed out/);
  }
  // Cut off part way, with output that looks complete.
  notMeasured("prettier", out(1, "resources/js/zz.ts\n", "", true), /timed out/);
  // An exit code that doesn't go with the output.
  notMeasured("eslint", out(2, eslint([])), /exit 2/);
  notMeasured("eslint", out(1, eslint([])), /exit 1/);
  notMeasured("phpstan", out(255, stan([])), /exit 255/);
  // Exit 0 means no issues, so output that says otherwise isn't understood.
  notMeasured("prettier", out(0, "resources/js/zz.ts\n"), /exit 0/);
  notMeasured("types", out(0, "a.ts(1,7): error TS2322: No.\n"), /exit 0/);
});

test("issues in the tests don't count", () => {
  const at = (file: string) => ({ file, what: "x" });
  assert.deepEqual(outsideTests([at("tests/a.ts"), at("phpunit.xml"), at("testsuite/a.ts"), at("src/tests/a.ts")], ["tests", "phpunit.xml"]), [at("testsuite/a.ts"), at("src/tests/a.ts")]);
});

test("only issues the starting code didn't have are counted", () => {
  const a = { file: "a.php", what: "x: old" }, b = { file: "a.php", what: "x: new" };
  assert.deepEqual(newIssues([a], [a, b]), [b]);
  assert.deepEqual(newIssues([a], [a, a]), [a], "a second one like it is new");
  assert.deepEqual(newIssues([a, a], [a]), [], "fixing one isn't a new issue");
  assert.deepEqual(newIssues([a], [{ ...a, file: "b.php" }]), [{ ...a, file: "b.php" }]);
});

const patch = (file: string, ...lines: string[]) =>
  `diff --git a/${file} b/${file}\nindex 1..2 100644\n--- a/${file}\n+++ b/${file}\n@@ -1,${lines.filter((l) => l[0] !== "+").length} +1,${lines.filter((l) => l[0] !== "-").length} @@ fn\n${lines.join("\n")}\n`;

test("the change's size counts source lines only, as a task's size does", () => {
  const text = patch("src/a.ts", " same", "-old", "+new", "+more", "--- looks like a header", "+++ so does this") + "\\ No newline at end of file\n" + patch("README.md", "+words") + patch("src/b.ts", "+x")
    + "diff --git a/src/i.png b/src/i.png\nnew file mode 100644\nindex 0..1\nGIT binary patch\nliteral 3\n+cm\n\nliteral 0\nHc\n\n";
  assert.equal(changeOf(Buffer.from(text), repo).lines, 6);
  assert.deepEqual(changeOf(Buffer.alloc(0), repo), { lines: 0, silenced: 0, settings: [] });
});

test("a file whose name git quotes is still read", () => {
  const text = 'diff --git "a/src/caf\\303\\251.ts" "b/src/caf\\303\\251.ts"\n--- "a/src/caf\\303\\251.ts"\n+++ "b/src/caf\\303\\251.ts"\n@@ -1 +1 @@\n-a\n+b\n';
  assert.equal(changeOf(Buffer.from(text), { ...repo, sourceMatch: ["src/café.ts"] }).lines, 2);
});

test("hunks that leave out a count of one are read", () => {
  assert.equal(changeOf(Buffer.from("diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n@@ -9,0 +10 @@\n+c\n"), repo).lines, 3);
  assert.equal(changeOf(Buffer.from("diff --git a/src/a.ts b/src/a.ts\n@@ -1 +0,0 @@\n-a\n"), repo).lines, 1);
  assert.equal(changeOf(Buffer.from("diff --git a/src/a.ts b/src/a.ts\n@@ -1,2 +1,2 @@\n-a\n-b\n\\ No newline at end of file\n+a\n+c\n"), repo).lines, 4);
});

test("warnings the change silences are counted, in every tool's way of doing it", () => {
  const n = (...lines: string[]) => changeOf(Buffer.from(patch("src/a.ts", ...lines)), repo).silenced;
  for (const l of ["// eslint-disable-next-line no-x", "/* eslint-disable */", "/* eslint no-x: off */", "// @ts-ignore", "// @ts-expect-error", "// @ts-nocheck", "<!-- @vue-ignore -->",
    "<!-- @vue-expect-error -->", "// prettier-ignore", "/** @phpstan-ignore-next-line */", "// @phpstan-ignore property.notFound", "// @php-cs-fixer-ignore no_x"]) assert.equal(n(`+${l}`), 1, l);
  assert.equal(n("+const a = 1; // the eslint config"), 0);
  assert.equal(n(" // @ts-ignore", "+x"), 0, "it was there already");
  assert.equal(n("-// @ts-ignore", "+  // @ts-ignore"), 0, "moved, not added");
  assert.equal(n("-// @ts-ignore"), 0, "removing one doesn't go below zero");
  assert.equal(changeOf(Buffer.from(patch("docs/a.md", "+use `// @ts-ignore`")), repo).silenced, 0, "docs only mention it");
});

test("changing a checker's settings is recorded", () => {
  const r = { ...repo, quality: { settings: ["pint.json", ".prettierrc"], checks: [] } };
  assert.deepEqual(changeOf(Buffer.from(patch("pint.json", "+{}") + patch("src/pint.json", "+{}")), r).settings, ["pint.json"]);
});

const m = (...what: string[]): Measured => ({ issues: what.map((w) => ({ file: "a", what: w })) });
const change = { lines: 20, silenced: 1, settings: [] };

test("a run's quality is what it added to the starting code", () => {
  const q = combine("h", { pint: m("x"), types: m(), eslint: { why: "crashed" } }, { pint: m("x", "y"), types: { why: "timed out" }, eslint: m("z"), phpstan: m("z") }, change, 10);
  assert.deepEqual(q, {
    inputs: "h", lines: 20, realLines: 10, silenced: 1, settings: [],
    checks: { pint: { added: 1, why: "" }, types: { added: null, why: "timed out" }, eslint: { added: null, why: "the starting code couldn't be measured: crashed" } },
  }, "a check the starting code doesn't have (phpstan) is left out");
  assert.deepEqual(combine("h", { pint: m() }, {}, change, 10).checks, { pint: { added: null, why: "it didn't run" } });
});

test("checks that gave no measurement of the starting code or the real change are named", () => {
  const real = (checks: Quality["checks"]): Quality => ({ inputs: "h", checks, silenced: 0, settings: [], lines: 1, realLines: 1 });
  assert.deepEqual(unmeasured({ before: { pint: m(), types: { why: "x" }, eslint: m("old") }, real: real({ pint: { added: 0, why: "" }, types: { added: null, why: "x" }, eslint: { added: null, why: "x" } }) }), ["eslint", "types"]);
  assert.deepEqual(unmeasured({ before: { pint: m("old") }, real: real({ pint: { added: 3, why: "" } }) }), [], "issues aren't a problem");
});

test("a setup's quality keeps what wasn't measured apart from zero", () => {
  const q = (added: number | null, lines: number, extra: Partial<Quality> = {}): Quality => ({ inputs: "h", lines, realLines: 10, silenced: 1, settings: [], checks: { pint: { added, why: "" } }, ...extra });
  const s = summarizeQuality([q(2, 10), q(0, 20), q(null, 90, { settings: ["pint.json"] })]);
  assert.deepEqual(s, { runs: 3, checks: { pint: { added: 2, measured: 2, notMeasured: 1 } }, silenced: 3, settingsChanged: 1, size: 2 });
  assert.equal(summarizeQuality([q(0, 20), q(0, 100), q(0, 10), q(0, 5)]).size, 1.5, "the middle of an even number");
  assert.equal(summarizeQuality([q(0, 10, { realLines: 0 })]).size, null);
});
