// Fase 0: TTS lê uma frase fixa; depois Mic → VAD → STT imprime o que disseres, com latências.
import { Mic } from "./audio/mic.js";
import { Speaker } from "./audio/speaker.js";
import type { Config } from "./config.js";
import { Stt } from "./voice/stt.js";
import { sherpa } from "./voice/sherpa.js";
import { Tts } from "./voice/tts.js";
import { SAMPLE_RATE, Vad } from "./voice/vad.js";

export async function spike(cfg: Config): Promise<void> {
  let t = Date.now();
  const [stt, tts] = await Promise.all([Stt.create(cfg.modelsDir), Tts.create(cfg.modelsDir, cfg.tts.speed)]);
  console.log(`modelos carregados em ${Date.now() - t} ms`);

  // round-trip sem microfone: TTS → resample 16 kHz → VAD → STT
  const phrase = "Olá. Estou pronto para trabalhar contigo no projeto.";
  t = Date.now();
  const a = await tts.synth(phrase);
  console.log(`TTS ${Date.now() - t} ms para ${(a.samples.length / a.sampleRate).toFixed(2)} s de áudio`);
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
  console.log(`\nFala em português (pausa de ${cfg.vad.minSilence} s fecha a frase). Ctrl+C para sair.`);
  console.log("A latência mostrada é desde que o VAD fecha a frase até ao texto.");
}
