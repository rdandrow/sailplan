export const TYPES = ["bugfix", "feature", "refactor", "chore"] as const;
export const SIZES = ["S", "M", "L"] as const;
export const LAYERS = ["backend", "frontend", "fullstack"] as const;
export type TaskType = (typeof TYPES)[number];
export type Size = (typeof SIZES)[number];
export type Layer = (typeof LAYERS)[number];

export type Traits = { type: TaskType; size: Size; layer: Layer };

// One agent setup under comparison: an agent, its model and its effort level.
export type Setup = {
  name: string;
  enabled: boolean;
  agent: "claude-code" | "command";
  model?: string;
  effort?: string;
  // For agent "command": a shell command run in the repo, with the prompt on stdin.
  command?: string;
};

export type SetupsConfig = {
  claudeCodeVersion: string;
  // What to use when there isn't enough evidence to pick.
  default: string;
  perRunCapUsd: number;
  timeoutMinutes: number;
  // How many points of pass rate a cheaper setup may give up and still be picked.
  marginPoints: number;
  // Fewer tasks than this and no setup is picked.
  minTasks: number;
  setups: Setup[];
};

export type Service = { name: string; image: string; env: Record<string, string>; ready: string };
export type TestCommand = { match: string; command: string };

export type RepoConfig = {
  name: string;
  path: string;
  branch: string;
  dockerfile: string;
  // Replaced with the real PR's versions when grading, and ignored in an agent's patch.
  overlay: string[];
  // Removed from the repo the agent sees.
  strip: string[];
  // A PR that changes one of these needs different dependencies, so it isn't used.
  lockfiles: string[];
  sourceMatch: string[];
  backendMatch: string[];
  frontendMatch: string[];
  env: Record<string, string>;
  services: Service[];
  prepare: string[];
  tests: TestCommand[];
};

export type CheckResult = {
  // Hash of what was checked: a changed commit or repo config makes the check stale.
  inputs: string;
  ok: boolean;
  reason: string;
  // Tests that fail before the real change and pass after it.
  failToPass: string[];
  // Tests that pass both before and after.
  passToPass: string[];
  // Passed in one run of the real change and not the other. Not used for grading.
  unstable: string[];
};

export type Task = Traits & {
  id: string;
  repo: string;
  pr: number;
  title: string;
  base: string;
  solution: string;
  testFiles: string[];
  // "draft" until someone has checked that the instruction is fair and gives nothing away.
  instruction: "draft" | "ready";
};

export type RunRecord = Traits & {
  at: string;
  repo: string;
  task: string;
  taskHash: string;
  setup: string;
  setupHash: string;
  repeat: number;
  // "error" is a problem with the run, not the agent's work. It never counts as a failure.
  outcome: "pass" | "fail" | "error";
  reason: string;
  costUsd: number;
  // False when the run was cut off before it reported a cost, and the cap is used instead.
  costMeasured: boolean;
  durationMs: number;
  turns: number | null;
  testsPassed: number;
  testsTotal: number;
};
