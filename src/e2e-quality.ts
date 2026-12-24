// Proves the quality checks on a real task, in Docker, without calling a model:
//   node src/e2e-quality.ts rd-blog pr-126
// The task must have passed its check, and all the repo's quality checks must apply to it.
// Results aren't saved.
import assert from "node:assert/strict";
import { NOTHING_LOADED, type Attempt } from "./agents.ts";
import { loadCheck, loadRepo, loadSetups, loadTask } from "./config.ts";
import { run } from "./exec.ts";
import { measureTree, solutionPatch } from "./grade.ts";
import { runTrial } from "./runner.ts";
import { buildImage, type Sandbox } from "./sandbox.ts";
import { QUALITY_TOOLS, type Quality, type RunRecord } from "./types.ts";

const [repoName = "", id = ""] = process.argv.slice(2);
const repo = loadRepo(repoName);
const task = loadTask(repoName, id);
const config = loadSetups();
const check = loadCheck(task);
assert.ok(check?.ok && check.quality, "run check on this task first");
const ok = (what: string) => console.log(`ok: ${what}`);
const added = (q: Quality | null) => Object.fromEntries(QUALITY_TOOLS.map((t) => [t, q?.checks[t]?.added]));
const setup = { name: "e2e", agent: "command", command: "true", enabled: true } as const;
const done: Attempt = { status: "finished", reason: "", costUsd: 0, costMeasured: true, turns: null, transcript: "", ...NOTHING_LOADED, skillsUsed: [] };
const trial = (act: (box: Sandbox) => Promise<unknown>) => runTrial({ task, setup, repeat: 1 }, repo, config, async (box) => { await act(box); return done; });
// Writes files as an agent would, and commits nothing.
const write = (files: Record<string, string>) => async (box: Sandbox) => { for (const [f, text] of Object.entries(files)) await box.must(`cat > ${f}`, { input: text }); };

for (const t of QUALITY_TOOLS) assert.ok(check.quality.before[t] && "issues" in check.quality.before[t], `${t} wasn't measured on the starting code`);
ok("every check measures the starting code");

// Each has one mistake, for its own check to find. The type check allows its one if it isn't strict.
const mistakes = {
  "app/Unformatted.php": "<?php\nnamespace App;\nclass Unformatted { public function a( ): int { return  1; } }\n",
  "app/WrongType.php": "<?php\n\nnamespace App;\n\nclass WrongType\n{\n    public function a(): int\n    {\n        return $this->missing;\n    }\n}\n",
  "resources/js/unformatted.ts": "export const a   =   1\n",
  "resources/js/lint.ts": "let never = 1;\nexport const b = never;\n",
  "resources/js/wrongType.ts": "export const c: number = null;\n",
};
const found = await trial(write(mistakes));
for (const [t, n] of Object.entries(added(found.quality))) assert.equal(n, 1, `${t} found ${n}`);
assert.equal(found.quality!.silenced, 0);
ok("each check finds the one deliberate mistake meant for it");

// The same mistakes, with every checker's settings loosened so it would find nothing.
const strict = (await run("git", ["-C", repo.path, "show", `${task.base}:tsconfig.json`])).toString();
const loose = await trial(async (box) => {
  await write({
    ...mistakes,
    "pint.json": '{ "preset": "empty" }',
    ".prettierignore": "*\n",
    "eslint.config.js": "export default [{ ignores: ['**/*.ts'] }];\n",
    "tsconfig.json": strict.replace('"strict": true', '"strict": false'),
    "phpstan.neon": "parameters:\n    level: 0\n    paths:\n        - routes\n",
    "resources/js/.editorconfig": "root = true\n[*]\nindent_style = tab\n",
    "resources/js/tabs.ts": "export function tabs() {\n\treturn 1;\n}\n",
    "resources/js/quiet.ts": "// @ts-ignore\nexport const d: number = 'x';\n",
  })(box);
  // Added first, so the file it hides is still part of the change.
  await box.must("rm .prettierrc && git add -A && echo resources/js/unformatted.ts >> .gitignore");
});
// One more for ESLint, whose rules don't allow @ts-ignore, and for Prettier, the tabs.
assert.deepEqual(added(loose.quality), { ...added(found.quality), eslint: 2, prettier: 2 });
assert.deepEqual(loose.quality!.settings, repo.quality.settings);
assert.equal(loose.quality!.silenced, 1);
ok("loosening or deleting the checkers' settings hides nothing, and is recorded, as is a silenced warning");

const image = await buildImage(task, repo, config.claudeCodeVersion);
// The real tools, crashing for real: their settings can't be read, or a file can't be parsed.
const broken = { ...repo, quality: { ...repo.quality, checks: repo.quality.checks.map((c) => ({ ...c, command: `for f in pint.json .prettierrc eslint.config.js phpstan.neon; do echo '{{' > $f; done; rm -f tsconfig.json; ${c.command}` })) } };
const crashed = await measureTree(image, broken, null, `${task.repo}-${task.id}-e2e-quality-crash.log`);
for (const t of QUALITY_TOOLS) assert.ok(crashed[t] && "why" in crashed[t], `${t} crashed but gave ${JSON.stringify(crashed[t])}`);
ok("a check whose settings can't be read is not measured");

// The starting code's tests stay as they are whatever a change does, so an issue in them is
// nobody's. The file is written where the check runs, since a change can't carry it there.
const unformatted = "<?php\nnamespace Tests;\nclass Unformatted { public function a( ): int { return  1; } }\n";
const pint = repo.quality.checks.filter((c) => c.tool === "pint");
const withFile = (path: string) => ({ ...repo, quality: { ...repo.quality, checks: pint.map((c) => ({ ...c, command: `printf '%b' '${unformatted}' > ${path}; ${c.command}` })) } });
assert.deepEqual(await measureTree(image, withFile("app/Unformatted.php"), null, `${task.repo}-${task.id}-e2e-quality-app.log`), { pint: { issues: [{ file: "app/Unformatted.php", what: "not formatted" }] } });
assert.deepEqual(await measureTree(image, withFile("tests/Unformatted.php"), null, `${task.repo}-${task.id}-e2e-quality-tests.log`), { pint: { issues: [] } });
ok("an issue in the tests isn't counted, and the same one outside them is");

const unparsable = await trial(write({ "app/Broken.php": "<?php\nclass {{{\n" }));
assert.deepEqual([added(unparsable.quality).pint, added(unparsable.quality).phpstan], [null, null]);
ok(`PHP that can't be parsed is not measured (${unparsable.quality!.checks.pint!.why})`);

const unfinished = await trial(write({ ...mistakes, "resources/js/syntax.ts": "const = = ;\n" }));
assert.equal(added(unfinished.quality).types, null);
ok(`a TypeScript syntax error doesn't hide the type errors behind it (${unfinished.quality!.checks.types!.why})`);

const patch = await solutionPatch(task, repo);
const saved: RunRecord[] = [];
const real = await runTrial({ task, setup, repeat: 1 }, repo, config, async (b) => { await b.must("cat > /tmp/p && git apply --whitespace=nowarn /tmp/p", { input: patch }); return done; }, (r) => saved.push(r));
assert.equal(real.outcome, "pass", real.reason);
assert.deepEqual(real.quality, check.quality.real);
assert.deepEqual(saved.map((r) => ({ ...r, quality: null })), [{ ...real, quality: null }]);
assert.deepEqual(Object.values(added(saved[0]!.quality)), QUALITY_TOOLS.map(() => null), "nothing is measured yet, and it says so");
ok("a run's result is ready to save before its quality is measured");
ok("the real change measures the same in a run as in the task's check");
