// What a Claude Code setup is given beyond its model: plugins, instructions, settings and
// the repo's own files that the repo config strips. All of it goes outside /work or is
// left out of the agent's change, so none of it can be graded as the agent's work.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { instructionsText, ROOT, setupHash, UserError } from "./config.ts";
import { exportCommit, overlayTar, type Sandbox } from "./sandbox.ts";
import type { RepoConfig, Setup, SetupsConfig, Task } from "./types.ts";

// Where the extras go in the sandbox. Root owns it, so the agent can only read it.
export const EXTRAS_DIR = "/opt/sailplan";

// Settings files a repo keeps under .claude: never put back, since they can enable plugins
// from a marketplace the sandbox can't reach. The setup's own settings take their place.
const REPO_SETTINGS = [".claude/settings.json", ".claude/settings.local.json"];

const git = (dir: string, args: readonly string[]): string | null => {
  try {
    return execFileSync("git", ["-C", dir, ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  } catch {
    return null;
  }
};

// When work on the task's PR started, as far as git can tell: the earliest of its base
// commit, the commit its branch left from, and its own commits' author dates (a rebase
// keeps those). The base alone isn't enough: it's the main branch just before the merge,
// which can be days after the PR's work began, and a branch rebased onto it has commits
// older than it. Null when git can't tell: a PR merged as one commit (GitHub's squash
// button) has only the time it was merged.
export function startedAt(task: Task, repo: RepoConfig): string | null {
  const base = git(repo.path, ["show", "-s", "--format=%cI", `${task.base}^{commit}`]);
  const parents = git(repo.path, ["show", "-s", "--format=%P", `${task.solution}^{commit}`]);
  if (!base || parents === null) throw new UserError(`${repo.name}: can't read ${task.id}'s commits in ${repo.path}`);
  const [main, branch] = parents.split(" ");
  if (!main || !branch) return null;
  const fork = git(repo.path, ["merge-base", main, branch]);
  const authored = git(repo.path, ["log", "--format=%aI", `${main}..${branch}`]);
  // Without these the base would be used alone, and it can be too late.
  if (!fork || authored === null) throw new UserError(`${repo.name}: can't read the history of ${task.id}'s branch in ${repo.path}`);
  return [base, git(repo.path, ["show", "-s", "--format=%cI", fork]), ...authored.split("\n")]
    .filter((d): d is string => !!d)
    .reduce((x, y) => (Date.parse(y) < Date.parse(x) ? y : x));
}

export type PluginCommit = { commit: string } | { skip: string };

// The plugin repo's commit a task runs with, or why the task can't run with this setup.
// Null for a setup with no plugins.
export function pluginCommit(s: Setup, task: Task, repo: RepoConfig): PluginCommit | null {
  const p = s.plugins;
  if (!p) return null;
  const source = resolve(ROOT, p.repo);
  let commit: string;
  if (p.at === "task") {
    const when = startedAt(task, repo);
    if (when === null) return { skip: `it was merged as one commit, so git can't tell when work on it began, or which ${p.repo} it should get` };
    const found = git(source, ["rev-list", "-1", "--first-parent", `--before=${when}`, p.branch]);
    if (found === null) throw new UserError(`${s.name}: can't read the history of ${p.branch} in ${p.repo}`);
    if (found === "") return { skip: `it's older than ${p.repo} (work on it started ${when.slice(0, 10)})` };
    commit = found;
  } else {
    if (git(source, ["cat-file", "-e", `${p.at}^{commit}`]) === null) throw new UserError(`${s.name}: ${p.repo} has no commit ${p.at}`);
    commit = p.at;
  }
  const missing = p.names.filter((n) => git(source, ["cat-file", "-e", `${commit}:${p.dir}/${n}/.claude-plugin/plugin.json`]) === null);
  if (missing.length) return { skip: `${missing.join(", ")} didn't exist yet in ${p.repo} at ${commit.slice(0, 12)}` };
  return { commit };
}

// The parts of a setup that are read from outside its config. A run reads them once, and
// both installs them and files its result under them, so a pull or an edit while its
// image builds can't make the result describe something the agent didn't have.
export type Resolved = { plugins: PluginCommit | null; instructions: string | null };
export const resolveExtras = (s: Setup, task: Task, repo: RepoConfig): Resolved => ({ plugins: pluginCommit(s, task, repo), instructions: instructionsText(s) });

// The hash a run's result is filed under: the setup's, plus the plugin commit this task
// resolves to. So a result made with other plugin files never counts as this setup's,
// even when "as of the task" picks another commit after the plugin repo's history changes.
export function runSetupHash(s: Setup, c: SetupsConfig, task: Task, repo: RepoConfig, { plugins, instructions }: Resolved = resolveExtras(s, task, repo)): string {
  const own = setupHash(s, c, instructions);
  return plugins && "commit" in plugins ? `${own}@${plugins.commit.slice(0, 12)}` : own;
}

// Whether a stored result still describes this setup. "unchecked": its plugin commit can't
// be looked up here (a clone is missing), but nothing else about the setup has changed.
export function resultState(storedHash: string, s: Setup, c: SetupsConfig, task: Task, repo: RepoConfig): "current" | "stale" | "unchecked" {
  try {
    return storedHash === runSetupHash(s, c, task, repo) ? "current" : "stale";
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return storedHash.startsWith(`${setupHash(s, c)}@`) ? "unchecked" : "stale";
  }
}

// Results whose plugin commit can't be looked up may come from several commits. Only those
// from the one run last are kept, so an outdated result isn't counted as another try.
export function lastFiled<R extends { at: string; repo: string; task: string; setup: string; setupHash: string }>(runs: readonly R[]): R[] {
  const last = new Map<string, R>();
  const key = (r: R) => [r.repo, r.task, r.setup].join("|");
  for (const r of runs) { const l = last.get(key(r)); if (!l || Date.parse(r.at) >= Date.parse(l.at)) last.set(key(r), r); }
  return runs.filter((r) => last.get(key(r))!.setupHash === r.setupHash);
}

// The plugin commit a run would use, for the plan shown before paying. A pick that is the
// newest commit in the local clone may only mean that the clone hasn't been pulled.
export function pluginNote(s: Setup, task: Task, repo: RepoConfig): string | null {
  const r = pluginCommit(s, task, repo);
  if (!s.plugins || !r || "skip" in r) return null;
  const source = resolve(ROOT, s.plugins.repo);
  const date = git(source, ["show", "-s", "--format=%cs", r.commit]);
  const newest = s.plugins.at === "task" && git(source, ["rev-parse", `${s.plugins.branch}^{commit}`]) === r.commit;
  return `${s.plugins.repo} at ${r.commit.slice(0, 12)} (${date})${newest ? `. WARNING: that's the newest commit in this clone, so pull ${s.plugins.branch} there first in case a later one should be used` : ""}`;
}

// Why a setup's repoFiles can't be used with this repo, or null. Checked before any run.
export function repoFilesProblem(s: Setup, repo: RepoConfig): string | null {
  const kept = (s.repoFiles ?? []).filter((f) => !repo.strip.includes(f));
  return kept.length ? `${s.name}: repoFiles ${kept.join(", ")} aren't stripped by ${repo.name}, so the agent already has them` : null;
}

// The repo's settings files to remove after putting back these paths: only those inside them.
export const settingsToDrop = (files: readonly string[]) => REPO_SETTINGS.filter((p) => files.some((f) => p === f || p.startsWith(`${f}/`)));

// Why this task can't run with this setup, or null.
export function unavailable(s: Setup, task: Task, repo: RepoConfig): string | null {
  const r = pluginCommit(s, task, repo);
  return r && "skip" in r ? r.skip : null;
}

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

// Puts a setup's extras in a started sandbox. Returns the Claude Code arguments that load
// them, and the plugin commit used.
export async function installExtras(box: Pick<Sandbox, "copyIn" | "must">, s: Setup, task: Task, repo: RepoConfig, resolved = resolveExtras(s, task, repo)): Promise<{ args: string[]; pluginCommit: string | null }> {
  const args: string[] = [];
  let commit: string | null = null;
  const stage = mkdtempSync(join(tmpdir(), "sailplan-extras-"));
  const source = mkdtempSync(join(tmpdir(), "sailplan-plugins-"));
  try {
    const found = resolved.plugins;
    if (found && "skip" in found) throw new UserError(`${task.id} can't run with ${s.name}: ${found.skip}`);
    if (found && s.plugins) {
      commit = found.commit;
      await exportCommit({ path: resolve(ROOT, s.plugins.repo) }, commit, source);
      for (const name of s.plugins.names) {
        cpSync(join(source, s.plugins.dir, name), join(stage, "plugins", name), { recursive: true, verbatimSymlinks: true });
        args.push("--plugin-dir", `${EXTRAS_DIR}/plugins/${name}`);
      }
    }
    if (s.settings) {
      writeFileSync(join(stage, "settings.json"), JSON.stringify(s.settings, null, 2) + "\n");
      args.push("--settings", `${EXTRAS_DIR}/settings.json`);
    }
    if (resolved.instructions !== null) {
      writeFileSync(join(stage, "instructions.md"), resolved.instructions);
      args.push("--append-system-prompt", `"$(cat ${EXTRAS_DIR}/instructions.md)"`);
    }
    if (args.length) await box.copyIn(stage, EXTRAS_DIR);
  } finally {
    rmSync(stage, { recursive: true, force: true });
    rmSync(source, { recursive: true, force: true });
  }

  const files = s.repoFiles ?? [];
  if (files.length) {
    const problem = repoFilesProblem(s, repo);
    if (problem) throw new UserError(problem);
    const tar = await overlayTar(repo, task.base, files);
    if (tar.length) {
      const drop = settingsToDrop(files);
      // Kept out of git too: the agent sees a clean tree, and can't commit them by mistake.
      await box.must(`tar -x${drop.length ? ` && rm -f -- ${drop.map(quote).join(" ")}` : ""} && printf '%s\\n' ${files.map((f) => quote(`/${f}`)).join(" ")} >> .git/info/exclude`, { input: tar });
    }
  }
  return { args, pluginCommit: commit };
}
