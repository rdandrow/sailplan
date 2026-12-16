import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import type { Setup } from "./types.ts";

// A throwaway project, set before config.ts is loaded.
const root = mkdtempSync(join(tmpdir(), "sailplan-test-"));
process.env["SAILPLAN_ROOT"] = root;
after(() => rmSync(root, { recursive: true, force: true }));
const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };

const { repo: baseRepo, setups, task: baseTask } = await import("./fixtures.ts");
const config = await import("./config.ts");
const { pluginCommit, unavailable } = await import("./extras.ts");
const { readLoaded, claudeCommand } = await import("./agents.ts");
const { notLoaded, pending } = await import("./runner.ts");

// A commit at a fixed time, so "as of the task" has dates to compare.
function commit(dir: string, when: string, files: Record<string, string>): string {
  for (const [f, text] of Object.entries(files)) put(join(dir, f), text);
  const env = { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when };
  const git = (...args: string[]) => execFileSync("git", ["-C", join(root, dir), "-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { env, stdio: "pipe" }).toString().trim();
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
const taskAt = (base: string) => ({ ...baseTask, base });
const plain: Setup = { name: "plain", agent: "claude-code", model: "m", enabled: true };
const kitSetup = (names: string[], at = "task"): Setup =>
  ({ name: "kit", agent: "claude-code", model: "m", enabled: true, plugins: { repo: "kit", branch: "main", dir: "plugins", names, at } });

test("plugins are taken as they were when the task's base commit was made", () => {
  assert.deepEqual(pluginCommit(kitSetup(["one"]), taskAt(appMiddle), repo), { commit: kitFirst });
  assert.deepEqual(pluginCommit(kitSetup(["one", "two"]), taskAt(appNew), repo), { commit: kitSecond });
  assert.equal(pluginCommit(plain, taskAt(appNew), repo), null);
});

test("a task older than the plugins, or than one of them, is skipped with the reason", () => {
  assert.match(unavailable(kitSetup(["one"]), taskAt(appOld), repo)!, /older than kit \(its base commit is from 2026-01-01\)/);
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
