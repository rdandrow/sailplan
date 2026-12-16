import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { LAYERS, SIZES, TYPES, type CheckResult, type RepoConfig, type RunRecord, type Setup, type SetupsConfig, type Task } from "./types.ts";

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
  }
  need(names.has(c.default), path, `default "${c.default}" isn't one of the setups`);
  return c;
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
  for (const p of [...c.overlay, ...c.strip]) need(/^[\w.][\w./-]*$/.test(p) && !p.includes(".."), path, `"${p}" must be a plain path inside the repo`);
  return { ...c, env: c.env ?? {}, path: resolve(ROOT, c.path) };
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 12);

export const setupHash = (s: Setup, c: SetupsConfig) =>
  hash([s.agent, s.model, s.effort, s.command, s.agent === "claude-code" ? c.claudeCodeVersion : null, c.perRunCapUsd, c.timeoutMinutes]);

// Raise this when the way tasks are built or graded changes: old checks and results then
// no longer count.
const PIPELINE = 2;

// Everything a check depends on. If any of it changes, the check has to run again.
export const checkInputs = (t: Task, r: RepoConfig) =>
  hash([PIPELINE, t.base, t.solution, t.testFiles, r.overlay, r.strip, r.env, r.services, r.prepare, r.tests, readFileSync(at("config", "repos", r.dockerfile), "utf8")]);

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
  return readFileSync(runsPath(), "utf8").split("\n").filter(Boolean).map((line, i) => {
    try {
      return JSON.parse(line) as RunRecord;
    } catch {
      throw new UserError(`${runsPath()}:${i + 1} isn't valid JSON`);
    }
  });
}

export function appendRun(r: RunRecord): void {
  mkdirSync(dirname(runsPath()), { recursive: true });
  writeFileSync(runsPath(), JSON.stringify(r) + "\n", { flag: "a" });
}
