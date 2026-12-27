// Shared by tests only.
import type { Cell, Policy } from "./recommend.ts";
import type { RepoConfig, RunRecord, SetupsConfig, Task, Traits } from "./types.ts";

export const policy: Policy = { marginPoints: 10, minTasks: 8, default: "strong" };
export const traits: Traits = { type: "bugfix", size: "M", layer: "backend" };

// One task per character: "1" solved, "0" not.
export function cells(setup: string, results: string, costUsd: number, extra: Partial<Cell> = {}): Cell[] {
  return [...results].map((r, i) => ({ ...traits, repo: "app", task: `t${i}`, setup, passed: r === "1", visible: false, costUsd, ...extra }));
}

export function record(extra: Partial<RunRecord> = {}): RunRecord {
  return {
    ...traits, at: "2026-01-01T00:00:00.000Z", repo: "app", task: "pr-1", taskHash: "t", setup: "cheap", setupHash: "s", repeat: 1,
    outcome: "pass", reason: "", visible: false, costUsd: 1, costMeasured: true, durationMs: 1, turns: 1, testsPassed: 1, testsTotal: 1, quality: null,
    pluginCommit: null, plugins: null, skills: null, skillsUsed: [], ...extra,
  };
}

export const task: Task = {
  ...traits, id: "pr-1", repo: "app", pr: 1, title: "Fix it", base: "a".repeat(40), solution: "b".repeat(40),
  testFiles: ["tests/a.test.js"], instruction: "ready",
};

export const repo: RepoConfig = {
  name: "app", path: "/nowhere", branch: "main", dockerfile: "app.Dockerfile", overlay: ["tests"], strip: [".claude"],
  lockfiles: ["package-lock.json"], sourceMatch: ["src/**"], backendMatch: ["src/api/**"], frontendMatch: ["src/ui/**"],
  env: {}, services: [], prepare: [], tests: [{ match: "tests/**/*.test.js", command: "run {junit} {files}" }],
  leaveOut: [], quality: { settings: [], checks: [] },
};

export const setups: SetupsConfig = {
  claudeCodeVersion: "1.2.3", default: "strong", perRunCapUsd: 5, timeoutMinutes: 30, marginPoints: 10, minTasks: 8,
  setups: [
    { name: "cheap", agent: "claude-code", model: "m1", enabled: true },
    { name: "strong", agent: "claude-code", model: "m2", effort: "high", enabled: true },
    { name: "free", agent: "command", command: "true", enabled: false },
  ],
};
