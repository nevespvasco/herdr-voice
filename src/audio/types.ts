// Interfaces mínimas dos componentes de áudio e voz, para os poder trocar por versões falsas nos testes.
import type { EventEmitter } from "node:events";
import type { Audio } from "../voice/sherpa.js";

export type EarconKind = "listen" | "heard" | "end" | "error";

/** Emite "frame" (Float32Array de 512 amostras a 16 kHz) e "error". */
export interface MicLike extends EventEmitter {
  start(): void;
  stop(): void;
}

/** Emite "start" (texto), "drained" e "error". */
export interface SpeakerLike extends EventEmitter {
  readonly busy: boolean;
  enqueue(audio: Promise<Audio>, text?: string): void;
  stop(): void;
  /** Som curto de estado; não conta como voz a tocar. */
  beep(kind: EarconKind): void;
}

/** O que o reconhecimento ouviu; `lang` e `prob` só vêm dos motores que detetam a língua. */
export interface Heard {
  text: string;
  lang?: "pt" | "en";
  prob?: number;
}

export interface SttLike {
  transcribe(pcm: Float32Array): Promise<string | Heard>;
}

export const heard = (r: string | Heard): Heard => (typeof r === "string" ? { text: r } : r);

export interface TtsLike {
  synth(text: string): Promise<Audio>;
}
