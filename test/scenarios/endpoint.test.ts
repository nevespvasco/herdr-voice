// When does hv decide that you finished? Real voice detector and synthetic voice; the text is scripted.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import type { SttHints } from "../../src/audio/types.js";
import { isComplete, isFinalAnswer } from "../../src/speech/intent.js";
import { ScriptedStt, makeRig, sleep, waitFor, type Script } from "../helpers/fakes.js";
import { phrase, realTts } from "../helpers/voices.js";

before(async () => void (await realTts("en")));

const joined = (...a: Float32Array[]) => {
  const out = new Float32Array(a.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of a) (out.set(x, o), (o += x.length));
  return out;
};

async function rig(script?: Script) {
  const stt = new ScriptedStt();
  const r = await makeRig({ textMode: false, script, cfg: (c) => ((c.ui.language = "en"), (c.vad.minSilence = 1.2), (c.echo.mode = "headphones")), deps: { stt } });
  return Object.assign(r, { stt });
}

/** Feeds the microphone and tells how long after the end of the voice (ms) `done` became true. */
async function after(r: Awaited<ReturnType<typeof rig>>, voice: Float32Array, done: () => boolean): Promise<number> {
  let last = 0;
  let end = voice.length; // Piper leaves silence at the end: count from the last audible sample
  while (end > 0 && Math.abs(voice[end - 1]) < 0.01) end--;
  const speech = r.mic.feed(voice.slice(0, end)).then(() => (last = Date.now()));
  await speech;
  const quiet = r.mic.silence(2500);
  await waitFor(done, 4000, "done");
  const ms = Date.now() - last;
  await quiet; // two feeds at once would mix
  return ms;
}

test("a complete sentence goes on before the whole pause; an unfinished one waits for it", async () => {
  const r = await rig();
  try {
    r.stt.next("Book a table for two tonight.");
    const quick = await after(r, await phrase("Book a table for two tonight.", { lang: "en", tail: 0 }), () => r.agents.some((a) => a.sent.length === 1));
    assert.ok(quick < 1000, `took ${quick} ms with a 1200 ms pause`);
    assert.deepEqual(r.stt.heard, ["Book a table for two tonight."], "recognised once");
    await r.idle();
    r.stt.next("Book a table for two and");
    const slow = await after(r, await phrase("Book a table for two and", { lang: "en", tail: 0 }), () => r.agent.sent.length === 2);
    assert.ok(slow > 1000, `took only ${slow} ms`);
    assert.equal(r.stt.heard.length, 2, "the early text is used, not recognised again");
  } finally {
    r.cleanup();
  }
});

test("a pause in the middle does not cut the sentence in two", async () => {
  const r = await rig();
  try {
    const a = await phrase("Find a cheap hotel near", { lang: "en", tail: 0.6 });
    const b = await phrase("the old harbour in Porto.", { lang: "en", lead: 0, tail: 1.6 });
    r.stt.next("Find a cheap hotel near", "Find a cheap hotel near the old harbour in Porto.");
    await r.mic.feed(joined(a, b));
    await waitFor(() => r.agents.some((x) => x.sent.length > 0), 3000, "sent");
    await sleep(300);
    assert.deepEqual(r.agent.sent, ["Find a cheap hotel near the old harbour in Porto."]);
  } finally {
    r.cleanup();
  }
});

test("during a question: «no» counts early, «yes» waits in case you change your mind, and the recogniser is told", async () => {
  const hints: (SttHints | undefined)[] = [];
  const r = await rig();
  const orig = r.stt.transcribe.bind(r.stt);
  // a comma can be a pause too: the same text comes back however often it is recognised
  r.stt.transcribe = ((_p: Float32Array, h?: SttHints) => (hints.push(h), r.stt.queue.unshift(r.stt.queue[0]), orig())) as typeof r.stt.transcribe;
  try {
    let answer: boolean | undefined;
    const ask = async (q: string) => {
      answer = undefined;
      void r.hv.perms.ask({ question: q }).then((x) => (answer = x));
      await waitFor(() => !r.speaker.busy, 3000, "asked");
    };
    await ask("May I cancel the hotel in Lyon?");
    r.stt.queue = ["No, don't do that."];
    const no = await after(r, await phrase("No, don't do that.", { lang: "en", tail: 0 }), () => answer === false);
    assert.ok(no < 1000, `no: ${no} ms`);
    await ask("May I book the night train?");
    r.stt.queue = ["Yes, go ahead."];
    const yes = await after(r, await phrase("Yes, go ahead.", { lang: "en", tail: 0 }), () => answer === true);
    assert.ok(yes > 1000, `yes: ${yes} ms`);
    assert.ok(hints.every((h) => h?.answer === true));
  } finally {
    r.cleanup();
  }
});

test("isComplete: finished sentences and short commands; not trailing words, commas or fragments", () => {
  for (const [s, l] of [["Book a table for two.", "en"], ["Reserva uma mesa para dois.", "pt"], ["Onde fica o mercado do peixe?", "pt"], ["Stop.", "en"], ["Repete.", "pt"]] as const) assert.equal(isComplete(s, l), true, s);
  for (const [s, l] of [["Book a table for", "en"], ["Book a table and.", "en"], ["Reserva uma mesa para.", "pt"], ["Two coffees,", "en"], ["I was thinking...", "en"], ["Bread.", "en"], ["book a table for two", "en"]] as const) assert.equal(isComplete(s, l), false, s);
  assert.equal(isFinalAnswer("Não.", "pt"), true);
  assert.equal(isFinalAnswer("Cancel that.", "en"), true);
  assert.equal(isFinalAnswer("Sim, pode.", "pt"), false);
});
