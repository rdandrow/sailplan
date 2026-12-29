import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { matchesAny } from "./classify.ts";
import { LAYERS, QUALITY_TOOLS, SIZES, TYPES, type CheckResult, type Looks, type RepoConfig, type RunRecord, type Setup, type SetupsConfig, type Task } from "./types.ts";

// SAILPLAN_ROOT lets tests point at a throwaway project.
export const ROOT = process.env["SAILPLAN_ROOT"] ?? resolve(import.meta.dirname, "..");
export const at = (...parts: string[]) => join(ROOT, ...parts);

export class UserError extends Error {}

const NAME = /^[a-z0-9][a-z0-9-]*$/;

function read(path: string): Record<string, unknown> {
  if (!existsSync(path)) throw new UserError(`Not found: ${path}`);
  const data: unknown = parse(readFileSync(path, "utf8"));
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new UserError(`${path} should be a YAML mapping`);
  return data as Record<string, unknown>;
}

function need(ok: boolean, path: string, message: string): asserts ok {
  if (!ok) throw new UserError(`${path}: ${message}`);
}

export function loadSetups(): SetupsConfig {
  const path = at("config", "setups.yaml");
  const c = read(path) as unknown as SetupsConfig;
  for (const key of ["perRunCapUsd", "timeoutMinutes", "marginPoints", "minTasks"] as const) {
    need(typeof c[key] === "number" && c[key] > 0, path, `${key} must be a number above 0`);
  }
  need(/^\d+\.\d+\.\d+$/.test(String(c.claudeCodeVersion)), path, "claudeCodeVersion must be an exact version");
  need(Array.isArray(c.setups) && c.setups.length > 0, path, "setups must list at least one setup");
  const names = new Set<string>();
  for (const s of c.setups) {
    need(typeof s.name === "string" && NAME.test(s.name), path, `setup name "${s.name}" must be lowercase letters, digits and dashes`);
    need(!names.has(s.name), path, `two setups are named ${s.name}`);
    names.add(s.name);
    need(typeof s.enabled === "boolean", path, `${s.name}: enabled must be true or false`);
    need(s.agent === "claude-code" ? typeof s.model === "string" : s.agent === "command" && typeof s.command === "string",
      path, `${s.name}: needs agent "claude-code" with a model, or agent "command" with a command`);
    checkExtras(s, path);
  }
  need(names.has(c.default), path, `default "${c.default}" isn't one of the setups`);
  const e = c.stopEarly as Partial<Looks> | undefined;
  if (e === undefined) return c;
  need(typeof e === "object" && e !== null && !Array.isArray(e), path, "stopEarly must be a mapping");
  need(Object.keys(e).every((k) => k === "lookAt" || k === "tries"), path, "stopEarly has only lookAt and tries");
  const lookAt = e.lookAt;
  need(Array.isArray(lookAt) && lookAt.length > 0 && lookAt.every((n, i) => Number.isInteger(n) && n > (lookAt[i - 1] ?? 0)), path,
    "stopEarly.lookAt must list whole numbers of tasks, each larger than the one before");
  need(lookAt[0]! >= c.minTasks, path, `stopEarly.lookAt can't start below minTasks (${c.minTasks})`);
  const tries = e.tries ?? 1;
  need(Number.isInteger(tries) && tries >= 1 && tries <= 20, path, "stopEarly.tries must be a whole number from 1 to 20");
  return { ...c, stopEarly: { lookAt, tries } };
}

const PLAIN_PATH = /^[\w.][\w./-]*$/;
const plainPath = (p: unknown) => typeof p === "string" && PLAIN_PATH.test(p) && !p.split("/").includes("..");

// What a Claude Code setup is given beyond its model. Only checked here; extras.ts uses it.
function checkExtras(s: Setup, path: string): void {
  const extras = ["plugins", "instructions", "settings", "repoFiles"] as const;
  if (s.agent !== "claude-code") {
    need(extras.every((k) => s[k] === undefined), path, `${s.name}: only a claude-code setup can have ${extras.join(", ")}`);
    return;
  }
  const p = s.plugins;
  if (p !== undefined) {
    const where = `${s.name}: plugins`;
    need(typeof p === "object" && p !== null && !Array.isArray(p), path, `${where} must be a mapping`);
    need(typeof p.repo === "string" && p.repo !== "", path, `${where}.repo must be a path`);
    need(typeof p.branch === "string" && p.branch !== "", path, `${where}.branch must be a branch name`);
    need(plainPath(p.dir), path, `${where}.dir must be a plain path inside the repo`);
    need(Array.isArray(p.names) && p.names.length > 0 && p.names.every((n) => typeof n === "string" && NAME.test(n)), path,
      `${where}.names must list plugin names`);
    need(new Set(p.names).size === p.names.length, path, `${where}.names lists a plugin twice`);
    need(p.at === "task" || /^[0-9a-f]{40}$/.test(String(p.at)), path, `${where}.at must be "task" or a full commit id`);
  }
  if (s.instructions !== undefined) {
    need(plainPath(s.instructions), path, `${s.name}: instructions must be a plain path inside this project`);
    need(existsSync(at(s.instructions)), path, `${s.name}: instructions file ${s.instructions} not found`);
  }
  need(s.settings === undefined || (typeof s.settings === "object" && s.settings !== null && !Array.isArray(s.settings)),
    path, `${s.name}: settings must be a mapping`);
  need(s.repoFiles === undefined || (Array.isArray(s.repoFiles) && s.repoFiles.every(plainPath)),
    path, `${s.name}: repoFiles must list plain paths inside the repo`);
}

export function loadRepo(name: string): RepoConfig {
  need(NAME.test(name), "--repo", `"${name}" isn't a valid repo name`);
  const path = at("config", "repos", `${name}.yaml`);
  const c = read(path) as unknown as RepoConfig;
  need(c.name === name, path, `name must be ${name}`);
  for (const key of ["path", "branch", "dockerfile"] as const) need(typeof c[key] === "string", path, `${key} is missing`);
  for (const key of ["overlay", "strip", "lockfiles", "sourceMatch", "backendMatch", "frontendMatch", "services", "prepare", "tests"] as const) {
    need(Array.isArray(c[key]), path, `${key} must be a list`);
  }
  for (const p of [...c.overlay, ...c.strip]) need(plainPath(p), path, `"${p}" must be a plain path inside the repo`);
  const leaveOut = c.leaveOut ?? [];
  need(Array.isArray(leaveOut) && leaveOut.every((n) => typeof n === "string" && n !== ""), path, "leaveOut must list test names");
  // leftOutOf finds a task's left-out tests by their file, so a name without one would do nothing.
  for (const n of leaveOut) {
    need(n.includes("::") && c.tests.some((t) => matchesAny(n.split("::")[0]!, [t.match])), path, `leaveOut: "${n}" must be file::test, with a file that one of the tests' patterns matches`);
  }
  const q = c.quality ?? { settings: [], checks: [] };
  need(Array.isArray(q.settings) && q.settings.every(plainPath), path, "quality.settings must list plain paths inside the repo");
  need(Array.isArray(q.checks), path, "quality.checks must be a list");
  for (const k of q.checks) {
    need(QUALITY_TOOLS.includes(k?.tool), path, `quality.checks: tool must be one of ${QUALITY_TOOLS.join(", ")}`);
    need(plainPath(k.needs) && typeof k.command === "string" && k.command !== "", path, `quality.checks: ${k.tool} needs a command, and a plain path in needs`);
  }
  need(new Set(q.checks.map((k) => k.tool)).size === q.checks.length, path, "quality.checks lists a tool twice");
  return { ...c, leaveOut, quality: q, env: c.env ?? {}, path: resolve(ROOT, c.path) };
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 12);

export const instructionsText = (s: Setup) => (s.instructions === undefined ? null : readFileSync(at(s.instructions), "utf8"));

// Everything that makes a setup what it is. Results from an older version of a setup
// describe something else, so they're set aside. The instructions count by their text.
export const setupHash = (s: Setup, c: SetupsConfig, instructions = instructionsText(s)) =>
  hash([s.agent, s.model, s.effort, s.command, s.agent === "claude-code" ? c.claudeCodeVersion : null, c.perRunCapUsd, c.timeoutMinutes,
    s.plugins ?? null, instructions, s.settings ?? null, s.repoFiles ?? null]);

// Raise this when the way tasks are built or graded changes: old checks and results then
// no longer count.
const PIPELINE = 3;

// The repo's left-out tests that are in this task's test files. A name is file::test.
// Grading and the check's hash both use this, so a test is never left out without the hash
// showing it.
export const leftOutOf = (t: Task, r: RepoConfig) => r.leaveOut.filter((n) => t.testFiles.includes(n.split("::")[0]!)).sort();

// The repo's left-out tests whose file no task has in its tests: a mistyped path, which
// would otherwise do nothing and say nothing.
export const leftOutNowhere = (r: RepoConfig, tasks: Task[]) => r.leaveOut.filter((n) => !tasks.some((t) => t.testFiles.includes(n.split("::")[0]!)));

// Everything a check depends on. If any of it changes, the check has to run again. Only
// this task's left-out tests count: naming one more mustn't set aside the other tasks'
// results, which were paid for.
export const checkInputs = (t: Task, r: RepoConfig) =>
  hash([PIPELINE, t.base, t.solution, t.testFiles, r.overlay, r.strip, r.env, r.services, r.prepare, r.tests, leftOutOf(t, r), readFileSync(at("config", "repos", r.dockerfile), "utf8")]);

// Raise this when quality is measured or counted differently.
const QUALITY = 1;

// Everything a quality measurement depends on. Kept apart from checkInputs: these checks
// never change a grade, so changing one must not set aside results that were paid for.
export const qualityInputs = (t: Task, r: RepoConfig) => hash([QUALITY, checkInputs(t, r), r.sourceMatch, r.quality]);

export const taskHash = (t: Task, r: RepoConfig) => hash([checkInputs(t, r), instruction(t)]);

export const taskDir = (repo: string, id: string) => at("data", "tasks", repo, id);

export function instruction(t: Task): string {
  return readFileSync(join(taskDir(t.repo, t.id), "instruction.md"), "utf8");
}

export function loadTask(repo: string, id: string): Task {
  need(NAME.test(id), "task", `"${id}" isn't a valid task id`);
  const path = join(taskDir(repo, id), "task.yaml");
  const t = read(path) as unknown as Task;
  need(t.id === id && t.repo === repo, path, "id and repo must match the folder");
  need(TYPES.includes(t.type) && SIZES.includes(t.size) && LAYERS.includes(t.layer), path, "type, size or layer isn't a known value");
  need(/^[0-9a-f]{40}$/.test(t.base) && /^[0-9a-f]{40}$/.test(t.solution), path, "base and solution must be full commit ids");
  need(t.instruction === "draft" || t.instruction === "ready", path, 'instruction must be "draft" or "ready"');
  return t;
}

export function loadTasks(repo: string): Task[] {
  const dir = at("data", "tasks", repo);
  return existsSync(dir) ? readdirSync(dir).filter((d) => NAME.test(d)).sort().map((id) => loadTask(repo, id)) : [];
}

export function saveTask(t: Task, text: string): void {
  const dir = taskDir(t.repo, t.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "task.yaml"), stringify(t));
  writeFileSync(join(dir, "instruction.md"), text);
}

export function loadCheck(t: Task): CheckResult | undefined {
  const path = join(taskDir(t.repo, t.id), "check.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as CheckResult) : undefined;
}

export function saveCheck(t: Task, result: CheckResult): void {
  writeFileSync(join(taskDir(t.repo, t.id), "check.json"), JSON.stringify(result, null, 2) + "\n");
}

const runsPath = () => at("data", "runs.jsonl");

export function loadRuns(): RunRecord[] {
  if (!existsSync(runsPath())) return [];
  // A run is written once it's graded and again with its quality, so the last line for it counts.
  const runs = new Map<string, RunRecord>();
  for (const [i, line] of readFileSync(runsPath(), "utf8").split("\n").filter(Boolean).entries()) {
    try {
      const r = JSON.parse(line) as RunRecord;
      runs.set([r.at, r.repo, r.task, r.setup, r.repeat].join("|"), r);
    } catch {
      throw new UserError(`${runsPath()}:${i + 1} isn't valid JSON`);
    }
  }
  return [...runs.values()];
}

export function appendRun(r: RunRecord): void {
  mkdirSync(dirname(runsPath()), { recursive: true });
  writeFileSync(runsPath(), JSON.stringify(r) + "\n", { flag: "a" });
}
