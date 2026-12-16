import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import type { Setup } from "./types.ts";

// A throwaway project, set before config.ts is loaded.
const root = mkdtempSync(join(tmpdir(), "sailplan-test-"));
process.env["SAILPLAN_ROOT"] = root;
after(() => rmSync(root, { recursive: true, force: true }));
const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };

const { record, repo: baseRepo, setups, task: baseTask } = await import("./fixtures.ts");
const config = await import("./config.ts");
const { pluginCommit, pluginNote, repoFilesProblem, resultState, installExtras, lastFiled, resolveExtras, runSetupHash, settingsToDrop, startedAt, unavailable } = await import("./extras.ts");
const { readLoaded, claudeCommand } = await import("./agents.ts");
const { notLoaded, pending } = await import("./runner.ts");
const { rootTar, writeLog } = await import("./sandbox.ts");

// Git at fixed times, so "as of the task" has dates to compare. authored: a commit made
// earlier and rebased, or squashed, later.
const gitAt = (dir: string, when: string, authored = when) => (...args: string[]) =>
  execFileSync("git", ["-C", join(root, dir), "-c", "user.name=t", "-c", "user.email=t@localhost", ...args],
    { env: { ...process.env, GIT_AUTHOR_DATE: authored, GIT_COMMITTER_DATE: when }, stdio: "pipe" }).toString().trim();
function commit(dir: string, when: string, files: Record<string, string>, authored = when): string {
  for (const [f, text] of Object.entries(files)) put(join(dir, f), text);
  const git = gitAt(dir, when, authored);
  git("add", "-A");
  git("commit", "-qm", `at ${when}`);
  return git("rev-parse", "HEAD");
}
for (const dir of ["kit", "app"]) { mkdirSync(join(root, dir)); execFileSync("git", ["-C", join(root, dir), "init", "-q", "-b", "main"]); }

const plugin = (name: string) => ({ [`plugins/${name}/.claude-plugin/plugin.json`]: `{"name":"${name}"}`, [`plugins/${name}/skills/x/SKILL.md`]: "x" });
const appOld = commit("app", "2026-01-01T12:00:00Z", { "a.txt": "1" });
const kitFirst = commit("kit", "2026-01-02T12:00:00Z", plugin("one"));
const appMiddle = commit("app", "2026-01-03T12:00:00Z", { "a.txt": "2" });
const kitSecond = commit("kit", "2026-01-04T12:00:00Z", plugin("two"));
const appNew = commit("app", "2026-01-05T12:00:00Z", { "a.txt": "3" });

const repo = { ...baseRepo, path: join(root, "app") };
put("config/repos/app.Dockerfile", "FROM scratch\n");
config.saveTask(baseTask, "Do it\n");
// A PR whose work was all done after its base, merged with a merge commit.
const taskAt = (base: string) => {
  const git = gitAt("app", "2026-01-20T12:00:00Z");
  const work = git("commit-tree", `${base}^{tree}`, "-p", base, "-m", "work");
  return { ...baseTask, base, solution: git("commit-tree", `${base}^{tree}`, "-p", base, "-p", work, "-m", "Merge pull request #1 from someone/work") };
};
const plain: Setup = { name: "plain", agent: "claude-code", model: "m", enabled: true };
const kitSetup = (names: string[], at = "task"): Setup =>
  ({ name: "kit", agent: "claude-code", model: "m", enabled: true, plugins: { repo: "kit", branch: "main", dir: "plugins", names, at } });

test("plugins are taken as they were when the task's base commit was made", () => {
  assert.deepEqual(pluginCommit(kitSetup(["one"]), taskAt(appMiddle), repo), { commit: kitFirst });
  assert.deepEqual(pluginCommit(kitSetup(["one", "two"]), taskAt(appNew), repo), { commit: kitSecond });
  assert.equal(pluginCommit(plain, taskAt(appNew), repo), null);
});

// PR work that began before its base: a branch rebased onto main, merged; then a squash,
// dated as GitHub dates one: both dates are when it was merged.
gitAt("app", "2026-01-05T13:00:00Z")("switch", "-qc", "rebased");
commit("app", "2026-01-05T13:00:00Z", { "b.txt": "1" }, "2026-01-03T18:00:00Z");
gitAt("app", "2026-01-06T12:00:00Z")("switch", "-q", "main");
gitAt("app", "2026-01-06T12:00:00Z")("merge", "-q", "--no-ff", "rebased", "-m", "Merge pull request #7 from someone/rebased");
const merged = gitAt("app", "2026-01-06T12:00:00Z")("rev-parse", "HEAD");
const squashed = commit("app", "2026-01-07T12:00:00Z", { "c.txt": "1" });

test("the plugins are as they were when work on the PR began, not when it merged", () => {
  // The base (appNew, Jan 5) is after kitSecond (Jan 4), but the PR's commit was written on Jan 3.
  const pr = { ...baseTask, base: appNew, solution: merged };
  assert.equal(startedAt(pr, repo), "2026-01-03T18:00:00Z");
  assert.deepEqual(pluginCommit(kitSetup(["one"]), pr, repo), { commit: kitFirst });
  assert.equal(startedAt(taskAt(appNew), repo)!.slice(0, 10), "2026-01-05");
});

test("a squashed PR is skipped for plugins as of the task: git can't say when its work began", () => {
  const squash = { ...baseTask, base: merged, solution: squashed };
  assert.equal(startedAt(squash, repo), null);
  assert.match(unavailable(kitSetup(["one"]), squash, repo)!, /merged as one commit/);
  // Nothing depends on the date with a fixed commit, or with no plugins.
  assert.equal(unavailable(kitSetup(["one"], kitFirst), squash, repo), null);
  assert.equal(unavailable(plain, squash, repo), null);
});

test("a result whose plugin commit can't be looked up is kept as unchecked, not called out of date", () => {
  const s = kitSetup(["one"]);
  const t = taskAt(appMiddle);
  const filed = runSetupHash(s, setups, t, repo);
  assert.equal(resultState(filed, s, setups, t, repo), "current");
  assert.equal(resultState(`${config.setupHash(s, setups)}@${kitSecond.slice(0, 12)}`, s, setups, t, repo), "stale");
  // The target repo's clone is missing, then the plugin repo's.
  const gone = { ...repo, path: join(root, "missing") };
  assert.equal(resultState(filed, s, setups, t, gone), "unchecked");
  const lost = { ...s, plugins: { ...s.plugins!, repo: "missing" } };
  assert.equal(resultState(`${config.setupHash(lost, setups)}@${kitFirst.slice(0, 12)}`, lost, setups, t, repo), "unchecked");
  // Still out of date when the setup itself changed, and no clone is needed without plugins.
  assert.equal(resultState(filed, { ...s, model: "other" }, setups, t, gone), "stale");
  assert.equal(resultState(config.setupHash(plain, setups), plain, setups, t, gone), "current");
});

test("the plan names each task's plugin commit, and warns when the clone may be out of date", () => {
  const s = kitSetup(["one"]);
  const old = pluginNote(s, taskAt(appMiddle), repo)!;
  assert.match(old, new RegExp(`^kit at ${kitFirst.slice(0, 12)} \\(2026-01-02\\)$`));
  assert.match(pluginNote(s, taskAt(appNew), repo)!, /WARNING: that's the newest commit in this clone/);
  assert.doesNotMatch(pluginNote(kitSetup(["one"], kitSecond), taskAt(appNew), repo)!, /WARNING/);
  assert.equal(pluginNote(s, taskAt(appOld), repo), null);
  assert.equal(pluginNote(plain, taskAt(appNew), repo), null);
});

test("a run installs exactly what its result is filed under, whatever changes meanwhile", async () => {
  put("config/rules.md", "Be brief.\n");
  const s: Setup = { ...plain, instructions: "config/rules.md" };
  const t = taskAt(appNew);
  const resolved = resolveExtras(s, t, repo);
  const filed = runSetupHash(s, setups, t, repo, resolved);
  put("config/rules.md", "Be thorough.\n");
  let installed = "";
  await installExtras({ copyIn: async (dir) => { installed = readFileSync(join(dir, "instructions.md"), "utf8"); }, must: async () => Buffer.alloc(0) }, s, t, repo, resolved);
  assert.equal(installed, "Be brief.\n");
  assert.equal(runSetupHash(s, setups, t, repo, resolved), filed);
  assert.notEqual(runSetupHash(s, setups, t, repo), filed);
});

test("when plugin commits can't be looked up, only the last one's results count", () => {
  const run = (at: string, setupHash: string, repeat = 1) => record({ at, setup: "kit", setupHash, repeat });
  const old = run("2026-01-01T00:00:00Z", "h@a");
  const [first, second] = [run("2026-01-02T00:00:00Z", "h@b"), run("2026-01-03T00:00:00Z", "h@b", 2)];
  const elsewhere = { ...old, task: "pr-2" };
  assert.deepEqual(lastFiled([second, old, first, elsewhere]), [second, first, elsewhere]);
});

test("files copied into the sandbox belong to root and can be read, whatever the host's umask", async () => {
  put("stage/plugins/one/x.md", "x");
  symlinkSync("x.md", join(root, "stage/plugins/one/link.md"));
  for (const [p, mode] of [["stage/plugins/one/x.md", 0o600], ["stage/plugins/one", 0o700], ["stage", 0o700]] as const) chmodSync(join(root, p), mode);
  const list = execFileSync("tar", ["-tv", "--numeric-owner", "-f", "-"], { input: await rootTar(join(root, "stage"), "sailplan") }).toString().trim().split("\n");
  assert.equal(list.length, 5);
  assert.match(list.find((l) => l.startsWith("l"))!, / -> x\.md$/);
  for (const line of list.filter((l) => !l.startsWith("l"))) assert.match(line, /^[d-]rwxr-xr-x\s+(0\/0|\d+ 0\s+0)\s.* sailplan\//);
});

test("a log can be written in a fresh clone, which has no work folder", () => {
  rmSync(join(root, "work"), { recursive: true, force: true });
  assert.equal(readFileSync(writeLog("x.log", "hi"), "utf8"), "hi");
});

test("a task older than the plugins, or than one of them, is skipped with the reason", () => {
  assert.match(unavailable(kitSetup(["one"]), taskAt(appOld), repo)!, /older than kit \(work on it started 2026-01-01\)/);
  assert.match(unavailable(kitSetup(["one", "two"]), taskAt(appMiddle), repo)!, /two didn't exist yet in kit at /);
  assert.equal(unavailable(kitSetup(["one", "two"]), taskAt(appNew), repo), null);
  // A fixed commit is the same for every task, whatever its age.
  assert.equal(unavailable(kitSetup(["one"], kitFirst), taskAt(appOld), repo), null);
  assert.match(unavailable(kitSetup(["two"], kitFirst), taskAt(appNew), repo)!, /two didn't exist yet/);
  assert.throws(() => pluginCommit(kitSetup(["one"], "f".repeat(40)), taskAt(appNew), repo), /kit has no commit f{40}/);
});

test("a skipped task isn't planned for that setup, but still is for the others", () => {
  const trials = pending([taskAt(appOld), taskAt(appNew)], [plain, kitSetup(["one"])], 1, [], setups, repo);
  assert.deepEqual(trials.map((t) => `${t.task.base === appOld ? "old" : "new"} ${t.setup.name}`), ["old plain", "new plain", "new kit"]);
});

test("a result is filed under the plugin commit it ran with", () => {
  const s = kitSetup(["one"]);
  assert.equal(runSetupHash(s, setups, taskAt(appMiddle), repo), `${config.setupHash(s, setups)}@${kitFirst.slice(0, 12)}`);
  assert.equal(runSetupHash(s, setups, taskAt(appNew), repo), `${config.setupHash(s, setups)}@${kitSecond.slice(0, 12)}`);
  assert.equal(runSetupHash(plain, setups, taskAt(appNew), repo), config.setupHash(plain, setups));
  // Filed under another plugin commit, a result doesn't count, and the task runs again.
  const other = record({ task: baseTask.id, taskHash: config.taskHash(taskAt(appMiddle), repo), setup: "kit", setupHash: `${config.setupHash(s, setups)}@${kitSecond.slice(0, 12)}` });
  assert.equal(pending([taskAt(appMiddle)], [s], 1, [other], setups, repo).length, 1);
  assert.equal(pending([taskAt(appMiddle)], [s], 1, [{ ...other, setupHash: runSetupHash(s, setups, taskAt(appMiddle), repo) }], setups, repo).length, 0);
});

test("repoFiles must be stripped paths, and only settings inside them are removed", () => {
  assert.equal(repoFilesProblem({ ...plain, repoFiles: [".claude"] }, repo), null);
  assert.match(repoFilesProblem({ ...plain, repoFiles: ["src"] }, repo)!, /repoFiles src aren't stripped by app/);
  assert.deepEqual(settingsToDrop([".claude"]), [".claude/settings.json", ".claude/settings.local.json"]);
  assert.deepEqual(settingsToDrop([".claude/skills", "docs"]), []);
  assert.deepEqual(settingsToDrop([".claude/settings.json"]), [".claude/settings.json"]);
});

test("a change to a setup's plugins, settings or instructions sets its old results aside", () => {
  put("config/one.md", "Be brief.\n");
  const base = kitSetup(["one"]);
  const hashes = [
    base,
    { ...base, plugins: { ...base.plugins!, names: ["one", "two"] } },
    { ...base, plugins: { ...base.plugins!, at: kitFirst } },
    { ...base, settings: { skillListingBudgetFraction: 0.03 } },
    { ...base, repoFiles: [".claude"] },
    { ...base, instructions: "config/one.md" },
  ].map((s) => config.setupHash(s, setups));
  assert.equal(new Set(hashes).size, hashes.length);
  const withText = config.setupHash({ ...base, instructions: "config/one.md" }, setups);
  put("config/one.md", "Be thorough.\n");
  assert.notEqual(config.setupHash({ ...base, instructions: "config/one.md" }, setups), withText);
});

test("setup extras are checked when the config is read", () => {
  const write = (setup: string) => put("config/setups.yaml", `claudeCodeVersion: "1.2.3"\ndefault: a\nperRunCapUsd: 5\ntimeoutMinutes: 1\nmarginPoints: 10\nminTasks: 8\nsetups:\n  - ${setup}\n`);
  const kit = (plugins: string) => `{ name: a, agent: claude-code, model: m, enabled: true, plugins: ${plugins} }`;
  write(kit("{ repo: ../kit, branch: main, dir: plugins, names: [kit-dev], at: task }"));
  assert.equal(config.loadSetups().setups[0]!.plugins!.at, "task");
  write(kit("{ repo: ../kit, branch: main, dir: plugins, names: [kit-dev], at: main }"));
  assert.throws(() => config.loadSetups(), /plugins.at must be "task" or a full commit id/);
  write(kit("{ repo: ../kit, branch: main, dir: ../plugins, names: [kit-dev], at: task }"));
  assert.throws(() => config.loadSetups(), /plugins.dir must be a plain path/);
  write(kit("{ repo: ../kit, branch: main, dir: plugins, names: [], at: task }"));
  assert.throws(() => config.loadSetups(), /plugins.names must list plugin names/);
  write("{ name: a, agent: command, command: 'true', enabled: true, settings: {} }");
  assert.throws(() => config.loadSetups(), /only a claude-code setup can have/);
  write("{ name: a, agent: claude-code, model: m, enabled: true, instructions: config/missing.md }");
  assert.throws(() => config.loadSetups(), /instructions file config\/missing.md not found/);
  write("{ name: a, agent: claude-code, model: m, enabled: true, repoFiles: [/etc] }");
  assert.throws(() => config.loadSetups(), /repoFiles must list plain paths/);
});

// Lines as Claude Code 2.1.345 prints them (cut down), seen in a sandbox on 2026-12-16.
const init = JSON.stringify({
  type: "system", subtype: "init",
  plugins: [{ name: "kit-dev", path: "/opt/sailplan/plugins/kit-dev", source: "kit-dev@inline", version: "1.11.0" }, { name: "cc-plugin-verbs", path: "builtin", source: "cc-plugin-verbs@builtin" }],
  skills: ["kit-dev:work-step", "debug"],
});
const skillCall = (skill: string) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Skill" }, { type: "tool_use", name: "Skill", input: { skill } }] } });

test("a run records the plugins and skills Claude Code loaded, and the skills it used", () => {
  const out = [init, skillCall("kit-dev:work-step"), skillCall("debug"), skillCall("kit-dev:work-step"), '{"type":"result"'].join("\n");
  assert.deepEqual(readLoaded(out), { plugins: ["kit-dev@1.11.0"], skills: ["kit-dev:work-step", "debug"], skillsUsed: ["kit-dev:work-step", "debug"] });
  assert.deepEqual(readLoaded("not json\n"), { plugins: null, skills: null, skillsUsed: [] });
});

test("a kit run is broken, not failed, unless every plugin it names loaded", () => {
  const s = kitSetup(["kit-dev", "kit-ci"]);
  assert.deepEqual(notLoaded(s, { plugins: ["kit-dev@1.11.0", "kit-ci@0.5.2"] }), []);
  assert.deepEqual(notLoaded(s, { plugins: ["kit-dev@1.11.0"] }), ["kit-ci"]);
  assert.deepEqual(notLoaded(s, { plugins: null }), ["kit-dev", "kit-ci"]);
  assert.deepEqual(notLoaded(plain, { plugins: null }), []);
});

test("the Claude Code command ends with the extras' arguments", () => {
  const cmd = claudeCommand(kitSetup(["one"]), 5, ["--plugin-dir", "/opt/sailplan/plugins/one"]);
  assert.match(cmd, / --plugin-dir \/opt\/sailplan\/plugins\/one$/);
});
