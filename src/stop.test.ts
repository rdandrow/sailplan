// In a file of its own: once the tool is stopped, it stays stopped.
import assert from "node:assert/strict";
import { test } from "node:test";
import { interrupt, tryRun } from "./exec.ts";
import { record, repo, setups, task } from "./fixtures.ts";
import { measureQuality } from "./grade.ts";
import { runAll } from "./runner.ts";
import { onCtrlC, Sandbox, stop, stopping, waitFor, whole } from "./sandbox.ts";

test("Ctrl-C doesn't reach the commands it runs, so none is cut short before the tool knows", async () => {
  const group = Number((await tryRun("sh", ["-c", "ps -o pgid= -p $$"])).stdout);
  const own = Number((await tryRun("ps", ["-o", "pgid=", "-p", String(process.pid)])).stdout);
  assert.ok(group > 0 && own > 0);
  assert.notEqual(group, own);
});

test("work that was going on when the tool stopped gives no result", async () => {
  assert.equal(await whole(Promise.resolve("done")), "done");
  let finish = (_: string) => {};
  const cut = whole(new Promise<string>((r) => { finish = r; }));
  // A sandbox waiting for its database, whose container stop() removes: it never gets ready.
  const began = Date.now();
  const waiting = waitFor("db", async () => false);
  const build = tryRun("sh", ["-c", "sleep 20 & wait"], { stoppable: true });
  // Long enough for the build to start its own command, which must end with it.
  await new Promise((r) => setTimeout(r, 200));
  await stop();
  assert.equal(stopping(), true);
  finish("0 tests passed");
  await assert.rejects(cut, /stopped before it finished/);
  await assert.rejects(waiting, /stopped while it was starting/);
  assert.ok(Date.now() - began < 5000, "it doesn't wait out the full minute, while a graded run waits to be saved");
  await assert.rejects(Sandbox.start("none", repo), /stopped before it started/);
  assert.notEqual((await build).code, 0, "stopping ends a build that was under way");
  assert.ok(Date.now() - began < 5000, "and what the build had started, which would hold it open");
});

test("once stopped, no further run starts and a quality check gives no measurement", async () => {
  assert.equal(stopping(), true);
  const trials = [1, 2, 3].map((repeat) => ({ task, setup: setups.setups[0]!, repeat }));
  const saved: unknown[] = [];
  const r = await runAll(trials, repo, setups, 100, () => {}, async () => record({ costUsd: 2 }), (x) => saved.push(x));
  assert.deepEqual(r, { spent: 2, ran: 1, skipped: 0, stopped: "you stopped it" });
  assert.equal(saved.length, 1, "the run that was under way is still saved");
  // Not "the sandbox broke", which would be saved as a measurement that failed.
  await assert.rejects(measureQuality("none", task, repo, {}, Buffer.alloc(0), 1, "none.log"), /stopped before it started/);
});

test("one Ctrl-C that npm passes on twice only stops, and a later one quits", () => {
  const act = onCtrlC();
  assert.deepEqual([act(5000), act(5001), act(5999), act(6000)], ["stop", "ignore", "ignore", "exit"]);
});

// The tool is stopped by now, so the build here ends as it starts: the test above is the one
// that shows a build under way ends with what it started.
test("stopping ends a command that can be stopped, also one started later, and no other", async () => {
  const started = Date.now();
  const build = tryRun("sh", ["-c", "sleep 20 & wait"], { stoppable: true });
  const other = tryRun("sh", ["-c", "sleep 1; echo finished"]);
  await new Promise((r) => setTimeout(r, 200));
  interrupt();
  assert.notEqual((await build).code, 0);
  // An image build that begins just after Ctrl-C, once its files are ready.
  assert.notEqual((await tryRun("sh", ["-c", "sleep 20 & wait"], { stoppable: true })).code, 0, "one started after the stop ends too");
  assert.equal((await other).stdout.toString(), "finished\n");
  assert.ok(Date.now() - started < 10_000);
});
