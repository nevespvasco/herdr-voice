// Synthetic voice (Piper) as the "user", and real recognition (Parakeet), shared per process.
import { loadConfig } from "../../src/config.js";
import type { Lang } from "../../src/i18n.js";
import { Stt } from "../../src/voice/stt.js";
import { Tts } from "../../src/voice/tts.js";

const cfg = loadConfig();
const ttsP: Partial<Record<Lang, Promise<Tts>>> = {};
let sttP: Promise<Stt> | undefined;
/** The Piper voice for a language (Portuguese by default). */
export const realTts = (lang: Lang = "pt") => (ttsP[lang] ??= Tts.create(cfg.modelsDir, 1.0, cfg.voices[lang], lang));
export const realStt = () => (sttP ??= Stt.create(cfg.modelsDir));

export function resample(samples: Float32Array, from: number, to = 16000): Float32Array {
  if (from === to) return samples;
  const n = Math.floor((samples.length * to) / from);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * from) / to;
    const i0 = Math.floor(x);
    const f = x - i0;
    out[i] = samples[i0] * (1 - f) + (samples[Math.min(i0 + 1, samples.length - 1)] ?? 0) * f;
  }
  return out;
}

/** What the user says: 16 kHz voice with silence before and after (the VAD needs a pause to close the phrase). */
export async function phrase(text: string, o: { lead?: number; tail?: number; gain?: number; lang?: Lang } = {}): Promise<Float32Array> {
  const a = await (await realTts(o.lang)).synth(text);
  const s = resample(a.samples, a.sampleRate);
  const lead = Math.round((o.lead ?? 0.2) * 16000);
  const tail = Math.round((o.tail ?? 1.0) * 16000);
  const out = new Float32Array(lead + s.length + tail);
  const g = o.gain ?? 1;
  for (let i = 0; i < s.length; i++) out[lead + i] = s[i] * g;
  return out;
}

export function rmsOf(s: Float32Array): number {
  let t = 0;
  for (const x of s) t += x * x;
  return Math.sqrt(t / Math.max(1, s.length));
}
