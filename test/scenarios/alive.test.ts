// hv started by the Herdr app in the background quits when the app closes.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appOpen, watchApp } from "../../src/app/alive.js";
import { waitFor } from "../helpers/fakes.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const listen = (path: string) => new Promise<Server>((ok) => { const s = createServer((c) => c.on("error", () => undefined).destroy()); s.listen(path, () => ok(s)); });
const close = (s: Server) => new Promise((ok) => s.close(ok));

test("the app closing is noticed after the grace period; a restart is not, nor an app that never opened", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hv-app-"));
  const path = join(dir, "herdr-app.sock");
  let closed = 0;
  const o = { path, everyMs: 20, graceMs: 200 };
  const stop = watchApp(() => closed++, o);
  try {
    assert.equal(await appOpen(path), false);
    await sleep(400);
    assert.equal(closed, 0, "never open");
    let app = await listen(path);
    await sleep(100);
    await close(app);
    await sleep(80);
    app = await listen(path); // restarted in time
    await sleep(350);
    assert.equal(closed, 0, "restart");
    await close(app);
    await waitFor(() => closed === 1, 2000, "closed");
    await sleep(300);
    assert.equal(closed, 1, "only once");
  } finally {
    stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
