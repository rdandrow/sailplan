import type { Sandbox } from "./sandbox.ts";
import type { Setup, SetupsConfig } from "./types.ts";

export type Attempt = {
  // "stopped": hit the time or spending limit. "error": the run itself broke.
  status: "finished" | "stopped" | "error";
  reason: string;
  costUsd: number;
  costMeasured: boolean;
  turns: number | null;
  transcript: string;
  // From Claude Code's first line: the plugins it loaded (name@version, not its own
  // built-in ones) and every skill it listed. Null when there was no such line.
  plugins: string[] | null;
  skills: string[] | null;
  // Skills the agent called with the Skill tool, in order, once each.
  skillsUsed: string[];
};

export const NOTHING_LOADED = { plugins: null, skills: null, skillsUsed: [] } as const satisfies Partial<Attempt>;

export const API_HOST = "api.anthropic.com";
export const API_KEY = "ANTHROPIC_API_KEY";

// extra: arguments from installExtras, already quoted for the shell.
export function claudeCommand(s: Setup, capUsd: number, extra: readonly string[] = []): string {
  return [
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1", "claude", "-p",
    "--model", s.model!, ...(s.effort ? ["--effort", s.effort] : []),
    "--output-format", "stream-json", "--verbose",
    "--max-budget-usd", String(capUsd),
    "--dangerously-skip-permissions", "--no-session-persistence", "--strict-mcp-config",
    "--disallowedTools", "WebFetch,WebSearch",
    ...extra,
  ].join(" ");
}

const parse = (line: string): Record<string, unknown> | undefined => {
  try { return JSON.parse(line) as Record<string, unknown>; } catch { return undefined; /* a line cut off by the timeout */ }
};
const strings = (v: unknown): string[] | null => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null);

// What Claude Code loaded, from its "init" line, and the skills the agent called.
export function readLoaded(stdout: string): Pick<Attempt, "plugins" | "skills" | "skillsUsed"> {
  let init: Record<string, unknown> | undefined;
  const used: string[] = [];
  for (const line of stdout.split("\n")) {
    if (!init && line.includes('"subtype":"init"')) init = parse(line);
    if (!line.includes('"Skill"')) continue;
    const content = (parse(line)?.["message"] as { content?: unknown } | undefined)?.content;
    for (const part of Array.isArray(content) ? content : []) {
      const skill = (part as { type?: unknown; name?: unknown; input?: { skill?: unknown } }) ?? {};
      if (skill.type === "tool_use" && skill.name === "Skill" && typeof skill.input?.skill === "string" && !used.includes(skill.input.skill)) used.push(skill.input.skill);
    }
  }
  const plugins = Array.isArray(init?.["plugins"])
    ? (init["plugins"] as { name?: unknown; version?: unknown; path?: unknown }[])
      .filter((p) => typeof p?.name === "string" && p.path !== "builtin")
      .map((p) => `${String(p.name)}@${typeof p.version === "string" ? p.version : "?"}`)
    : null;
  return { plugins, skills: strings(init?.["skills"]), skillsUsed: used };
}

// Reads the last "result" line Claude Code printed.
export function readClaude(stdout: string, code: number, timedOut: boolean, capUsd: number): Attempt {
  let result: Record<string, unknown> | undefined;
  for (const line of stdout.split("\n")) {
    if (line.includes('"type":"result"')) result = parse(line) ?? result;
  }
  const measured = typeof result?.["total_cost_usd"] === "number";
  const base = {
    // Assume the worst when the cost is unknown, so the spending limit still holds.
    costUsd: measured ? (result!["total_cost_usd"] as number) : capUsd,
    costMeasured: measured,
    turns: typeof result?.["num_turns"] === "number" ? result["num_turns"] : null,
    transcript: stdout,
    ...readLoaded(stdout),
  };
  if (timedOut) return { ...base, status: "stopped", reason: "ran out of time" };
  if (!result) return { ...base, status: "error", reason: `Claude Code exited (${code}) without a result` };
  if (result["subtype"] === "error_max_budget_usd") return { ...base, status: "stopped", reason: "reached the spending cap" };
  if (result["is_error"] === true || result["subtype"] !== "success") {
    return { ...base, status: "error", reason: `Claude Code reported ${String(result["result"] ?? result["subtype"]).slice(0, 200)}` };
  }
  return { ...base, status: "finished", reason: "" };
}

export async function attempt(box: Sandbox, s: Setup, prompt: string, c: SetupsConfig, extra: readonly string[] = []): Promise<Attempt> {
  const timeoutMs = c.timeoutMinutes * 60_000;
  if (s.agent === "command") {
    const r = await box.sh(s.command!, { input: prompt, timeoutMs });
    const base = { costUsd: 0, costMeasured: true, turns: null, transcript: r.stdout.toString() + r.stderr, ...NOTHING_LOADED, skillsUsed: [] };
    if (r.timedOut) return { ...base, status: "stopped", reason: "ran out of time" };
    return r.code === 0 ? { ...base, status: "finished", reason: "" } : { ...base, status: "error", reason: `the command exited ${r.code}` };
  }
  const r = await box.sh(claudeCommand(s, c.perRunCapUsd, extra), { input: prompt, timeoutMs });
  const a = readClaude(r.stdout.toString(), r.code, r.timedOut, c.perRunCapUsd);
  return { ...a, transcript: a.transcript + (r.stderr ? `\n--- stderr\n${r.stderr}` : "") };
}

// The prompt is the same for every setup.
export const promptFor = (instruction: string) => `${instruction.trim()}

---
Make this change in the current repository. The app's dependencies and its test database
are already set up, and there is no internet access. Hidden tests will check the behavior
described above, so use the names and messages it gives. Work until it's done: nobody is
available to answer questions.
`;
