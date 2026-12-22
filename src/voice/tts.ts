import { join } from "node:path";
import type { Lang } from "../i18n.js";
import { sherpa, type Audio } from "./sherpa.js";

/** Piper pt_PT (tugão), via sherpa-onnx. As sínteses correm em série, fora da thread principal. */
export class Tts {
  private chain: Promise<unknown> = Promise.resolve();
  /** «mais devagar», «mais rápido»: multiplica a velocidade da config. */
  rate = 1;

  private constructor(
    private tts: any,
    private speed: number,
    private lang: Lang,
  ) {}

  static async create(modelsDir: string, speed = 1.0, voice = "vits-piper-pt_PT-tugao-medium", lang: Lang = "pt"): Promise<Tts> {
    const d = join(modelsDir, voice);
    const name = voice.replace(/^vits-piper-/, "");
    const tts = await sherpa.OfflineTts.createAsync({
      model: {
        vits: {
          model: join(d, `${name}.onnx`),
          tokens: join(d, "tokens.txt"),
          dataDir: join(d, "espeak-ng-data"),
        },
        numThreads: 4, // uma frase comprida: 377 ms com 2, 263 com 4; com 8 quase não melhora
        provider: "cpu",
        debug: false,
      },
      maxNumSentences: 1,
    });
    return new Tts(tts, speed, lang);
  }

  get sampleRate(): number {
    return this.tts.sampleRate;
  }

  synth(text: string): Promise<Audio> {
    const job = this.chain.then(async () => {
      const a = await this.tts.generateAsync({ text: forSpeech(text, this.lang), sid: 0, speed: this.speed * this.rate });
      return { samples: a.samples as Float32Array, sampleRate: a.sampleRate as number };
    });
    this.chain = job.catch(() => undefined);
    return job;
  }
}

/** Pequenos ajustes para o Piper ler melhor termos técnicos. */
export function forSpeech(t: string, lang: Lang = "pt"): string {
  const dot = lang === "en" ? " dot $1" : " ponto $1";
  return t
    .replace(/\bnpm\b/gi, "N P M")
    .replace(/\bAPI\b/g, "A P I")
    .replace(/\bUI\b/g, "U I")
    .replace(/\bCLI\b/g, "C L I")
    .replace(/\bTS\b/g, "TypeScript")
    .replace(/\.(ts|tsx|js|json|md|py)\b/g, dot)
    .replace(/(\w)_(\w)/g, "$1 $2");
}
