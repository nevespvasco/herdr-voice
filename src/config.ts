import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "smol-toml";
import { isLangSetting, type Lang, type LangSetting } from "./i18n.js";

export type EchoMode = "auto" | "aec" | "headphones" | "duck" | "mute";

export interface Config {
  agent: { model: string; ollamaUrl: string; permissionMode: string; interruptAgentOnBargeIn: boolean };
  audio: { mic: string; speaker: string };
  echo: { mode: EchoMode; duckThreshold: number; duckMinRms: number };
  vad: { threshold: number; minSilence: number; earlySilence: number; minSpeech: number };
  stt: {
    minSegmentMs: number;
    minWords: number;
    /** "whisper" (GPU, melhor em português) ou "parakeet" (CPU, já incluído). */
    engine: "whisper" | "parakeet";
    python: string;
    model: string;
    device: string;
    /** Termos técnicos que o reconhecimento deve acertar. */
    vocabulary: string[];
    vocabularyEn: string[];
  };
  tts: { speed: number };
  narration: { enabled: boolean; minIntervalSec: number; waitSound: boolean };
  /** Registo da conversa em texto, no teu disco; keepDays 0 guarda para sempre. */
  log: { enabled: boolean; keepDays: number };
  ui: { greeting: boolean; language: LangSetting };
  voices: Record<Lang, string>;
  app: { control: boolean; bin: string };
  /** mode: «do» faz o que dizes e só pergunta o irreversível ou se tiver dúvidas; «ask» pergunta tudo o que é importante; «auto» nunca pergunta (muda-se a meio: voz, tecla `a`, `hv ctl allow ask|do|auto`) */
  permissions: { readOnlyAuto: boolean; mode: "ask" | "do" | "auto" };
  substitutions: Record<string, string>;
  modelsDir: string;
  /** chaves de um hv.config.toml da pasta atual que não se aplicaram (só a tua config as pode mudar) */
  ignored: string[];
}

/** Raiz do repositório (funciona a partir de src/ com tsx e de dist/src/ depois do build). */
export const ROOT = (() => {
  let d = dirname(fileURLToPath(import.meta.url));
  while (d !== "/" && !existsSync(join(d, "package.json"))) d = dirname(d);
  return d;
})();

/**
 * Os modelos (uns 800 MB) ficam fora do código, para uma atualização não os descarregar outra vez. Quem já os tem em
 * ./models continua a usá-los. scripts/download-models.sh segue a mesma regra.
 */
function defaultModels(): string {
  const here = join(ROOT, "models");
  return existsSync(here) ? here : join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "hv/models");
}

const DEFAULTS: Config = {
  agent: { model: "", ollamaUrl: "http://localhost:11434", permissionMode: "default", interruptAgentOnBargeIn: true },
  audio: { mic: "", speaker: "" },
  echo: { mode: "auto", duckThreshold: 0.85, duckMinRms: 0.04 },
  vad: { threshold: 0.4, minSilence: 1.0, earlySilence: 0.4, minSpeech: 0.25 },
  stt: {
    minSegmentMs: 400,
    minWords: 2,
    engine: "whisper",
    python: "~/whisper-env/bin/python",
    model: "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
    device: "cuda",
    vocabulary: ["Claude Code", "Herdr", "hv", "terminal", "separador", "espaço", "painel", "ficheiro", "pull request", "PR", "commit"],
    vocabularyEn: ["Claude Code", "Herdr", "hv", "terminal", "tab", "space", "pane", "file", "pull request", "PR", "commit"],
  },
  tts: { speed: 1.0 },
  narration: { enabled: true, minIntervalSec: 8, waitSound: true },
  log: { enabled: true, keepDays: 30 },
  ui: { greeting: true, language: "auto" },
  voices: { pt: "vits-piper-pt_PT-tugao-medium", en: "vits-piper-en_US-lessac-medium" },
  // control: o agente pode mexer na app Herdr (abrir terminais, etc.); bin: caminho do herdr-app
  app: { control: true, bin: "" },
  // ler (Read, ls, find, git status…) corre sem perguntar; escrever, apagar e o resto perguntam sempre
  permissions: { readOnlyAuto: true, mode: "do" },
  substitutions: {},
  modelsDir: defaultModels(),
  ignored: [],
};

/**
 * O que o hv.config.toml de uma pasta pode mudar: só o que afina a conversa. O resto (permissões, programas a correr,
 * endereços, substituições que trocariam um «não» por um «sim») vem apenas da tua config: a pasta pode não ser tua.
 */
const FOLDER_KEYS: Partial<Record<keyof Config, readonly string[]>> = {
  ui: ["greeting", "language"],
  vad: ["threshold", "minSilence", "earlySilence", "minSpeech"],
  narration: ["enabled", "minIntervalSec", "waitSound"],
  tts: ["speed"],
  stt: ["vocabulary", "vocabularyEn"],
};

const readToml = (f: string): Record<string, any> => parse(readFileSync(f, "utf8")) as Record<string, any>;
const same = (a: string, b: string): boolean => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
};

export function loadConfig(cwd = process.cwd()): Config {
  const cfg = structuredClone(DEFAULTS);
  const merge = (raw: Record<string, any>) => {
    for (const k of Object.keys(DEFAULTS) as (keyof Config)[]) {
      if (k === "ignored") continue;
      const v = raw[k];
      if (v && typeof v === "object") Object.assign(cfg[k] as object, v);
      else if (v !== undefined) (cfg as any)[k] = v;
    }
  };
  // a tua: HV_CONFIG, ~/.config/hv/config.toml ou a do repositório do hv
  const mine = [process.env.HV_CONFIG, join(homedir(), ".config/hv/config.toml"), join(ROOT, "hv.config.toml")].find((f) => f && existsSync(f));
  if (mine) merge(readToml(mine));
  // a da pasta onde estás, por cima, só no que é seguro (pode apertar as permissões, nunca aliviá-las)
  const folder = join(cwd, "hv.config.toml");
  if (existsSync(folder) && !(mine && same(folder, mine)) && !same(folder, join(ROOT, "hv.config.toml"))) {
    const safe: Record<string, any> = {};
    for (const [section, v] of Object.entries(readToml(folder))) {
      const keys = FOLDER_KEYS[section as keyof Config];
      if (!v || typeof v !== "object" || Array.isArray(v)) {
        cfg.ignored.push(section);
        continue;
      }
      for (const [k, x] of Object.entries(v)) {
        const tightens = section === "permissions" && ((k === "mode" && x === "ask") || (k === "readOnlyAuto" && x === false));
        if (keys?.includes(k) || tightens) (safe[section] ??= {})[k] = x;
        else cfg.ignored.push(`${section}.${k}`);
      }
    }
    merge(safe);
  }
  if (process.env.HV_MODEL !== undefined) cfg.agent.model = process.env.HV_MODEL;
  if (process.env.HV_MODELS) cfg.modelsDir = process.env.HV_MODELS;
  if (process.env.HV_LANG && isLangSetting(process.env.HV_LANG)) cfg.ui.language = process.env.HV_LANG;
  if (!isLangSetting(cfg.ui.language)) cfg.ui.language = "auto";
  if (process.env.HV_STT === "parakeet" || process.env.HV_STT === "whisper") cfg.stt.engine = process.env.HV_STT;
  if (process.env.HV_PERMISSIONS === "auto" || process.env.HV_PERMISSIONS === "do" || process.env.HV_PERMISSIONS === "ask") cfg.permissions.mode = process.env.HV_PERMISSIONS;
  if (cfg.permissions.mode !== "auto" && cfg.permissions.mode !== "ask") cfg.permissions.mode = "do";
  if (cfg.stt.engine !== "whisper" && cfg.stt.engine !== "parakeet") cfg.stt.engine = "whisper";
  cfg.modelsDir = resolve(cfg.modelsDir);
  return cfg;
}
