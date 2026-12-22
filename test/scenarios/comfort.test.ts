// Conveniences: voice speed and volume, a new conversation, --continue, the waiting sound, log retention, terminal language.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentLike } from "../../src/agent/session.js";
import { toS16 } from "../../src/audio/speaker.js";
import { loadConfig } from "../../src/config.js";
import { SessionLog, formatRow } from "../../src/log/session-log.js";
import { voiceCommand } from "../../src/speech/intent.js";
import { lastSession, loadVoice, saveLanguage, saveSession, saveVoice } from "../../src/state.js";
import { waitFor, withRig } from "../helpers/fakes.js";

const ROOT = join(import.meta.dirname, "..", "..");

test("commands: slower, faster, louder, quieter and new conversation, in both languages", () => {
  const all: Record<string, string[]> = {
    slower: ["Mais devagar.", "fala um pouco mais devagar", "slower", "Speak a bit slower, please.", "slow down"],
    faster: ["mais rápido", "fala mais depressa", "speak faster", "speed up"],
    louder: ["Mais alto!", "aumenta o volume", "louder", "turn the volume up", "speak up"],
    quieter: ["fala mais baixo", "baixa o volume", "quieter please", "volume down"],
    new: ["Nova conversa.", "começa uma nova conversa", "new conversation", "Start a new chat, please."],
  };
  for (const [cmd, list] of Object.entries(all)) for (const s of list) assert.equal(voiceCommand(s, true), cmd, s);
  for (const s of ["mais alto que a torre de Belém", "começa de novo", "start over", "a faster train to Porto", "new restaurants in Lyon", "book a new hotel"]) assert.equal(voiceCommand(s, true), null, s);
});

test("«slower» and «louder» do not interrupt the turn, are remembered and have limits", async () =>
  withRig({ cfg: (c) => (c.ui.language = "en"), script: async (_m, ctx) => (await ctx.sleep(400), ctx.text("The soup is ready. ")) }, async (r) => {
    r.hv.handleUtterance("cook a soup");
    r.hv.handleUtterance("slower", 500); // one word: must not be dropped as noise
    r.hv.handleUtterance("louder", 500);
    assert.equal(r.agent.interrupts, 0);
    assert.equal(r.agent.sent.length, 1);
    assert.equal(r.tts.rate, 0.85);
    assert.equal(r.speaker.volume, 1.25);
    await r.idle();
    assert.ok(r.speaker.spoken.includes("The soup is ready."));
    const state = join(r.dir, "state.json");
    assert.deepEqual(loadVoice(state), { rate: 0.85, volume: 1.25 });
    saveLanguage(r.cfg, "pt", state);
    assert.deepEqual(loadVoice(state), { rate: 0.85, volume: 1.25 }, "saving the language keeps the rest");
    for (let i = 0; i < 9; i++) await r.hv.control("speed", "-");
    assert.match(await r.hv.control("speed", ""), /0\.7/);
  }));

test("volume: scales the samples and never wraps around", () => {
  const x = Float32Array.from([0.5, -0.5, 1]);
  assert.equal(toS16(x, 0.5).readInt16LE(0), Math.round(0.25 * 32767));
  const loud = toS16(x, 2);
  assert.ok(loud.readInt16LE(0) > 16384 && loud.readInt16LE(2) < -16384 && loud.readInt16LE(4) <= 32767);
});

test("new conversation: forgets the session, the turn in progress and what was held", async () =>
  withRig({ cfg: (c) => (c.ui.language = "en"), resume: "old-session", script: async (_m, ctx) => (ctx.text("Looking at trains. "), await ctx.sleep(3000)) }, async (r) => {
    assert.equal(r.agent.opts.resume, "old-session");
    r.hv.handleUtterance("find a train to Lyon");
    await waitFor(() => r.speaker.spoken.length > 0, 2000, "speaking");
    const old = r.agent;
    r.hv.handleUtterance("new conversation", 900);
    assert.equal(old.closed, true);
    assert.notEqual(r.agent, old);
    assert.equal(r.agent.opts.resume, undefined);
    assert.equal(r.hv.view.sessionId, "");
    await waitFor(() => r.hv.fsm.is("idle") && !r.speaker.busy, 2000, "idle");
    r.hv.handleUtterance("find a bakery");
    assert.deepEqual(r.agent.sent, ["find a bakery"]);
  }));

test("--continue: hv remembers the last conversation of each folder", async () =>
  withRig({}, async (r) => {
    const state = join(r.dir, "state.json");
    await r.say("find a bakery");
    assert.equal(lastSession(r.dir, state), "fake-session-1");
    assert.equal(lastSession("/another/trip", state), undefined);
    saveVoice({ rate: 1, volume: 1 }, state);
    assert.equal(lastSession(r.dir, state), "fake-session-1");
    for (let i = 0; i < 60; i++) saveSession(`/trip/${i}`, `s${i}`, state);
    assert.equal(Object.keys(JSON.parse(readFileSync(state, "utf8")).sessions).length, 50);
    assert.equal(lastSession("/trip/59", state), "s59");
  }));

test("resuming a conversation that no longer exists starts a new one and keeps the request", async () => {
  const sent: [string | undefined, string][] = [];
  await withRig(
    {
      resume: "gone",
      cfg: (c) => (c.ui.language = "en"),
      deps: {
        agent: (o) => {
          const a = Object.assign(new EventEmitter(), { sessionId: "", interrupt: async () => undefined, close: () => undefined }) as unknown as AgentLike;
          a.send = (text) => {
            sent.push([o.resume, text]);
            queueMicrotask(() => {
              const out = (e: unknown) => a.emit("event", e);
              if (o.resume) {
                out({ t: "agent_done", ok: false, interrupted: false, result: "No conversation found with session ID: gone" }); // what the SDK really sends, in this order
                out({ t: "agent_error", message: "Claude Code returned an error result: No conversation found with session ID: gone" });
              } else {
                out({ t: "init", sessionId: "fresh", model: "m", apiKeySource: "none" });
                out({ t: "agent_text", delta: "The bakery opens at seven. " });
                out({ t: "agent_done", ok: true, interrupted: false });
              }
            });
          };
          return a;
        },
      },
    },
    async (r) => {
      r.hv.handleUtterance("find a bakery");
      await waitFor(() => r.speaker.spoken.includes("The bakery opens at seven."), 3000, "answer");
      assert.deepEqual(sent, [["gone", "find a bakery"], [undefined, "find a bakery"]]);
      assert.equal(r.entries("error").length, 0);
      assert.equal(r.hv.view.sessionId, "fresh");
    },
  );
});

test("after resuming: a stop before Claude Code starts does not swallow the next answer", async () => {
  await withRig(
    {
      resume: "trip-session",
      deps: {
        agent: () => {
          const a = Object.assign(new EventEmitter(), { sessionId: "", close: () => undefined }) as unknown as AgentLike;
          const out = (e: unknown) => a.emit("event", e);
          a.interrupt = async () => void queueMicrotask(() => out({ t: "agent_done", ok: false, interrupted: true }));
          a.send = (text) => {
            if (text !== "find a bakery") return; // the first request never gets as far as «init»
            queueMicrotask(() => {
              out({ t: "init", sessionId: "trip-session", model: "m", apiKeySource: "none" });
              out({ t: "agent_text", delta: "The bakery opens at seven. " });
              out({ t: "agent_done", ok: true, interrupted: false });
            });
          };
          return a;
        },
      },
    },
    async (r) => {
      r.hv.handleUtterance("compare all the ferries");
      await r.hv.stop();
      await waitFor(() => r.hv.fsm.is("idle"), 2000, "idle");
      r.hv.handleUtterance("find a bakery");
      await waitFor(() => r.speaker.spoken.includes("The bakery opens at seven."), 3000, "answer");
    },
  );
});

test("new conversation with a question open: what was held is dropped, and nothing resumes the old one", async () =>
  withRig({ resume: "old-session", script: async (_m, ctx) => void (await ctx.ask("May I delete the old menus?")) }, async (r) => {
    r.hv.handleUtterance("clean the menus folder");
    await waitFor(() => r.hv.perms.pending, 2000, "question");
    r.hv.handleUtterance("and after that look for a nice hotel near the beach in Lagos", 3000);
    const old = r.agent;
    await r.hv.control("new", "");
    await waitFor(() => old.asked.length > 0, 2000, "question closed");
    assert.equal(old.asked[0].answer, false);
    assert.equal(r.agents.length, 2);
    assert.equal(r.agent.opts.resume, undefined);
    assert.deepEqual(r.agent.sent, []);
    assert.equal(r.hv.view.sessionId, "");
  }));

test("«faster» right after a question is the answer, unless it names the voice", async () =>
  withRig({ cfg: (c) => (c.ui.language = "en"), script: (_m, ctx) => ctx.text("Do you want the faster train or the cheaper one? ") }, async (r) => {
    await r.say("find a train to Lyon");
    r.hv.handleUtterance("faster", 600);
    await waitFor(() => r.agent.sent.length === 2, 2000, "sent");
    assert.equal(r.agent.sent[1], "faster");
    await r.idle();
    r.hv.handleUtterance("speak faster", 700);
    assert.equal(r.agent.sent.length, 2);
    assert.equal(r.tts.rate, 1.15);
  }));

test("a long silence while working plays a soft sound; the config turns it off", async () => {
  const quiet = async (_m: string, ctx: { sleep(ms: number): Promise<void> }) => ctx.sleep(9800);
  const beeps = (on: boolean) =>
    withRig({ script: quiet, cfg: (c) => (c.narration.waitSound = on) }, async (r) => {
      r.hv.handleUtterance("compare all the ferries");
      await new Promise((x) => setTimeout(x, 9500));
      assert.equal(r.speaker.beeps.filter((b) => b === "wait").length, on ? 1 : 0);
    });
  await Promise.all([beeps(true), beeps(false)]);
});

test("logs: old hv files are deleted, anything else stays; logging can be turned off", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hv-keep-"));
  try {
    const old = "2025-01-02-101500-42.jsonl";
    const recent = "2025-01-03-101500-43.jsonl";
    for (const f of [old, recent, "recipes.jsonl", "notes.txt"]) writeFileSync(join(dir, f), "{}\n");
    const past = new Date(Date.now() - 40 * 86_400_000);
    for (const f of [old, "recipes.jsonl", "notes.txt"]) utimesSync(join(dir, f), past, past);
    new SessionLog(dir, 0);
    assert.equal(readdirSync(dir).length, 4, "0 keeps everything");
    new SessionLog(dir, 30);
    assert.deepEqual(readdirSync(dir).sort(), [recent, "notes.txt", "recipes.jsonl"].sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const logs = mkdtempSync(join(tmpdir(), "hv-nolog-"));
  process.env.HV_LOG_DIR = logs;
  try {
    await withRig({ cfg: (c) => (c.log.enabled = false), deps: { logDir: undefined } }, async (r) => r.say("find a bakery"));
    assert.deepEqual(readdirSync(logs), []);
  } finally {
    delete process.env.HV_LOG_DIR;
    rmSync(logs, { recursive: true, force: true });
  }
});

test("terminal: help, errors and the log follow the language; «not running» has its own exit code", () => {
  const dir = mkdtempSync(join(tmpdir(), "hv-lang-"));
  const env: NodeJS.ProcessEnv = { ...process.env, HV_STATE: join(dir, "state.json"), HV_LOG_DIR: dir, HV_SOCK: join(dir, "x.sock"), LC_ALL: "en_US.UTF-8" };
  delete env.HV_LANG;
  const run = (args: string[], extra: Record<string, string> = {}) =>
    spawnSync(join(ROOT, "node_modules/.bin/tsx"), [join(ROOT, "bin/hv.ts"), ...args], { env: { ...env, ...extra }, encoding: "utf8", timeout: 20000 });
  try {
    assert.match(run(["help"]).stdout, /continue the last conversation/);
    assert.match(run(["help"], { LC_ALL: "pt_PT.UTF-8" }).stdout, /continua a última conversa/);
    const en = run(["ctl", "voice"], { HV_LANG: "en" });
    assert.equal(en.status, 3);
    assert.match(en.stderr, /hv is not running/);
    assert.match(en.stderr, /não está a correr/, "app keys installed earlier look for this text");
    writeFileSync(join(dir, "broken.toml"), "menu = [[[\n");
    assert.equal(run(["ctl", "voice"], { HV_CONFIG: join(dir, "broken.toml") }).status, 3, "a broken config does not hide it");
    const missing = run(["--no-ui"], { HV_LANG: "en", HV_MODELS: join(dir, "none") });
    assert.match(missing.stderr, /cannot start yet/);
    assert.match(missing.stderr, /Portuguese voice|English voice/);
    assert.doesNotMatch(missing.stderr, /falta|Corre/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const row = { t: 0, type: "permission_answer", ok: true, via: "voz" };
  assert.match(formatRow(row, "en"), /answer: yes \(by voice\)/);
  assert.match(formatRow(row), /resposta: sim \(por voz\)/);
});

test("installer in English: labels and messages; an existing Portuguese install keeps its labels", () => {
  const home = mkdtempSync(join(tmpdir(), "hv-inst-"));
  try {
    mkdirSync(join(home, "layouts"));
    writeFileSync(join(home, "keys.json"), "{}");
    writeFileSync(join(home, "layouts", "main.json"), JSON.stringify({ id: "root", type: "row", children: [] }));
    const env: NodeJS.ProcessEnv = { ...process.env, HERDR_APP_HOME: home, LC_ALL: "en_US.UTF-8", HOME: home, PATH: `${join(home, "bin")}:${process.env.PATH}` };
    delete env.HV_LANG;
    mkdirSync(join(home, "bin"));
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    for (const f of [join(home, "bin", "herdr-app"), join(home, ".local", "bin", "hv")]) writeFileSync(f, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const run = (extra: Record<string, string> = {}) => spawnSync("bash", [join(ROOT, "scripts/install-herdr-app.sh")], { env: { ...env, ...extra }, encoding: "utf8", timeout: 30000 });
    const label = () => JSON.parse(readFileSync(join(home, "layouts", "main-hv.json"), "utf8")).options.hv_permissions.label;
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /installed: the hv button/);
    assert.equal(label(), "hv: questions");
    assert.match(readFileSync(join(home, "mods", "hv-voice", "main.js"), "utf8"), /"en" === "pt"/);
    run({ HV_LANG: "pt" });
    assert.equal(label(), "hv: perguntas");
    run();
    assert.equal(label(), "hv: perguntas", "kept");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the default configuration documents the new options", () => {
  const c = loadConfig(tmpdir());
  assert.equal(c.vad.earlySilence, 0.4);
  assert.equal(c.narration.waitSound, true);
  assert.deepEqual(c.log, { enabled: true, keepDays: 30 });
});
