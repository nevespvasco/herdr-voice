// Microfones fracos (webcam, longe da boca) dão voz baixa: o reconhecimento erra mais. Antes de transcrever,
// sobe-se o volume do segmento até um nível confortável, com limite de ganho para não amplificar só ruído.

export const TARGET_RMS = 0.08;
export const MAX_GAIN = 8;
export const PEAK_LIMIT = 0.95;

export function levelOf(pcm: Float32Array): { rms: number; peak: number } {
  let s = 0;
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i];
    s += v * v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  return { rms: pcm.length ? Math.sqrt(s / pcm.length) : 0, peak };
}

/** Segmento com o volume subido (nunca desce, nunca satura). Devolve o mesmo array se já estiver bem. */
export function boost(pcm: Float32Array): Float32Array {
  const { rms, peak } = levelOf(pcm);
  if (rms < 0.002 || peak === 0) return pcm; // silêncio: não vale a pena
  let gain = Math.min(MAX_GAIN, TARGET_RMS / rms, PEAK_LIMIT / peak);
  if (gain < 1.2) return pcm;
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] * gain;
  return out;
}
