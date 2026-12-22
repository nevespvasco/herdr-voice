// Verificações antes de arrancar: o que falta e como resolver, em vez de um stack trace.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.js";
import type { Lang } from "./i18n.js";

const pick = (l: Lang | undefined) => (pt: string, en: string) => (l === "en" ? en : pt);

export interface Check {
  ok: boolean;
  label: string;
  fix?: string;
  /** Sem isto o hv não arranca. */
  critical?: boolean;
}
// `lang`: a voz que vai ser usada; `ui`: em que língua se escrevem as mensagens

export function hasCmd(c: string): boolean {
  try {
    execFileSync("sh", ["-c", `command -v ${c}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function modelChecks(cfg: Config, o: { textMode: boolean; silent: boolean; lang?: Lang; ui?: Lang }): Check[] {
  const L = pick(o.ui);
  const fix = L("Corre: npm run models", "Run: npm run models");
  const out: Check[] = [];
  if (!o.textMode) {
    out.push({ ok: existsSync(join(cfg.modelsDir, "silero_vad.onnx")), label: "Silero VAD", fix, critical: true });
    out.push({
      ok: existsSync(join(cfg.modelsDir, "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8", "encoder.int8.onnx")),
      label: L("Parakeet TDT v3 (reconhecimento)", "Parakeet TDT v3 (speech recognition)"),
      fix,
      critical: true,
    });
  }
  if (!o.silent) {
    const lang = o.lang ?? (cfg.ui.language === "auto" ? "pt" : cfg.ui.language);
    const voice = cfg.voices[lang];
    out.push({
      ok: existsSync(join(cfg.modelsDir, voice, "tokens.txt")),
      label: `Piper ${voice.replace(/^vits-piper-/, "")} (${lang === "pt" ? L("voz em português", "Portuguese voice") : L("voz em inglês", "English voice")})`,
      fix,
      critical: true,
    });
  }
  return out;
}

export function audioChecks(o: { textMode: boolean; silent: boolean; ui?: Lang }): Check[] {
  const L = pick(o.ui);
  const fix = L("Instala o PipeWire (pipewire-utils): fornece pw-record e pw-play", "Install PipeWire (pipewire-utils): it provides pw-record and pw-play");
  const out: Check[] = [];
  if (!o.textMode) out.push({ ok: hasCmd("pw-record"), label: L("pw-record (microfone)", "pw-record (microphone)"), fix, critical: true });
  if (!o.silent) out.push({ ok: hasCmd("pw-play"), label: L("pw-play (altifalante)", "pw-play (speaker)"), fix, critical: true });
  return out;
}

export function problems(cfg: Config, o: { textMode: boolean; silent: boolean; lang?: Lang; ui?: Lang }): Check[] {
  return [...audioChecks(o), ...modelChecks(cfg, o)].filter((c) => !c.ok && c.critical);
}
