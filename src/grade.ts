import { mkdirSync } from "node:fs";
import { at, checkInputs } from "./config.ts";
import { matchesAny } from "./classify.ts";
import { run } from "./exec.ts";
import { parseJunit } from "./junit.ts";
import { overlayTar, Sandbox, writeLog } from "./sandbox.ts";
import type { CheckResult, RepoConfig, Task } from "./types.ts";

export type Graded = { prepared: boolean; applied: boolean; results: Map<string, boolean>; log: string };

const TEST_TIMEOUT = 15 * 60_000;
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
const excluded = (repo: RepoConfig) => [...repo.overlay, ...repo.strip].flatMap((p) => [`:(exclude)${p}`]);

// Runs the PR's own tests on the starting code plus a patch. Always in a new sandbox,
// and with the tests put in afterwards, so nothing an agent did to its own copy of the
// tests or dependencies can affect its grade.
export async function grade(image: string, task: Task, repo: RepoConfig, patch: Buffer | null, logName: string): Promise<Graded> {
  mkdirSync(at("work", "logs"), { recursive: true });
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
      if (xml.code === 0) for (const [name, passed] of parseJunit(xml.stdout.toString())) results.set(name, passed);
    }
    return { prepared: true, applied: true, results, log: writeLog(logName, log) };
  } finally {
    await box.close();
  }
}

export async function solutionPatch(task: Task, repo: RepoConfig): Promise<Buffer> {
  return run("git", ["-C", repo.path, "diff", "--binary", "--no-color", "--no-ext-diff", task.base, task.solution, "--", ".", ...excluded(repo)]);
}

// The agent's changes since the starting commit, without its edits to the tests.
export async function agentPatch(box: Sandbox, repo: RepoConfig): Promise<Buffer> {
  const paths = [".", ...excluded(repo)].map(quote).join(" ");
  return box.must(`git add -A && git diff --cached --binary --no-color --no-ext-diff "$(git rev-list --max-parents=0 HEAD | tail -1)" -- ${paths}`);
}

// Sorts the tests by what they did before and after the real change.
export function compare(before: Graded, first: Graded, second: Graded): Omit<CheckResult, "inputs"> {
  const names = new Set([...first.results.keys(), ...second.results.keys()]);
  const stable: string[] = [], unstable: string[] = [];
  for (const n of names) {
    const [a, b] = [first.results.get(n) ?? false, second.results.get(n) ?? false];
    if (a && b) stable.push(n);
    else if (a || b) unstable.push(n);
  }
  const passedBefore = (n: string) => before.results.get(n) === true;
  const failToPass = stable.filter((n) => !passedBefore(n)).sort();
  const passToPass = stable.filter(passedBefore).sort();
  const reason =
    !before.prepared ? "the starting code doesn't build, so this environment doesn't suit it"
    : !first.applied || !second.applied ? "the real change doesn't apply"
    : !first.prepared || !second.prepared ? "the real change doesn't build here"
    : stable.length === 0 ? "none of its tests pass here, even with the real change"
    : failToPass.length === 0 ? "every test already passes without the change, so they can't tell a solution from nothing"
    : "";
  return { ok: reason === "", reason, failToPass, passToPass, unstable: unstable.sort() };
}

// Free: runs the tests with and without the real change, and calls no model.
export async function checkTask(image: string, task: Task, repo: RepoConfig, say: (s: string) => void): Promise<CheckResult> {
  const patch = await solutionPatch(task, repo);
  say("tests without the change");
  const before = await grade(image, task, repo, null, `${task.repo}-${task.id}-before.log`);
  say("tests with the real change (1 of 2)");
  const first = await grade(image, task, repo, patch, `${task.repo}-${task.id}-after-1.log`);
  say("tests with the real change (2 of 2)");
  const second = await grade(image, task, repo, patch, `${task.repo}-${task.id}-after-2.log`);
  return { inputs: checkInputs(task, repo), ...compare(before, first, second) };
}

export function score(check: CheckResult, graded: Graded): { passed: number; total: number; reason: string } {
  const required = [...check.failToPass, ...check.passToPass];
  const passed = required.filter((n) => graded.results.get(n) === true).length;
  const broke = check.passToPass.filter((n) => graded.results.get(n) !== true).length;
  const reason =
    !graded.applied ? "its patch doesn't apply"
    : !graded.prepared ? "its code doesn't build"
    : passed === required.length ? "all required tests pass"
    : `${required.length - passed} of ${required.length} required tests fail${broke ? `, ${broke} of which passed before` : ""}`;
  return { passed, total: required.length, reason };
}
