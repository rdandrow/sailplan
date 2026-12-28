export const TYPES = ["bugfix", "feature", "refactor", "chore"] as const;
export const SIZES = ["S", "M", "L"] as const;
export const LAYERS = ["backend", "frontend", "fullstack"] as const;
export type TaskType = (typeof TYPES)[number];
export type Size = (typeof SIZES)[number];
export type Layer = (typeof LAYERS)[number];

export type Traits = { type: TaskType; size: Size; layer: Layer };

// Plugins loaded from a local git repo, which is only read.
export type PluginSource = {
  repo: string;      // the repo, relative to this project
  branch: string;    // the history "task" picks from (first-parent)
  dir: string;       // the folder in it with one folder per plugin
  names: string[];   // the plugins to load
  // "task": as the repo was when work on the task's PR began (startedAt in extras.ts), so
  // the plugins can't hold lessons from the task itself. Or a full commit id, the same
  // for every task.
  at: string;
};

// One agent setup under comparison: an agent, its model and its effort level, and for
// Claude Code anything else it's given.
export type Setup = {
  name: string;
  enabled: boolean;
  agent: "claude-code" | "command";
  model?: string;
  effort?: string;
  plugins?: PluginSource;
  // A file in this project, added to the end of Claude Code's system prompt.
  instructions?: string;
  // Claude Code settings for the run (passed with --settings).
  settings?: Record<string, unknown>;
  // Paths the repo config strips, put back from the task's base commit. Settings files
  // under .claude are left out: the setup's own settings replace them.
  repoFiles?: string[];
  // For agent "command": a shell command run in the repo, with the prompt on stdin.
  command?: string;
};

// Stopping early (plan step 7). lookAt: how many tasks a pair of setups must both have
// finished at each test of it, fixed before the runs they may stop. tries: the finished tries
// of a task each setup needs for it to count.
export type Looks = { lookAt: number[]; tries: number };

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
  // Missing: compare tests once, on every task, and run can't stop early.
  stopEarly?: Looks;
  setups: Setup[];
};

export type Service = { name: string; image: string; env: Record<string, string>; ready: string };
export type TestCommand = { match: string; command: string };

// The tools whose output quality.ts can read. "types" is the TypeScript type check.
export const QUALITY_TOOLS = ["pint", "prettier", "eslint", "types", "phpstan"] as const;
export type QualityTool = (typeof QUALITY_TOOLS)[number];
// needs: a path in the starting code's sandbox. Without it, the check doesn't apply.
export type QualityCheck = { tool: QualityTool; needs: string; command: string };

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
  // Tests that grading ignores, by the name a check gives them: ones known to fail now and
  // then on code that's right.
  leaveOut: string[];
  // Checks shown beside the pass rate. They never change a grade or a pick.
  // settings: files put back as they were in the starting code before the checks run, so
  // a change can't loosen its own checks.
  quality: { settings: string[]; checks: QualityCheck[] };
};

export type Issue = { file: string; what: string };
// What a check found, or why it wasn't measured. Never zero issues when it crashed.
export type Measured = { issues: Issue[] } | { why: string };
export type Measurements = Partial<Record<QualityTool, Measured>>;

export type Quality = {
  // qualityInputs in config.ts: how it was measured.
  inputs: string;
  // Only the checks that apply to the task. added: issues the starting code didn't have, or
  // null when that wasn't measured.
  checks: Partial<Record<QualityTool, { added: number | null; why: string }>>;
  // Comments added that turn a warning off.
  silenced: number;
  // Checkers' settings files it changed.
  settings: string[];
  // Source lines added and removed, and the same for the real change.
  lines: number;
  realLines: number;
};

export type CheckResult = {
  // Hash of what was checked: a changed commit or repo config makes the check stale.
  inputs: string;
  ok: boolean;
  reason: string;
  // Tests that fail before the real change and pass after it. Each state is run twice.
  failToPass: string[];
  // Tests that pass both before and after.
  passToPass: string[];
  // Passed in one run and not the other, of the starting code or of the real change. Any
  // of these rejects the check.
  unstable: string[];
  // This task's tests that the repo's leaveOut names. Not used for grading.
  leftOut: string[];
  // Disagreed in an earlier check of this task and not in this one, and not left out. One
  // check that agrees doesn't clear a test that fails rarely. Missing in older checks.
  unstableEarlier?: string[];
  // Missing in checks made before quality was measured, and when the check failed.
  // before: the starting code's own issues. real: what the real change added.
  quality?: { before: Measurements; real: Quality };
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
  // runSetupHash in extras.ts: the setup's hash, plus the plugin commit when it has plugins.
  setupHash: string;
  repeat: number;
  // "error" is a problem with the run, not the agent's work. It never counts as a failure.
  outcome: "pass" | "fail" | "error";
  reason: string;
  // A failure a person would notice without the hidden tests: it ran out of time or money,
  // changed nothing, doesn't build, or made a test the repo already had fail.
  visible: boolean;
  costUsd: number;
  // False when the run was cut off before it reported a cost, and the cap is used instead.
  costMeasured: boolean;
  durationMs: number;
  turns: number | null;
  testsPassed: number;
  testsTotal: number;
  // Null when there was no change to measure.
  quality: Quality | null;
  // The plugin repo's commit the run used, or null for a setup with no plugins.
  pluginCommit: string | null;
  // What Claude Code said it loaded (name@version), and every skill it listed. Null when
  // it never started, and for other agents.
  plugins: string[] | null;
  skills: string[] | null;
  // Skills the agent called with the Skill tool.
  skillsUsed: string[];
};
