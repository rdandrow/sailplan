import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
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
const { notNeeded, notReady, pending, runAll, worstCase } = await import("./runner.ts");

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

test("runs go try by try, or task by task when they may stop early", () => {
  const two = [task, { ...task, id: "pr-2" }];
  config.saveTask(two[1]!, "Do it\n");
  const order = (tasksFirst: boolean) => pending(two, agents, 2, [], setups, repo, tasksFirst).map((t) => `${t.task.id} ${t.setup.name} ${t.repeat}`);
  // Every task once before any task twice: a run that's cut short has each task once.
  assert.deepEqual(order(false).slice(0, 4), ["pr-1 cheap 1", "pr-1 strong 1", "pr-2 cheap 1", "pr-2 strong 1"]);
  // A look counts only tasks with every try finished, so each task is finished before the next.
  assert.deepEqual(order(true).slice(0, 4), ["pr-1 cheap 1", "pr-1 strong 1", "pr-1 cheap 2", "pr-1 strong 2"]);
  assert.deepEqual(order(true).toSorted(), order(false).toSorted());
  rmSync(config.taskDir("app", "pr-2"), { recursive: true });
});

const trials = pending([task], agents, 5, [], setups, repo);
const runWith = async (results: Partial<RunRecord>[], maxUsd: number) => {
  const saved: RunRecord[] = [];
  const r = await runAll(trials, repo, setups, maxUsd, () => {}, async () => record(results[saved.length % results.length]!), (x) => saved.push(x));
  return { ...r, saved: saved.length };
};

test("stopping early, a run is needed only while a comparison can still use it", () => {
  const [cheap, strong, kit] = [agents[0]!, agents[1]!, { ...agents[1]!, name: "kit" }];
  const old = { ...task, id: "pr-0" };
  // The kit can't run a task older than its plugins.
  const cantRun = (s: { name: string }, t: { id: string }) => (s.name === "kit" && t.id === "pr-0" ? "it's older than the plugins" : null);
  const why = (setup: typeof cheap, t: typeof task, done: [string, string][]) => notNeeded({ task: t, setup, repeat: 1 }, cheap, [strong, kit], new Map(done), repo, cantRun);
  assert.equal(why(strong, task, []), undefined);
  assert.equal(why(strong, task, [["strong", "the answer is in"]]), "No more runs with strong: the answer is in");
  assert.equal(why(kit, task, [["strong", "the answer is in"]]), undefined);
  // The baseline goes on while anything is open, but not on a task nothing open can run.
  assert.equal(why(cheap, task, [["strong", "the answer is in"]]), undefined);
  assert.equal(why(cheap, old, []), undefined, "strong is still open, and can run it");
  assert.equal(why(cheap, old, [["strong", "the answer is in"]]), "No run of pr-0 with cheap: no setup still compared with it can run that task");
  assert.equal(why(cheap, task, [["strong", "a"], ["kit", "b"]]), "No more runs with cheap: every comparison with it is settled");
  // Nor does a setup run a task the baseline can't: a look needs both.
  const against = (t: typeof task) => notNeeded({ task: t, setup: strong, repeat: 1 }, kit, [strong], new Map(), repo, cantRun);
  assert.equal(against(old), "No run of pr-0 with strong: kit can't run that task, so there'd be nothing to compare it with");
  assert.equal(against(task), undefined);
});

test("spending never passes the limit, even if every run costs its cap", async () => {
  assert.equal(worstCase(trials, setups), 50);
  const r = await runWith([{ costUsd: 5 }], 12);
  assert.deepEqual([r.ran, r.spent, r.saved], [2, 10, 2]);
  assert.match(r.stopped!, /\$12 limit/);
  assert.equal((await runWith([{ costUsd: 5 }], 4)).ran, 0);
});

test("a setup whose comparison is settled gets no more runs, and the others go on", async () => {
  const said: string[] = [];
  const ran: string[] = [];
  // Asked before every run: strong is settled once it has run twice, and then cheap is too.
  const settled = (t: { setup: { name: string } }) => {
    const done = new Map(ran.filter((s) => s === "strong").length < 2 ? [] : ran.length < 6 ? [["strong", "its answer is clear"]] : [["strong", "its answer is clear"], ["cheap", "nothing is left to compare"]]);
    return done.has(t.setup.name) ? `No more runs with ${t.setup.name}: ${done.get(t.setup.name)}` : undefined;
  };
  const r = await runAll(trials, repo, setups, 100, (s) => said.push(s), async (t) => { ran.push(t.setup.name); return record({ costUsd: 1 }); }, () => {}, settled);
  assert.deepEqual(ran, ["cheap", "strong", "cheap", "strong", "cheap", "cheap"]);
  assert.deepEqual(r, { spent: 6, ran: 6, skipped: 4, stopped: null });
  assert.deepEqual(said.filter((s) => s.startsWith("No more runs")), ["No more runs with strong: its answer is clear", "No more runs with cheap: nothing is left to compare"]);
  // A run that's skipped isn't held against the limit: with $6 spent of $10 and a $5 cap, the
  // four left would each be refused, but none of them is going to be made.
  ran.length = 0;
  assert.deepEqual(await runAll(trials, repo, setups, 10, () => {}, async (t) => { ran.push(t.setup.name); return record({ costUsd: 1 }); }, () => {}, settled), { spent: 6, ran: 6, skipped: 4, stopped: null });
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
  write("");
  assert.equal(config.loadSetups().stopEarly, undefined);
  write("stopEarly: { lookAt: [8, 20, 40] }\n");
  assert.deepEqual(config.loadSetups().stopEarly, { lookAt: [8, 20, 40], tries: 1 }, "one try unless it says otherwise");
  write("stopEarly: { lookAt: [10, 30], tries: 3 }\n");
  assert.equal(config.loadSetups().stopEarly?.tries, 3);
  // The example in the real file, once its comment mark is taken off.
  const real = readFileSync(join(import.meta.dirname, "../config/setups.yaml"), "utf8");
  const example = /^# (stopEarly: .*)$/m.exec(real)![1]!;
  write(`${example}\n`);
  assert.deepEqual(config.loadSetups().stopEarly, { lookAt: [30, 60, 100], tries: 1 });
  for (const [bad, why] of [
    ["{ lookAt: [] }", /lookAt must list/], ["{ lookAt: [20, 20] }", /lookAt must list/], ["{ lookAt: [30, 20] }", /lookAt must list/], ["{ lookAt: [10.5] }", /lookAt must list/],
    ["{ tries: 2 }", /lookAt must list/], ["[10, 20]", /stopEarly must be a mapping/], ["{ lookAt: [7, 20] }", /can't start below minTasks \(8\)/],
    ["{ lookAt: [10], tries: 0 }", /tries must be a whole number/], ["{ lookAt: [10], tries: 1.5 }", /tries must be a whole number/], ["{ lookAt: [10], looks: 2 }", /stopEarly has only lookAt and tries/],
  ] as const) {
    write(`stopEarly: ${bad}\n`);
    assert.throws(() => config.loadSetups(), why, bad);
  }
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

// The real command, on the throwaway project.
const cli = (...args: string[]) => {
  const r = spawnSync(process.execPath, [join(import.meta.dirname, "cli.ts"), ...args], { encoding: "utf8", env: { ...process.env, SAILPLAN_ROOT: root } });
  return r.stdout + r.stderr;
};

test("the looks fixed in config decide what compare says and which runs a stop-early run still makes", () => {
  const three = [task, { ...task, id: "pr-2" }, { ...task, id: "pr-3" }];
  for (const t of three.slice(1)) config.saveTask(t, "Do it\n");
  for (const t of three) config.saveCheck(t, { inputs: config.checkInputs(t, repo), ok: true, reason: "", failToPass: ["a"], passToPass: [], unstable: [], leftOut: [], quality: { before: {}, real: quality(config.qualityInputs(t, repo)) } });
  put("config/repos/app.yaml", JSON.stringify(repo));
  const write = (extra: object) => put("config/setups.yaml", JSON.stringify({ ...setups, minTasks: 2, marginPoints: 95, ...extra }));
  const run = (...args: string[]) => cli("run", "--repo", "app", "--setup", "cheap", "--setup", "strong", ...args);
  write({});
  assert.match(run("--stop-early", "cheap"), /--stop-early needs stopEarly in config\/setups\.yaml/);

  const c = { ...setups, minTasks: 2, marginPoints: 95, stopEarly: { lookAt: [2, 3], tries: 1 } };
  write({ stopEarly: { lookAt: [2, 3] } });
  assert.match(run("--stop-early", "cheap", "--repeats", "2"), /runs 1 try of each task .*leave --repeats out/);
  assert.match(run("--stop-early", "free"), /free: it isn't one of the setups being run \(cheap, strong\)/);
  assert.match(cli("run", "--repo", "app", "--setup", "cheap", "--stop-early", "cheap"), /needs at least one other setup/);
  assert.match(cli("run", "--repo", "app", "--setup", "cheap", "--setup", "free", "--stop-early", "cheap"), /compares agents, and free isn't one/);

  const add = (t: typeof task, name: string, minute: number, outcome: RunRecord["outcome"] = "pass") => config.appendRun(record({
    task: t.id, setup: name, outcome, at: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(), taskHash: config.taskHash(t, repo),
    setupHash: config.setupHash(c.setups.find((s) => s.name === name)!, c),
  }));
  add(three[0]!, "cheap", 0);
  add(three[0]!, "strong", 1);
  const first = cli("compare", "cheap", "strong");
  assert.match(first, /strong against cheap: can't tell yet\n  Not enough evidence: the first look is at 2 tasks both have finished, and they have 1\./);
  // No --yes, so it only shows the plan: the four runs the other two tasks still need.
  assert.match(run("--stop-early", "cheap"), /Stopping early: strong against cheap, tested at 2, 3 tasks that both have finished\. .*\n4 runs: 3 tasks/);

  add(three[1]!, "cheap", 2);
  add(three[1]!, "strong", 3);
  add(three[2]!, "cheap", 4);
  const settled = cli("compare", "cheap", "strong");
  assert.match(settled, /strong against cheap: no real difference\n  Over 2 tasks, the real gap is shown to be under 95 points either way\.\n  Tested at 1 of 2 looks fixed in advance \(at 2, 3 tasks\); this answer is from the one at 2\./);
  assert.match(settled, /is wrong is at most about 5%, over all 2 looks\./);
  const stopped = run("--stop-early", "cheap");
  assert.match(stopped, /No more runs with strong: against cheap the answer is "no real difference", from the look at 2 tasks\nNo more runs with cheap: every comparison with it is settled\nNothing to run\./);
  // Without the flag the same command still plans the run that's left.
  assert.match(run(), /^1 runs: 3 tasks/);

  // A second try of one task by one setup: a look never reads it, and recommend and backtest
  // leave it out, so strong isn't the only setup that has to pass twice.
  config.appendRun(record({ task: "pr-1", setup: "strong", repeat: 2, outcome: "fail", at: "2026-01-02T00:00:00.000Z", taskHash: config.taskHash(task, repo), setupHash: config.setupHash(c.setups[1]!, c) }));
  assert.equal(cli("compare", "cheap", "strong"), settled);
  const pick = JSON.parse(cli("recommend", "fix it", "--json")) as { triesLeftOut: number; table: { setup: string; passed: number }[] };
  assert.deepEqual([pick.triesLeftOut, pick.table.find((s) => s.setup === "strong")?.passed], [1, 2]);
  assert.match(cli("backtest"), /always strong +2\/2 .*\n\n1 finished try left out, so that every setup is counted on the same number of tries of each task\./s);
  assert.match(cli("results"), /strong +1\/2/, "results describes every try");

  // Three tasks that only strong solved: too few to call, and the last look is used.
  rmSync(join(root, "data/runs.jsonl"));
  three.slice(0, 2).forEach((t, i) => { add(t, "cheap", 2 * i, "fail"); add(t, "strong", 2 * i + 1); });
  assert.match(cli("compare", "cheap", "strong"), /Not enough evidence at the look at 2 tasks: .*\n  Tested at 1 of 2 looks fixed in advance \(at 2, 3 tasks\)\.\n/);
  add(three[2]!, "cheap", 4, "fail");
  add(three[2]!, "strong", 5);
  assert.match(cli("compare", "cheap", "strong"), /strong against cheap: can't tell yet\n  No answer: it solved more of the 3 tasks, but a split like this could still be chance\. That was the last look, so more runs can't change this\./);
  assert.match(run("--stop-early", "cheap", "--repeats", "1"), /No more runs with strong: its last look against cheap, at 3 tasks, gave no answer, and more runs can't change that\nNo more runs with cheap: every comparison with it is settled\nNothing to run\./);

  // What a choice of looks would save, before it's fixed: the looks beside one test at the last.
  assert.match(cli("simulate", "--look-at", "50,40"), /^--look-at must list whole numbers of tasks, each larger than the one before/);
  assert.match(cli("simulate", "--look-at", "1,40"), /^--look-at can't start below minTasks \(2\), as stopEarly can't/);
  assert.match(cli("simulate", "--look-at", "20,40", "--cheap-pass", "0.1", "--strong-pass", "0.9"), /tested at 20, 40 tasks,\n.*\n\n  tested at +helps .*tasks run, on average\n  20, 40 +100% .* 20\n  40 +100% .* 40\n$/);
  assert.match(cli("simulate"), /tested at 2, 3 tasks \(stopEarly in config\/setups\.yaml\)/);

  rmSync(join(root, "data/runs.jsonl"));
  for (const t of three.slice(1)) rmSync(config.taskDir("app", t.id), { recursive: true });
});

test("run refuses a setup or a task named twice, which would pay for each of its runs twice", () => {
  put("config/setups.yaml", JSON.stringify(setups));
  put("config/repos/app.yaml", JSON.stringify(repo));
  config.saveTask(task, "Do it\n");
  config.saveCheck(task, { inputs: config.checkInputs(task, repo), ok: true, reason: "", failToPass: ["a"], passToPass: [], unstable: [], leftOut: [], quality: { before: {}, real: quality(config.qualityInputs(task, repo)) } });
  const run = (...args: string[]) => cli("run", "--repo", "app", ...args);
  assert.match(run("--setup", "cheap", "--setup", "strong", "--setup", "cheap"), /^Name each setup once: cheap is there twice or more\n$/);
  assert.match(run("--setup", "cheap", "--task", task.id, "--task", task.id), new RegExp(`^Name each task once: ${task.id} is there twice or more\n$`));
  assert.match(run("--setup", "cheap", "--setup", "strong", "--task", task.id), /^2 runs: 1 tasks/m);
});

// The real command, with only the agent's run replaced: each one passes at once and costs $1.
// The stub stands in for runner.ts where cli.ts imports it, so nothing here can be paid for.
function runStubbed(...args: string[]): string {
  const runner = JSON.stringify(new URL("./runner.ts", import.meta.url).href);
  put("stub.mjs", `
    export * from ${runner};
    import { runAll as real } from ${runner};
    import { appendRun, taskHash } from ${JSON.stringify(new URL("./config.ts", import.meta.url).href)};
    import { runSetupHash } from ${JSON.stringify(new URL("./extras.ts", import.meta.url).href)};
    import { record } from ${JSON.stringify(new URL("./fixtures.ts", import.meta.url).href)};
    export const runAll = (trials, repo, c, maxUsd, say, _one, _save, skip) => real(trials, repo, c, maxUsd, say, async (t) => record({
      at: new Date().toISOString(), task: t.task.id, taskHash: taskHash(t.task, repo), setup: t.setup.name, setupHash: runSetupHash(t.setup, c, t.task, repo), repeat: t.repeat,
    }), appendRun, skip);`);
  put("hook.mjs", `
    import { registerHooks } from "node:module";
    registerHooks({ resolve: (name, context, next) => name === "./runner.ts" && context.parentURL?.endsWith("/cli.ts") ? { url: ${JSON.stringify(pathToFileURL(join(root, "stub.mjs")).href)}, shortCircuit: true } : next(name, context) });`);
  const r = spawnSync(process.execPath, ["--import", pathToFileURL(join(root, "hook.mjs")).href, join(import.meta.dirname, "cli.ts"), "run", ...args], { encoding: "utf8", env: { ...process.env, SAILPLAN_ROOT: root, ANTHROPIC_API_KEY: "stub" } });
  return r.stdout + r.stderr;
}

test("a live run with --stop-early finishes each task in turn, reads every repo's results, and stops at a clear answer", () => {
  const c = { ...setups, minTasks: 2, marginPoints: 95, stopEarly: { lookAt: [2, 3], tries: 2 } };
  put("config/setups.yaml", JSON.stringify(c));
  const other = { ...repo, name: "other" };
  for (const r of [repo, other]) put(`config/repos/${r.name}.yaml`, JSON.stringify(r));
  const three = ["pr-1", "pr-2", "pr-3"].map((id) => ({ ...task, id }));
  for (const t of three) {
    config.saveTask(t, "Do it\n");
    config.saveCheck(t, { inputs: config.checkInputs(t, repo), ok: true, reason: "", failToPass: ["a"], passToPass: [], unstable: [], leftOut: [], quality: { before: {}, real: quality(config.qualityInputs(t, repo)) } });
  }
  // One task of another repo, with the same id as one here, is finished already.
  const elsewhere = { ...task, repo: "other" };
  config.saveTask(elsewhere, "Do it\n");
  for (const s of agents) for (const repeat of [1, 2]) config.appendRun(record({ repo: "other", setup: s.name, repeat, taskHash: config.taskHash(elsewhere, other), setupHash: config.setupHash(s, c) }));

  const said = runStubbed("--repo", "app", "--setup", "cheap", "--setup", "strong", "--stop-early", "cheap", "--yes", "--max-usd", "100");
  assert.deepEqual([...said.matchAll(/^(pr-\d with \w+, try \d)\.\.\./gm)].map((m) => m[1]), ["pr-1 with cheap, try 1", "pr-1 with strong, try 1", "pr-1 with cheap, try 2", "pr-1 with strong, try 2"], said);
  assert.match(said, /No more runs with strong: against cheap the answer is "no real difference", from the look at 2 tasks\n/);
  // The reasons are printed above it, and an answer isn't the only one.
  assert.match(said, /\n4 of 12 runs done, \$4\.00 spent\. 8 not needed\.\n/);

  rmSync(join(root, "data/runs.jsonl"));
  rmSync(join(root, "data/tasks/other"), { recursive: true });
  rmSync(join(root, "config/repos/other.yaml"));
  for (const t of three.slice(1)) rmSync(config.taskDir("app", t.id), { recursive: true });
});
