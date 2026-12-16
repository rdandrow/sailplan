// Proves the whole pipeline on a real task, in Docker, without calling a model:
//   node src/e2e.ts rd-blog pr-38
// The task must have passed its check. Results aren't saved.
import assert from "node:assert/strict";
import { API_HOST, type Attempt } from "./agents.ts";
import { loadCheck, loadRepo, loadSetups, loadTask } from "./config.ts";
import { solutionPatch } from "./grade.ts";
import { runTrial } from "./runner.ts";
import { buildImage, Sandbox } from "./sandbox.ts";

const [repoName = "", id = ""] = process.argv.slice(2);
const repo = loadRepo(repoName);
const task = loadTask(repoName, id);
const config = loadSetups();
assert.ok(loadCheck(task)?.ok, "run check on this task first");
const setup = { name: "e2e", agent: "command", command: "true", enabled: true } as const;
const done: Attempt = { status: "finished", reason: "", costUsd: 0, costMeasured: true, turns: null, transcript: "" };
const trial = (act: (box: Sandbox) => Promise<unknown>) => runTrial({ task, setup, repeat: 1 }, repo, config, async (box) => { await act(box); return done; });
const ok = (what: string) => console.log(`ok: ${what}`);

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

const nothing = await trial(async () => {});
assert.deepEqual([nothing.outcome, nothing.reason], ["fail", "changed nothing"]);
ok("changing nothing fails");

const cheat = await trial((b) => b.must(`echo '// hi' > cheat.txt; rm -rf ${repo.overlay.join(" ")}; git add -A; git -c user.name=a -c user.email=a@localhost commit -qm cheat`));
assert.equal(cheat.outcome, "fail");
assert.ok(cheat.testsPassed < cheat.testsTotal);
ok(`deleting the tests fails (${cheat.reason})`);

const patch = await solutionPatch(task, repo);
const real = await trial(async (b) => {
  await b.must("cat > /tmp/p", { input: patch });
  await b.must("git apply --whitespace=nowarn /tmp/p && git add -A && git -c user.name=a -c user.email=a@localhost commit -qm work");
});
assert.deepEqual([real.outcome, real.testsPassed], ["pass", real.testsTotal], real.reason);
ok(`the real change passes all ${real.testsTotal} required tests, even when the agent commits it`);
