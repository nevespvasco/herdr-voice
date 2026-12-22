// The real `hv` binary, as a process: startup failures, single instance, ctl and clean exit.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { waitFor } from "../helpers/fakes.js";

const ROOT = join(import.meta.dirname, "..", "..");
const HV = [join(ROOT, "node_modules/.bin/tsx"), join(ROOT, "bin/hv.ts")];

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e = { ...process.env, ...extra };
  delete e.HC_TERMINAL_ID;
  delete e.HERDR_ENV;
  delete e.HV_SOCK;
  e.HV_LANG = "pt"; // the terminal messages follow the language
  // never the saved language or the real Herdr app
  e.HV_STATE = join(tmpdir(), `hv-cli-state-${process.pid}.json`);
  e.HV_LOG_DIR = join(tmpdir(), `hv-cli-log-${process.pid}`);
  e.HV_STT = "parakeet"; // never start Whisper (GPU) in tests
  e.HV_HERDR_APP = "/nonexistent/herdr-app";
  return { ...e, ...extra };
}

const run = (args: string[], extra: Record<string, string> = {}) =>
  spawnSync(HV[0], [HV[1], ...args], { env: env(extra), encoding: "utf8", timeout: 20000 });

test("ctl with no hv running: clear message and exit code 3", () => {
  const d = mkdtempSync(join(tmpdir(), "hv-cli-"));
  try {
    const r = run(["ctl", "voice"], { HV_SOCK: join(d, "x.sock") });
    assert.equal(r.status, 3);
    assert.match(r.stderr, /não está a correr/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("ctl with an unknown command shows the list (includes voice)", () => {
  const r = run(["ctl", "dumplings"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /voice/);
});

test("missing models: says what to do, without a stack trace", () => {
  const d = mkdtempSync(join(tmpdir(), "hv-cli-"));
  try {
    const r = run(["--no-ui"], { HV_MODELS: join(d, "empty"), HV_SOCK: join(d, "x.sock") });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /npm run models/);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("--help lists the commands", () => {
  const r = run(["--help"]);
  assert.match(r.stdout, /hv ctl/);
  assert.match(r.stdout, /voice/);
});

test("real hv: starts in text mode, answers ctl, refuses a 2nd instance and removes the socket on exit", async () => {
  const d = mkdtempSync(join(tmpdir(), "hv-cli-"));
  const sock = join(d, "hv.sock");
  const e = env({ HV_SOCK: sock });
  let p: ChildProcess | undefined;
  try {
    let out = "";
    p = spawn(HV[0], [HV[1], "--text", "--silent", "--no-ui", "--cwd", d], { env: e, stdio: ["pipe", "pipe", "pipe"] });
    p.stdout!.on("data", (x) => (out += x));
    p.stderr!.on("data", (x) => (out += x));
    await waitFor(() => existsSync(sock) && /Pronto/.test(out), 20000, "hv ready");

    const ctl = (c: string) => spawnSync(HV[0], [HV[1], "ctl", c], { env: e, encoding: "utf8", timeout: 15000 });
    const st = ctl("status");
    assert.equal(st.status, 0, st.stderr);
    assert.equal(JSON.parse(st.stdout).state, "idle");
    assert.equal(ctl("narrate").stdout.trim(), "narração desligada");
    assert.equal(ctl("yes").stdout.trim(), "não há pergunta pendente");

    // a second voice-mode instance on the same socket: refused right away, before opening the microphone
    const second = spawnSync(HV[0], [HV[1], "--no-ui", "--cwd", d], { env: e, encoding: "utf8", timeout: 8000 });
    assert.equal(second.status, 1, second.stderr);
    assert.match(second.stderr, /Já há um hv a correr/);
    assert.match(second.stderr, /HV_SOCK/);

    p.kill("SIGINT");
    await waitFor(() => p!.exitCode !== null, 5000, "exit");
    assert.equal(existsSync(sock), false, "the socket should be removed on exit");
  } finally {
    p?.kill("SIGKILL");
    rmSync(d, { recursive: true, force: true });
  }
});
