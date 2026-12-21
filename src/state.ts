// Preferências que o hv lembra entre arranques (por agora só o idioma), em ~/.config/hv/state.json.
// A config manda no valor por omissão; um idioma escolhido por voz ou `hv ctl language` fica guardado,
// a não ser que depois mudes o idioma na config (aí a config ganha outra vez).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Config } from "./config.js";
import { isLang, isLangSetting, type Lang, type LangSetting } from "./i18n.js";

interface State {
  language?: Lang;
  /** Em modo automático o hv segue a língua em que falas. */
  auto?: boolean;
  /** O idioma que a config tinha quando guardámos: se mudou, a config foi editada e manda. */
  cfgLanguage?: LangSetting;
  /** O modelo escolhido (picker da app, `hv model`) e o que a config tinha então: se a config mudou, ela ganha. */
  model?: string;
  cfgModel?: string;
}

export function statePath(): string {
  return process.env.HV_STATE || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "hv", "state.json");
}

function load(path: string): State {
  try {
    const j = JSON.parse(readFileSync(path, "utf8"));
    return {
      language: isLang(j.language) ? j.language : undefined,
      auto: j.auto === true,
      cfgLanguage: isLangSetting(j.cfgLanguage) ? j.cfgLanguage : undefined,
      model: typeof j.model === "string" ? j.model : undefined,
      cfgModel: typeof j.cfgModel === "string" ? j.cfgModel : undefined,
    };
  } catch {
    return {};
  }
}

export interface LangMode {
  lang: Lang;
  auto: boolean;
}

const fromSetting = (s: LangSetting): LangMode => (s === "auto" ? { lang: "pt", auto: true } : { lang: s, auto: false });

/** HV_LANG > idioma guardado (se a config não mudou desde então) > config. Em "auto" começa no último idioma usado (ou pt). */
export function resolveLangMode(cfg: Config, path: string | false = statePath()): LangMode {
  const env = process.env.HV_LANG;
  if (isLangSetting(env)) return fromSetting(env);
  const base = fromSetting(cfg.ui.language);
  if (path === false) return base;
  const s = load(path);
  if (!s.language || s.cfgLanguage !== cfg.ui.language) return base;
  return { lang: s.language, auto: s.auto === true };
}

export const resolveLanguage = (cfg: Config, path: string | false = statePath()): Lang => resolveLangMode(cfg, path).lang;

export function saveLanguage(cfg: Config, language: Lang, path: string | false = statePath(), auto = false): void {
  if (path === false) return;
  try {
    mkdirSync(dirname(path), { recursive: true });
    const s = load(path);
    writeFileSync(path, JSON.stringify({ language, auto, cfgLanguage: cfg.ui.language, ...(s.model !== undefined ? { model: s.model, cfgModel: s.cfgModel } : {}) }, null, 2) + "\n");
  } catch {
    /* sem permissão: o idioma vale só nesta sessão */
  }
}

/** HV_MODEL > modelo guardado (se a config não mudou desde então) > config. */
export function resolveModel(cfg: Config, path: string | false = statePath()): string {
  if (process.env.HV_MODEL !== undefined || path === false) return cfg.agent.model;
  const s = load(path);
  return s.model !== undefined && s.cfgModel === cfg.agent.model ? s.model : cfg.agent.model;
}

export function saveModel(cfg: Config, model: string, path: string | false = statePath()): void {
  if (path === false) return;
  try {
    mkdirSync(dirname(path), { recursive: true });
    let raw: Record<string, unknown> = {};
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      /* ficheiro novo */
    }
    writeFileSync(path, JSON.stringify({ ...raw, model, cfgModel: cfg.agent.model }, null, 2) + "\n");
  } catch {
    /* sem permissão: o modelo vale só nesta sessão */
  }
}
