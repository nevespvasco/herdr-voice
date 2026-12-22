// Interfaces mínimas dos componentes de áudio e voz, para os poder trocar por versões falsas nos testes.
import type { EventEmitter } from "node:events";
import type { Audio } from "../voice/sherpa.js";

export type EarconKind = "listen" | "heard" | "end" | "error" | "wait";

/** Emite "frame" (Float32Array de 512 amostras a 16 kHz) e "error". */
export interface MicLike extends EventEmitter {
  start(): void;
  stop(): void;
}

/** Emite "start" (texto), "drained" e "error". */
export interface SpeakerLike extends EventEmitter {
  /** A voz está a tocar (em pausa não conta). */
  readonly busy: boolean;
  readonly paused: boolean;
  /** Em pausa e com coisas por dizer. */
  readonly pending: boolean;
  volume: number;
  enqueue(audio: Promise<Audio>, text?: string, next?: boolean): void;
  /** Cala-se e esquece tudo. */
  stop(): void;
  /** Cala-se mas guarda o que faltava dizer. */
  pause(): void;
  resume(): void;
  /** Som curto de estado; não conta como voz a tocar. */
  beep(kind: EarconKind): void;
}

/** O que o reconhecimento ouviu; `lang` e `prob` só vêm dos motores que detetam a língua. */
export interface Heard {
  text: string;
  lang?: "pt" | "en";
  prob?: number;
}

export interface SttHints {
  /** Há uma pergunta à espera: o mais provável é um sim ou um não. */
  answer?: boolean;
}

export interface SttLike {
  transcribe(pcm: Float32Array, hints?: SttHints): Promise<string | Heard>;
}

export const heard = (r: string | Heard): Heard => (typeof r === "string" ? { text: r } : r);

export interface TtsLike {
  /** Multiplica a velocidade normal. */
  rate?: number;
  synth(text: string): Promise<Audio>;
}
