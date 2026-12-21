// Compares Whisper (GPU) with Parakeet on synthetic phrases: npx tsx scripts/bench-stt.mts
import { loadConfig } from "../src/config.js";
import { WhisperStt } from "../src/voice/whisper.js";
import { phrase, realStt } from "../test/helpers/voices.js";
const cfg = loadConfig();
const t0 = Date.now();
const w = await WhisperStt.create({ python: cfg.stt.python, model: cfg.stt.model, device: cfg.stt.device, vocabulary: cfg.stt.vocabulary, onLog: console.error });
console.log("whisper loaded in", Date.now() - t0, "ms");
const p = await realStt();
const items: [string, "pt" | "en"][] = [
  ["Reserva uma mesa para dois no restaurante de peixe.", "pt"],
  ["Quanto tempo demora o comboio de Lisboa ao Porto?", "pt"],
  ["Para.", "pt"], ["Sim, pode.", "pt"], ["Cancela isso.", "pt"],
  ["Book a table for two at the noodle bar near the station.", "en"],
  ["Add basil, tomatoes and fresh mozzarella to the shopping list.", "en"],
  ["Stop.", "en"], ["Yes, go ahead.", "en"],
];
for (const [text, lang] of items) {
  const a = await phrase(text, { lang });
  let t = Date.now();
  const hw = await w.transcribe(a);
  const tw = Date.now() - t;
  t = Date.now();
  const hp = await p.transcribe(a);
  const tp = Date.now() - t;
  console.log(`\n[${lang}] ${text}\n  whisper ${tw}ms [${hw.lang} ${hw.prob}]: ${hw.text}\n  parakeet ${tp}ms: ${typeof hp === "string" ? hp : hp.text}`);
}
w.close();
process.exit(0);
