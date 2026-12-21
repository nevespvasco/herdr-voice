import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { formatRow, readSession, SessionLog } from "../../src/log/session-log.js";
import { phrase } from "../helpers/voices.js";
import { waitFor, withRig, ScriptedStt, type Script } from "../helpers/fakes.js";

const rowsOf = (dir: string) => {
  const d = join(dir, "sessions");
  const f = readdirSync(d).filter((x) => x.endsWith(".jsonl"))[0];
  return readFileSync(join(d, f), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
};

const asks: Script = async (_m, ctx) => {
  ctx.text("Booking it now. ");
  ctx.tool("Write", { file_path: "/tmp/booking.txt" });
  const ok = await ctx.ask("May I save the booking to booking dot txt?");
  ctx.text(ok ? "Done, the table is booked." : "Okay, I did not book it.");
};

test("log: records the start, what you said, the question and how it was answered", async () =>
  withRig({ script: asks }, async (r) => {
    r.hv.handleUtterance("book a table for two at the noodle bar");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    await r.hv.control("no", "");
    await r.idle();
    const rows = rowsOf(r.dir);
    assert.equal(rows[0].type, "start");
    assert.equal(rows[0].lang, "pt");
    const entries = rows.filter((x) => x.type === "entry");
    assert.ok(entries.some((x) => x.kind === "you" && x.text === "book a table for two at the noodle bar"));
    assert.ok(entries.some((x) => x.kind === "permission" && /May I save/.test(x.text)));
    assert.ok(entries.some((x) => x.kind === "claude"));
    const ans = rows.find((x) => x.type === "permission_answer");
    assert.deepEqual([ans.ok, ans.via], [false, "ctl/botão"]);
    assert.match(ans.question, /May I save/);
  }));

test("log: voice answers say «voz»; stopping says «parar»; language changes and direct mode are recorded", async () => {
  await withRig({ script: asks }, async (r) => {
    r.hv.handleUtterance("book a table for two at the noodle bar");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    r.hv.handleUtterance("sim, pode");
    await r.idle();
    await r.hv.control("language", "en");
    r.hv.handleUtterance("talk to the terminal docs");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "direct question");
    r.hv.handleUtterance("yes, go ahead");
    await waitFor(() => r.hv.view.direct !== undefined, 3000, "connect");
    r.hv.handleUtterance("back");
    await waitFor(() => r.hv.view.direct === undefined, 3000, "disconnect");
    const rows = rowsOf(r.dir);
    const answers = rows.filter((x) => x.type === "permission_answer");
    assert.deepEqual(answers.map((a) => [a.ok, a.via]), [[true, "voz"], [true, "voz"]]);
    assert.ok(rows.some((x) => x.type === "language" && x.lang === "en" && x.auto === false));
    assert.deepEqual(rows.filter((x) => x.type === "direct").map((x) => x.on), [true, false]);
  });
  await withRig({ script: asks }, async (r) => {
    r.hv.handleUtterance("book a table for two at the noodle bar");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    await r.hv.stop();
    const ans = rowsOf(r.dir).find((x) => x.type === "permission_answer");
    assert.deepEqual([ans.ok, ans.via, ans.silent], [false, "parar", true]);
  });
});

test("log: what speech recognition heard is stored with language and probability (voice only)", async () => {
  const stt = new ScriptedStt().next({ text: "How long is the train from Porto to Madrid", lang: "en", prob: 0.97 });
  await withRig({ textMode: false, deps: { stt } }, async (r) => {
    await r.mic.feed(await phrase("How long is the train from Porto to Madrid", { lang: "en" }));
    await waitFor(() => rowsOf(r.dir).some((x) => x.type === "heard"), 5000, "heard");
    const h = rowsOf(r.dir).find((x) => x.type === "heard");
    assert.equal(h.text, "How long is the train from Porto to Madrid");
    assert.equal(h.lang, "en");
    assert.equal(h.prob, 0.97);
    assert.equal(typeof h.ms, "number");
    assert.equal(h.audioMs > 0, true);
  });
});

test("log: the folder is private (0700) and so are the files (0600); logDir=false writes nothing", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "hv-log-")), "sessions");
  const l = new SessionLog(dir);
  l.write("entry", { kind: "you", text: "two espressos please" });
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(l.path).mode & 0o777, 0o600);
  const none = new SessionLog(false);
  none.write("entry", { kind: "you", text: "two espressos please" });
  assert.equal(none.path, "");
});

test("log: an impossible folder breaks nothing (writing fails silently)", () => {
  const file = join(mkdtempSync(join(tmpdir(), "hv-log-")), "menu.txt");
  writeFileSync(file, "x");
  const l = new SessionLog(join(file, "inside")); // a file in the middle of the path
  assert.doesNotThrow(() => l.write("entry", { kind: "you", text: "x" }));
});

test("log: readSession returns the latest (or the n-th) and ignores truncated lines; formatRow is readable", () => {
  const dir = mkdtempSync(join(tmpdir(), "hv-log-"));
  mkdirSync(dir, { recursive: true });
  const a = join(dir, "a.jsonl");
  const b = join(dir, "b.jsonl");
  writeFileSync(a, JSON.stringify({ t: 1, type: "start", lang: "pt", auto: true, stt: "whisper" }) + "\n");
  writeFileSync(b, JSON.stringify({ t: 2, type: "entry", kind: "you", text: "two espressos please" }) + '\n{"t": 3, "type": "ent');
  const t0 = Date.now() / 1000;
  require_utimes(a, t0 - 100);
  require_utimes(b, t0);
  const s1 = readSession(dir, 1)!;
  assert.equal(s1.file, b);
  assert.equal(s1.rows.length, 1, "the truncated line is left out");
  assert.equal(readSession(dir, 2)!.file, a);
  assert.equal(readSession(dir, 3), undefined);
  assert.equal(readSession(join(dir, "does-not-exist")), undefined);
  assert.match(formatRow(s1.rows[0]), /^\d\d:\d\d:\d\d tu: two espressos please$/);
  assert.match(formatRow({ t: 1, type: "heard", text: "x", engine: "whisper", lang: "en", prob: 0.9, ms: 350 }), /ouvido \[whisper en 0\.9, 350 ms\]: x/);
  assert.match(formatRow({ t: 1, type: "permission_answer", ok: false, via: "voz" }), /resposta: não \(por voz\)/);
});

import { utimesSync } from "node:fs";
function require_utimes(p: string, t: number) {
  utimesSync(p, t, t);
}
