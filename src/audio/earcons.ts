// Sons curtos gerados em código, para saberes o estado sem olhar para o ecrã.
import type { Audio } from "../voice/sherpa.js";
import type { EarconKind } from "./types.js";

const RATE = 22050;

function tone(notes: [number, number][], volume = 0.22): Audio {
  const parts: Float32Array[] = [];
  for (const [freq, ms] of notes) {
    const n = Math.round((RATE * ms) / 1000);
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // envelope curto para não estalar
      const env = Math.min(1, i / 120, (n - i) / 240);
      a[i] = freq ? Math.sin((2 * Math.PI * freq * i) / RATE) * volume * env : 0;
    }
    parts.push(a);
  }
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return { samples: out, sampleRate: RATE };
}

const SOUNDS: Record<EarconKind, [number, number][]> = {
  listen: [[660, 70], [880, 90]], // sobe: a ouvir
  heard: [[1040, 55]], // ouvi-te
  end: [[880, 70], [587, 110]], // desce: terminou
  error: [[220, 160], [196, 200]],
  wait: [[494, 40]], // discreto: ainda estou a trabalhar
};

export function earcon(kind: EarconKind): Audio {
  return tone(SOUNDS[kind], kind === "wait" ? 0.05 : undefined);
}
