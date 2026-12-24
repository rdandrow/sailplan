import { spawn } from "node:child_process";

export type Result = { code: number; stdout: Buffer; stderr: string; timedOut: boolean };
export type Options = { input?: Buffer | string; timeoutMs?: number; stoppable?: boolean; cwd?: string; env?: Record<string, string> };

const running = new Set<number>();
let interrupted = false;
const end = (pid: number) => { try { process.kill(-pid, "SIGTERM"); } catch { /* it just ended */ } };
// Ends the commands marked stoppable, with anything they started, and any that start later:
// a build can begin just after the tool is stopped. The others are left to finish, because
// the tool has to know what they did before it can clean up after them.
export function interrupt(): void {
  interrupted = true;
  for (const pid of running) end(pid);
}

export function tryRun(command: string, args: readonly string[], options: Options = {}): Promise<Result> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ["pipe", "pipe", "pipe"],
      // Its own process group, so Ctrl-C reaches only this process, which then stops in order.
      detached: true });
    if (options.stoppable && child.pid) {
      running.add(child.pid);
      if (interrupted) end(child.pid);
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, options.timeoutMs);
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    // The process may exit without reading its input; its exit code says what matters.
    child.stdin.on("error", () => {});
    child.on("error", (e) => { clearTimeout(timer); fail(e); });
    child.on("close", (code) => {
      if (child.pid) running.delete(child.pid);
      clearTimeout(timer);
      done({ code: code ?? 1, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString(), timedOut });
    });
    child.stdin.end(options.input ?? "");
  });
}

export async function run(command: string, args: readonly string[], options: Options = {}): Promise<Buffer> {
  const r = await tryRun(command, args, options);
  if (r.code !== 0) throw new Error(`${command} ${args.slice(0, 4).join(" ")} failed (${r.timedOut ? "timed out" : `exit ${r.code}`}):\n${(r.stderr || r.stdout.toString()).slice(-3000)}`);
  return r.stdout;
}
