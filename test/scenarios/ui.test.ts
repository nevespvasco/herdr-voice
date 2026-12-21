// The Ink UI rendered in a fake terminal: different widths, shortcuts and redraws.
import assert from "node:assert/strict";
import { PassThrough, Writable } from "node:stream";
import { test } from "node:test";
import React from "react";
import { render } from "ink";
import { App } from "../../src/ui/App.js";
import { makeRig, sleep, waitFor, type Rig, type RigOptions } from "../helpers/fakes.js";

delete process.env.HC_TERMINAL_ID;
delete process.env.HERDR_ENV;

const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

function term(columns: number, rows = 24) {
  const frames: string[] = [];
  const out = new Writable({
    write(chunk, _e, cb) {
      frames.push(String(chunk));
      cb();
    },
  }) as Writable & { columns: number; rows: number; isTTY: boolean };
  out.columns = columns;
  out.rows = rows;
  out.isTTY = true;
  const inp = new PassThrough() as PassThrough & { isTTY: boolean; setRawMode: (b: boolean) => void; ref: () => void; unref: () => void };
  inp.isTTY = true;
  inp.setRawMode = () => undefined;
  inp.ref = () => undefined;
  inp.unref = () => undefined;
  return { out, inp, frames, text: () => [...frames].reverse().map(strip).find((f) => f.trim().length > 20) ?? "" };
}

async function withUi(columns: number, fn: (r: Rig, t: ReturnType<typeof term>) => Promise<void>, o: RigOptions = {}) {
  const r = await makeRig({ textMode: false, ...o });
  const t = term(columns);
  const app = render(React.createElement(App, { hv: r.hv }), {
    stdout: t.out as any,
    stdin: t.inp as any,
    patchConsole: false,
    exitOnCtrlC: false,
  });
  try {
    await sleep(150);
    await fn(r, t);
  } finally {
    app.unmount();
    r.cleanup();
  }
}

test("wide UI: state, microphone, echo and hints", async () =>
  withUi(120, async (_r, t) => {
    const s = t.text();
    assert.match(s, /hv/);
    assert.match(s, /à espera/);
    assert.match(s, /eco duck/);
    assert.match(s, /Fala agora/);
    assert.match(s, /q sair/);
  }));

test("narrow UI (40 columns): compact mode without cutting the essentials", async () =>
  withUi(40, async (_r, t) => {
    const s = t.text();
    assert.match(s, /à espera/);
    assert.doesNotMatch(s, /eco duck/);
    assert.doesNotMatch(s, /q sair/);
    for (const line of s.split("\n")) assert.ok(line.length <= 40, `line with ${line.length} columns: ${line}`);
  }));

test("Space turns voice on and off", async () =>
  withUi(100, async (r, t) => {
    t.inp.write(" ");
    await waitFor(() => !r.hv.view.voice, 1000, "voice off");
    await sleep(120);
    assert.match(t.text(), /voz desligada/);
    assert.match(t.text(), /Espaço: ligar a voz/);
    t.inp.write(" ");
    await waitFor(() => r.hv.view.voice, 1000, "voice on");
    await sleep(120);
    assert.doesNotMatch(t.text(), /voz desligada/);
  }));

test("the conversation and the permission question are shown (Portuguese UI)", async () =>
  withUi(
    100,
    async (r, t) => {
      r.hv.handleUtterance("reserva uma mesa para dois na tasca");
      await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
      await sleep(150);
      const s = t.text();
      assert.match(s, /tu › reserva uma mesa para dois na tasca/);
      assert.match(s, /Posso reservar a mesa para as oito\?/);
      assert.match(s, /diz “sim” ou “não”/);
      assert.match(s, /precisa de ti/);
      t.inp.write("y");
      await r.idle(4000);
      assert.deepEqual(r.agent.asked.map((x) => x.answer), [true]);
    },
    {
      script: async (_m, ctx) => {
        ctx.text("Vou ver as mesas livres. ");
        await ctx.ask("Posso reservar a mesa para as oito?");
        ctx.text("Mesa reservada.");
      },
    },
  ));

test("no flicker: hundreds of microphone events cause few redraws", async () =>
  withUi(100, async (r, t) => {
    const before = t.frames.length;
    for (let i = 0; i < 400; i++) {
      r.hv.view.micLevel = (i % 10) / 100;
      r.hv.emit("level");
      r.hv.emit("change");
    }
    await sleep(300);
    const writes = t.frames.length - before;
    assert.ok(writes <= 8, `${writes} redraws for 400 events`);
  }));

test("the L key switches language and the UI turns English (and back)", async () =>
  withUi(130, async (r, t) => {
    assert.match(t.text(), /PT/);
    t.inp.write("l");
    await waitFor(() => r.hv.lang === "en", 2000, "english");
    await sleep(200);
    let s = t.text();
    assert.match(s, /idle/);
    assert.match(s, /EN/);
    assert.match(s, /Speak now/);
    assert.match(s, /m mute/);
    assert.doesNotMatch(s, /à espera|Fala agora/);
    t.inp.write("l");
    await waitFor(() => r.hv.lang === "pt", 2000, "portuguese");
    await sleep(200);
    s = t.text();
    assert.match(s, /à espera/);
    assert.match(s, /PT/);
  }));

test("in English: the permission question and the log appear in English", async () =>
  withUi(
    110,
    async (r, t) => {
      r.hv.handleUtterance("book a table for two at the noodle bar");
      await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
      await sleep(150);
      const s = t.text();
      assert.match(s, /you › book a table for two at the noodle bar/);
      assert.match(s, /May I book the table for eight pm\?/);
      assert.match(s, /say “yes” or “no”/);
      assert.match(s, /needs you/);
      t.inp.write("n");
      await r.idle(4000);
      await sleep(150);
      assert.match(t.text(), /→ no/);
    },
    {
      cfg: (c) => (c.ui.language = "en"),
      script: async (_m, ctx) => {
        ctx.text("Checking which tables are free. ");
        await ctx.ask("May I book the table for eight pm?");
        ctx.text("Table booked.");
      },
    },
  ));

test("the header shows «auto·PT» in auto language mode and «→ docs» in direct mode; the L key pins the language", async () =>
  withUi(
    130,
    async (r, t) => {
      assert.match(t.text(), /auto·PT/);
      r.hv.handleUtterance("fala com o terminal docs");
      await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
      r.hv.handleUtterance("sim, pode");
      await waitFor(() => r.hv.view.direct !== undefined, 3000, "connect");
      await sleep(250);
      assert.match(t.text(), /→ docs/);
      r.hv.handleUtterance("volta");
      await waitFor(() => r.hv.view.direct === undefined, 3000, "leave");
      t.inp.write("l");
      await waitFor(() => r.hv.lang === "en", 3000, "english");
      await sleep(250);
      assert.doesNotMatch(t.text(), /auto·/, "switching by hand pins the language");
      assert.match(t.text(), /EN/);
    },
    { cfg: (c) => (c.ui.language = "auto") },
  ));

test("the A key cycles ask → do what I say → automatic and the header shows it", async () =>
  withUi(130, async (r, t) => {
    assert.doesNotMatch(t.text(), /SEM PERGUNTAS|faz o que digo/);
    t.inp.write("a");
    await waitFor(() => r.hv.permMode === "do", 2000, "do what I say");
    await sleep(250);
    assert.match(t.text(), /faz o que digo/);
    t.inp.write("a");
    await waitFor(() => r.hv.permMode === "auto", 2000, "automatic");
    await sleep(250);
    assert.match(t.text(), /SEM PERGUNTAS/);
    t.inp.write("a");
    await waitFor(() => r.hv.permMode === "ask", 2000, "asking");
    await sleep(250);
    assert.doesNotMatch(t.text(), /SEM PERGUNTAS|faz o que digo/);
  }));
