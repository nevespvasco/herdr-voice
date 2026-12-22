// Fake parts to test hv end to end without a real microphone, speaker or Claude.
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, AgentLike, SessionOptions } from "../../src/agent/session.js";
import type { AppRunner, ExecFn } from "../../src/app/tools.js";
import type { EarconKind, Heard, MicLike, SpeakerLike, SttLike, TtsLike } from "../../src/audio/types.js";
import { loadConfig, type Config } from "../../src/config.js";
import type { State } from "../../src/fsm.js";
import { Hv, type HerdrLike, type HvDeps } from "../../src/main.js";
import type { Audio } from "../../src/voice/sherpa.js";

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function waitFor(cond: () => boolean, ms = 4000, what = "condition"): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for: ${what}`);
    await sleep(10);
  }
}

// ---------------------------------------------------------------- agent

export interface Ctx {
  text(delta: string): void;
  tool(name: string, input?: unknown): void;
  ask(question: string): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  /** The agent dies: emits agent_error and stops answering. */
  crash(message: string): never;
  /** The Herdr app tools, as the model would call them. */
  readonly app: AppRunner;
  readonly signal: AbortSignal;
}
export type Script = (msg: string, ctx: Ctx, turn: number) => Promise<void> | void;

const CRASH = Symbol("crash");

export const defaultScript: Script = async (msg, ctx) => {
  ctx.text(`Reply to ${msg}. `);
  ctx.text("All done and working well.");
};

interface Item {
  msg: string;
  ac: AbortController;
}

export class FakeAgent extends EventEmitter implements AgentLike {
  sessionId = "fake-session-1";
  sent: string[] = [];
  asked: { q: string; answer: boolean }[] = [];
  interrupts = 0;
  closed = false;
  dead = false;
  private items: Item[] = [];
  private running = false;
  private inited = false;
  private turn = 0;

  constructor(
    readonly opts: SessionOptions,
    private script: Script,
  ) {
    super();
    if (opts.resume) this.sessionId = opts.resume;
  }

  private out(e: AgentEvent): void {
    this.emit("event", e);
  }

  send(text: string): void {
    this.sent.push(text);
    this.items.push({ msg: text, ac: new AbortController() });
    queueMicrotask(() => void this.pump()); // the real SDK always answers asynchronously
  }

  async interrupt(): Promise<void> {
    if (!this.items.length) return; // nothing to interrupt
    this.interrupts++;
    this.items[0].ac.abort();
  }

  close(): void {
    this.closed = true;
  }

  private async pump(): Promise<void> {
    if (this.running || this.dead) return;
    this.running = true;
    while (this.items.length && !this.dead) {
      const it = this.items[0];
      const n = ++this.turn;
      if (!this.inited) {
        this.inited = true;
        this.out({ t: "init", sessionId: this.sessionId, model: "fake-model", apiKeySource: "none" });
      }
      const ctx: Ctx = {
        signal: it.ac.signal,
        text: (d) => this.out({ t: "agent_text", delta: d }),
        tool: (name, input) => this.out({ t: "agent_tool", name, input: input ?? {}, id: `t${n}` }),
        sleep: (ms) =>
          new Promise<void>((res) => {
            if (it.ac.signal.aborted) return res();
            const t = setTimeout(res, ms);
            it.ac.signal.addEventListener("abort", () => (clearTimeout(t), res()), { once: true });
          }),
        ask: async (q) => {
          const ok = await this.opts.askByVoice({ question: q }, it.ac.signal);
          this.asked.push({ q, answer: ok });
          return ok;
        },
        app: this.opts.app!,
        crash: (message) => {
          this.dead = true;
          this.out({ t: "agent_error", message });
          throw CRASH;
        },
      };
      try {
        if (!it.ac.signal.aborted) await this.script(it.msg, ctx, n);
      } catch (e) {
        if (e === CRASH) break;
        throw e;
      }
      this.items.shift();
      this.out({ t: "agent_done", ok: true, interrupted: it.ac.signal.aborted });
    }
    this.running = false;
  }
}

// ---------------------------------------------------------------- audio

export class FakeSpeaker extends EventEmitter implements SpeakerLike {
  spoken: string[] = [];
  beeps: EarconKind[] = [];
  stops = 0;
  /** Playback time per sentence; with `realtime` it uses the audio duration. */
  msPerItem = 25;
  realtime = false;
  /** Called when playback starts (to feed the audio back to the microphone, as echo). */
  onPlay?: (a: Audio, text: string) => void;
  volume = 1;
  paused = false;
  private current?: { replay?: boolean };
  private queue: { audio: Promise<Audio>; text: string; epoch: number; replay?: boolean }[] = [];
  private running = false;
  private epoch = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private wake?: () => void;

  get busy(): boolean {
    return !this.paused && (this.running || this.queue.length > 0);
  }

  get pending(): boolean {
    return this.paused && this.queue.length > 0;
  }

  enqueue(audio: Promise<Audio>, text = "", next = false): void {
    const item = { audio, text, epoch: this.epoch };
    if (next) this.queue.splice(this.current && !this.paused ? 1 : 0, 0, item);
    else this.queue.push(item);
    if (!this.running && !this.paused) void this.loop();
  }

  beep(kind: EarconKind): void {
    this.beeps.push(kind);
  }

  stop(): void {
    this.stops++;
    this.epoch++;
    this.queue = [];
    this.paused = false;
    this.silence();
  }

  private silence(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.wake?.();
  }

  // same contract as the real Speaker (whose own test is in conversation.test.ts)
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    if (this.current) this.current.replay = true;
    this.silence();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    if (!this.running && this.queue.length) void this.loop();
  }

  private async loop(): Promise<void> {
    this.running = true;
    while (this.queue.length && !this.paused) {
      const it = this.queue[0];
      const a = await it.audio;
      if (this.paused || this.queue[0] !== it) continue;
      this.current = it;
      this.spoken.push(it.text);
      this.emit("start", it.text);
      this.onPlay?.(a, it.text);
      const ms = this.realtime ? (a.samples.length / a.sampleRate) * 1000 : this.msPerItem;
      await new Promise<void>((res) => {
        this.wake = res;
        this.timer = setTimeout(res, ms);
      });
      this.wake = undefined;
      this.current = undefined;
      if (it.epoch !== this.epoch) continue;
      if (it.replay) it.replay = false;
      else this.queue.splice(this.queue.indexOf(it), 1);
    }
    this.running = false;
    if (!this.paused) this.emit("drained");
  }
}

export class FakeMic extends EventEmitter implements MicLike {
  running = false;
  starts = 0;
  stopsCount = 0;
  start(): void {
    this.running = true;
    this.starts++;
  }
  stop(): void {
    this.running = false;
    this.stopsCount++;
  }
  /** Sends audio (16 kHz) in real time, 32 ms frames. */
  async feed(pcm: Float32Array, gain = 1): Promise<void> {
    const t0 = performance.now();
    for (let k = 0, i = 0; i + 512 <= pcm.length; i += 512, k++) {
      const wait = t0 + k * 32 - performance.now();
      if (wait > 0) await sleep(wait);
      if (!this.running) continue;
      const f = pcm.slice(i, i + 512);
      if (gain !== 1) for (let j = 0; j < f.length; j++) f[j] *= gain;
      this.emit("frame", f);
    }
  }
  silence(ms: number): Promise<void> {
    return this.feed(new Float32Array(Math.round((ms / 1000) * 16000)));
  }
}

export class FakeHerdr implements HerdrLike {
  sessionId = "";
  states: State[] = [];
  messages: (string | undefined)[] = [];
  released = false;
  report(s: State, message?: string): void {
    if (this.states[this.states.length - 1] !== s) this.states.push(s);
    this.messages.push(message);
  }
  release(): void {
    this.released = true;
  }
}

export const fakeTts = (log: string[] = []): TtsLike & { calls: string[] } => ({
  calls: log,
  async synth(text: string): Promise<Audio> {
    log.push(text);
    return { samples: new Float32Array(441), sampleRate: 22050 };
  },
});

/** Fake `herdr-app`: records the calls and answers like the real app (JSON). Never touches the user's app. */
export class FakeApp {
  calls: string[][] = [];
  /** Error message from `hc send` (empty = works). */
  hcFail = "";
  /** What `hc read` returns. */
  screen = "$ claude\nHello! How can I help?\n";
  /** How the terminal's Claude Code answers each phrase (appends to the screen like the TUI does); empty = no answer. */
  replyTo?: (text: string) => string;
  /** Terminals that no longer exist (`hc` says "no such terminal"). */
  closed = new Set<string>();
  /** The screen shows an approval dialog. */
  approval = false;
  /** If set, the open commands return this terminal (as the app does). */
  nextTerminal?: string;
  /** Delay of `hc send --wait`, to simulate a slow turn. */
  sendDelayMs = 0;
  /** Simulates the app being closed. */
  down = false;
  /** Fixed answers per command (`do tab.close` → {error}). */
  failures: Record<string, string> = {};
  tree = {
    spaces: [
      {
        id: "sp1",
        name: "trip",
        active: true,
        tabs: [
          { id: "tb1", name: "café", active: true, terminals: [{ terminal: "t1", pane: "p1", name: null, app: "claude" }] },
          { id: "tb2", name: "docs", active: false, terminals: [{ terminal: "t2", pane: "p2", name: null, app: "claude-code" }] },
          { id: "tb3", name: "shell", active: false, terminals: [{ terminal: "t3", pane: "p3", name: null, app: "zsh" }] },
        ],
      },
    ],
  };
  exec: ExecFn = async (_bin, args) => {
    this.calls.push(args);
    if (this.down) return { code: 1, stdout: "", stderr: "herdr-app: no Herdr window at /x/herdr-app.sock: No such file or directory" };
    const [sub, cmd, json] = args;
    if (sub === "send" || sub === "read") {
      const { terminal, text } = FakeApp.parseHc(args);
      if (this.closed.has(terminal)) return { code: 1, stdout: "", stderr: `hc: no such terminal ${terminal}` };
      if (sub === "send") {
        if (this.hcFail) return { code: 1, stdout: "", stderr: this.hcFail };
        if (this.sendDelayMs) await new Promise((r) => setTimeout(r, this.sendDelayMs));
        if (this.replyTo)
          this.screen += `\n> ${text}\n\n● ${this.replyTo(text)}\n\n╭──────────────╮\n│ >            │\n╰──────────────╯\n  ? for shortcuts\n`;
        return { code: 0, stdout: '{"started":true,"status":"done","turn":1}', stderr: "" };
      }
      const approval = this.approval ? "\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n" : "";
      return { code: 0, stdout: this.screen + approval, stderr: "" };
    }
    if (sub === "ls") return { code: 0, stdout: JSON.stringify(this.tree), stderr: "a harmless warning on stderr\n" };
    if (sub === "status") return { code: 0, stdout: JSON.stringify({ focused_pane: "p1", layout: "main", errors: [] }), stderr: "" };
    if (sub === "commands")
      return { code: 0, stdout: JSON.stringify([{ name: "tab.new", args: [{ name: "name" }], about: "Make a tab. More." }]), stderr: "" };
    if (sub === "do") {
      if (this.failures[cmd]) return { code: 1, stdout: JSON.stringify({ error: this.failures[cmd] }), stderr: "" };
      void json;
      if (this.nextTerminal) return { code: 0, stdout: JSON.stringify({ space: "sp1", tab: "tb9", terminal: this.nextTerminal }), stderr: "" };
      return { code: 0, stdout: '{\n  "ok": true\n}', stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "?" };
  };
  /** Only the `hc send` calls, as [terminal, text]. */
  get sends(): [string, string][] {
    return this.calls.filter((c) => c[0] === "send").map((c) => {
      const { terminal, text } = FakeApp.parseHc(c);
      return [terminal, text];
    });
  }
  /** `hc send [--wait] [--timeout N] <terminal> -- <text>` / `hc read <terminal> [--lines N]`. */
  static parseHc(args: string[]): { terminal: string; text: string } {
    const dd = args.indexOf("--");
    const head = dd >= 0 ? args.slice(1, dd) : args.slice(1);
    const pos: string[] = [];
    for (let i = 0; i < head.length; i++) {
      if (head[i] === "--timeout" || head[i] === "--lines" || head[i] === "--if") i++;
      else if (!head[i].startsWith("--")) pos.push(head[i]);
    }
    return { terminal: pos[0] ?? "", text: dd >= 0 ? args.slice(dd + 1).join(" ") : (pos[1] ?? "") };
  }
  /** Only the `do` calls, as [command, args]. */
  get dos(): [string, any][] {
    return this.calls.filter((c) => c[0] === "do").map((c) => [c[1], JSON.parse(c[2] ?? "{}")]);
  }
}

// ---------------------------------------------------------------- assembly

export interface Rig {
  hv: Hv;
  cfg: Config;
  agents: FakeAgent[];
  speaker: FakeSpeaker;
  mic: FakeMic;
  herdr: FakeHerdr;
  tts: TtsLike & { calls: string[] };
  app: FakeApp;
  dir: string;
  sock: string;
  /** Text of each log entry, by kind. */
  entries(kind?: string): string[];
  states(): State[];
  /** Says a phrase (as if transcribed) and waits for hv to return to idle. */
  say(text: string, ms?: number): Promise<void>;
  idle(ms?: number): Promise<void>;
  cleanup(): void;
  agent: FakeAgent;
}

export interface RigOptions {
  script?: Script;
  textMode?: boolean;
  silent?: boolean;
  cfg?: (c: Config) => void;
  deps?: Partial<HvDeps>;
  /** Does not call hv.start(). */
  noStart?: boolean;
  resume?: string;
}

export async function makeRig(o: RigOptions = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), "hv-test-"));
  const cfg = loadConfig(dir);
  cfg.echo.mode = "duck";
  cfg.vad.minSilence = 0.6; // the voice tests depend on this timing; the default (1.0) is for real use
  cfg.ui.greeting = false;
  cfg.ui.language = "pt"; // tests run in Portuguese by default (the real default is "auto")
  cfg.stt.engine = "parakeet"; // never starts Whisper (GPU) in tests
  cfg.permissions.readOnlyAuto = true;
  cfg.permissions.mode = "ask"; // permission tests start from the asking mode; «do what I say» has its own tests
  cfg.audio = { mic: "", speaker: "" };
  cfg.substitutions = {};
  cfg.narration = { enabled: true, minIntervalSec: 0 };
  o.cfg?.(cfg);
  const agents: FakeAgent[] = [];
  const speaker = new FakeSpeaker();
  const mic = new FakeMic();
  const herdr = new FakeHerdr();
  const tts = fakeTts();
  const app = new FakeApp();
  const sock = join(dir, "hv.sock");
  const hv = new Hv({
    cwd: dir,
    cfg,
    textMode: o.textMode ?? true,
    silent: o.silent ?? false,
    resume: o.resume,
    deps: {
      agent: (opts) => {
        const a = new FakeAgent(opts, o.script ?? defaultScript);
        agents.push(a);
        return a;
      },
      speaker,
      mic,
      tts,
      stt: { transcribe: async () => "" },
      herdr,
      socketPath: sock,
      statePath: join(dir, "state.json"), // never the user's ~/.config/hv/state.json
      logDir: join(dir, "sessions"), // nor the user's ~/.local/state/hv
      appExec: app.exec, // never the real herdr-app
      ...o.deps,
    },
  });
  const rig: Rig = {
    hv,
    cfg,
    agents,
    speaker,
    mic,
    herdr,
    tts,
    app,
    dir,
    sock,
    get agent() {
      return agents[agents.length - 1];
    },
    entries: (kind) => hv.view.entries.filter((e) => !kind || e.kind === kind).map((e) => e.text),
    states: () => herdr.states,
    idle: (ms = 5000) => waitFor(() => hv.fsm.is("idle") && !speaker.busy, ms, "back to idle"),
    async say(text, ms) {
      hv.handleUtterance(text);
      await waitFor(() => hv.fsm.state !== "idle" || agents.some((a) => a.sent.includes(text)), 1000, "turn start").catch(() => undefined);
      await rig.idle(ms);
    },
    cleanup() {
      hv.shutdown();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  if (!o.noStart) await hv.start();
  return rig;
}

/** Builds, runs and always cleans up (removes the temp folder and the socket). */
export async function withRig(o: RigOptions, fn: (r: Rig) => Promise<void>): Promise<void> {
  const r = await makeRig(o);
  try {
    await fn(r);
  } finally {
    r.cleanup();
  }
}

/** Scripted recognition: the VAD and timings are real, the text is whatever the test decides (Parakeet slips on single words). */
export class ScriptedStt implements SttLike {
  queue: (string | Heard)[] = [];
  heard: string[] = [];
  next(...texts: (string | Heard)[]): this {
    this.queue.push(...texts);
    return this;
  }
  async transcribe(): Promise<string | Heard> {
    const t = this.queue.shift() ?? "";
    this.heard.push(typeof t === "string" ? t : t.text);
    return t;
  }
}
