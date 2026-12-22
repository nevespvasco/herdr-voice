import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import type { Audio } from "../voice/sherpa.js";
import { earcon } from "./earcons.js";
import type { EarconKind, SpeakerLike } from "./types.js";

interface Item {
  audio: Promise<Audio>;
  text: string;
  epoch: number;
  /** interrompida por pause(): repete-se */
  replay?: boolean;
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
  private current?: Item;
  paused = false;
  /** 1 = normal; acima disso comprime em vez de distorcer. */
  volume = 1;

  /** `target`: um node.name fixo, ou uma função chamada a cada frase (a saída pode mudar a meio). */
  constructor(private targetOf: string | (() => string) = "") {
    super();
  }

  get busy(): boolean {
    return !this.paused && (this.running || this.queue.length > 0);
  }

  /** Em pausa e com coisas por dizer. */
  get pending(): boolean {
    return this.paused && this.queue.length > 0;
  }

  /** `next`: antes do que já está à espera (a frase a tocar acaba primeiro). */
  enqueue(audio: Promise<Audio>, text = "", next = false): void {
    audio.catch(() => undefined); // erros tratados ao tocar
    const item = { audio, text, epoch: this.epoch };
    if (next) this.queue.splice(this.current && !this.paused ? 1 : 0, 0, item);
    else this.queue.push(item);
    if (!this.running && !this.paused) void this.loop();
  }

  private get target(): string {
    return typeof this.targetOf === "function" ? this.targetOf() : this.targetOf;
  }

  /** Toca um som de estado já, em paralelo (não conta como voz a tocar). */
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
    this.paused = false;
    this.kill();
  }

  private kill(): void {
    const p = this.proc;
    this.proc = undefined;
    p?.kill("SIGKILL");
  }

  /** Cala-se já, mas guarda a frase a meio e as seguintes: resume() continua, stop() esquece. O que entrar entretanto espera. */
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    if (this.current) this.current.replay = true;
    this.kill();
  }

  /** Volta a dizer a frase interrompida, do início, e continua. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    if (!this.running && this.queue.length) void this.loop();
  }

  private async loop(): Promise<void> {
    this.running = true;
    while (this.queue.length && !this.paused) {
      const item = this.queue[0]; // só sai da fila depois de tocar até ao fim
      let a: Audio;
      try {
        a = await item.audio;
      } catch (e) {
        if (this.queue[0] === item) this.queue.shift();
        this.emit("error", e);
        continue;
      }
      // síntese antiga que acabou depois de um stop(), pausa, ou outra frase que passou à frente
      if (this.paused || this.queue[0] !== item) continue;
      this.current = item;
      this.emit("start", item.text);
      await this.play(a);
      this.current = undefined;
      if (item.epoch !== this.epoch) continue;
      if (item.replay) item.replay = false;
      else this.queue.splice(this.queue.indexOf(item), 1);
    }
    this.running = false;
    if (!this.paused) this.emit("drained");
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
      p.stdin!.end(toS16(a.samples, this.volume));
    });
  }
}

export function toS16(samples: Float32Array, volume = 1): Buffer {
  const b = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i] * volume;
    const v = volume > 1 ? Math.tanh(x) : Math.max(-1, Math.min(1, x));
    b.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return b;
}
