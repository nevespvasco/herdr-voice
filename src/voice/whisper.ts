import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { ROOT } from "../config.js";
import type { Heard, SttHints, SttLike } from "../audio/types.js";

export interface WhisperOptions {
  /** Python do venv com faster-whisper (aceita ~). */
  python: string;
  model: string;
  device: string;
  /** Termos que o reconhecimento costuma errar; vão como `initial_prompt`. */
  vocabulary: string[];
  /** vocabulário quando a língua atual é inglês (se faltar, usa `vocabulary`) */
  vocabularyEn?: string[];
  /** Por omissão scripts/whisper-server.py (os testes põem um servidor falso). */
  script?: string;
  /** Língua atual do hv: desempata as frases curtas. */
  prefer?: () => "pt" | "en";
  /** Segundos até um pedido ser dado como perdido. */
  timeoutSec?: number;
  /** Segundos até o modelo carregar. */
  loadTimeoutSec?: number;
  onLog?: (s: string) => void;
}

const expand = (p: string) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

/** Frases que o Whisper inventa em silêncio ou ruído (só contam quando ele próprio duvida). */
const HALLUCINATION =
  /^(obrigad[oa]( por assistir)?|muito obrigad[oa]|tchau|thanks? for watching|thank you( for watching)?|you|bye|legendas?.*|subtitles?.*|sous-titres.*|amara\.org.*|\.+|♪.*)[.!\s]*$/i;

/** Com uma pergunta à espera, o que se espera ouvir (sem isto «Sim, pode.» saía «Simples.»). */
const ANSWERS = { pt: "Sim. Não. Sim, pode. Sempre. Nunca. Cancela isso. Espera.", en: "Yes. No. Yes, go ahead. Always. Never. Cancel that. Wait." };

/** Decide se o que o Whisper devolveu é fala a sério. `nsp` = probabilidade de não ser fala, `lp` = confiança. */
export function trustworthy(text: string, nsp: number, lp: number): boolean {
  if (!text.trim()) return false;
  if (nsp > 0.6 && lp < -0.8) return false;
  if (lp < -1.5) return false;
  if (HALLUCINATION.test(text.trim()) && (nsp > 0.2 || lp < -0.7)) return false;
  return true;
}

/** Faster-whisper num processo à parte (GPU). Um pedido de cada vez, por ordem. */
export class WhisperStt implements SttLike {
  private child?: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private chain: Promise<unknown> = Promise.resolve();
  private restarts = 0;
  dead = false;

  private constructor(private o: WhisperOptions) {}

  /** Arranca o processo e espera pelo modelo. Rejeita se não carregar (sem venv, sem GPU, sem modelo na cache). */
  static async create(o: WhisperOptions): Promise<WhisperStt> {
    const w = new WhisperStt(o);
    await w.launch();
    return w;
  }

  private launch(): Promise<void> {
    const { python, model, device } = this.o;
    const script = this.o.script ?? join(ROOT, "scripts", "whisper-server.py");
    // com Python a sério corre-se em modo isolado; um servidor falso (testes) é só o programa + script
    const real = /python/.test(python);
    const child = spawn(expand(python), real ? ["-I", script, model, device] : [script, model, device], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, HF_HUB_OFFLINE: "1" },
    });
    this.child = child;
    child.stderr.on("data", (d) => this.o.onLog?.(String(d).trimEnd().split("\n").slice(-1)[0]));
    return new Promise<void>((resolve, reject) => {
      let ready = false;
      const timer = setTimeout(() => {
        if (!ready) {
          child.kill();
          reject(new Error(`o Whisper não carregou em ${this.o.loadTimeoutSec ?? 120} s`));
        }
      }, (this.o.loadTimeoutSec ?? 120) * 1000);
      createInterface({ input: child.stdout }).on("line", (line) => {
        let m: any;
        try {
          m = JSON.parse(line);
        } catch {
          return;
        }
        if (m.ready) {
          ready = true;
          clearTimeout(timer);
          resolve();
        } else if (m.error && m.id === undefined) {
          clearTimeout(timer);
          reject(new Error(m.error));
        } else if (m.id !== undefined) {
          const p = this.pending.get(m.id);
          if (!p) return;
          this.pending.delete(m.id);
          clearTimeout(p.timer);
          m.error ? p.reject(new Error(m.error)) : p.resolve(m);
        }
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
        this.failAll(e);
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        const err = new Error(`o Whisper terminou (código ${code})`);
        if (!ready) reject(err);
        if (this.child === child) this.child = undefined;
        this.failAll(err);
      });
    });
  }

  private failAll(e: Error): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(e);
      this.pending.delete(id);
    }
  }

  private promptFor(answer: boolean): string {
    if (answer) return this.o.prefer?.() === "en" ? ANSWERS.en : ANSWERS.pt;
    const en = this.o.prefer?.() === "en" && this.o.vocabularyEn?.length;
    // o ponto final ensina-o a pontuar: é assim que se sabe que uma frase acabou (e a confiança sobe)
    const words = (en ? this.o.vocabularyEn! : this.o.vocabulary).join(", ");
    return words && `${words}.`;
  }

  private request(pcm: Float32Array, answer: boolean): Promise<any> {
    const child = this.child;
    if (!child || child.killed || !child.stdin.writable) return Promise.reject(new Error("o Whisper não está a correr"));
    const id = this.nextId++;
    const audio = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        child.kill(); // um pedido preso bloqueia os seguintes
        reject(new Error("o Whisper demorou demais"));
      }, (this.o.timeoutSec ?? 20) * 1000);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ id, audio, lang: null, prefer: this.o.prefer?.() ?? "pt", prompt: this.promptFor(answer) }) + "\n");
    });
  }

  async transcribe(pcm: Float32Array, { answer = false }: SttHints = {}): Promise<Heard> {
    const run = async (): Promise<Heard> => {
      try {
        return this.parse(await this.request(pcm, answer), answer);
      } catch (e) {
        // um processo morto reinicia-se uma vez; à segunda dá-se por perdido
        if (this.restarts >= 1) {
          this.dead = true;
          throw e;
        }
        this.restarts++;
        this.o.onLog?.(`Whisper: ${(e as Error).message}; a reiniciar`);
        try {
          await this.launch();
          return this.parse(await this.request(pcm, answer), answer);
        } catch (e2) {
          this.dead = true;
          throw e2;
        }
      }
    };
    const r = this.chain.then(run, run);
    this.chain = r.catch(() => undefined);
    return r;
  }

  private parse(m: any, answer: boolean): Heard {
    const nsp = Number(m.nsp ?? 0);
    const lp = Number(m.lp ?? 0);
    // encaminhado para sim/não, o ruído sai como uma dessas palavras com lp ≈ -0.9 (uma resposta a sério: -0.4 ou melhor)
    const sure = !answer || (nsp < 0.5 && lp > -0.7);
    const text = sure && trustworthy(String(m.text ?? ""), nsp, lp) ? String(m.text).trim() : "";
    return { text, lang: m.language === "en" ? "en" : "pt", prob: Number(m.prob ?? 1) };
  }

  close(): void {
    this.dead = true;
    this.child?.kill();
  }
}

/**
 * O Parakeet arranca logo; o Whisper carrega em segundo plano (alguns segundos na GPU) e passa a ser usado quando estiver
 * pronto. Se falhar a carregar ou morrer, o Parakeet continua, com um aviso.
 */
export class FallbackStt implements SttLike {
  private primary?: WhisperStt;
  private warned = false;

  constructor(
    private fallback: SttLike,
    primary: Promise<WhisperStt>,
    private note: (msg: string, kind: "ready" | "fail") => void,
  ) {
    primary.then(
      (p) => {
        this.primary = p;
        note("ready", "ready");
      },
      (e) => this.fail(e),
    );
  }

  get engine(): "whisper" | "parakeet" {
    return this.primary && !this.primary.dead ? "whisper" : "parakeet";
  }

  private fail(e: Error): void {
    this.primary = undefined;
    if (this.warned) return;
    this.warned = true;
    this.note(e.message.split("\n")[0], "fail");
  }

  async transcribe(pcm: Float32Array, hints?: SttHints): Promise<string | Heard> {
    const p = this.primary;
    if (p && !p.dead) {
      try {
        return await p.transcribe(pcm, hints);
      } catch (e) {
        this.fail(e as Error);
      }
    }
    return this.fallback.transcribe(pcm);
  }

  close(): void {
    this.primary?.close();
  }
}
