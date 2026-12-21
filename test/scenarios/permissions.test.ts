// The PermissionGate module: one place decides «may this run without asking?».
import assert from "node:assert/strict";
import { test } from "node:test";
import { PermissionGate } from "../../src/permissions.js";

const rm = { key: "Bash:rm", label: "rm" };

test("a «never» rule wins over switching to auto mode, also for a question already waiting", async () => {
  const g = new PermissionGate();
  const first = g.ask({ question: "May I delete the old ferry tickets?", grant: rm });
  g.answer(false, "voice", "tool"); // «never» for rm
  assert.equal(await first, false);

  const active = g.ask({ question: "May I book the hotel?" });
  const queued = g.ask({ question: "May I delete the menu drafts?", grant: rm });
  g.setMode("auto", "test");
  assert.equal(await active, true, "auto approves what has no rule");
  assert.equal(await queued, false, "«never» still wins in auto mode");
  assert.equal(g.pending, undefined);
});

test("switching mode answers the question in progress as a mode decision, not a cancel (held sentences survive)", async () => {
  const g = new PermissionGate();
  const seen: string[] = [];
  g.on("resolved", (r) => seen.push(`${r.reason}:${r.ok}:${r.via}`));
  const p = g.ask({ question: "May I reserve two seats on the night train?", risky: false });
  g.setMode("do", "voz");
  assert.equal(await p, true);
  assert.deepEqual(seen, ["mode:true:faz o que digo"]);
});

test("«do» mode still asks about risky things; switching to it leaves them waiting", async () => {
  const g = new PermissionGate();
  const risky = g.ask({ question: "May I wipe the recipes folder?" });
  g.setMode("do");
  assert.equal(g.pending?.question, "May I wipe the recipes folder?");
  assert.equal(await g.ask({ question: "May I save the packing list?", risky: false }), true, "not risky: runs without asking");
  g.answer(false, "test");
  assert.equal(await risky, false);
});

test("heard answers: long sentences are held, two unclear answers ask again, the third counts as no", async () => {
  const g = new PermissionGate();
  const p = g.ask({ question: "May I book the cooking class?", grant: { key: "Write", label: "Write" } });
  assert.deepEqual(g.hear("I will check the bus times to the market first", "en"), { kind: "hold", question: "May I book the cooking class?" });
  assert.equal(g.hear("hmm", "en").kind, "unclear");
  assert.equal(g.hear("spicy ramen", "en").kind, "unclear");
  assert.deepEqual(g.hear("the night market", "en"), { kind: "answered", ok: false, cancel: false });
  assert.equal(await p, false);
  assert.equal(g.hear("yes", "en").kind, "none", "nothing in progress any more");
});

test("«always» only applies to tool questions, and approves the queue that falls under it", async () => {
  const g = new PermissionGate();
  const app = g.ask({ question: "May I close the timetable tab?" });
  assert.equal(g.hear("yes, always", "en").kind, "not_a_tool");
  g.answer(true, "test");
  assert.equal(await app, true);

  const write = { key: "Write", label: "Write" };
  const a = g.ask({ question: "May I write menu.txt?", grant: write });
  const b = g.ask({ question: "May I write dessert.txt?", grant: write });
  const c = g.ask({ question: "May I close the map tab?" });
  assert.deepEqual(g.hear("yes, always", "en"), { kind: "answered", ok: true, cancel: false });
  assert.equal(await a, true);
  assert.equal(await b, true, "same tool: approved by the new rule");
  assert.equal(g.pending?.question, "May I close the map tab?", "other questions keep waiting");
  assert.deepEqual(g.rules(), ["+Write"]);
  g.cancelAll();
  assert.equal(await c, false);
});

test("cancel and abort refuse with reason cancel; an aborted queued question just leaves the queue", async () => {
  const g = new PermissionGate();
  const reasons: string[] = [];
  g.on("resolved", (r) => reasons.push(r.reason));
  const ac = new AbortController();
  const first = g.ask({ question: "May I order the paella?" });
  const second = g.ask({ question: "May I order the gelato?" }, ac.signal);
  ac.abort();
  assert.equal(await second, false);
  assert.deepEqual(g.hear("cancel", "en"), { kind: "answered", ok: false, cancel: true });
  assert.equal(await first, false);
  assert.deepEqual(reasons, ["cancel"]);
  assert.equal(g.busy, false);
});

test("«accept everything» switches to auto mode and approves what was waiting", async () => {
  const g = new PermissionGate();
  const modes: string[] = [];
  g.on("mode", (m) => modes.push(m));
  const a = g.ask({ question: "May I book the ferry?", grant: { key: "Bash:curl", label: "curl" } });
  const b = g.ask({ question: "May I close the weather tab?" });
  g.answer(true, "voz", "all");
  assert.equal(await a, true);
  assert.equal(await b, true);
  assert.equal(g.mode, "auto");
  assert.deepEqual(modes, ["auto"]);
});

// ---------------------------------------------------------------- toolRequest: what the agent's tool use turns into

import { toolRequest } from "../../src/agent/tool-request.js";

test("toolRequest: reading and Herdr app tools run without asking; the rest becomes a question with its tool and risk", () => {
  const ctx = { cwd: "/trip", lang: "en" as const, readOnlyAuto: true, app: true };
  assert.deepEqual(toolRequest("Read", { file_path: "/trip/menu.txt" }, ctx), { allow: true });
  assert.deepEqual(toolRequest("mcp__herdr__app_run", { cmd: "tab.close" }, ctx), { allow: true }, "the app policy asks on its own");

  const rm = toolRequest("Bash", { command: "rm -rf /trip/old-tickets" }, ctx);
  assert.ok("question" in rm);
  assert.deepEqual(rm.grant, { key: "Bash:rm", label: "rm" });
  assert.equal(rm.risky, true);
  assert.match(rm.question, /rm -rf/);

  const write = toolRequest("Write", { file_path: "/trip/packing.txt", content: "socks" }, ctx);
  assert.ok("question" in write);
  assert.deepEqual(write.grant, { key: "Write", label: "Write" });
  assert.equal(write.risky, false, "writing a file in the project runs in «do» mode");

  assert.ok("question" in toolRequest("Read", { file_path: "/trip/menu.txt" }, { ...ctx, readOnlyAuto: false }), "read-only auto can be turned off");
  assert.ok("question" in toolRequest("mcp__herdr__app_run", {}, { ...ctx, app: false }), "without the app, its tools are just tools");
});

test("toolRequest + gate: a «never» for rm refuses the next rm even in auto mode, while reading still runs", async () => {
  const g = new PermissionGate("auto");
  const ctx = { cwd: "/trip", lang: "en" as const, readOnlyAuto: true, app: false };
  const run = (tool: string, input: Record<string, unknown>) => {
    const r = toolRequest(tool, input, ctx);
    return "allow" in r ? Promise.resolve(true) : g.ask(r);
  };
  g.setMode("ask");
  const first = run("Bash", { command: "rm /trip/old-menu.txt" });
  g.hear("no, never", "en");
  assert.equal(await first, false);
  g.setMode("auto");
  assert.equal(await run("Bash", { command: "rm /trip/receipts.txt" }), false);
  assert.equal(await run("Bash", { command: "mkdir /trip/photos" }), true);
  assert.equal(await run("Read", { file_path: "/trip/menu.txt" }), true);
});

// ---------------------------------------------------------------- wiring in hv (the rig): only what the gate cannot show

import { makeRig, waitFor } from "../helpers/fakes.js";

test("hv: a mode switch rebuilds the agent so its prompt knows the mode, and held sentences survive it", async () => {
  const r = await makeRig({ textMode: true });
  try {
    r.hv.handleUtterance("find a ramen place near the station");
    await r.idle();
    const before = r.agents.length;
    // a question in progress, a long sentence held during it, then the mode switch answers it
    const p = r.hv.perms.ask({ question: "May I save the ramen list?", risky: false });
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    r.hv.handleUtterance("and also look for a bakery that opens early tomorrow", 3000);
    await r.hv.control("allow", "do");
    assert.equal(await p, true);
    await waitFor(() => r.agents.some((a) => a.sent.some((m) => /bakery/.test(m))), 5000, "the held sentence goes on");
    assert.ok(r.agents.length > before, "a new agent was created after switching into «do» mode");
    // auto ↔ ask does not change the prompt: no new agent
    await r.hv.control("allow", "ask"); // leaving «do»: rebuilt again
    const n = r.agents.length;
    await r.hv.control("allow", "auto");
    await r.hv.control("allow", "ask");
    assert.equal(r.agents.length, n, "switching between ask and auto keeps the agent");
  } finally {
    r.cleanup();
  }
});
