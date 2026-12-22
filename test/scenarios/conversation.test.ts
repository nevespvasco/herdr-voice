// The small things of a real conversation: a cough, an «okay» halfway, asking how it is going, headphones that disconnect.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { OutputWatcher } from "../../src/audio/pipewire.js";
import { Speaker } from "../../src/audio/speaker.js";
import { isBackchannel, isStatusQuestion } from "../../src/speech/intent.js";
import { makeRig, sleep, waitFor, type Rig, type Script } from "../helpers/fakes.js";

const audio = () => Promise.resolve({ samples: new Float32Array(441), sampleRate: 22050 });

test("speaker: pause keeps the sentence and the queue, resume says it again, stop forgets everything", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hv-play-"));
  writeFileSync(join(dir, "pw-play"), "#!/bin/sh\ncat >/dev/null\nexec sleep 0.12\n");
  chmodSync(join(dir, "pw-play"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${dir}:${path}`;
  try {
    const s = new Speaker();
    const said: string[] = [];
    let drained = 0;
    s.on("start", (t) => said.push(t));
    s.on("drained", () => drained++);
    for (const t of ["soup", "bread", "coffee"]) s.enqueue(audio(), t);
    await waitFor(() => said.length === 2, 3000, "second sentence");
    s.pause();
    assert.equal(s.busy, false);
    assert.equal(s.pending, true);
    s.enqueue(audio(), "dessert");
    await sleep(300);
    assert.deepEqual(said, ["soup", "bread"], "silent while paused");
    assert.equal(drained, 0);
    s.enqueue(audio(), "still cooking", true);
    s.resume();
    await waitFor(() => drained === 1, 3000, "the rest");
    assert.deepEqual(said, ["soup", "bread", "still cooking", "bread", "coffee", "dessert"]);
    // pause and resume at once: the interrupted sentence is not lost
    s.enqueue(audio(), "tea");
    await waitFor(() => said.at(-1) === "tea", 2000, "tea");
    s.pause();
    s.resume();
    await waitFor(() => drained === 2, 3000, "tea again");
    assert.deepEqual(said.slice(-2), ["tea", "tea"]);
    s.enqueue(audio(), "water");
    s.pause();
    s.stop();
    await sleep(200);
    assert.equal(s.paused, false);
    assert.equal(s.pending, false);
    assert.notEqual(said.at(-1), "water");
  } finally {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A rig with a microphone, where the test plays the part of the voice detector. */
async function micRig(script: Script, lang: "pt" | "en" = "en"): Promise<Rig & { talk(): void }> {
  const r = await makeRig({ textMode: false, script, cfg: (c) => ((c.ui.language = lang), (c.echo.mode = "headphones")) });
  r.speaker.msPerItem = 150;
  return Object.assign(r, { talk: () => (r.hv as any).vad.emit("speech_start", 0.1) });
}

const story: Script = async (_m, ctx) => {
  ctx.text("The first stop is the fish market by the river. ");
  ctx.text("Then we walk up to the castle for the view. ");
  await ctx.sleep(500);
  ctx.text("Lunch is a bowl of soup near the station. ");
  ctx.text("And the last train home leaves at nine. ");
};

test("a cough halfway pauses the voice and nothing of the reply is lost", async () => {
  const r = await micRig(story);
  try {
    r.hv.handleUtterance("plan a day by the river");
    await waitFor(() => r.speaker.busy, 3000, "speaking");
    r.talk();
    assert.equal(r.speaker.busy, false, "quiet at once");
    await r.idle(6000);
    const said = [...new Set(r.speaker.spoken)].join(" ");
    for (const w of ["fish market", "castle", "bowl of soup", "last train"]) assert.match(said, new RegExp(w));
    assert.equal(r.agent.interrupts, 0);
    assert.equal(r.agent.sent.length, 1);
  } finally {
    r.cleanup();
  }
});

test("«okay» or «thanks» while it works lets it go on; a real request still interrupts", async () => {
  const r = await micRig(story);
  try {
    r.hv.handleUtterance("plan a day by the river");
    await waitFor(() => r.speaker.busy, 3000, "speaking");
    for (const s of ["Okay.", "Thanks!", "Yeah, sure."]) {
      r.talk();
      r.hv.handleUtterance(s, 700);
      assert.equal(r.speaker.paused, false, "the voice goes on");
    }
    assert.equal(r.agent.interrupts, 0);
    assert.equal(r.agent.sent.length, 1);
    r.talk();
    r.hv.handleUtterance("make it a rainy day plan instead", 1800);
    assert.equal(r.agent.interrupts, 1);
    assert.equal(r.agent.sent.length, 2);
  } finally {
    r.cleanup();
  }
});

test("«yes» after a question from Claude is an answer and reaches it, even while the turn is still open", async () => {
  const r = await micRig(async (_m, ctx) => {
    ctx.text("Shall I book the window table? ");
    await ctx.sleep(1500);
  });
  try {
    r.hv.handleUtterance("find a table for tonight");
    await waitFor(() => r.speaker.spoken.length === 1, 3000, "asked");
    r.hv.handleUtterance("yes", 600);
    assert.deepEqual(r.agent.sent, ["find a table for tonight", "yes"]);
  } finally {
    r.cleanup();
  }
});

test("«what are you doing?» gets the current activity without interrupting", async () => {
  const r = await micRig(async (_m, ctx) => {
    ctx.tool("Read", { file_path: "/trip/menu.txt" });
    await ctx.sleep(1200);
    ctx.text("The menu has three soups. ");
  });
  try {
    r.hv.handleUtterance("read me the menu");
    await waitFor(() => r.hv.fsm.is("working"), 3000, "working");
    r.hv.handleUtterance("What are you doing?", 900);
    await waitFor(() => r.speaker.spoken.includes("Reading files."), 2000, "status");
    assert.equal(r.agent.interrupts, 0);
    assert.equal(r.agent.sent.length, 1);
    await r.idle();
    assert.ok(r.speaker.spoken.includes("The menu has three soups."));
  } finally {
    r.cleanup();
  }
});

test("acknowledgements and status questions are recognised, requests are not", () => {
  for (const s of ["ok", "Okay, thanks.", "Obrigado!", "está bem", "Continua.", "yeah sure", "got it"]) assert.equal(isBackchannel(s), true, s);
  for (const s of ["no", "não", "espera", "wait", "okay book the hotel", "para", "sim mas mais barato"]) assert.equal(isBackchannel(s), false, s);
  for (const s of ["O que estás a fazer?", "Como vai isso?", "How is it going?", "are you still there", "falta muito?"]) assert.equal(isStatusQuestion(s), true, s);
  for (const s of ["what are you doing with the menu file", "como vai o tempo no Porto"]) assert.equal(isStatusQuestion(s), false, s);
});

test("a «yes» that started before the question appeared does not approve it", async () => {
  const r = await micRig(async () => undefined);
  try {
    const p = r.hv.perms.ask({ question: "May I cancel the ferry?" });
    r.hv.handleUtterance("yes", 600, false, Date.now() - 2000);
    assert.equal(r.hv.perms.pending?.question, "May I cancel the ferry?", "still waiting");
    r.hv.handleUtterance("yes", 600, false, Date.now() + 1);
    assert.equal(await p, true);
  } finally {
    r.cleanup();
  }
});

test("a recogniser that fails says so and goes back to listening", async () => {
  const r = await makeRig({ textMode: false, cfg: (c) => (c.ui.language = "en"), deps: { stt: { transcribe: () => Promise.reject(new Error("no memory")) } } });
  try {
    const vad = (r.hv as any).vad;
    vad.emit("speech_start", 0.1);
    vad.emit("segment", new Float32Array(16000));
    await waitFor(() => r.entries("error").some((e) => /no memory/.test(e)), 2000, "error on screen");
    await waitFor(() => r.hv.fsm.is("idle"), 2000, "idle");
  } finally {
    r.cleanup();
  }
});

test("headphones off: the echo protection follows the new output", async () => {
  const sinks = {
    bt: { kind: "sink" as const, name: "bluez_output.x", description: "Headphones" },
    sp: { kind: "sink" as const, name: "alsa_output.speakers", description: "Speakers" },
  };
  let now = sinks.bt;
  const output = new OutputWatcher("", { list: () => [now], def: () => now.name });
  const r = await makeRig({ textMode: false, cfg: (c) => (c.echo.mode = "auto"), deps: { output } });
  try {
    if (r.hv.view.echo === "aec") return; // this machine has an echo-cancel source: nothing to follow
    assert.equal(r.hv.view.echo, "headphones");
    now = sinks.sp;
    output.refresh();
    assert.equal(r.hv.view.echo, "duck");
    now = sinks.bt;
    output.refresh();
    assert.equal(r.hv.view.echo, "headphones");
  } finally {
    r.cleanup();
  }
});
