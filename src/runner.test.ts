import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import type { RunRecord } from "./types.ts";

// A throwaway project, set before config.ts is loaded.
const root = mkdtempSync(join(tmpdir(), "sailplan-test-"));
process.env["SAILPLAN_ROOT"] = root;
after(() => rmSync(root, { recursive: true, force: true }));
const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };

const { record, repo: baseRepo, setups, task } = await import("./fixtures.ts");
const config = await import("./config.ts");
const { mine } = await import("./mine.ts");
const { exportCommit, overlayTar } = await import("./sandbox.ts");
const { existingTests, recordCheck, solutionPatch } = await import("./grade.ts");
const { notReady, pending, runAll, worstCase } = await import("./runner.ts");

const repo = { ...baseRepo, path: join(root, "app") };
put("config/repos/app.Dockerfile", "FROM scratch\n");
config.saveTask(task, "Do it\n");
const agents = setups.setups.slice(0, 2);

const quality = (inputs: string) => ({ inputs, checks: {}, silenced: 0, settings: [], lines: 1, realLines: 1 });

test("a task runs only once it is checked, unchanged since, and reviewed", () => {
  assert.match(notReady(task, repo)!, /hasn't been checked/);
  const good = { inputs: config.checkInputs(task, repo), ok: true, reason: "", failToPass: ["a"], passToPass: [], unstable: [], leftOut: [], quality: { before: {}, real: quality(config.qualityInputs(task, repo)) } };
  config.saveCheck(task, good);
  assert.equal(notReady(task, repo), null);
  const leavingOut = (...leaveOut: string[]) => config.checkInputs(task, { ...repo, leaveOut });
  assert.notEqual(leavingOut("tests/a.test.js::x"), good.inputs, "leaving a test out changes the grade, so the check runs again");
  assert.deepEqual(config.leftOutNowhere({ ...repo, leaveOut: ["tests/a.test.js::x", "tests/A.test.js::x", "tests/other.test.js::y"] }, [task]), ["tests/A.test.js::x", "tests/other.test.js::y"], "a name whose file no task tests does nothing, so it's reported");
  assert.equal(leavingOut("tests/other.test.js::x"), good.inputs, "a test left out of another task's files changes nothing here, so results that were paid for stay");
  assert.equal(leavingOut("tests/a.test.js::x", "tests/a.test.js::y"), leavingOut("tests/a.test.js::y", "tests/other.test.js::x", "tests/a.test.js::x"), "the order doesn't matter");
  assert.match(notReady({ ...task, instruction: "draft" }, repo)!, /draft/);
  assert.match(notReady(task, { ...repo, prepare: ["make"] })!, /changed since/);
  const { quality: _, ...old } = good;
  config.saveCheck(task, old);
  assert.match(notReady(task, repo)!, /quality measured again/, "checked before quality was measured");
  config.saveCheck(task, good);
  config.saveCheck(task, { ...good, quality: { ...good.quality, before: { phpstan: { why: "timed out" } } } });
  assert.match(notReady(task, repo)!, /couldn't be measured: phpstan/);
  config.saveCheck(task, good);
  const other = { ...repo, quality: { settings: ["pint.json"], checks: [] } };
  assert.match(notReady(task, other)!, /quality measured again/);
  assert.equal(config.taskHash(task, other), config.taskHash(task, repo), "changing a quality check doesn't set paid results aside");
  config.saveCheck(task, { ...good, ok: false, reason: "no" });
  assert.match(notReady(task, repo)!, /failed its check/);
  config.saveCheck(task, good);
});

test("finished runs are skipped, but broken or outdated ones are run again", () => {
  const same = { taskHash: config.taskHash(task, repo), setupHash: config.setupHash(agents[0]!, setups) };
  const left = (done: RunRecord[], c = setups) => pending([task], agents, 1, done, c, repo).map((t) => t.setup.name);
  assert.deepEqual(left([record(same)]), ["strong"]);
  assert.deepEqual(left([record({ ...same, outcome: "error" })]), ["cheap", "strong"]);
  assert.deepEqual(left([record({ ...same, taskHash: "old" })]), ["cheap", "strong"]);
  assert.deepEqual(left([record(same)], { ...setups, claudeCodeVersion: "9.9.9" }), ["cheap", "strong"]);
  assert.equal(pending([task], agents, 3, [record(same)], setups, repo).length, 5);
});

const trials = pending([task], agents, 5, [], setups, repo);
const runWith = async (results: Partial<RunRecord>[], maxUsd: number) => {
  const saved: RunRecord[] = [];
  const r = await runAll(trials, repo, setups, maxUsd, () => {}, async () => record(results[saved.length % results.length]!), (x) => saved.push(x));
  return { ...r, saved: saved.length };
};

test("spending never passes the limit, even if every run costs its cap", async () => {
  assert.equal(worstCase(trials, setups), 50);
  const r = await runWith([{ costUsd: 5 }], 12);
  assert.deepEqual([r.ran, r.spent, r.saved], [2, 10, 2]);
  assert.match(r.stopped!, /\$12 limit/);
  assert.equal((await runWith([{ costUsd: 5 }], 4)).ran, 0);
});

test("a graded run is saved before its quality is measured, and then counts once", async () => {
  const graded = record({ costUsd: 5 });
  const lines: RunRecord[] = [];
  const stop = runAll(trials.slice(0, 1), repo, setups, 5, () => {}, async (_t, _r, _c, _e, save) => { save!(graded); throw new Error("stopped"); }, (r) => lines.push(r));
  await assert.rejects(stop, /stopped/);
  assert.deepEqual(lines, [graded], "stopping while it's measured loses nothing");

  config.appendRun(graded);
  config.appendRun(record({ costUsd: 5, task: "pr-2" }));
  config.appendRun({ ...graded, quality: quality("h") });
  const runs = config.loadRuns();
  assert.deepEqual(runs.map((r) => [r.task, r.quality?.inputs]), [["pr-1", "h"], ["pr-2", undefined]]);
  rmSync(join(root, "data/runs.jsonl"));
});

test("a patch is written the same way whatever the owner's git settings", async () => {
  const dir = join(root, "diffs");
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@localhost", ...args]).toString().trim();
  put("diffs/a.txt", Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n"));
  // Moved lines that the patience algorithm matches differently.
  put("diffs/c.txt", "x\nx\nonly\n");
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "one");
  const base = git("rev-parse", "HEAD");
  git("mv", "a.txt", "b.txt"); put("diffs/b.txt", readFileSync(join(dir, "b.txt"), "utf8").replace("line 9", "line nine")); put("diffs/c.txt", "only\nx\nx\n"); git("commit", "-qam", "two");
  const patch = () => solutionPatch({ ...task, base, solution: "HEAD" }, { ...repo, path: dir });
  const plain = (await patch()).toString();
  assert.match(plain, /^diff --git a\/a\.txt b\/b\.txt\nsimilarity/);
  for (const [k, v] of [["noprefix", "true"], ["renames", "false"], ["context", "9"], ["algorithm", "patience"]] as const) git("config", `diff.${k}`, v);
  assert.equal((await patch()).toString(), plain);
});

test("three broken runs in a row stop everything", async () => {
  const r = await runWith([{ outcome: "error", costUsd: 0 }], 100);
  assert.equal(r.ran, 3);
  const [broke, fine] = [{ outcome: "error", costUsd: 0 }, { outcome: "fail", costUsd: 0 }] as const;
  assert.equal((await runWith([broke, fine, fine], 100)).stopped, null);
});

test("a setup that always breaks stops the run, even when the others work", async () => {
  // The setups take turns, so there are never two broken runs in a row overall.
  const r = await runWith([{ outcome: "error", costUsd: 0 }, { outcome: "pass", costUsd: 0 }], 100);
  assert.equal(r.ran, 5);
  assert.match(r.stopped!, /three runs in a row with \S+ broke/);
  // A good run in between starts that setup's count again.
  const [broke, fine] = [{ outcome: "error", costUsd: 0 }, { outcome: "pass", costUsd: 0 }] as const;
  assert.equal((await runWith([broke, fine, broke, fine, fine, fine, broke, fine, broke, fine], 100)).stopped, null);
});

test("merged PRs become candidates, with a reason for each one left out", async () => {
  mkdirSync(repo.path);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo.path, "-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { stdio: "pipe" }).toString();
  git("init", "-q", "-b", "main");
  put("app/README.md", "x"); git("add", "-A"); git("commit", "-qm", "start");
  const pr = (n: number, branch: string, files: Record<string, string>) => {
    git("switch", "-qc", branch);
    for (const [f, text] of Object.entries(files)) put(`app/${f}`, text);
    git("add", "-A"); git("commit", "-qm", "work"); git("switch", "-q", "main");
    git("merge", "-q", "--no-ff", branch, "-m", `Merge pull request #${n} from someone/${branch}`, "-m", `Title ${n}`);
  };
  pr(1, "fix/login", { "src/api/a.js": "1\n2\n", "tests/a.test.js": "t" });
  pr(2, "docs", { "README.md": "y" });
  pr(3, "feat/untested", { "src/ui/b.js": "1" });
  pr(4, "feat/deps", { "src/ui/c.js": "1", "tests/c.test.js": "t", "package-lock.json": "{}" });
  pr(5, "feat/big", { "src/ui/d.js": "x\n".repeat(1501), "tests/d.test.js": "t" });
  put("app/src/ui/e.js", "1"); put("app/tests/e.test.js", "t"); git("add", "-A"); git("commit", "-qm", "Squashed change (#6)");

  const found = await mine(repo);
  assert.deepEqual(found.map((c) => [c.task.pr, c.problem]), [
    [6, null], [5, "too big (1501 lines)"], [4, "changes package-lock.json"], [3, "changes no tests"], [2, "changes no source files"], [1, null],
  ]);
  const first = found.at(-1)!.task;
  assert.deepEqual([first.title, first.type, first.size, first.layer, first.testFiles], ["Title 1", "bugfix", "S", "backend", ["tests/a.test.js"]]);
  assert.equal(found[0]!.task.title, "Squashed change");
});

test("only test files in the starting code count as ones a person had", async () => {
  const git = (...args: string[]) => execFileSync("git", ["-C", repo.path, ...args], { stdio: "pipe" }).toString().trim();
  const base = git("rev-parse", ":/Title 4"); // after PRs 1 and 4, and before 5
  assert.deepEqual([...await existingTests({ ...task, base }, repo)], ["tests/a.test.js", "tests/c.test.js"]);
});

test("an exported commit has every file, and leaves the repo alone", async () => {
  const git = (...args: string[]) => execFileSync("git", ["-C", repo.path, "-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { stdio: "pipe" }).toString();
  put("app/.gitattributes", "README.md export-ignore\ntests export-ignore\n");
  git("add", "-A"); git("commit", "-qm", "attributes");
  put("app/README.md", "edited, not committed");
  const before = git("status", "--porcelain");
  const out = mkdtempSync(join(root, "out-"));
  await exportCommit(repo, "HEAD", out);
  assert.equal(readFileSync(join(out, "README.md"), "utf8"), "y");
  assert.ok(existsSync(join(out, "tests", "a.test.js")));
  assert.equal(git("status", "--porcelain"), before);

  const names = execFileSync("tar", ["-t"], { input: await overlayTar({ ...repo, overlay: ["tests", "missing.xml"] }, "HEAD") }).toString();
  assert.match(names, /tests\/a\.test\.js/);
  assert.doesNotMatch(names, /\._|missing/);
});

test("a check is saved with the tests that disagreed before, and warns only about those still graded", () => {
  const t = { ...task, id: "pr-recorded" };
  config.saveTask(t, "Do it\n");
  const check = (unstable: string[], passToPass: string[]) => ({ inputs: "", ok: unstable.length === 0, reason: "", failToPass: ["new"], passToPass, unstable, leftOut: [] });
  assert.equal(recordCheck(t, check(["flaky", "gone"], [])), "", "one that disagrees now is in the rejection");
  assert.deepEqual(config.loadCheck(t)!.unstableEarlier, []);
  // gone now fails every time, or its file isn't tested any more.
  assert.match(recordCheck(t, check([], ["flaky", "old"])), /^Warning: 1 of its graded tests disagreed in an earlier check \(flaky\)\..*leaveOut.*delete the task's check\.json/);
  assert.deepEqual(config.loadCheck(t)!.unstableEarlier, ["flaky", "gone"], "both stay on record");
  assert.equal(recordCheck(t, check([], ["old"])), "", "neither is graded");
  assert.match(recordCheck(t, check([], ["flaky", "gone", "old"])), /^Warning: 2 of .*\(flaky, gone\)/, "graded again, so it warns again");
  assert.match(recordCheck(t, { ...check([], []), failToPass: ["flaky"] }), /^Warning: 1 of .*\(flaky\)/, "a test that proves the change counts too");
  rmSync(config.taskDir(t.repo, t.id), { recursive: true });
});

test("check and tasks say when a left-out name is in a file that no task tests", () => {
  put("config/setups.yaml", JSON.stringify(setups));
  put("config/repos/app.yaml", JSON.stringify({ ...repo, leaveOut: ["tests/mistyped.test.js::x"] }));
  // check stops at the unknown task, before it needs Docker.
  for (const args of [["tasks"], ["check", "--task", "pr-none"]]) {
    const r = spawnSync(process.execPath, [join(import.meta.dirname, "cli.ts"), ...args, "--repo", "app"], { encoding: "utf8", env: { ...process.env, SAILPLAN_ROOT: root } });
    assert.match(r.stdout, /Warning: leaveOut names a test in a file that no task tests, so it does nothing: tests\/mistyped\.test\.js::x/, args[0] + r.stderr);
  }
});

test("bad config is refused with the file and the problem", () => {
  const write = (extra: string) => put("config/setups.yaml", `claudeCodeVersion: "1.2.3"\ndefault: a\nperRunCapUsd: 5\ntimeoutMinutes: 1\nmarginPoints: 10\nminTasks: 8\nsetups:\n  - { name: a, agent: claude-code, model: m, enabled: true }\n${extra}`);
  write("");
  assert.equal(config.loadSetups().setups.length, 1);
  write("  - { name: a, agent: claude-code, model: m, enabled: true }\n");
  assert.throws(() => config.loadSetups(), /two setups are named a/);
  write("  - { name: b, agent: claude-code, enabled: true }\n");
  assert.throws(() => config.loadSetups(), /b: needs agent/);
  assert.throws(() => config.loadRepo("../x"), /isn't a valid repo name/);

  const repoFile = (extra: string) => put("config/repos/app.yaml", `name: app\npath: app\nbranch: main\ndockerfile: app.Dockerfile\n${["overlay", "strip", "lockfiles", "sourceMatch", "backendMatch", "frontendMatch", "services", "prepare", "tests"].filter((k) => !extra.startsWith(`${k}:`)).map((k) => `${k}: []`).join("\n")}\n${extra}`);
  repoFile("");
  assert.deepEqual(config.loadRepo("app").quality, { settings: [], checks: [] });
  assert.deepEqual(config.loadRepo("app").leaveOut, []);
  const leaveOut = (name: string) => repoFile(`tests: [{ match: "tests/**/*.php", command: x }]\nleaveOut: ['${name}']\n`);
  leaveOut("tests/a.php::it works");
  assert.deepEqual(config.loadRepo("app").leaveOut, ["tests/a.php::it works"]);
  for (const name of ["it works", "tests/a.php", "tests.a.Suite::it works", "src/a.php::it works"]) {
    leaveOut(name);
    assert.throws(() => config.loadRepo("app"), /leaveOut: ".*" must be file::test, with a file that one of the tests' patterns matches/, name);
  }
  const checks = (...c: string[]) => repoFile(`quality: { settings: [pint.json], checks: [${c.join(", ")}] }\n`);
  checks("{ tool: pint, needs: a, command: x }");
  assert.equal(config.loadRepo("app").quality.checks.length, 1);
  checks("{ tool: rubocop, needs: a, command: x }");
  assert.throws(() => config.loadRepo("app"), /tool must be one of pint/);
  checks("{ tool: pint, needs: ../a, command: x }");
  assert.throws(() => config.loadRepo("app"), /pint needs a command, and a plain path/);
  checks("{ tool: pint, needs: a }");
  assert.throws(() => config.loadRepo("app"), /pint needs a command/);
  checks("{ tool: pint, needs: a, command: x }", "{ tool: pint, needs: a, command: y }");
  assert.throws(() => config.loadRepo("app"), /lists a tool twice/);
  repoFile("leaveOut: a test\n");
  assert.throws(() => config.loadRepo("app"), /leaveOut must list test names/);
  repoFile("leaveOut: ['']\n");
  assert.throws(() => config.loadRepo("app"), /leaveOut must list test names/);
  repoFile("quality: { settings: [../x], checks: [] }\n");
  assert.throws(() => config.loadRepo("app"), /quality.settings must list plain paths/);
});

test("the proxy refuses any host that isn't on its list", async () => {
  const child = spawn(process.execPath, [join(import.meta.dirname, "proxy.mjs"), "api.example.test"], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((r) => child.stdout.once("data", r));
    const connect = (path: string) => new Promise<number>((done, fail) => {
      http.request({ host: "127.0.0.1", port: 8080, method: "CONNECT", path }).on("connect", (res, s) => { s.destroy(); done(res.statusCode!); }).on("error", fail).end();
    });
    assert.equal(await connect("github.com:443"), 403);
    assert.equal(await connect("api.example.test:22"), 403);
    assert.equal(await connect("api.example.test.evil.test:443"), 403);
  } finally {
    child.kill();
  }
});
