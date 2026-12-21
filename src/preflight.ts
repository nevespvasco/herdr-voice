// Verificações antes de arrancar: o que falta e como resolver, em vez de um stack trace.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.js";
import type { Lang } from "./i18n.js";

export interface Check {
  ok: boolean;
  label: string;
  fix?: string;
  /** Sem isto o hv não arranca. */
  critical?: boolean;
}

export function hasCmd(c: string): boolean {
  try {
    execFileSync("sh", ["-c", `command -v ${c}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function modelChecks(cfg: Config, o: { textMode: boolean; silent: boolean; lang?: Lang }): Check[] {
  const fix = "Corre: npm run models";
  const out: Check[] = [];
  if (!o.textMode) {
    out.push({ ok: existsSync(join(cfg.modelsDir, "silero_vad.onnx")), label: "Silero VAD", fix, critical: true });
    out.push({
      ok: existsSync(join(cfg.modelsDir, "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8", "encoder.int8.onnx")),
      label: "Parakeet TDT v3 (reconhecimento)",
      fix,
      critical: true,
    });
  }
  if (!o.silent) {
    const lang = o.lang ?? (cfg.ui.language === "auto" ? "pt" : cfg.ui.language);
    const voice = cfg.voices[lang];
    out.push({
      ok: existsSync(join(cfg.modelsDir, voice, "tokens.txt")),
      label: lang === "pt" ? "Piper pt_PT tugão (voz)" : `Piper ${voice.replace(/^vits-piper-/, "")} (voz em inglês)`,
      fix,
      critical: true,
    });
  }
  return out;
}

export function audioChecks(o: { textMode: boolean; silent: boolean }): Check[] {
  const fix = "Instala o PipeWire (pipewire-utils): fornece pw-record e pw-play";
  const out: Check[] = [];
  if (!o.textMode) out.push({ ok: hasCmd("pw-record"), label: "pw-record (microfone)", fix, critical: true });
  if (!o.silent) out.push({ ok: hasCmd("pw-play"), label: "pw-play (altifalante)", fix, critical: true });
  return out;
}

export function problems(cfg: Config, o: { textMode: boolean; silent: boolean; lang?: Lang }): Check[] {
  return [...audioChecks(o), ...modelChecks(cfg, o)].filter((c) => !c.ok && c.critical);
}
