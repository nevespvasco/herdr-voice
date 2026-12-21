import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import type { Audio } from "../voice/sherpa.js";
import { earcon } from "./earcons.js";
import type { EarconKind, SpeakerLike } from "./types.js";

interface Item {
  audio: Promise<Audio>;
  text: string;
  epoch: number;
}

/**
 * Fila de frases: toca uma de cada vez com pw-play. stop() mata o processo e esvazia a fila,
 * por isso a voz cala-se quase de imediato.
 * Eventos: "start" (text), "drained", "error".
 */
export class Speaker extends EventEmitter implements SpeakerLike {
  private queue: Item[] = [];
  private proc?: ChildProcess;
  private running = false;
  private epoch = 0;

  /** `target`: um node.name fixo, ou uma função chamada a cada frase (a saída pode mudar a meio). */
  constructor(private targetOf: string | (() => string) = "") {
    super();
  }

  get busy(): boolean {
    return this.running || this.queue.length > 0;
  }

  enqueue(audio: Promise<Audio>, text = ""): void {
    audio.catch(() => undefined); // erros tratados ao tocar
    this.queue.push({ audio, text, epoch: this.epoch });
    if (!this.running) void this.loop();
  }

  /** Toca um som de estado já, em paralelo (não conta como voz a tocar). */
  private get target(): string {
    return typeof this.targetOf === "function" ? this.targetOf() : this.targetOf;
  }

  beep(kind: EarconKind): void {
    const a = earcon(kind);
    const args = ["--format", "s16", "--rate", String(a.sampleRate), "--channels", "1", "--latency", "40ms"];
    if (this.target) args.push("--target", this.target);
    args.push("-");
    const p = spawn("pw-play", args, { stdio: ["pipe", "ignore", "ignore"] });
    p.on("error", () => undefined);
    p.stdin!.on("error", () => undefined);
    p.stdin!.end(toS16(a.samples));
  }

  stop(): void {
    this.epoch++;
    this.queue = [];
    const p = this.proc;
    this.proc = undefined;
    p?.kill("SIGKILL");
  }

  private async loop(): Promise<void> {
    this.running = true;
    while (this.queue.length) {
      const item = this.queue.shift()!;
      let a: Audio;
      try {
        a = await item.audio;
      } catch (e) {
        this.emit("error", e);
        continue;
      }
      if (item.epoch !== this.epoch) continue; // síntese antiga que acabou depois de um stop()
      this.emit("start", item.text);
      await this.play(a);
    }
    this.running = false;
    this.emit("drained");
  }

  private play(a: Audio): Promise<void> {
    return new Promise((resolve) => {
      const args = ["--format", "s16", "--rate", String(a.sampleRate), "--channels", "1", "--latency", "40ms"];
      if (this.target) args.push("--target", this.target);
      args.push("-");
      const p = spawn("pw-play", args, { stdio: ["pipe", "ignore", "ignore"] });
      this.proc = p;
      p.on("error", (e) => {
        this.emit("error", e);
        resolve();
      });
      p.on("exit", () => resolve());
      p.stdin!.on("error", () => undefined);
      p.stdin!.end(toS16(a.samples));
    });
  }
}

export function toS16(samples: Float32Array): Buffer {
  const b = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    b.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return b;
}
