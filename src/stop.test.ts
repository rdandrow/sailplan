// In a file of its own: once the tool is stopped, it stays stopped.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tryRun } from "./exec.ts";
import { repo } from "./fixtures.ts";
import { Sandbox, stop, stopping, whole } from "./sandbox.ts";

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
  await stop();
  assert.equal(stopping(), true);
  finish("0 tests passed");
  await assert.rejects(cut, /stopped before it finished/);
  await assert.rejects(Sandbox.start("none", repo), /stopped before it started/);
});
