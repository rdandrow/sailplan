import { appendFileSync } from "node:fs";
import { checkInputs, leftOutOf, loadCheck, qualityInputs, saveCheck } from "./config.ts";
import { matchesAny } from "./classify.ts";
import { run } from "./exec.ts";
import { junitWhy, parseJunit } from "./junit.ts";
import { changeOf, combine, outsideTests, read } from "./quality.ts";
import { overlayTar, Sandbox, stopping, whole, writeLog } from "./sandbox.ts";
import type { CheckResult, Measurements, Quality, QualityCheck, RepoConfig, Task } from "./types.ts";

export type Graded = { prepared: boolean; applied: boolean; results: Map<string, boolean>; log: string };

const TEST_TIMEOUT = 15 * 60_000;
const QUALITY_TIMEOUT = 5 * 60_000;
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
const excluded = (repo: RepoConfig) => [...repo.overlay, ...repo.strip].flatMap((p) => [`:(exclude)${p}`]);

// Runs the PR's own tests on the starting code plus a patch. Always in a new sandbox,
// and with the tests put in afterwards, so nothing an agent did to its own copy of the
// tests or dependencies can affect its grade.
export const grade = (...args: Parameters<typeof gradeTree>): Promise<Graded> => whole(gradeTree(...args));

async function gradeTree(image: string, task: Task, repo: RepoConfig, patch: Buffer | null, logName: string): Promise<Graded> {
  const results = new Map<string, boolean>();
  let log = "";
  const box = await Sandbox.start(image, repo);
  try {
    if (patch && patch.length > 0) {
      await box.must("cat > /tmp/change.patch", { input: patch });
      const r = await box.sh("git apply --whitespace=nowarn /tmp/change.patch");
      if (r.code !== 0) return { prepared: false, applied: false, results, log: writeLog(logName, r.stderr) };
    }
    const overlay = await overlayTar(repo, task.solution);
    await box.must(`rm -rf -- ${repo.overlay.map(quote).join(" ")} && tar -x`, { input: overlay });

    for (const command of repo.prepare) {
      const r = await box.sh(command, { timeoutMs: TEST_TIMEOUT });
      log += `$ ${command}\n${r.stdout}${r.stderr}\n`;
      if (r.code !== 0) return { prepared: false, applied: true, results, log: writeLog(logName, log) };
    }
    for (const [i, t] of repo.tests.entries()) {
      const files = task.testFiles.filter((f) => matchesAny(f, [t.match]));
      if (files.length === 0) continue;
      const junit = `/tmp/junit-${i}.xml`;
      const command = t.command.replace("{junit}", junit).replace("{files}", () => files.map(quote).join(" "));
      const r = await box.sh(command, { timeoutMs: TEST_TIMEOUT });
      log += `$ ${command}\n${r.stdout}${r.stderr}\n`;
      // No report means the runner itself stopped, so none of its tests passed.
      const xml = await box.sh(`cat ${junit}`);
      const found = xml.code === 0 ? parseJunit(xml.stdout.toString()) : null;
      for (const [name, passed] of found ?? []) results.set(name, passed);
      log += `${resultsNote(found, whatFailedSaid(xml.code === 0 ? xml.stdout.toString() : ""))}\n`;
    }
    return { prepared: true, applied: true, results, log: writeLog(logName, log) };
  } finally {
    await box.close();
  }
}

// What the failed tests said, for the log only: reading it must never cost a run its grade.
function whatFailedSaid(xml: string): Map<string, string[]> {
  try { return junitWhy(xml); } catch { return new Map(); }
}

// What one test command's results file held, for the grading log: each test that didn't
// pass, and under it what it said (why, from junitWhy). What a runner prints can't be relied
// on for it: Vitest's JUnit reporter prints only that the file was written, so a failure
// there could be judged only by grading the run again.
export function resultsNote(results: ReadonlyMap<string, boolean> | null, why: ReadonlyMap<string, string[]> = new Map()): string {
  if (!results) return "No results file: the runner stopped before it wrote one, so none of its tests passed.\n";
  const failed = [...results].filter(([, passed]) => !passed).map(([name]) => name).sort();
  const said = (n: string) => (why.get(n) ?? []).map((line) => `      ${line}\n`).join("");
  return `Results file: ${results.size} tests, ${failed.length} failed or skipped${failed.length ? ":" : "."}\n${failed.map((n) => `  ${n}\n${said(n)}`).join("")}`;
}

// Runs the repo's quality checks on the starting code, plus a patch if there is one. In a
// sandbox of its own, so no check can affect a grade. The tests are the starting code's, and
// issues in them don't count: an agent's edits to tests are left out of its patch, so an old
// test may not match the new code.
export const measureTree = (...args: Parameters<typeof measure>): Promise<Measurements> => whole(measure(...args));

async function measure(image: string, repo: RepoConfig, patch: Buffer | null, logName: string): Promise<Measurements> {
  const found: Measurements = {};
  let log = "";
  const box = await Sandbox.start(image, repo);
  try {
    // Before the patch, so a change can't add or remove a check.
    const checks: QualityCheck[] = [];
    for (const c of repo.quality.checks) if ((await box.sh(`test -e ${quote(c.needs)}`)).code === 0) checks.push(c);
    const none = (why: string) => Object.fromEntries(checks.map((c) => [c.tool, { why }])) as Measurements;
    if (patch && patch.length > 0) {
      await box.must("cat > /tmp/change.patch", { input: patch });
      if ((await box.sh("git apply --whitespace=nowarn /tmp/change.patch")).code !== 0) return none("the change doesn't apply");
    }
    // The build writes files that the type check needs.
    for (const command of repo.prepare) {
      const r = await box.sh(command, { timeoutMs: TEST_TIMEOUT });
      log += `$ ${command}\n${r.stdout}${r.stderr}\n`;
      if (r.code !== 0) return none("the code doesn't build");
    }
    for (const s of repo.quality.settings.map(quote))
      await box.must(`rm -rf -- ${s} && if git cat-file -e HEAD:${s} 2>/dev/null; then git checkout -q HEAD -- ${s}; fi`);
    for (const c of checks) {
      const r = await box.sh(c.command, { timeoutMs: QUALITY_TIMEOUT });
      log += `$ ${c.command}\n(exit ${r.code})\n${r.stdout}${r.stderr}\n`;
      const m = read(c.tool, r);
      found[c.tool] = "issues" in m ? { issues: outsideTests(m.issues, repo.overlay) } : m;
    }
    return found;
  } finally {
    await box.close();
    writeLog(logName, log);
  }
}

// What a change added to the starting code's issues, which its check measured. Throws only
// when the tool is stopped: a check that breaks must not cost a run its result.
export async function measureQuality(image: string, task: Task, repo: RepoConfig, before: Measurements, patch: Buffer, realLines: number, logName: string): Promise<Quality> {
  const tried = await measureTree(image, repo, patch, logName).catch((e: unknown) => {
    if (stopping()) throw e;
    const why = `the sandbox broke: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`;
    return Object.fromEntries(repo.quality.checks.map((c) => [c.tool, { why }])) as Measurements;
  });
  return combine(qualityInputs(task, repo), before, tried, changeOf(patch, repo), realLines);
}

// The same for both patches, whatever the owner's git settings: their sizes are compared.
const DIFF = ["--binary", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", "--diff-algorithm=myers", "--find-renames", "--unified=3"];

export async function solutionPatch(task: Task, repo: RepoConfig): Promise<Buffer> {
  return run("git", ["-C", repo.path, "diff", ...DIFF, task.base, task.solution, "--", ".", ...excluded(repo)]);
}

// The agent's changes since the starting commit, without its edits to the tests.
export async function agentPatch(box: Sandbox, repo: RepoConfig): Promise<Buffer> {
  const paths = [".", ...excluded(repo)].map(quote).join(" ");
  return box.must(`git add -A && git diff --cached ${DIFF.join(" ")} "$(git rev-list --max-parents=0 HEAD | tail -1)" -- ${paths}`);
}

// Sorts the tests by what they did before and after the real change. Each state is run
// twice, and the two runs must agree on every test that would be graded (one the real
// change doesn't pass never is): one that passes in only one of them
// would fail good work now and then, and a run that broke (a service that wasn't up) would
// look like many such tests. So any disagreement rejects the check, and the owner checks
// again or names the test in the repo's leaveOut. Dropping it here instead wouldn't last: the
// next check would probably put it back. leaveOut: this task's tests that grading ignores.
export function compare(before: [Graded, Graded], [first, second]: [Graded, Graded], leaveOut: string[] = []): Omit<CheckResult, "inputs"> {
  const names = new Set([...first.results.keys(), ...second.results.keys()]);
  const passed = (g: Graded, n: string) => g.results.get(n) === true;
  // A run that didn't get as far as its tests has no results, which isn't a disagreement. It
  // rejects the check by itself, and the other state's two runs can still disagree.
  const ran = (...runs: Graded[]) => runs.every((g) => g.applied && g.prepared);
  const [ranBefore, ranAfter] = [ran(...before), ran(first, second)];
  const failToPass: string[] = [], passToPass: string[] = [], unstable: string[] = [], leftOut: string[] = [];
  for (const n of [...names].sort()) {
    const [a, b] = [passed(first, n), passed(second, n)];
    const [c, d] = [passed(before[0], n), passed(before[1], n)];
    if (leaveOut.includes(n)) leftOut.push(n);
    else if ((ranAfter && a !== b) || (ranBefore && (a || b) && c !== d)) unstable.push(n);
    else if (a && b && c === d) (c ? passToPass : failToPass).push(n);
  }
  const reason =
    !before[0].prepared || !before[1].prepared ? "the starting code doesn't build, so this environment doesn't suit it"
    : !first.applied || !second.applied ? "the real change doesn't apply"
    : !first.prepared || !second.prepared ? "the real change doesn't build here"
    : unstable.length > 0 ? `${unstable.length} of its tests passed in one run and not the other (${unstable.slice(0, 3).join(", ")}${unstable.length > 3 ? ", ..." : ""}): check it again, and name in the repo's leaveOut any test that does this on code that's right`
    : failToPass.length + passToPass.length === 0 ? "none of its tests pass here, even with the real change"
    : failToPass.length === 0 ? "every test already passes without the change, so they can't tell a solution from nothing"
    : "";
  return { ok: reason === "", reason, failToPass, passToPass, unstable, leftOut };
}

// A check's test runs: the starting code twice, then the real change twice. tests: grade,
// or a stand-in for it in the unit tests.
export async function checkTests(task: Task, repo: RepoConfig, patch: Buffer, say: (s: string) => void, tests: (patch: Buffer | null, logName: string) => Promise<Graded>): Promise<Omit<CheckResult, "inputs">> {
  const runs: Graded[] = [];
  for (const [what, name, p] of [["without the change", "before", null], ["with the real change", "after", patch]] as const) {
    for (const i of [1, 2]) {
      say(`tests ${what} (${i} of 2)`);
      runs.push(await tests(p, `${task.repo}-${task.id}-${name}-${i}.log`));
    }
  }
  const named = leftOutOf(task, repo);
  const result = compare([runs[0]!, runs[1]!], [runs[2]!, runs[3]!], named);
  // A mistyped test name, or a test this task's commit doesn't have yet.
  for (const n of named.filter((n) => !result.leftOut.includes(n))) say(`note: leaveOut names a test that isn't among this task's tests, so nothing is left out for it: ${n}`);
  return result;
}

// The tests that disagreed in an earlier check of this task and agree in this one. They
// stay on record, since checking again until the runs agree doesn't make a test steady,
// until leaveOut names them or the owner deletes the task's check.json.
export function earlierUnstable(earlier: CheckResult | undefined, now: Pick<CheckResult, "unstable" | "leftOut">): string[] {
  const seen = new Set([...(earlier?.unstable ?? []), ...(earlier?.unstableEarlier ?? [])]);
  return [...seen].filter((n) => !now.unstable.includes(n) && !now.leftOut.includes(n)).sort();
}

// Saves a check, with the tests that disagreed in earlier ones. Returns a warning about those
// that it still grades, or "".
export function recordCheck(task: Task, now: CheckResult): string {
  const unstableEarlier = earlierUnstable(loadCheck(task), now);
  saveCheck(task, { ...now, unstableEarlier });
  const graded = unstableEarlier.filter((n) => now.failToPass.includes(n) || now.passToPass.includes(n));
  if (graded.length === 0) return "";
  return `Warning: ${graded.length} of its graded tests disagreed in an earlier check (${graded.slice(0, 3).join(", ")}${graded.length > 3 ? ", ..." : ""}). Name in the repo's leaveOut any that fails on code that's right. If a broken run caused it, delete the task's check.json and check again. Until then, check.json lists them.`;
}

// Free: runs the tests with and without the real change, and calls no model.
export async function checkTask(image: string, task: Task, repo: RepoConfig, say: (s: string) => void): Promise<CheckResult> {
  const patch = await solutionPatch(task, repo);
  const result = { inputs: checkInputs(task, repo), ...(await checkTests(task, repo, patch, say, (p, logName) => grade(image, task, repo, p, logName))) };
  if (!result.ok) return result;
  say("quality checks without the change");
  const issues = await measureTree(image, repo, null, `${task.repo}-${task.id}-quality-before.log`);
  say("quality checks with the real change");
  const real = await measureQuality(image, task, repo, issues, patch, changeOf(patch, repo).lines, `${task.repo}-${task.id}-quality-after.log`);
  return { ...result, quality: { before: issues, real } };
}

// broke: the required tests that passed before the change and don't now. failed: every
// required test that didn't pass, marked when it gave no result at all (its file didn't load,
// or the runner stopped). Empty when the tests never ran.
export type Score = { passed: number; total: number; broke: string[]; failed: string[]; reason: string };

export function score(check: CheckResult, graded: Graded): Score {
  const required = [...check.failToPass, ...check.passToPass];
  const passed = required.filter((n) => graded.results.get(n) === true).length;
  const broke = check.passToPass.filter((n) => graded.results.get(n) !== true);
  const ran = graded.applied && graded.prepared;
  const failed = !ran ? [] : required.filter((n) => graded.results.get(n) !== true).sort().map((n) => (graded.results.has(n) ? n : `${n} (no result)`));
  const reason =
    !graded.applied ? "its patch doesn't apply"
    : !graded.prepared ? "its code doesn't build"
    : passed === required.length ? "all required tests pass"
    : `${failCount(required.length - passed, required.length, broke.length)}: ${failed.slice(0, 3).join(", ")}${failed.length > 3 ? ", ..." : ""}`;
  return { passed, total: required.length, broke, failed, reason };
}

const failCount = (failed: number, total: number, broke: number) => `${failed} of ${total} required tests fail${broke ? `, ${broke} of which passed before` : ""}`;

// Adds the grade to a run's grading log, with every required test that failed by name. A log
// that can't be written must not cost a run its grade, so it never throws.
export function noteScore(logPath: string, s: Score): void {
  try {
    appendFileSync(logPath, s.failed.length ? `\n${failCount(s.failed.length, s.total, s.broke.length)}:\n${s.failed.map((n) => `  ${n}\n`).join("")}` : `\n${s.reason}\n`);
  } catch { /* the grade is still recorded */ }
}

// Whether a person without the hidden tests would see that this graded attempt failed: it
// doesn't build, or it broke a test they had. existing: the test files in the starting
// code. A PR's tests can include ones that passed before it but that it added itself, and
// nobody had those. A new test in a file that already existed still counts. A test with no
// result doesn't: the hidden tests replace whole files, so one of them may have stopped it. That
// misses an agent that breaks the tests so badly that they can't load.
export function visibleFailure(graded: Graded, s: Score, existing: ReadonlySet<string>): boolean {
  if (!graded.applied) return false;
  return !graded.prepared || s.broke.some((name) => graded.results.get(name) === false && existing.has(name.split("::")[0]!));
}

// The files under the overlay paths (the tests) in the starting code.
export async function existingTests(task: Task, repo: RepoConfig): Promise<Set<string>> {
  const out = await run("git", ["-C", repo.path, "ls-tree", "-r", "-z", "--name-only", task.base, "--", ...repo.overlay]);
  return new Set(out.toString().split("\0").filter(Boolean));
}
