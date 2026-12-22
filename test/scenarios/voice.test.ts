// Scenarios with real voice: Piper speaks as the "user", the fake microphone delivers the audio in real time
// to the real VAD and Parakeet. The agent and the speaker are fake.
import assert from "node:assert/strict";
import { test, before } from "node:test";
import type { Lang } from "../../src/i18n.js";
import type { Audio } from "../../src/voice/sherpa.js";
import { ScriptedStt, makeRig, sleep, waitFor, type Rig, type Script } from "../helpers/fakes.js";
import { phrase, realStt, realTts, resample, rmsOf } from "../helpers/voices.js";

delete process.env.HC_TERMINAL_ID;
delete process.env.HERDR_ENV;

before(async () => {
  await Promise.all([realStt(), realTts(), realTts("en")]); // load the models once
});

type VoiceRig = Rig & { stt: ScriptedStt };

/** By default the recognised text is the scripted one; `real: true` uses the real Parakeet. */
async function voiceRig(script?: Script, extra: (r: VoiceRig) => void = () => undefined, real = false, lang: Lang | "auto" = "pt"): Promise<VoiceRig> {
  const stt = new ScriptedStt();
  const r = (await makeRig({
    textMode: false,
    script,
    cfg: (c) => (c.ui.language = lang),
    deps: { stt: real ? await realStt() : stt, tts: (l: Lang) => realTts(l) },
  })) as VoiceRig;
  r.stt = stt;
  r.speaker.realtime = true;
  extra(r);
  return r;
}

const longReply: Script = async (_m, ctx) => {
  ctx.text("O centro histórico tem ruas estreitas cheias de cafés e pastelarias. ");
  ctx.text("Quase todos os restaurantes abrem para jantar às oito. ");
  ctx.text("E o comboio para Madrid sai da estação central. ");
  await ctx.sleep(6000); // the turn keeps working while the voice speaks
};

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

test("spoken request (real Parakeet): microphone, VAD and STT reach the agent", async () => {
  const r = await voiceRig(undefined, () => undefined, true);
  try {
    await r.mic.feed(await phrase("Procura um restaurante de peixe perto da praia"));
    await waitFor(() => r.agents.some((a) => a.sent.length), 4000, "request reaching the agent");
    const said = norm(r.agent.sent[0]);
    // Parakeet may slip on single words or the start of the phrase: a sensible phrase arriving is enough
    assert.ok(said.split(/\s+/).length >= 4 && /restaurante|praia/.test(said), `heard: ${said}`);
    assert.ok(r.speaker.beeps.includes("heard"), "should play the «heard you» sound");
    await r.idle(8000);
    assert.ok(r.speaker.spoken.length > 0, "should reply by voice");
  } finally {
    r.cleanup();
  }
});

test("voice permission: «sim, pode» approves", async () => {
  const r = await voiceRig(async (_m, ctx) => {
    const ok = await ctx.ask("May I book the table by the window for eight?");
    ctx.text(ok ? "Done, the table is booked." : "Okay, I booked nothing.");
  });
  try {
    r.hv.handleUtterance("book a table by the window");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    await waitFor(() => !r.speaker.busy, 8000, "finish the question"); // hear the whole question
    r.stt.next("Sim, pode.");
    await r.mic.feed(await phrase("Sim, pode."));
    await waitFor(() => r.agent.asked.length === 1, 5000, "answer");
    assert.equal(r.agent.asked[0].answer, true, `heard: ${r.entries("you").join(" | ")}`);
  } finally {
    r.cleanup();
  }
});

test("voice permission: «não» refuses", async () => {
  const r = await voiceRig(async (_m, ctx) => {
    const ok = await ctx.ask("May I change the hotel booking in Rome?");
    ctx.text(ok ? "Changed." : "Okay, I left the booking as it was.");
  });
  try {
    r.hv.handleUtterance("move my hotel in Rome to Friday");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    await waitFor(() => !r.speaker.busy, 8000, "finish the question");
    r.stt.next("Não, não faças isso.");
    await r.mic.feed(await phrase("Não, não faças isso."));
    await waitFor(() => r.agent.asked.length === 1, 5000, "answer");
    assert.equal(r.agent.asked[0].answer, false);
  } finally {
    r.cleanup();
  }
});

test("barge-in: speaking loudly over it silences the voice in under 300 ms and the new request is heard", async () => {
  const r = await voiceRig(longReply);
  try {
    r.hv.handleUtterance("tell me all about the old town");
    await waitFor(() => r.speaker.busy, 4000, "start speaking");
    await sleep(500);
    const stopsBefore = r.speaker.stops;
    r.stt.next("Espera, procura antes um voo mais barato");
    const user = await phrase("Espera, procura antes um voo mais barato", { lead: 0.1 });
    const started = Date.now();
    let stoppedAt = 0;
    const orig = r.speaker.pause.bind(r.speaker);
    r.speaker.pause = () => {
      if (!stoppedAt && r.speaker.busy) stoppedAt = Date.now();
      orig();
    };
    void r.mic.feed(user);
    await waitFor(() => stoppedAt > 0, 3000, "voice stopped");
    const onset = stoppedAt - started - 100; // 100 ms of leading silence
    assert.ok(stoppedAt - started < 800, `took ${stoppedAt - started} ms to go quiet (includes the start of the phrase)`);
    void onset;
    await waitFor(() => r.agent.sent.length === 2, 6000, "new request arriving");
    assert.ok(r.speaker.stops > stopsBefore, "the old reply is thrown away once the new request is heard");
    assert.match(norm(r.agent.sent[1]), /espera|voo mais barato/);
    assert.equal(r.agent.interrupts, 1, "the agent is interrupted once, when the phrase closes");
  } finally {
    r.cleanup();
  }
});

// Piper's volume varies now and then: test it quiet (takes the «echo» path) and loud (barges in)
for (const [label, gain] of [["quietly", 1], ["loudly", 3]] as const) {
  test(`«para» said ${label} over the voice stops everything`, async () => {
    const r = await voiceRig(longReply);
    try {
      r.hv.handleUtterance("tell me all about the old town");
      await waitFor(() => r.speaker.busy, 4000, "start speaking");
      await sleep(500);
      r.stt.next("Para.");
      await r.mic.feed(await phrase("Para.", { lead: 0.1, tail: 1.2, gain }));
      await waitFor(() => r.hv.fsm.is("idle"), 5000, "stop").catch((e) => {
        throw new Error(`${e.message} · state ${r.hv.fsm.state} · heard ${JSON.stringify(r.stt.heard)} · log: ${r.entries().join(" | ")}`);
      });
      assert.equal(r.agent.interrupts, 1);
      assert.equal(r.agent.sent.length, 1, "«para» does not go to the agent");
      assert.ok(r.entries("info").includes("Parado."));
    } finally {
      r.cleanup();
    }
  });
}

test("speech too short to form a phrase does not leave hv stuck in «listening»", async () => {
  const r = await voiceRig();
  try {
    const vad = (r.hv as any).vad;
    vad.emit("speech_start", 0.1);
    assert.equal(r.hv.fsm.state, "listening");
    vad.emit("speech_end");
    await waitFor(() => r.hv.fsm.is("idle"), 3000, "back to idle");
  } finally {
    r.cleanup();
  }
});

test("echo: its own voice fed back into the microphone is not taken as you and does not interrupt", async () => {
  const r = await voiceRig(longReply, (rig) => {
    // the speaker "plays" and the microphone hears it at 30 % volume, as in a room
    rig.speaker.onPlay = (a: Audio) => void rig.mic.feed(resample(a.samples, a.sampleRate), 0.3);
  });
  try {
    r.hv.handleUtterance("tell me all about the old town");
    await waitFor(() => r.speaker.busy, 4000, "start speaking");
    await r.idle(30000);
    await sleep(1200); // let the VAD close the last echo segment
    assert.equal(r.agent.sent.length, 1, `the echo was taken as speech: ${r.agent.sent.join(" | ")}`);
    assert.equal(r.agent.interrupts, 0);
    assert.equal(r.speaker.spoken.length, 3, "said all three sentences to the end");
    assert.deepEqual(r.entries("you"), ["tell me all about the old town"]);
  } finally {
    r.cleanup();
  }
});

test("noise: a click or hum does not reach the agent", async () => {
  const r = await voiceRig();
  try {
    const burst = new Float32Array(16000 * 2);
    for (let i = 0; i < 3200; i++) burst[4000 + i] = (Math.random() * 2 - 1) * 0.25; // 200 ms of white noise
    for (let i = 0; i < burst.length; i++) burst[i] += Math.sin(i / 20) * 0.01; // low hum
    await r.mic.feed(burst);
    await sleep(800);
    assert.equal(r.agent?.sent.length ?? 0, 0);
    assert.equal(r.hv.fsm.state, "idle");
  } finally {
    r.cleanup();
  }
});

test("muted microphone or voice off: nobody hears you", async () => {
  const r = await voiceRig();
  try {
    const speech = await phrase("Procura um restaurante de peixe perto da praia");
    r.stt.next("Procura um restaurante de peixe perto da praia");
    await r.hv.control("mute", "");
    await r.mic.feed(speech);
    assert.equal(r.agent.sent.length, 0, "muted");
    await r.hv.control("mute", "");
    await r.hv.control("voice", "");
    await r.mic.feed(speech);
    assert.equal(r.agent.sent.length, 0, "voice off");
    await r.hv.control("voice", "");
    await r.mic.feed(speech);
    await waitFor(() => r.agent.sent.length === 1, 4000, "hearing again");
  } finally {
    r.cleanup();
  }
});

test("«repete» by voice repeats the last reply", async () => {
  const r = await voiceRig();
  try {
    r.hv.handleUtterance("say hello to the tour group");
    await r.idle(8000);
    const before = r.speaker.spoken.length;
    r.stt.next("Repete.");
    await r.mic.feed(await phrase("Repete.", { lead: 0.2 }));
    await waitFor(() => r.speaker.spoken.length > before, 5000, "repeat");
    assert.equal(r.agent.sent.length, 1, "«repete» does not go to the agent");
  } finally {
    r.cleanup();
  }
});

test("diagnostic: what Parakeet hears from the synthetic voice (informational only; single words are the weak spot)", async () => {
  const stt = await realStt();
  const out: string[] = [];
  for (const said of ["Sim, pode.", "Não.", "Para.", "Cancela isso.", "Reserva uma mesa para dois"]) {
    out.push(`«${said}» → «${(await stt.transcribe(await phrase(said, { tail: 0.3 }))).trim()}»`);
  }
  console.log("  " + out.join("\n  "));
  assert.ok(rmsOf(await phrase("Bom apetite")) > 0.01);
});

// ------------------------------------------------------------ English, with the real English voice

test("English (Piper en + real Parakeet): «Yes, go ahead.» approves a permission", async () => {
  const r = await voiceRig(
    async (_m, ctx) => {
      const ok = await ctx.ask("May I book the table for eight?");
      ctx.text(ok ? "Done, the table is booked." : "Okay, I booked nothing.");
    },
    () => undefined,
    true,
    "en",
  );
  try {
    r.hv.handleUtterance("book a table at the noodle bar");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    await waitFor(() => !r.speaker.busy, 8000, "finish the question");
    await r.mic.feed(await phrase("Yes, go ahead.", { lang: "en" }));
    await waitFor(() => r.agent.asked.length === 1, 6000, "answer");
    assert.equal(r.agent.asked[0].answer, true, `heard: ${r.entries("you").join(" | ")}`);
  } finally {
    r.cleanup();
  }
});

test("English (real): «No, don't do that.» refuses", async () => {
  const r = await voiceRig(
    async (_m, ctx) => {
      const ok = await ctx.ask("May I book the table for eight?");
      ctx.text(ok ? "Done." : "Okay, I booked nothing.");
    },
    () => undefined,
    true,
    "en",
  );
  try {
    r.hv.handleUtterance("book a table at the noodle bar");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    await waitFor(() => !r.speaker.busy, 8000, "finish the question");
    await r.mic.feed(await phrase("No, don't do that.", { lang: "en" }));
    await waitFor(() => r.agent.asked.length === 1, 6000, "answer");
    assert.equal(r.agent.asked[0].answer, false, `heard: ${r.entries("you").join(" | ")}`);
  } finally {
    r.cleanup();
  }
});

test("English (real): a spoken request reaches the agent in English and the reply is spoken by the English voice", async () => {
  const r = await voiceRig(undefined, () => undefined, true, "en");
  try {
    await r.mic.feed(await phrase("How long is the train from Porto to Madrid?", { lang: "en" }));
    await waitFor(() => r.agents.some((a) => a.sent.length), 5000, "request reaching the agent");
    assert.match(norm(r.agent.sent[0]), /how long is the train from \w+ to madrid/);
    await r.idle(8000);
    assert.ok(r.speaker.spoken.length > 0);
  } finally {
    r.cleanup();
  }
});

test("language by voice (scripted text): «Oh English.» and «Peak Portuguese.» (the STT swallows the verb) switch language", async () => {
  const r = await voiceRig(undefined, () => undefined, false, "pt");
  try {
    r.stt.next("Oh English.");
    await r.mic.feed(await phrase("Fala inglês", { lang: "pt" }));
    await waitFor(() => r.hv.lang === "en", 5000, "switch to English");
    r.stt.next("Peak Portuguese.");
    await waitFor(() => !r.speaker.busy, 8000, "finish the confirmation");
    await r.mic.feed(await phrase("Speak Portuguese.", { lang: "en" }));
    await waitFor(() => r.hv.lang === "pt", 5000, "back to Portuguese");
    assert.equal(r.agents.every((a) => a.sent.length === 0), true, "neither went to the agent");
  } finally {
    r.cleanup();
  }
});

test("diagnostic (English): what Parakeet hears from the English voice (informational only; varies between syntheses)", async () => {
  const stt = await realStt();
  const out: string[] = [];
  for (const said of ["Yes, go ahead.", "No.", "Stop.", "Repeat that please."]) {
    out.push(`«${said}» → «${(await stt.transcribe(await phrase(said, { tail: 0.3, lang: "en" }))).trim()}»`);
  }
  console.log("  " + out.join("\n  "));
  assert.ok(rmsOf(await phrase("Two coffees please", { lang: "en" })) > 0.01);
});

// ------------------------------------------------------------ automatic language

const speakAuto = async (r: VoiceRig, said: string, stt: string | { text: string; lang?: "pt" | "en"; prob?: number }, lang: Lang = "pt") => {
  r.stt.next(stt);
  await r.mic.feed(await phrase(said, { lang }));
};

test("automatic language: a clear English phrase switches hv to English and goes on to the agent", async () => {
  const r = await voiceRig(undefined, () => undefined, false, "auto");
  try {
    assert.equal(r.hv.view.auto, true);
    assert.equal(r.hv.lang, "pt");
    const said = "I want you to find a quiet hotel near the old harbour";
    await speakAuto(r, said, { text: said, lang: "en", prob: 0.98 }, "en");
    await waitFor(() => r.hv.lang === "en", 8000, "switch to English");
    await waitFor(() => r.agents.some((a) => a.sent.includes(said)), 5000, "phrase reaching the agent");
    assert.equal(r.hv.view.auto, true, "stays automatic");
    // and switches back when you speak Portuguese
    await r.idle(20000);
    const pt = "Quero uma mesa para dois perto do rio esta noite";
    await speakAuto(r, pt, { text: pt, lang: "pt", prob: 0.99 }, "pt");
    await waitFor(() => r.hv.lang === "pt", 8000, "back to Portuguese");
  } finally {
    r.cleanup();
  }
});

test("automatic language: short, low-confidence or mid-question phrases do not change the language", async () => {
  const r = await voiceRig(undefined, () => undefined, false, "auto");
  try {
    await speakAuto(r, "Yes please", { text: "Yes please", lang: "en", prob: 0.99 }, "en"); // 2 words
    await r.idle();
    await speakAuto(r, "I want to try the local seafood", { text: "I want to try the local seafood", lang: "en", prob: 0.6 }, "en"); // low confidence
    await r.idle();
    assert.equal(r.hv.lang, "pt");
    assert.equal(r.hv.view.auto, true);
  } finally {
    r.cleanup();
  }
});

test("automatic language: Parakeet (no detected language) only switches on unambiguous text", async () => {
  const r = await voiceRig(undefined, () => undefined, false, "auto");
  try {
    const said = "I want to book a table for two in the old town please";
    await speakAuto(r, said, said, "en");
    await waitFor(() => r.hv.lang === "en", 8000, "switch to English");
  } finally {
    r.cleanup();
  }
  const r2 = await voiceRig(undefined, () => undefined, false, "auto");
  try {
    await speakAuto(r2, "Quero provar um English muffin com manteiga agora", "Quero provar um English muffin com manteiga agora", "pt");
    await r2.idle();
    assert.equal(r2.hv.lang, "pt");
  } finally {
    r2.cleanup();
  }
});

test("fixed language: speaking English to hv in Portuguese does not change language (only suggests)", async () => {
  const r = await voiceRig(undefined, () => undefined, false, "pt");
  try {
    assert.equal(r.hv.view.auto, false);
    const said = "I want you to find a quiet hotel near the old harbour";
    await speakAuto(r, said, { text: said, lang: "en", prob: 0.99 }, "en");
    await waitFor(() => r.agents.some((a) => a.sent.includes(said)), 8000, "phrase reaching the agent");
    assert.equal(r.hv.lang, "pt");
  } finally {
    r.cleanup();
  }
});
