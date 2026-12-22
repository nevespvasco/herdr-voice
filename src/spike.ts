// Fase 0: TTS lê uma frase fixa; depois Mic → VAD → STT imprime o que disseres, com latências.
import type { Lang } from "./i18n.js";
import { Mic } from "./audio/mic.js";
import { Speaker } from "./audio/speaker.js";
import type { Config } from "./config.js";
import { Stt } from "./voice/stt.js";
import { sherpa } from "./voice/sherpa.js";
import { Tts } from "./voice/tts.js";
import { SAMPLE_RATE, Vad } from "./voice/vad.js";

export async function spike(cfg: Config, lang: Lang = "pt"): Promise<void> {
  const L = (pt: string, en: string) => (lang === "en" ? en : pt);
  let t = Date.now();
  const [stt, tts] = await Promise.all([Stt.create(cfg.modelsDir), Tts.create(cfg.modelsDir, cfg.tts.speed, cfg.voices[lang], lang)]);
  console.log(`${L("modelos carregados em", "models loaded in")} ${Date.now() - t} ms`);

  // round-trip sem microfone: TTS → resample 16 kHz → VAD → STT
  const phrase = L("Olá. O mercado do peixe abre às oito.", "Hello. The fish market opens at eight.");
  t = Date.now();
  const a = await tts.synth(phrase);
  console.log(`TTS ${Date.now() - t} ms → ${(a.samples.length / a.sampleRate).toFixed(2)} s`);
  const pcm = new sherpa.LinearResampler(a.sampleRate, SAMPLE_RATE).resample(a.samples, true) as Float32Array;
  t = Date.now();
  const heard = await stt.transcribe(pcm);
  console.log(`round-trip STT (${Date.now() - t} ms): "${heard}"`);

  const speaker = new Speaker(cfg.audio.speaker);
  speaker.enqueue(Promise.resolve(a), phrase);
  await new Promise((r) => speaker.once("drained", r));

  const vad = new Vad(
    { modelsDir: cfg.modelsDir, threshold: cfg.vad.threshold, minSilence: cfg.vad.minSilence, minSpeech: cfg.vad.minSpeech },
    cfg.echo.duckThreshold,
  );
  const mic = new Mic(cfg.audio.mic);
  let lastSpeech = 0;
  vad.on("speech_start", () => {
    process.stdout.write("… ");
  });
  vad.on("segment", async (seg: Float32Array) => {
    lastSpeech = Date.now();
    const text = await stt.transcribe(seg);
    console.log(`[${(seg.length / SAMPLE_RATE).toFixed(1)} s · ${Date.now() - lastSpeech} ms] ${text}`);
  });
  mic.on("frame", (f: Float32Array) => vad.accept(f));
  mic.on("error", (e: Error) => console.error(e.message));
  mic.start();
  console.log(L(`\nFala (uma pausa de ${cfg.vad.minSilence} s fecha a frase). Ctrl+C para sair.`, `\nSpeak (a ${cfg.vad.minSilence} s pause ends the sentence). Ctrl+C to quit.`));
  console.log(L("O tempo mostrado é desde que a frase fecha até ao texto.", "The time shown runs from the end of the sentence to the text."));
}
