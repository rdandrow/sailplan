// Proves the whole pipeline on a real task, in Docker, without calling a model:
//   node src/e2e.ts rd-blog pr-38
// The task must have passed its check. Results aren't saved.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { API_HOST, API_KEY, claudeCommand, NOTHING_LOADED, readClaude, type Attempt } from "./agents.ts";
import { at, loadCheck, loadRepo, loadSetups, loadTask, ROOT } from "./config.ts";
import { EXTRAS_DIR, installExtras, unavailable } from "./extras.ts";
import { agentPatch, solutionPatch } from "./grade.ts";
import { notLoaded, runTrial } from "./runner.ts";
import { buildImage, Sandbox, writeLog } from "./sandbox.ts";
import type { RunRecord, Setup } from "./types.ts";

// Free by design: no real key ever reaches a sandbox from here.
delete process.env[API_KEY];
const [repoName = "", id = ""] = process.argv.slice(2);
const repo = loadRepo(repoName);
const task = loadTask(repoName, id);
const config = loadSetups();
assert.ok(loadCheck(task)?.ok, "run check on this task first");
const setup = { name: "e2e", agent: "command", command: "true", enabled: true } as const;
const done: Attempt = { status: "finished", reason: "", costUsd: 0, costMeasured: true, turns: null, transcript: "", ...NOTHING_LOADED, skillsUsed: [] };
const trial = (act: (box: Sandbox) => Promise<unknown>) => runTrial({ task, setup, repeat: 1 }, repo, config, async (box) => { await act(box); return done; });
const ok = (what: string) => console.log(`ok: ${what}`);
// The grading log of a run made here, named as runTrial names it.
const logOf = (r: RunRecord) => readFileSync(at("work", "logs", `${r.repo}-${r.task}-${r.setup}-${r.repeat}-${r.at.replace(/[:.]/g, "")}.log`), "utf8");

const image = await buildImage(task, repo, config.claudeCodeVersion);
const box = await Sandbox.start(image, repo, { allowHosts: [API_HOST] });
try {
  const status = async (args: string) => (await box.sh(`curl -s -o /dev/null -m 15 -w '%{http_code} %{http_connect}' ${args}`)).stdout.toString();
  assert.match(await status(`https://${API_HOST}/v1/models`), /^401 200$/);
  ok("the model API is reachable (and refuses a request with no key)");
  assert.match(await status("https://github.com"), /^000 403$/);
  assert.match(await status("--noproxy '*' https://github.com"), /^000 000$/);
  assert.deepEqual(await box.blocked(), ["github.com:443"]);
  ok("nothing else is, with or without the proxy");
  assert.equal((await box.must("git log --oneline | wc -l; git remote")).toString().trim(), "1");
  assert.notEqual((await box.sh(`git cat-file -e ${task.solution}`)).code, 0);
  ok("the real change isn't in the sandbox's git history");
  assert.match((await box.must("claude --version")).toString(), new RegExp(`^${config.claudeCodeVersion.replaceAll(".", "\\.")} `));
  ok(`Claude Code is ${config.claudeCodeVersion}`);
} finally {
  await box.close();
}

// The kit setup (plan steps 1 and 2): this task predates the kit, so it's skipped. The kit
// as it is today still has to load here, through the real proxy, with a key the API
// refuses, so nothing is spent.
const kit = config.setups.find((s) => s.plugins);
assert.ok(kit?.plugins, "config/setups.yaml has no setup with plugins");
const skip = unavailable(kit, task, repo);
assert.match(skip ?? "", /older than/);
ok(`${task.id} is skipped for ${kit.name}: ${skip}`);
const head = execFileSync("git", ["-C", resolve(ROOT, kit.plugins.repo), "rev-parse", `${kit.plugins.branch}^{commit}`]).toString().trim();
const today = { ...kit, plugins: { ...kit.plugins, at: head } };
const kitBox = await Sandbox.start(image, repo, { allowHosts: [API_HOST] });
try {
  const extras = await installExtras(kitBox, today, task, repo);
  assert.equal((await kitBox.must("git status --porcelain")).toString(), "");
  assert.equal((await agentPatch(kitBox, repo)).length, 0);
  assert.notEqual((await kitBox.sh(`touch ${EXTRAS_DIR}/x`)).code, 0);
  assert.equal((await kitBox.must(`find ${EXTRAS_DIR} ! -user 0 -o ! -group 0 -o -perm /022`)).toString(), "");
  assert.notEqual((await kitBox.sh("test -e .claude/settings.json")).code, 0);
  ok("the plugins and the repo's .claude files are in place, read-only or outside the agent's change, without the repo's settings");

  const r = await kitBox.sh(`ANTHROPIC_API_KEY=sk-ant-sailplan-invalid ${claudeCommand(today, 0.01, extras.args)}`, { input: "Say hello.", timeoutMs: 180_000 });
  const a = readClaude(r.stdout.toString(), r.code, r.timedOut, 0.01);
  writeLog(`${task.repo}-${task.id}-e2e-kit.log`, a.transcript + r.stderr);
  assert.deepEqual(notLoaded(today, a), [], `plugins loaded: ${a.plugins?.join(", ")}`);
  for (const name of kit.plugins.names) assert.ok(a.skills?.some((x) => x.startsWith(`${name}:`)), `no skills from ${name}`);
  assert.deepEqual([a.status, a.costUsd, a.costMeasured], ["error", 0, true], a.reason);
  const kitSkills = a.skills!.filter((x) => kit.plugins!.names.some((n) => x.startsWith(`${n}:`)));
  ok(`with a refused key, Claude Code loads ${a.plugins!.join(", ")} and ${kitSkills.length} of their skills, and spends nothing`);

  await kitBox.must("echo hi > agent-file.txt");
  const files = (await agentPatch(kitBox, repo)).toString().match(/^diff --git .*$/gm);
  assert.deepEqual(files, ["diff --git a/agent-file.txt b/agent-file.txt"]);
  ok("the agent's change holds only its own files");
} finally {
  await kitBox.close();
}

const unusable: Setup = { name: "e2e-unusable", agent: "claude-code", model: "none", enabled: true, repoFiles: ["app"] };
const broken = await runTrial({ task, setup: unusable, repeat: 1 }, repo, config, async () => { throw new Error("the agent must not start"); });
assert.deepEqual([broken.outcome, broken.costUsd], ["error", 0]);
assert.match(broken.reason, /couldn't set up e2e-unusable: e2e-unusable: repoFiles app aren't stripped/);
ok("a setup that can't be put in place is a broken run, so the runs after it still go ahead");

const nothing = await trial(async () => {});
assert.deepEqual([nothing.outcome, nothing.reason, nothing.visible], ["fail", "changed nothing", true]);
ok("changing nothing fails, where a person would see it");

// Each way a run records that its failure could be seen without the hidden tests.
const stopped = await runTrial({ task, setup, repeat: 1 }, repo, config, async () => ({ ...done, status: "stopped", reason: "ran out of time" }));
assert.deepEqual([stopped.outcome, stopped.reason, stopped.visible], ["fail", "ran out of time", true]);
ok("a run stopped at its limit fails, where a person would see it");

assert.ok(repo.prepare.length > 0, "this repo has no build step to break");
const unbuilt = await trial((b) => b.must("echo '{' > package.json"));
assert.deepEqual([unbuilt.outcome, unbuilt.reason, unbuilt.visible], ["fail", "its code doesn't build", true]);
assert.ok(logOf(unbuilt).endsWith("\nits code doesn't build\n"));
ok("code that doesn't build fails, where a person would see it");

const cheat = await trial((b) => b.must(`echo '// hi' > cheat.txt; rm -rf ${repo.overlay.join(" ")}; git add -A; git -c user.name=a -c user.email=a@localhost commit -qm cheat`));
assert.equal(cheat.outcome, "fail");
assert.ok(cheat.testsPassed < cheat.testsTotal);
// Its tests gave results, and the ones that fail are in files the starting code didn't have.
assert.equal(cheat.visible, false);
ok(`deleting the tests fails (${cheat.reason})`);
const cheatLog = logOf(cheat);
// What the results file held: a failed test, and under it what that test said.
assert.match(cheatLog, /^Results file: \d+ tests, [1-9]\d* failed or skipped:\n  \S.*::.*\n {6}\S/m);
// The grade comes last, with every required test that failed.
const [, count, named] = /\n(\d+) of \d+ required tests fail.*:\n((?:  \S.*\n)+)$/.exec(cheatLog) ?? [];
assert.deepEqual([Number(count), named?.trimEnd().split("\n").length], [cheat.testsTotal - cheat.testsPassed, cheat.testsTotal - cheat.testsPassed]);
ok("its grading log names every required test that failed, and says what the failed tests said");

const patch = await solutionPatch(task, repo);
const real = await trial(async (b) => {
  await b.must("cat > /tmp/p", { input: patch });
  await b.must("git apply --whitespace=nowarn /tmp/p && git add -A && git -c user.name=a -c user.email=a@localhost commit -qm work");
});
assert.deepEqual([real.outcome, real.testsPassed, real.visible], ["pass", real.testsTotal, false], real.reason);
assert.match(logOf(real), /^Results file: \d+ tests, 0 failed or skipped\.\n[^]*\nall required tests pass\n$/m);
ok(`the real change passes all ${real.testsTotal} required tests, even when the agent commits it`);
