import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { API_HOST, API_KEY, attempt, NOTHING_LOADED, promptFor, type Attempt } from "./agents.ts";
import { appendRun, at, checkInputs, instruction, loadCheck, qualityInputs, taskHash, UserError } from "./config.ts";
import { installExtras, resolveExtras, runSetupHash, unavailable } from "./extras.ts";
import { agentPatch, existingTests, grade, measureQuality, noteScore, score, visibleFailure } from "./grade.ts";
import { changeOf, combine, unmeasured } from "./quality.ts";
import { buildImage, Sandbox, stopping } from "./sandbox.ts";
import type { RepoConfig, RunRecord, Setup, SetupsConfig, Task } from "./types.ts";

export type Trial = { task: Task; setup: Setup; repeat: number };

// Why a task can't be run yet, or null.
export function notReady(task: Task, repo: RepoConfig): string | null {
  const check = loadCheck(task);
  if (!check) return "hasn't been checked";
  if (check.inputs !== checkInputs(task, repo)) return "has changed since it was checked";
  if (!check.ok) return `failed its check: ${check.reason}`;
  // Runs cost money, so none starts until its quality can be measured too.
  if (check.quality?.real.inputs !== qualityInputs(task, repo)) return "needs its quality measured again (run check)";
  const missing = unmeasured(check.quality);
  if (missing.length) return `has quality checks that couldn't be measured: ${missing.join(", ")} (run check)`;
  return task.instruction === "ready" ? null : "still has a draft instruction";
}

// Trials still to do. One that already has a result for the same task and setup is
// skipped, so a stopped run picks up where it left off. Errors are tried again. A task a
// setup can't run (older than its plugins) is left out: see unavailable().
// tasksFirst: every try of a task before the next task, for runs that may stop early.
export function pending(tasks: readonly Task[], setups: readonly Setup[], repeats: number, done: readonly RunRecord[], config: SetupsConfig, repo: RepoConfig, tasksFirst = false): Trial[] {
  const key = (...parts: (string | number)[]) => parts.join("|");
  const finished = new Set(done.filter((r) => r.outcome !== "error").map((r) => key(r.repo, r.task, r.taskHash, r.setup, r.setupHash, r.repeat)));
  const trials: Trial[] = [];
  for (const task of tasks)
    for (let repeat = 1; repeat <= repeats; repeat++)
      for (const setup of setups)
        if (!unavailable(setup, task, repo) && !finished.has(key(task.repo, task.id, taskHash(task, repo), setup.name, runSetupHash(setup, config, task, repo), repeat))) trials.push({ task, setup, repeat });
  // Otherwise try by try: a run that's cut short still has every task once. The sort keeps
  // the order of tasks and setups within a try.
  return tasksFirst ? trials : trials.sort((a, b) => a.repeat - b.repeat);
}

// Stopping early: why a run is no longer needed, or undefined. done: the setups whose
// comparison with the baseline is settled, each with the reason. The baseline goes on while
// any comparison is open, but not on a task that no setup still compared with it can run
// (one older than its plugins), and no setup runs a task the baseline can't: a look counts
// only tasks both have finished, so nothing would ever read that run.
export const ended = (setup: string, why: string) => `No more runs with ${setup}: ${why}`;
export const ALL_SETTLED = "every comparison with it is settled";

export function notNeeded(t: Trial, baseline: Setup, others: readonly Setup[], done: ReadonlyMap<string, string>, repo: RepoConfig, cantRun: typeof unavailable = unavailable): string | undefined {
  const name = t.setup.name;
  const why = done.get(name);
  if (why !== undefined) return ended(name, why);
  if (name !== baseline.name) return cantRun(baseline, t.task, repo) ? `No run of ${t.task.id} with ${name}: ${baseline.name} can't run that task, so there'd be nothing to compare it with` : undefined;
  const open = others.filter((s) => !done.has(s.name));
  if (open.length === 0) return ended(name, ALL_SETTLED);
  return open.some((s) => !cantRun(s, t.task, repo)) ? undefined : `No run of ${t.task.id} with ${name}: no setup still compared with it can run that task`;
}

export const worstCase = (trials: readonly Trial[], c: SetupsConfig) => trials.filter((t) => t.setup.agent === "claude-code").length * c.perRunCapUsd;

const redact = (text: string) => {
  const key = process.env[API_KEY];
  return key ? text.replaceAll(key, "[redacted]") : text;
};

// graded: called with the result before its quality is measured, which takes minutes. Saving
// it there means that stopping then doesn't lose a run that was paid for.
export async function runTrial(t: Trial, repo: RepoConfig, c: SetupsConfig, execute: typeof attempt = attempt, graded: (r: RunRecord) => void = () => {}): Promise<RunRecord> {
  const { task, setup, repeat } = t;
  const check = loadCheck(task)!;
  const started = new Date();
  const name = `${task.repo}-${task.id}-${setup.name}-${repeat}-${started.toISOString().replace(/[:.]/g, "")}`;
  // Before anything runs: the record must describe the setup as it was used, even if a
  // file it reads changes during the run.
  const resolved = resolveExtras(setup, task, repo);
  const filedUnder = runSetupHash(setup, c, task, repo, resolved);
  const dir = at("work", "runs", name);
  mkdirSync(dir, { recursive: true });
  const image = await buildImage(task, repo, c.claudeCodeVersion);

  const paid = setup.agent === "claude-code";
  const box = await Sandbox.start(image, repo, paid ? { allowHosts: [API_HOST], secretEnv: [API_KEY] } : {});
  let a: Attempt;
  let patch: Buffer = Buffer.alloc(0);
  let durationMs = 0;
  let pluginCommit: string | null = null;
  // Once the agent has run, its cost must be recorded whatever happens next.
  try {
    const extras = await installExtras(box, setup, task, repo, resolved).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))));
    if (extras instanceof Error) {
      // A broken run, recorded like any other, so the runs after it still go ahead.
      a = { status: "error", reason: `couldn't set up ${setup.name}: ${extras.message.slice(0, 200)}`, costUsd: 0, costMeasured: true, turns: null, transcript: "", ...NOTHING_LOADED, skillsUsed: [] };
    } else if (stopping()) {
      a = { status: "error", reason: "stopped before the agent started", costUsd: 0, costMeasured: true, turns: null, transcript: "", ...NOTHING_LOADED, skillsUsed: [] };
    } else {
      pluginCommit = extras.pluginCommit;
      const begin = Date.now();
      a = await execute(box, setup, promptFor(instruction(task)), c, extras.args);
      durationMs = Date.now() - begin;
      const missing = notLoaded(setup, a);
      // The run wasn't the setup it claims to be, so its result says nothing about it.
      if (missing.length && a.status !== "error") a = { ...a, status: "error", reason: `Claude Code didn't load ${missing.join(", ")}` };
    }
    writeFileSync(join(dir, "transcript.txt"), redact(a.transcript));
    if (paid) writeFileSync(join(dir, "blocked-hosts.txt"), (await box.blocked()).join("\n") + "\n");
    if (a.status === "finished") {
      try {
        patch = await agentPatch(box, repo);
        writeFileSync(join(dir, "change.patch"), patch);
      } catch (e) {
        a = { ...a, status: "error", reason: `couldn't read the agent's changes: ${(e as Error).message.slice(0, 200)}` };
      }
    }
  } finally {
    await box.close();
  }

  const record: RunRecord = {
    at: started.toISOString(), repo: task.repo, task: task.id, taskHash: taskHash(task, repo),
    type: task.type, size: task.size, layer: task.layer,
    setup: setup.name, setupHash: filedUnder, repeat,
    outcome: a.status === "error" ? "error" : "fail", reason: a.reason, visible: a.status === "stopped",
    costUsd: a.costUsd, costMeasured: a.costMeasured, durationMs, turns: a.turns,
    testsPassed: 0, testsTotal: check.failToPass.length + check.passToPass.length,
    quality: null, pluginCommit, plugins: a.plugins, skills: a.skills, skillsUsed: a.skillsUsed,
  };
  if (a.status !== "finished") return record;
  if (patch.length === 0) return { ...record, reason: "changed nothing", visible: true };
  let result: RunRecord;
  let applied: boolean;
  try {
    const existing = await existingTests(task, repo);
    const g = await grade(image, task, repo, patch, `${name}.log`);
    const s = score(check, g);
    noteScore(g.log, s);
    result = { ...record, outcome: s.passed === s.total ? "pass" : "fail", reason: s.reason, visible: visibleFailure(g, s, existing), testsPassed: s.passed };
    applied = g.applied;
  } catch (e) {
    return { ...record, outcome: "error", reason: `grading broke: ${(e as Error).message.slice(0, 200)}` };
  }
  if (!applied || !check.quality) return result;
  const { before, real: { realLines } } = check.quality;
  // Every check starts as "didn't run", so stopping here leaves that on record.
  const unfinished = { ...result, quality: combine(qualityInputs(task, repo), before, {}, changeOf(patch, repo), realLines) };
  graded(unfinished);
  try {
    return { ...result, quality: await measureQuality(image, task, repo, before, patch, realLines, `${name}-quality.log`) };
  } catch {
    return unfinished;
  }
}

// The setup's plugins Claude Code didn't say it loaded. With no init line, there's no
// proof that any of them loaded.
export function notLoaded(s: Setup, a: Pick<Attempt, "plugins">): string[] {
  if (!s.plugins) return [];
  if (a.plugins === null) return s.plugins.names;
  const loaded = new Set(a.plugins.map((p) => p.replace(/@[^@]*$/, "")));
  return s.plugins.names.filter((n) => !loaded.has(n));
}

export async function runAll(
  trials: readonly Trial[], repo: RepoConfig, c: SetupsConfig, maxUsd: number,
  say: (s: string) => void, one: typeof runTrial = runTrial, save: typeof appendRun = appendRun,
  // Asked before each run: a line saying why it isn't needed, or undefined. For stopping
  // early (notNeeded). Each different line is said once.
  skip: (t: Trial) => string | undefined = () => undefined,
): Promise<{ spent: number; ran: number; skipped: number; stopped: string | null }> {
  let spent = 0, ran = 0, errors = 0;
  const told = new Set<string>();
  let skips = 0;
  // Counted for each setup too: setups take turns, so one that always breaks would
  // otherwise be hidden by the good runs of the others, and go on being paid for.
  const errorsOf = new Map<string, number>();
  for (const t of trials) {
    const why = skip(t);
    if (why !== undefined) {
      if (!told.has(why)) say(why);
      told.add(why);
      skips++;
      continue;
    }
    const next = t.setup.agent === "claude-code" ? c.perRunCapUsd : 0;
    if (spent + next > maxUsd) return { spent, ran, skipped: skips, stopped: `the next run could pass the $${maxUsd} limit` };
    say(`${t.task.id} with ${t.setup.name}, try ${t.repeat}...`);
    // Saved again once its quality is measured: loadRuns keeps the last.
    const r = await one(t, repo, c, undefined, save);
    save(r);
    ran++;
    spent += r.costUsd;
    say(`  ${r.outcome}: ${r.reason} ($${r.costUsd.toFixed(2)}${r.costMeasured ? "" : ", assumed"}, ${(r.durationMs / 60_000).toFixed(1)} min)`);
    if (stopping()) return { spent, ran, skipped: skips, stopped: "you stopped it" };
    const broke = r.outcome === "error";
    errors = broke ? errors + 1 : 0;
    errorsOf.set(t.setup.name, broke ? (errorsOf.get(t.setup.name) ?? 0) + 1 : 0);
    if (errorsOf.get(t.setup.name) === 3) return { spent, ran, skipped: skips, stopped: `three runs in a row with ${t.setup.name} broke, so something is wrong with that setup` };
    if (errors === 3) return { spent, ran, skipped: skips, stopped: "three runs in a row broke, so something is wrong" };
  }
  return { spent, ran, skipped: skips, stopped: null };
}

export function requireKey(trials: readonly Trial[]): void {
  if (trials.some((t) => t.setup.agent === "claude-code") && !process.env[API_KEY]) {
    throw new UserError(`Set ${API_KEY} first. Runs are billed to that key.`);
  }
}
