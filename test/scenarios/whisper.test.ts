import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { FallbackStt, trustworthy, WhisperStt } from "../../src/voice/whisper.js";
import { heard } from "../../src/audio/types.js";
import { loadConfig } from "../../src/config.js";

const FAKE = new URL("../helpers/fake-whisper.mjs", import.meta.url).pathname;
const opts = (extra: Record<string, unknown> = {}) => ({
  python: process.execPath,
  script: FAKE,
  model: "m",
  device: "cpu",
  vocabulary: ["Claude Code", "Herdr"],
  timeoutSec: 3,
  loadTimeoutSec: 5,
  ...extra,
});
const withEnv = async (env: Record<string, string>, f: () => Promise<void>) => {
  const old: Record<string, string | undefined> = {};
  for (const k of Object.keys(env)) old[k] = process.env[k];
  Object.assign(process.env, env);
  try {
    await f();
  } finally {
    for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
};

test("whisper: the audio arrives whole, with vocabulary and the current language, and the reply carries the detected language", async () => {
  const w = await WhisperStt.create(opts({ prefer: () => "en" }));
  try {
    const a = await w.transcribe(new Float32Array(1600));
    assert.equal(a.text, "heard 1600 samples (with vocabulary, prefer=en)");
    assert.equal(a.lang, "pt");
    assert.equal(a.prob, 0.95);
    assert.equal((await w.transcribe(new Float32Array(1601))).lang, "en");
  } finally {
    w.close();
  }
});

test("whisper: parallel requests are answered in order, each with its own audio", async () => {
  const w = await WhisperStt.create(opts());
  try {
    const rs = await Promise.all([10, 20, 30, 40].map((n) => w.transcribe(new Float32Array(n))));
    assert.deepEqual(rs.map((r) => r.text.match(/\d+/)![0]), ["10", "20", "30", "40"]);
  } finally {
    w.close();
  }
});

test("whisper: if the process dies it restarts once and answers; the second time it gives up", async () => {
  const mark = join(tmpdir(), `hv-fakewhisper-${process.pid}-${Date.now()}`);
  await withEnv({ FAKE_WHISPER: "die-on-first", FAKE_WHISPER_MARK: mark }, async () => {
    const w = await WhisperStt.create(opts());
    try {
      const r = await w.transcribe(new Float32Array(100));
      assert.match(r.text, /^heard 100/);
      assert.equal(w.dead, false);
    } finally {
      w.close();
    }
  });
  await withEnv({ FAKE_WHISPER: "always-die" }, async () => {
    const w = await WhisperStt.create(opts());
    await assert.rejects(() => w.transcribe(new Float32Array(100)));
    assert.equal(w.dead, true);
  });
});

test("whisper: a request that never answers times out instead of hanging", async () => {
  await withEnv({ FAKE_WHISPER: "slow" }, async () => {
    const w = await WhisperStt.create(opts({ timeoutSec: 0.4 }));
    const t = Date.now();
    await assert.rejects(() => w.transcribe(new Float32Array(100)));
    assert.ok(Date.now() - t < 2500);
    w.close();
  });
});

test("whisper: without GPU/library startup rejects with the server's error", async () => {
  await withEnv({ FAKE_WHISPER: "noload" }, async () => {
    await assert.rejects(() => WhisperStt.create(opts()), /libcublas/);
  });
});

test("whisper: text invented from noise (Obrigado., low confidence) is discarded", async () => {
  await withEnv({ FAKE_WHISPER: "garbage" }, async () => {
    const w = await WhisperStt.create(opts());
    try {
      assert.equal((await w.transcribe(new Float32Array(100))).text, "");
    } finally {
      w.close();
    }
  });
  assert.equal(trustworthy("Book a table for two at the noodle bar", 0.01, -0.2), true);
  assert.equal(trustworthy("Obrigado.", 0.05, -0.2), true, "a real «obrigado», said with confidence, passes");
  assert.equal(trustworthy("Obrigado.", 0.5, -0.4), false);
  assert.equal(trustworthy("Legendas pela comunidade Amara.org", 0.3, -0.3), false);
  assert.equal(trustworthy("", 0, 0), false);
  assert.equal(trustworthy("a coffee and a custard tart", 0.9, -1.0), false);
  assert.equal(trustworthy("yes", 0.05, -2), false);
});

test("FallbackStt: uses Parakeet until Whisper is ready, then Whisper; if Whisper fails it falls back to Parakeet", async () => {
  const parakeet = { transcribe: async () => "parakeet" };
  const notes: string[] = [];
  let release!: (w: WhisperStt) => void;
  const pending = new Promise<WhisperStt>((r) => (release = r));
  const f = new FallbackStt(parakeet, pending, (m, k) => notes.push(`${k}:${m}`));
  assert.equal(await f.transcribe(new Float32Array(10)), "parakeet");
  assert.equal(f.engine, "parakeet");
  release(await WhisperStt.create(opts()));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.engine, "whisper");
  assert.match(heard(await f.transcribe(new Float32Array(10))).text, /^heard 10/);
  assert.deepEqual(notes, ["ready:ready"]);
  f.close();
  assert.equal(await f.transcribe(new Float32Array(10)), "parakeet", "Whisper closed: back to Parakeet");

  const notes2: string[] = [];
  const f2 = new FallbackStt(parakeet, Promise.reject(new Error("no GPU")), (m, k) => notes2.push(`${k}:${m}`));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await f2.transcribe(new Float32Array(10)), "parakeet");
  assert.deepEqual(notes2, ["fail:no GPU"], "warns only once");
});

test("whisper: default config (engine, model, vocabulary) and HV_STT", () => {
  const cfg = loadConfig(tmpdir());
  assert.equal(cfg.stt.engine, "whisper");
  assert.match(cfg.stt.model, /large-v3-turbo/);
  assert.ok(cfg.stt.vocabulary.includes("Claude Code"));
  assert.equal(cfg.ui.language, "auto");
  process.env.HV_STT = "parakeet";
  try {
    assert.equal(loadConfig(tmpdir()).stt.engine, "parakeet");
  } finally {
    delete process.env.HV_STT;
  }
});

// Only with a GPU and the faster-whisper venv: the real server, with synthetic voice in Portuguese and English.
const cfg = loadConfig(tmpdir());
const py = cfg.stt.python.replace(/^~/, homedir());
const hasGpu = existsSync(py) && existsSync("/dev/nvidia0");
test("real whisper (GPU): understands «Claude Code» in Portuguese and English and detects the language", { skip: !hasGpu && "no GPU/venv" }, async () => {
  const { phrase } = await import("../helpers/voices.js");
  const w = await WhisperStt.create({ python: cfg.stt.python, model: cfg.stt.model, device: cfg.stt.device, vocabulary: cfg.stt.vocabulary, loadTimeoutSec: 90 });
  try {
    const pt = await w.transcribe(await phrase("Abre o Claude Code num separador novo e procura voos para Lisboa.", { lang: "pt" }));
    assert.equal(pt.lang, "pt");
    assert.ok((pt.prob ?? 0) > 0.9, String(pt.prob));
    // the synthetic voice changes from run to run and sometimes drops a final consonant: the words here end clearly
    assert.match(pt.text.toLowerCase(), /claude code/);
    assert.match(pt.text.toLowerCase(), /lisboa/);
    assert.match(pt.text.toLowerCase(), /separador/);
    const en = await w.transcribe(await phrase("Ask Claude Code how long the train from Porto to Madrid takes.", { lang: "en" }));
    assert.equal(en.lang, "en");
    assert.match(en.text.toLowerCase(), /train from porto to madrid/);
    const t = Date.now();
    await w.transcribe(await phrase("Quero reservar uma mesa para dois esta noite.", { lang: "pt" }));
    assert.ok(Date.now() - t < 3000, /* alone it takes ~350 ms; the suite runs other heavy tests at the same time */ `${Date.now() - t} ms`);
  } finally {
    w.close();
  }
});
