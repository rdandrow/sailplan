import { spawn } from "node:child_process";

export type Result = { code: number; stdout: Buffer; stderr: string; timedOut: boolean };
export type Options = { input?: Buffer | string; timeoutMs?: number; cwd?: string; env?: Record<string, string> };

export function tryRun(command: string, args: readonly string[], options: Options = {}): Promise<Result> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ["pipe", "pipe", "pipe"],
      // Its own process group, so Ctrl-C reaches only this process, which then stops in order.
      detached: true });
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
