import { randomBytes } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { at, checkInputs } from "./config.ts";
import { interrupt, run, tryRun, type Options, type Result } from "./exec.ts";
import type { RepoConfig, Task } from "./types.ts";

const PROXY_IMAGE = "node:22-bookworm-slim";
const LABEL = "sailplan=1";
const docker = (args: readonly string[], options?: Options) => run("docker", args, options);

// Writes a commit's files to a folder, all of them. Not git archive: it leaves out files
// the repo marks export-ignore, so an agent would get an incomplete repo. The index is a
// temporary one, so nothing in the real repo changes.
export async function exportCommit(repo: Pick<RepoConfig, "path">, commit: string, dir: string): Promise<void> {
  const index = mkdtempSync(join(tmpdir(), "sailplan-index-"));
  const env = { GIT_INDEX_FILE: join(index, "index") };
  try {
    await run("git", ["-C", repo.path, "read-tree", commit], { env });
    await run("git", ["-C", repo.path, "checkout-index", "--all", `--prefix=${dir}/`], { env });
  } finally {
    rmSync(index, { recursive: true, force: true });
  }
}

// The PR's own tests, as a tar of the overlay paths that exist after the change. Or, given
// paths, a tar of those as they were at the commit.
export async function overlayTar(repo: RepoConfig, commit: string, paths: readonly string[] = repo.overlay): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), "sailplan-overlay-"));
  try {
    await exportCommit(repo, commit, dir);
    const present = paths.filter((p) => existsSync(join(dir, p)));
    if (present.length === 0) return Buffer.alloc(0);
    // Without this, macOS adds "._" files that a test runner could pick up.
    return await run("tar", ["--no-xattrs", "-c", "-C", dir, "--", ...present], { env: { COPYFILE_DISABLE: "1" } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Builds the repo as it was before the PR: no history and no remote, so the real
// change isn't sitting in the image. Docker's cache makes a repeat build quick.
export async function buildImage(task: Task, repo: RepoConfig, claudeCodeVersion: string): Promise<string> {
  const tag = `sailplan/${task.repo}:${task.id}-${checkInputs(task, repo)}`;
  const dir = mkdtempSync(join(tmpdir(), "sailplan-build-"));
  try {
    await exportCommit(repo, task.base, dir);
    for (const path of repo.strip) rmSync(join(dir, path), { recursive: true, force: true });
    const inner = `${tag}-deps`;
    await docker(["build", "-q", "--label", LABEL, "-f", at("config", "repos", repo.dockerfile),
      "--build-arg", `CLAUDE_CODE_VERSION=${claudeCodeVersion}`, "-t", inner, dir], { timeoutMs: 30 * 60_000, stoppable: true });
    // One starting commit, so an agent can use git and its changes can be read back.
    const commit = "git init -q && git config user.name sandbox && git config user.email sandbox@localhost && git add -A && git commit -qm start";
    await docker(["build", "-q", "--label", LABEL, "-t", tag, "-"], { input: `FROM ${inner}\nRUN ${commit}\n` });
    return tag;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A tar of a folder under a new name, with every file owned by root and readable by all,
// whoever made it and whatever their umask. docker cp alone keeps the host user's id, so
// on a host where that's 1000, the agent's own id, it could change the files.
export async function rootTar(hostDir: string, name: string): Promise<Buffer> {
  const parent = mkdtempSync(join(tmpdir(), "sailplan-copy-"));
  try {
    // Links stay as they are: by default they'd be rewritten to point into this folder.
    cpSync(hostDir, join(parent, name), { recursive: true, verbatimSymlinks: true });
    const open = (dir: string) => {
      chmodSync(dir, 0o755);
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) open(join(dir, e.name));
        else if (e.isFile()) chmodSync(join(dir, e.name), 0o755);
      }
    };
    open(join(parent, name));
    const bsd = (await run("tar", ["--version"])).toString().startsWith("bsdtar");
    const owner = bsd ? ["--no-xattrs", "--uid", "0", "--gid", "0"] : ["--owner=0", "--group=0", "--numeric-owner"];
    return await run("tar", [...owner, "-c", "-f", "-", "-C", parent, "--", name], { env: { COPYFILE_DISABLE: "1" } });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

let stopped: Promise<void> | null = null;
// Set when the owner stops the tool. What a sandbox gives after that is cut short, so it
// must not count as a result.
export const stopping = () => stopped !== null;
// Resolves once every sandbox that was open is gone. One that was still starting cleans up
// after itself, so wait for the work that started it too.
export function stop(): Promise<void> {
  if (!stopped) {
    stopped = Promise.resolve().then(closeAll);
    interrupt();
  }
  return stopped;
}
// What to do on each Ctrl-C. Under npm one arrives twice, about a millisecond apart, so only
// a later one means "don't wait".
export function onCtrlC(): (now: number) => "stop" | "ignore" | "exit" {
  let first: number | null = null;
  return (now) => {
    if (first === null) { first = now; return "stop"; }
    return now - first < 1000 ? "ignore" : "exit";
  };
}
// Runs work whose result would be wrong if the tool was stopped part way.
export async function whole<T>(work: Promise<T>): Promise<T> {
  const result = await work;
  if (stopped) throw new Error("stopped before it finished");
  return result;
}

// Waits up to a minute for a service. Not once the tool is stopped: the service's container
// is gone by then, and waiting on would outlast the time the tool is given to finish, which
// loses a run that was graded and not yet saved.
export async function waitFor(name: string, ready: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (await ready()) return;
    if (stopped) throw new Error("stopped while it was starting");
    await new Promise((r) => setTimeout(r, 1000));
    if (stopped) throw new Error("stopped while it was starting");
  }
  throw new Error(`The ${name} service wasn't ready after 60 seconds`);
}

const open = new Set<Sandbox>();
export async function closeAll(): Promise<void> {
  await Promise.all([...open].map((s) => s.close()));
}

// One disposable copy of the repo with its services, on a network with no internet.
export class Sandbox {
  readonly #id = `sailplan-${randomBytes(5).toString("hex")}`;
  readonly #containers: string[] = [];
  #network = false;

  // allowHosts: the only internet hosts reachable from inside. None by default.
  // secretEnv: names of variables passed through from this process, never written out.
  static async start(image: string, repo: RepoConfig, options: { allowHosts?: string[]; secretEnv?: string[] } = {}): Promise<Sandbox> {
    if (stopped) throw new Error("stopped before it started");
    const box = new Sandbox();
    open.add(box);
    try {
      await box.#start(image, repo, options.allowHosts ?? [], options.secretEnv ?? []);
      return box;
    } catch (e) {
      await box.close();
      throw e;
    }
  }

  // Between the steps of starting: what stop() removed can't include the step under way.
  #goOn(): void {
    if (stopped) throw new Error("stopped while it was starting");
  }

  async #run(name: string, args: readonly string[]): Promise<void> {
    this.#containers.push(`${this.#id}-${name}`);
    await docker(["run", "-d", "--label", LABEL, "--name", `${this.#id}-${name}`, "--network", this.#id, "--network-alias", name, ...args]);
    this.#goOn();
  }

  async #start(image: string, repo: RepoConfig, allowHosts: string[], secretEnv: string[]): Promise<void> {
    await docker(["network", "create", "--internal", "--label", LABEL, this.#id]);
    this.#network = true;
    this.#goOn();
    const envArgs = (env: Record<string, string>) => Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
    for (const s of repo.services) await this.#run(s.name, [...envArgs(s.env), s.image]);

    const env: Record<string, string> = { ...repo.env };
    if (allowHosts.length > 0) {
      await this.#run("proxy", ["-v", `${at("src", "proxy.mjs")}:/proxy.mjs:ro`, PROXY_IMAGE, "node", "/proxy.mjs", ...allowHosts]);
      await docker(["network", "connect", "bridge", `${this.#id}-proxy`]);
      const direct = ["localhost", "127.0.0.1", ...repo.services.map((s) => s.name)].join(",");
      Object.assign(env, { HTTPS_PROXY: "http://proxy:8080", HTTP_PROXY: "http://proxy:8080", NO_PROXY: direct });
    }
    await this.#run("work", [...envArgs(env), ...secretEnv.flatMap((name) => ["-e", name]),
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "2048", "--memory", "6g",
      "--init", image, "sleep", "infinity"]);
    for (const s of repo.services) await this.#until(s.name, s.ready);
  }

  #until(name: string, ready: string): Promise<void> {
    return waitFor(name, async () => (await tryRun("docker", ["exec", `${this.#id}-${name}`, "sh", "-c", ready])).code === 0);
  }

  sh(command: string, options?: Options): Promise<Result> {
    return tryRun("docker", ["exec", "-i", `${this.#id}-work`, "bash", "-c", command], options);
  }

  // Copies a folder's contents to a new path outside /work, owned by root, so the agent
  // can read them but not change them, and they never show up in its change.
  async copyIn(hostDir: string, path: string): Promise<void> {
    if (path.startsWith("/work")) throw new Error(`${path} is inside the repo the agent changes`);
    await docker(["cp", "-", `${this.#id}-work:${dirname(path)}`], { input: await rootTar(hostDir, basename(path)) });
    const r = await this.sh(`find '${path}' ! -user 0 -o ! -type l ! -readable | head -5`);
    if (r.code !== 0 || r.stdout.length) throw new Error(`${path} isn't readable and owned by root in the sandbox: ${r.stdout}${r.stderr}`);
  }

  async must(command: string, options?: Options): Promise<Buffer> {
    const r = await this.sh(command, options);
    if (r.code !== 0) throw new Error(`In the sandbox, "${command.slice(0, 80)}" failed (${r.timedOut ? "timed out" : `exit ${r.code}`}):\n${(r.stderr || r.stdout.toString()).slice(-2000)}`);
    return r.stdout;
  }

  // Hosts the sandbox tried to reach and was refused.
  async blocked(): Promise<string[]> {
    const r = await tryRun("docker", ["logs", `${this.#id}-proxy`]);
    return [...new Set([...r.stdout.toString().matchAll(/^blocked (\S+)/gm)].map((m) => m[1]!))];
  }

  async close(): Promise<void> {
    open.delete(this);
    if (this.#containers.length) await tryRun("docker", ["rm", "-f", "-v", ...this.#containers]);
    if (this.#network) await tryRun("docker", ["network", "rm", this.#id]);
  }
}

export function writeLog(name: string, text: string): string {
  mkdirSync(at("work", "logs"), { recursive: true });
  const path = at("work", "logs", name);
  writeFileSync(path, text);
  return path;
}
