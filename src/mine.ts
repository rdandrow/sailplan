import { layerOf, matchesAny, sizeOf, typeOf } from "./classify.ts";
import { run, tryRun } from "./exec.ts";
import type { RepoConfig, Task } from "./types.ts";

export type Candidate = { task: Task; lines: number; problem: string | null };

const MAX_LINES = 1500;
const git = async (repo: RepoConfig, ...args: string[]) => (await run("git", ["-C", repo.path, "-c", "core.quotePath=false", ...args])).toString();

// Every merged PR on the branch, newest first, with the reason if it can't be a task.
// Reads history only: nothing here writes to the repo.
export async function mine(repo: RepoConfig): Promise<Candidate[]> {
  const log = await git(repo, "log", "--first-parent", "--format=%H%x1f%P%x1f%s%x1f%b%x1e", repo.branch);
  const found: Candidate[] = [];
  for (const entry of log.split("\x1e")) {
    const [solution = "", parents = "", subject = "", body = ""] = entry.trim().split("\x1f");
    const merge = /^Merge pull request #(\d+) from \S+?\/(\S+)/.exec(subject);
    const squash = /^(.*) \(#(\d+)\)$/.exec(subject);
    const base = parents.split(" ")[0];
    if (!base || (!merge && !squash)) continue;
    const pr = Number(merge ? merge[1] : squash![2]);
    const branch = merge?.[2] ?? "";
    const title = merge ? body.split("\n")[0]!.trim() || branch : squash![1]!;
    found.push(await candidate(repo, { pr, branch, title, base, solution }));
  }
  return found;
}

async function candidate(repo: RepoConfig, m: { pr: number; branch: string; title: string; base: string; solution: string }): Promise<Candidate> {
  const rows = (await git(repo, "diff", "--no-renames", "--numstat", m.base, m.solution)).trim().split("\n").filter(Boolean)
    .map((line) => { const [add = "0", del = "0", file = ""] = line.split("\t"); return { file, lines: (Number(add) || 0) + (Number(del) || 0) }; });
  const inOverlay = (f: string) => repo.overlay.some((o) => f === o || f.startsWith(`${o}/`));
  const source = rows.filter((r) => matchesAny(r.file, repo.sourceMatch) && !inOverlay(r.file));
  const kept = new Set((await git(repo, "diff", "--no-renames", "--name-only", "--diff-filter=d", m.base, m.solution)).split("\n"));
  const testFiles = rows.map((r) => r.file).filter((f) => kept.has(f) && repo.tests.some((t) => matchesAny(f, [t.match])));
  const lines = source.reduce((sum, r) => sum + r.lines, 0);
  const lock = rows.find((r) => repo.lockfiles.includes(r.file));
  const problem =
    m.branch.startsWith("dependabot/") ? "dependency update"
    : source.length === 0 ? "changes no source files"
    : testFiles.length === 0 ? "changes no tests"
    : lock ? `changes ${lock.file}`
    : lines > MAX_LINES ? `too big (${lines} lines)`
    : null;
  const task: Task = {
    id: `pr-${m.pr}`, repo: repo.name, pr: m.pr, title: m.title,
    type: typeOf(m.title, m.branch).type, size: sizeOf(lines), layer: layerOf(source.map((r) => r.file), repo),
    base: m.base, solution: m.solution, testFiles, instruction: "draft",
  };
  return { task, lines, problem };
}

// A starting point only. A PR describes its solution and results, so it has to be
// rewritten as a request before an agent sees it.
export async function draftInstruction(repo: RepoConfig, c: Candidate): Promise<string> {
  const view = await tryRun("gh", ["pr", "view", String(c.task.pr), "--json", "body", "--jq", ".body"], { cwd: repo.path, timeoutMs: 30_000 }).catch(() => undefined);
  const body = view?.code === 0 ? view.stdout.toString().trim() : "(The PR's description couldn't be read. Is gh signed in?)";
  return `<!-- DRAFT. Rewrite as a request: the behavior wanted, and any name or message the
tests depend on. Remove how it was done and what was tested. Then set
"instruction: ready" in task.yaml. -->
# ${c.task.title}

${body}
`;
}
