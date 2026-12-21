// Language: translation completeness, English commands and switching language mid-conversation.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { describePermission, describeProgress } from "../../src/agent/narrator.js";
import { loadConfig } from "../../src/config.js";
import { send } from "../../src/control/socket.js";
import { friendlyAgentError } from "../../src/errors.js";
import { LANGS, STRINGS, t, type Lang } from "../../src/i18n.js";
import { applySubstitutions, classifyAnswer, guessLanguage, isNoise, isYes, languageCommand, voiceCommand } from "../../src/speech/intent.js";
import { clean } from "../../src/speech/sentencer.js";
import { resolveLangMode, resolveLanguage, saveLanguage } from "../../src/state.js";
import { voicePrompt } from "../../src/agent/session.js";
import { forSpeech } from "../../src/voice/tts.js";
import { fakeTts, makeRig, sleep, waitFor, withRig, type Script } from "../helpers/fakes.js";
import type { TtsLike } from "../../src/audio/types.js";

delete process.env.HC_TERMINAL_ID;
delete process.env.HERDR_ENV;
delete process.env.HV_LANG;

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");

// ------------------------------------------------------------ translations

test("i18n: every key exists in both languages, with the same {placeholders}", () => {
  const pt = Object.keys(STRINGS.pt);
  assert.deepEqual(Object.keys(STRINGS.en).sort(), [...pt].sort());
  for (const k of pt) {
    const a = STRINGS.pt[k as keyof typeof STRINGS.pt];
    const b = STRINGS.en[k as keyof typeof STRINGS.en];
    assert.ok(a.trim() && b.trim(), `empty key: ${k}`);
    assert.equal(placeholders(a), placeholders(b), `different placeholders in ${k}`);
  }
});

test("i18n: nothing is left untranslated in English (no phrase identical to Portuguese, apart from technical ones)", () => {
  const same = Object.keys(STRINGS.pt).filter((k) => STRINGS.pt[k as keyof typeof STRINGS.pt] === STRINGS.en[k as keyof typeof STRINGS.en]);
  assert.deepEqual(same, [], `identical: ${same.join(", ")}`);
});

test("i18n: t() fills placeholders and falls back to Portuguese if the key is missing", () => {
  assert.equal(t("en", "progEdit", { file: "menu ts" }), "Editing menu ts.");
  assert.equal(t("pt", "progEdit", { file: "menu ts" }), "A editar menu ts.");
  assert.equal(t("en", "readyVoice", { s: "1.0" }), "Ready in 1.0 s. Speak freely (echo: {echo}).");
});

test("narrator, permissions, errors, sentencer and TTS speak the requested language", () => {
  assert.equal(describeProgress("Edit", { file_path: "/trip/menu.ts" }, "en"), "Editing menu dot ts.");
  assert.equal(describeProgress("Edit", { file_path: "/trip/menu.ts" }, "pt"), "A editar menu ponto ts.");
  assert.equal(describeProgress("Bash", { command: "npm test" }, "en"), "Running the tests.");
  assert.equal(describeProgress("WebSearch", {}, "en"), "Searching the web.");
  assert.equal(describePermission("Bash", { command: "ls -la" }, "en"), "May I run the command ls -la?");
  assert.equal(describePermission("Write", { file_path: "/trip/hotels.txt" }, "en"), "May I write the file hotels dot txt?");
  assert.equal(describePermission("Write", {}, "en"), "May I write the file a file?");
  assert.match(friendlyAgentError("Not logged in", "en").text, /not signed in/i);
  assert.equal(friendlyAgentError("Not logged in", "en").fatal, true);
  assert.equal(clean("see https://example.com/menu now", "en"), "see a link now");
  assert.equal(clean("see https://example.com/menu now", "pt"), "see um link now");
  assert.equal(forSpeech("open menu.ts", "en"), "open menu dot ts");
  assert.equal(forSpeech("open menu.ts", "pt"), "open menu ponto ts");
});

// ------------------------------------------------------------ intent in English

test("English: yes / no / cancel", () => {
  for (const y of ["yes", "Yes, go ahead.", "yeah", "Sure!", "Okay", "go ahead", "yes please", "do it", "Of course"])
    assert.equal(isYes(y, "en"), true, y);
  for (const n of ["no", "No.", "nope", "don't", "do not do that", "wait", "stop", "never", "not now", "yes but no", "maybe"])
    assert.equal(isYes(n, "en"), false, n);
  assert.equal(classifyAnswer("yes", "en"), "yes");
  assert.equal(classifyAnswer("no way", "en"), "no");
  assert.equal(classifyAnswer("cancel", "en"), "cancel");
  assert.equal(classifyAnswer("never mind", "en"), "cancel");
  assert.equal(classifyAnswer("hmm, let me think", "en"), "unclear");
  // Portuguese is unchanged (and does not accept «yes»)
  assert.equal(isYes("sim pode", "pt"), true);
  assert.equal(isYes("yes", "pt"), false);
});

test("English: stop / repeat voice commands work in both languages", () => {
  for (const s of ["stop", "Stop.", "be quiet", "that's enough", "enough", "para", "chega", "cala-te"]) assert.equal(voiceCommand(s), "stop", s);
  for (const r of ["repeat", "say that again", "Can you repeat that?", "repete", "diz outra vez"]) assert.equal(voiceCommand(r), "repeat", r);
  for (const n of ["stop at the bakery and buy some bread", "please repeat the dinner order for table six", "para onde vai o comboio"]) assert.equal(voiceCommand(n), null, n);
});

test("language command: short explicit phrases, never normal conversation", () => {
  for (const s of ["speak English", "Speak English.", "talk in english please", "switch to English", "fala inglês", "Fala em inglês", "passa para inglês", "English please", "em inglês"])
    assert.equal(languageCommand(s), "en", s);
  for (const s of ["speak Portuguese", "fala português", "muda para português", "switch to portuguese", "português por favor"])
    assert.equal(languageCommand(s), "pt", s);
  for (const s of [
    "traduz o menu para inglês",
    "how do you say the bill please in portuguese at a restaurant",
    "escreve a ementa em inglês",
    "translate the menu from english to portuguese",
    "save the recipe as english.txt",
    "pizza",
  ])
    assert.equal(languageCommand(s), null, s);
  assert.equal(voiceCommand("speak English"), "lang:en");
  assert.equal(voiceCommand("fala português"), "lang:pt");
});

test("noise: lone English command words are kept; the rest is dropped", () => {
  assert.equal(isNoise("yes", 300), false);
  assert.equal(isNoise("stop", 300), false);
  assert.equal(isNoise("the", 300), true);
  assert.equal(isNoise("uh huh", 200), true);
});

// ------------------------------------------------------------ switching language in hv

const replyScript: Script = async (m, ctx) => {
  ctx.text(`Reply to ${m}. `);
  ctx.text("Your table is booked for eight.");
};

/** One TTS per language, to see which voice was used. */
const voices = () => {
  const made: Lang[] = [];
  const byLang: Record<Lang, ReturnType<typeof fakeTts>> = { pt: fakeTts(), en: fakeTts() };
  const dep = (l: Lang): TtsLike => {
    made.push(l);
    return byLang[l];
  };
  return { made, byLang, dep };
};

test("starts in Portuguese by default", async () =>
  withRig({}, async (r) => {
    assert.equal(r.hv.lang, "pt");
    assert.equal(r.hv.view.language, "pt");
  }));

test("config language = en: starts in English (phrases, voice and agent prompt)", async () => {
  const v = voices();
  await withRig({ cfg: (c) => (c.ui.language = "en"), deps: { tts: v.dep }, script: replyScript }, async (r) => {
    assert.equal(r.hv.lang, "en");
    assert.deepEqual(v.made, ["en"]);
    assert.ok(r.entries("info").some((x) => /^Ready in/.test(x)), r.entries("info").join("|"));
    await r.say("what time does the night train leave");
    assert.deepEqual(v.byLang.en.calls, ["Reply to what time does the night train leave.", "Your table is booked for eight."]);
    assert.equal(v.byLang.pt.calls.length, 0);
    assert.equal(r.agent.opts.lang?.(), "en");
  });
});

test("«speak English» mid-conversation switches voice, confirms in English and recreates the agent in the same session", async () => {
  const v = voices();
  await withRig({ deps: { tts: v.dep }, script: replyScript }, async (r) => {
    await r.say("book a table for two at the noodle bar");
    const first = r.agent;
    assert.equal(first.opts.lang?.(), "pt");
    await r.say("speak English");
    assert.equal(r.hv.lang, "en");
    assert.deepEqual(v.made, ["pt", "en"]);
    assert.ok(v.byLang.en.calls.includes("Okay, I'll speak English."), v.byLang.en.calls.join("|"));
    assert.equal(first.sent.length, 1, "«speak English» does not go to the agent");
    assert.equal(first.closed, true, "the old agent closes");
    assert.notEqual(r.agent, first);
    assert.equal(r.agent.opts.resume, "fake-session-1", "keeps the conversation");
    // from here on everything is in English
    await r.say("how much is a ferry ticket to Naples");
    assert.equal(r.agent.sent.at(-1), "how much is a ferry ticket to Naples");
    assert.ok(v.byLang.en.calls.includes("Reply to how much is a ferry ticket to Naples."));
    assert.ok(r.entries("info").includes("Okay, I'll speak English."));
  });
});

test("in English, permissions are answered with «yes» / «no»", async () => {
  const v = voices();
  const perm: Script = async (_m, ctx) => {
    ctx.tool("Write", { file_path: "/tmp/booking.txt" });
    const ok = await ctx.ask("May I save the hotel booking to booking dot txt?");
    ctx.text(ok ? "Done, the room is booked." : "Okay, nothing booked.");
  };
  await withRig({ cfg: (c) => (c.ui.language = "en"), deps: { tts: v.dep }, script: perm }, async (r) => {
    r.hv.handleUtterance("book the hotel in Rome");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    assert.ok(v.byLang.en.calls.some((c) => c.endsWith("Say yes or no.")), v.byLang.en.calls.join("|"));
    r.hv.handleUtterance("yes, go ahead");
    await r.idle();
    assert.deepEqual(r.agent.asked.map((a) => a.answer), [true]);
    // and a «no» refuses and says it will not do it, in English
    r.hv.handleUtterance("book the ferry to Naples");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "second question");
    r.hv.handleUtterance("no");
    await r.idle();
    assert.deepEqual(r.agent.asked.map((a) => a.answer), [true, false]);
    assert.ok(v.byLang.en.calls.includes("Okay, I won't do it."));
  });
});

test("in English, «stop» and «repeat» work, and the narrator speaks English", async () => {
  const v = voices();
  const tools: Script = async (_m, ctx) => {
    ctx.text("Let me check the timetable for you now. ");
    ctx.tool("Edit", { file_path: "/trip/menu.ts" });
    await ctx.sleep(30);
    ctx.text("The timetable is up to date.");
  };
  await withRig({ cfg: (c) => (c.ui.language = "en"), deps: { tts: v.dep }, script: tools }, async (r) => {
    await r.say("find a cheap flight to Rome");
    assert.ok(v.byLang.en.calls.includes("Editing menu dot ts."), v.byLang.en.calls.join("|"));
    const n = v.byLang.en.calls.length;
    await r.say("repeat");
    assert.ok(v.byLang.en.calls.length > n, "it repeated");
    assert.equal(r.agent.sent.length, 1, "«repeat» does not go to the agent");
    r.hv.handleUtterance("find a hotel near the station");
    await waitFor(() => r.hv.fsm.state !== "idle", 1000, "turn");
    r.hv.handleUtterance("stop");
    await r.idle();
    assert.equal(r.agent.interrupts >= 1, true);
    assert.ok(r.entries("info").includes("Stopped."));
  });
});

test("switching language mid-turn only recreates the agent when the turn ends", async () => {
  const v = voices();
  const slow: Script = async (_m, ctx) => {
    ctx.text("Comparing train fares for a while now. ");
    await ctx.sleep(300);
    ctx.text("Found the cheapest fare.");
  };
  await withRig({ deps: { tts: v.dep }, script: slow }, async (r) => {
    const first = r.agent;
    r.hv.handleUtterance("plan a two week trip around Japan");
    await waitFor(() => r.hv.fsm.state !== "idle", 1000, "turn");
    const ret = await r.hv.setLanguage("en");
    assert.equal(ret, "English");
    assert.equal(first.closed, false, "the running turn is not cut off");
    await r.idle();
    await waitFor(() => first.closed, 1000, "old agent closed at the end of the turn");
    assert.notEqual(r.agent, first);
  });
});

test("hv ctl language: toggles, accepts pt/en and rejects the rest", async () =>
  withRig({ deps: { tts: voices().dep } }, async (r) => {
    assert.equal((await send("language", "", r.sock)).msg, "English");
    assert.equal(r.hv.lang, "en");
    assert.equal((await send("language", "pt", r.sock)).msg, "português");
    assert.equal(r.hv.lang, "pt");
    assert.equal((await send("language", "english", r.sock)).msg, "English");
    const bad = await send("language", "klingon", r.sock);
    assert.match(bad.msg, /pt ou en|pt or en/);
    assert.equal(r.hv.lang, "en");
    // the public status carries the language (the app button reads it)
    const st = JSON.parse((await send("status", "", r.sock)).msg);
    assert.equal(st.lang, "en");
    await sleep(50);
    assert.equal(JSON.parse(readFileSync(`${r.sock}.status`, "utf8")).lang, "en");
  }));

test("if the new voice model is missing, everything stays as it was and it says why", async () =>
  withRig(
    {
      deps: {
        tts: (l: Lang) => {
          if (l === "en") throw new Error("no such file vits-piper-en-test-voice");
          return fakeTts();
        },
      },
    },
    async (r) => {
      const ret = await r.hv.setLanguage("en");
      assert.match(ret, /Falta|missing/i);
      assert.equal(r.hv.lang, "pt");
      assert.ok(r.entries("error").some((e) => /vits-piper-en-test-voice/.test(e)));
      await r.say("uma bica e um pastel de nata"); // keeps working in Portuguese
      assert.equal(r.agent.sent.at(-1), "uma bica e um pastel de nata");
    },
  ));

test("without voice (--silent) switching language loads no voice at all", async () => {
  const v = voices();
  await withRig({ silent: true, deps: { tts: v.dep } }, async (r) => {
    await r.hv.setLanguage("en");
    assert.deepEqual(v.made, []);
    assert.equal(r.hv.lang, "en");
  });
});

// ------------------------------------------------------------ persistence

test("the chosen language is saved and comes back on the next start", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hv-state-"));
  const state = join(dir, "state.json");
  try {
    const cfg = loadConfig(dir);
    assert.equal(resolveLanguage(cfg, state), "pt");
    saveLanguage(cfg, "en", state);
    assert.equal(resolveLanguage(cfg, state), "en");
    // the config was edited to pt AFTER choosing: the config wins
    const cfg2 = loadConfig(dir);
    cfg2.ui.language = "en";
    saveLanguage(cfg2, "pt", state);
    assert.equal(resolveLanguage(cfg2, state), "pt");
    cfg2.ui.language = "pt";
    assert.equal(resolveLanguage(cfg2, state), "pt");
    // corrupt file or invalid language: use the config
    writeFileSync(state, "{not json");
    assert.equal(resolveLanguage(cfg, state), "pt");
    writeFileSync(state, JSON.stringify({ language: "fr", cfgLanguage: "pt" }));
    assert.equal(resolveLanguage(cfg, state), "pt");
    // HV_LANG overrides everything
    process.env.HV_LANG = "en";
    assert.equal(resolveLanguage(cfg, state), "en");
    delete process.env.HV_LANG;
    assert.equal(resolveLanguage(cfg, false), "pt");
  } finally {
    delete process.env.HV_LANG;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hv starts in the saved language, and switching by voice writes the state file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hv-state-"));
  const state = join(dir, "state.json");
  try {
    const first = await makeRig({ deps: { statePath: state, tts: voices().dep } });
    try {
      await first.say("speak English");
      assert.equal(JSON.parse(readFileSync(state, "utf8")).language, "en");
    } finally {
      first.cleanup();
    }
    const second = await makeRig({ deps: { statePath: state, tts: voices().dep } });
    try {
      assert.equal(second.hv.lang, "en");
    } finally {
      second.cleanup();
    }
    assert.equal(existsSync(state), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------ language hint, pause and terms

test("guessLanguage: only guesses when it is clear", () => {
  assert.equal(guessLanguage("I want you to book a table for the two of us"), "en");
  assert.equal(guessLanguage("Can you tell me how long the train to Madrid is"), "en");
  assert.equal(guessLanguage("Quero que reserves uma mesa para dois agora"), "pt");
  assert.equal(guessLanguage("abre um mapa para mim"), "pt");
  for (const s of ["", "ok", "yes please", "sim pode", "quero um table for two", "open o menu", "noodles dumplings ramen sushi now"])
    assert.equal(guessLanguage(s), null, s);
});

const voiceUtter = (r: { hv: { handleUtterance(t: string, ms?: number): void } }, t: string) => r.hv.handleUtterance(t, 2000);

test("speaking English in Portuguese mode: suggests switching ONCE and the request still goes through", async () => {
  const v = voices();
  await withRig({ deps: { tts: v.dep } }, async (r) => {
    voiceUtter(r, "I want you to book a table for the two of us");
    await r.idle();
    const hint = "Parece que estás a falar inglês. Diz «speak English» para eu passar a inglês.";
    assert.ok(v.byLang.pt.calls.includes(hint), v.byLang.pt.calls.join("|"));
    assert.equal(r.agent.sent.length, 1, "the request went to the agent");
    assert.equal(r.hv.lang, "pt", "does not switch on its own");
    voiceUtter(r, "Can you tell me how long the train to Madrid is");
    await r.idle();
    assert.equal(v.byLang.pt.calls.filter((c) => c === hint).length, 1, "only once");
    assert.equal(r.agent.sent.length, 2);
  });
});

test("typed text does not trigger the hint; speaking Portuguese in English mode does", async () => {
  const v = voices();
  await withRig({ deps: { tts: v.dep } }, async (r) => {
    await r.say("I want you to book a table for the two of us");
    assert.equal(v.byLang.pt.calls.filter((c) => /Parece que/.test(c)).length, 0);
  });
  const w = voices();
  await withRig({ cfg: (c) => (c.ui.language = "en"), deps: { tts: w.dep } }, async (r) => {
    voiceUtter(r, "Quero que reserves uma mesa para dois agora");
    await r.idle();
    assert.ok(w.byLang.en.calls.some((c) => /sounds like you're speaking Portuguese|It sounds like/.test(c)), w.byLang.en.calls.join("|"));
  });
});

test("default pause of 1 s, and config substitutions fix terms without breaking similar words", () => {
  const cfg = loadConfig(tmpdir());
  assert.equal(cfg.vad.minSilence, 1.0);
  assert.equal(applySubstitutions("write the menu app in type script", cfg.substitutions), "write the menu app in TypeScript");
  assert.equal(applySubstitutions("Build the recipe site with vite today", cfg.substitutions), "Build the recipe site with Vite today");
  assert.equal(applySubstitutions("tell me about cloud kitchens", cfg.substitutions), "tell me about cloud kitchens");
});

// ------------------------------------------------------------ automatic mode: control, state and prompt

test("auto: `language auto` turns it on, `language pt|en` pins it, and the state saves the mode", async () => {
  const state = join(mkdtempSync(join(tmpdir(), "hv-auto-")), "state.json");
  await withRig({ deps: { statePath: state } }, async (r) => {
    assert.equal(r.hv.view.auto, false);
    assert.equal(JSON.parse(await r.hv.control("status", "")).auto, false);
    await r.hv.control("language", "auto");
    assert.equal(r.hv.view.auto, true);
    assert.equal(JSON.parse(await r.hv.control("status", "")).auto, true);
    assert.equal(JSON.parse(readFileSync(state, "utf8")).auto, true);
    await r.hv.control("language", "en");
    assert.equal(r.hv.view.auto, false, "pinning a language leaves automatic mode");
    assert.equal(r.hv.lang, "en");
    assert.equal(JSON.parse(readFileSync(state, "utf8")).auto, false);
  });
});

test("auto: the mode comes from the config, the environment and the saved state (if the config did not change)", () => {
  const dir = mkdtempSync(join(tmpdir(), "hv-auto-"));
  const state = join(dir, "state.json");
  const cfg = loadConfig(dir);
  cfg.ui.language = "auto";
  assert.deepEqual(resolveLangMode(cfg, state), { lang: "pt", auto: true });
  saveLanguage(cfg, "en", state, true);
  assert.deepEqual(resolveLangMode(cfg, state), { lang: "en", auto: true }, "restarts in the last language used");
  cfg.ui.language = "pt";
  assert.deepEqual(resolveLangMode(cfg, state), { lang: "pt", auto: false }, "the config changed: the config wins");
  process.env.HV_LANG = "auto";
  try {
    assert.deepEqual(resolveLangMode(cfg, state), { lang: "pt", auto: true });
    process.env.HV_LANG = "en";
    assert.deepEqual(resolveLangMode(cfg, state), { lang: "en", auto: false });
  } finally {
    delete process.env.HV_LANG;
  }
});

test("auto: the agent prompt says to answer in the language of the last message, only in automatic mode", () => {
  assert.match(voicePrompt("pt", false, true), /língua da última mensagem/);
  assert.match(voicePrompt("en", false, true), /language of their last message/);
  assert.doesNotMatch(voicePrompt("pt", false, false), /língua da última mensagem/);
});
