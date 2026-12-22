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

/** O idioma que ficou guardado, se ainda vale (a config não mudou desde então). */
export function savedLanguage(cfg: Config, path: string | false = statePath()): Lang | undefined {
  const s = path === false ? {} : load(path);
  return s.cfgLanguage === cfg.ui.language ? s.language : undefined;
}

export const resolveLanguage = (cfg: Config, path: string | false = statePath()): Lang => resolveLangMode(cfg, path).lang;

export function saveLanguage(cfg: Config, language: Lang, path: string | false = statePath(), auto = false): void {
  patch(path, { language, auto, cfgLanguage: cfg.ui.language });
}

/** Muda só estas chaves; o resto do ficheiro fica como está. Sem permissão para escrever, valem só nesta sessão. */
function patch(path: string | false, change: Record<string, unknown>): void {
  if (path === false) return;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ ...raw(path), ...change }, null, 2) + "\n");
  } catch {
    /* sem permissão */
  }
}

function raw(path: string | false): Record<string, any> {
  if (path === false) return {};
  try {
    const j = JSON.parse(readFileSync(path, "utf8"));
    return j && typeof j === "object" ? j : {};
  } catch {
    return {};
  }
}

/** Ritmo e volume da voz escolhidos a falar («mais devagar», «mais alto»), sobre o que a config diz. */
export interface VoicePrefs {
  rate: number;
  volume: number;
}
const within = (x: unknown, min: number, max: number): number => (typeof x === "number" && x >= min && x <= max ? x : 1);
export const RATE = { min: 0.7, max: 1.6, step: 0.15 };
export const VOLUME = { min: 0.25, max: 2, step: 0.25 };
export function loadVoice(path: string | false = statePath()): VoicePrefs {
  const s = raw(path);
  return { rate: within(s.rate, RATE.min, RATE.max), volume: within(s.volume, VOLUME.min, VOLUME.max) };
}
export const saveVoice = (v: VoicePrefs, path: string | false = statePath()): void => patch(path, { rate: v.rate, volume: v.volume });

/** A última conversa do hv em cada pasta (para `hv --continue`), só as 50 mais recentes. */
export function lastSession(cwd: string, path: string | false = statePath()): string | undefined {
  const id = raw(path).sessions?.[cwd];
  return typeof id === "string" && id ? id : undefined;
}
export function saveSession(cwd: string, id: string, path: string | false = statePath()): void {
  const { [cwd]: _old, ...rest } = (raw(path).sessions ?? {}) as Record<string, string>;
  patch(path, { sessions: Object.fromEntries([...Object.entries(rest), ...(id ? [[cwd, id]] : [])].slice(-50)) });
}

/** HV_MODEL > modelo guardado (se a config não mudou desde então) > config. */
export function resolveModel(cfg: Config, path: string | false = statePath()): string {
  if (process.env.HV_MODEL !== undefined || path === false) return cfg.agent.model;
  const s = load(path);
  return s.model !== undefined && s.cfgModel === cfg.agent.model ? s.model : cfg.agent.model;
}

export function saveModel(cfg: Config, model: string, path: string | false = statePath()): void {
  patch(path, { model, cfgModel: cfg.agent.model });
}
