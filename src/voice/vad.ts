import { EventEmitter } from "node:events";
import { join } from "node:path";
import { sherpa } from "./sherpa.js";

export const SAMPLE_RATE = 16000;
export const WINDOW = 512; // 32 ms a 16 kHz

export interface VadOptions {
  modelsDir: string;
  threshold: number;
  minSilence: number;
  minSpeech: number;
}

function makeVad(o: VadOptions, threshold: number) {
  return new sherpa.Vad(
    {
      sileroVad: {
        model: join(o.modelsDir, "silero_vad.onnx"),
        threshold,
        minSpeechDuration: o.minSpeech,
        minSilenceDuration: o.minSilence,
        maxSpeechDuration: 30,
        windowSize: WINDOW,
      },
      sampleRate: SAMPLE_RATE,
      numThreads: 1,
      provider: "cpu",
      debug: false,
    },
    60,
  );
}

/**
 * Silero VAD. Emite:
 *  - "speech_start" (rms)   quando a deteção passa de falso a verdadeiro
 *  - "speech_end"           quando a deteção volta a falso (pode não haver segmento: fala curta demais)
 *  - "segment" (Float32Array) quando a pausa fecha a frase
 *  - "strict_start" (rms)   igual a speech_start mas com limiar alto (barge-in sem eco cancelado)
 */
export class Vad extends EventEmitter {
  private vad: any;
  private strict: any;
  private pending = new Float32Array(0);
  private detected = false;
  private strictDetected = false;
  private history: Float32Array[] = []; // últimas janelas, para não perder o início de uma frase ao limpar
  private replaying = false;
  private inWindow = false;
  private deferred?: number; // clear() pedido a meio de um evento: faz-se quando a janela acaba

  constructor(o: VadOptions, strictThreshold: number) {
    super();
    this.vad = makeVad(o, o.threshold);
    this.strict = makeVad(o, strictThreshold);
  }

  accept(frame: Float32Array): void {
    const merged = new Float32Array(this.pending.length + frame.length);
    merged.set(this.pending);
    merged.set(frame, this.pending.length);
    let i = 0;
    for (; i + WINDOW <= merged.length; i += WINDOW) this.window(merged.subarray(i, i + WINDOW));
    this.pending = merged.slice(i);
  }

  private window(w: Float32Array): void {
    this.inWindow = true;
    try {
      this.windowInner(w);
    } finally {
      this.inWindow = false;
    }
    if (this.deferred !== undefined && !this.replaying) {
      const keep = this.deferred;
      this.deferred = undefined;
      this.clear(keep);
    }
  }

  private windowInner(w: Float32Array): void {
    if (!this.replaying) {
      this.history.push(w.slice());
      if (this.history.length > 24) this.history.shift();
    }
    this.vad.acceptWaveform(w);
    this.strict.acceptWaveform(w);
    const r = rms(w);
    const d = this.vad.isDetected();
    if (d && !this.detected && !this.replaying) this.emit("speech_start", r);
    if (!d && this.detected && !this.replaying) this.emit("speech_end");
    this.detected = d;
    const s = this.strict.isDetected();
    if (s && !this.strictDetected && !this.replaying) this.emit("strict_start", r);
    this.strictDetected = s;
    while (!this.strict.isEmpty()) this.strict.pop();
    while (!this.vad.isEmpty()) {
      const seg = this.vad.front(false);
      this.vad.pop();
      this.emit("segment", Float32Array.from(seg.samples));
    }
  }

  /**
   * Esquece o que estava a ouvir (p.ex. o eco da própria voz). Com `keepMs`, volta a dar ao VAD o
   * último bocado de áudio: é o início de uma frase que acabou de te fazer calar a voz.
   */
  clear(keepMs = 0): void {
    // pedido de dentro de um handler (barge-in): mexer nos modelos a meio da janela corrompe o estado
    if (this.inWindow) {
      this.deferred = Math.max(this.deferred ?? 0, keepMs);
      return;
    }
    const keep = keepMs > 0 ? this.history.slice(-Math.ceil((keepMs / 1000) * (SAMPLE_RATE / WINDOW))) : [];
    this.vad.reset?.() ?? this.vad.clear();
    this.strict.reset?.() ?? this.strict.clear();
    this.detected = this.strictDetected = false;
    this.history = [];
    this.pending = new Float32Array(0);
    if (!keep.length) return;
    this.replaying = true;
    try {
      for (const w of keep) this.window(w);
    } finally {
      this.replaying = false;
    }
    this.history = keep.map((w) => w.slice());
  }

  get speaking(): boolean {
    return this.detected;
  }
}

export function rms(w: Float32Array): number {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i] * w[i];
  return Math.sqrt(s / Math.max(1, w.length));
}
