import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { SAMPLE_RATE, WINDOW } from "../voice/vad.js";
import type { MicLike } from "./types.js";

/** Captura contínua em PCM 16 kHz mono via pw-record. Emite "frame" (Float32Array de 512 amostras, 32 ms). */
export class Mic extends EventEmitter implements MicLike {
  private proc?: ChildProcess;
  private rest = Buffer.alloc(0);
  muted = false;

  constructor(private target = "") {
    super();
  }

  start(): void {
    this.rest = Buffer.alloc(0);
    const args = ["--format", "s16", "--rate", String(SAMPLE_RATE), "--channels", "1", "--latency", "32ms"];
    if (this.target) args.push("--target", this.target);
    args.push("-");
    const p = spawn("pw-record", args, { stdio: ["ignore", "pipe", "pipe"] });
    this.proc = p;
    p.stdout!.on("data", (chunk: Buffer) => this.onData(chunk));
    p.stderr!.on("data", (d) => this.emit("log", String(d).trim()));
    p.on("error", (e) => this.emit("error", e));
    p.on("exit", (code) => {
      if (this.proc === p) this.emit("error", new Error(`pw-record saiu (código ${code})`));
    });
  }

  private onData(chunk: Buffer): void {
    let buf = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk;
    const bytes = WINDOW * 2;
    let off = 0;
    for (; off + bytes <= buf.length; off += bytes) {
      if (this.muted) continue;
      const f = new Float32Array(WINDOW);
      for (let i = 0; i < WINDOW; i++) f[i] = buf.readInt16LE(off + i * 2) / 32768;
      this.emit("frame", f);
    }
    this.rest = Buffer.from(buf.subarray(off));
  }

  stop(): void {
    const p = this.proc;
    this.proc = undefined;
    p?.kill();
  }
}
