// What a Claude Code setup is given beyond its model: plugins, instructions, settings and
// the repo's own files that the repo config strips. All of it goes outside /work or is
// left out of the agent's change, so none of it can be graded as the agent's work.
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { at, ROOT, UserError } from "./config.ts";
import { exportCommit, overlayTar, type Sandbox } from "./sandbox.ts";
import type { RepoConfig, Setup, Task } from "./types.ts";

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

export type PluginCommit = { commit: string } | { skip: string };

// The plugin repo's commit a task runs with, or why the task can't run with this setup.
// Null for a setup with no plugins.
export function pluginCommit(s: Setup, task: Task, repo: RepoConfig): PluginCommit | null {
  const p = s.plugins;
  if (!p) return null;
  const source = resolve(ROOT, p.repo);
  let commit: string;
  if (p.at === "task") {
    const when = git(repo.path, ["show", "-s", "--format=%cI", `${task.base}^{commit}`]);
    if (!when) throw new UserError(`${repo.name}: can't read the date of ${task.id}'s base commit ${task.base.slice(0, 12)}`);
    const found = git(source, ["rev-list", "-1", "--first-parent", `--before=${when}`, p.branch]);
    if (found === null) throw new UserError(`${s.name}: can't read the history of ${p.branch} in ${p.repo}`);
    if (found === "") return { skip: `it's older than ${p.repo} (its base commit is from ${when.slice(0, 10)})` };
    commit = found;
  } else {
    if (git(source, ["cat-file", "-e", `${p.at}^{commit}`]) === null) throw new UserError(`${s.name}: ${p.repo} has no commit ${p.at}`);
    commit = p.at;
  }
  const missing = p.names.filter((n) => git(source, ["cat-file", "-e", `${commit}:${p.dir}/${n}/.claude-plugin/plugin.json`]) === null);
  if (missing.length) return { skip: `${missing.join(", ")} didn't exist yet in ${p.repo} at ${commit.slice(0, 12)}` };
  return { commit };
}

// Why this task can't run with this setup, or null.
export function unavailable(s: Setup, task: Task, repo: RepoConfig): string | null {
  const r = pluginCommit(s, task, repo);
  return r && "skip" in r ? r.skip : null;
}

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

// Puts a setup's extras in a started sandbox. Returns the Claude Code arguments that load
// them, and the plugin commit used.
export async function installExtras(box: Sandbox, s: Setup, task: Task, repo: RepoConfig): Promise<{ args: string[]; pluginCommit: string | null }> {
  const args: string[] = [];
  let commit: string | null = null;
  const stage = mkdtempSync(join(tmpdir(), "sailplan-extras-"));
  const source = mkdtempSync(join(tmpdir(), "sailplan-plugins-"));
  try {
    // mkdtemp makes the folder private; docker cp keeps the mode, and the agent must read it.
    chmodSync(stage, 0o755);
    const found = pluginCommit(s, task, repo);
    if (found && "skip" in found) throw new UserError(`${task.id} can't run with ${s.name}: ${found.skip}`);
    if (found && s.plugins) {
      commit = found.commit;
      await exportCommit({ path: resolve(ROOT, s.plugins.repo) }, commit, source);
      for (const name of s.plugins.names) {
        cpSync(join(source, s.plugins.dir, name), join(stage, "plugins", name), { recursive: true });
        args.push("--plugin-dir", `${EXTRAS_DIR}/plugins/${name}`);
      }
    }
    if (s.settings) {
      writeFileSync(join(stage, "settings.json"), JSON.stringify(s.settings, null, 2) + "\n");
      args.push("--settings", `${EXTRAS_DIR}/settings.json`);
    }
    if (s.instructions !== undefined) {
      writeFileSync(join(stage, "instructions.md"), readFileSync(at(s.instructions)));
      args.push("--append-system-prompt", `"$(cat ${EXTRAS_DIR}/instructions.md)"`);
    }
    if (args.length) await box.copyIn(stage, EXTRAS_DIR);
  } finally {
    rmSync(stage, { recursive: true, force: true });
    rmSync(source, { recursive: true, force: true });
  }

  const files = s.repoFiles ?? [];
  if (files.length) {
    const kept = files.filter((f) => !repo.strip.includes(f));
    if (kept.length) throw new UserError(`${s.name}: repoFiles ${kept.join(", ")} aren't stripped by ${repo.name}, so the agent already has them`);
    const tar = await overlayTar(repo, task.base, files);
    if (tar.length) {
      // Kept out of git too: the agent sees a clean tree, and can't commit them by mistake.
      await box.must(`tar -x && rm -f -- ${REPO_SETTINGS.map(quote).join(" ")} && printf '%s\\n' ${files.map((f) => quote(`/${f}`)).join(" ")} >> .git/info/exclude`, { input: tar });
    }
  }
  return { args, pluginCommit: commit };
}
