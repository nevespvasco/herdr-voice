import { join } from "node:path";
import { sherpa } from "./sherpa.js";
import { SAMPLE_RATE } from "./vad.js";

/** Parakeet TDT v3 (multilíngue, inclui português), offline por segmento. */
export class Stt {
  private constructor(private rec: any) {}

  static async create(modelsDir: string, threads = 4): Promise<Stt> {
    const d = join(modelsDir, "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8");
    const rec = await sherpa.OfflineRecognizer.createAsync({
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: join(d, "encoder.int8.onnx"),
          decoder: join(d, "decoder.int8.onnx"),
          joiner: join(d, "joiner.int8.onnx"),
        },
        tokens: join(d, "tokens.txt"),
        modelType: "nemo_transducer",
        numThreads: threads,
        provider: "cpu",
        debug: false,
      },
    });
    return new Stt(rec);
  }

  async transcribe(samples: Float32Array): Promise<string> {
    const stream = this.rec.createStream();
    stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
    const r = await this.rec.decodeAsync(stream);
    return latinize(String(r.text ?? "").trim());
  }
}

// O Parakeet v3 não deixa fixar a língua e às vezes escreve palavras curtas em cirílico ("Сім").
const CYR: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "j", з: "z", и: "i", і: "i", ї: "i", й: "i",
  к: "c", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h",
  ц: "ts", ч: "tch", ш: "ch", щ: "ch", ъ: "", ы: "i", ь: "", э: "e", ю: "iu", я: "ia", є: "e",
};

export function latinize(text: string): string {
  if (!/[\u0400-\u04ff]/.test(text)) return text;
  return text.replace(/[\u0400-\u04ff]/g, (ch) => {
    const lower = ch.toLowerCase();
    const l = CYR[lower] ?? "";
    return ch === lower ? l : l.charAt(0).toUpperCase() + l.slice(1);
  });
}
