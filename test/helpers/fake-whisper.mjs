// Fake Whisper server for the tests: same protocol as scripts/whisper-server.py.
// Behaviour via the FAKE_WHISPER variable: "ok" (default), "die-on-first" (dies on the 1st request, first time only), "always-die", "slow", "noload", "garbage".
import { createInterface } from "node:readline";
import { existsSync, writeFileSync } from "node:fs";

const mode = process.env.FAKE_WHISPER || "ok";
const marker = process.env.FAKE_WHISPER_MARK; // file that marks "already died once"
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
if (mode === "noload") {
  out({ error: "RuntimeError: Library libcublas.so.12 is not found" });
  process.exit(1);
}
out({ ready: true });
createInterface({ input: process.stdin }).on("line", (line) => {
  const req = JSON.parse(line);
  const n = Buffer.from(req.audio, "base64").length / 4;
  if (mode === "always-die") process.exit(3);
  if (mode === "die-on-first" && marker && !existsSync(marker)) {
    writeFileSync(marker, "x");
    process.exit(3);
  }
  if (mode === "slow") return; // never answers
  if (mode === "garbage") return out({ id: req.id, text: "Obrigado.", language: "pt", prob: 0.9, nsp: 0.7, lp: -1.0 });
  // the "text" is the sample count, so the tests can see the audio arrived whole
  out({ id: req.id, text: `heard ${n} samples (${req.prompt ? "with vocabulary" : "no vocabulary"}, prefer=${req.prefer})`, language: n % 2 ? "en" : "pt", prob: 0.95, nsp: 0.01, lp: -0.2 });
});
