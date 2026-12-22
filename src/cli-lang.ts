// The language of the terminal commands (help, doctor, installers' messages): the one hv speaks, else the system's.
import { loadConfig, type Config } from "./config.js";
import { isLang, type Lang } from "./i18n.js";
import { savedLanguage } from "./state.js";

export function cliLang(cfg?: Config): Lang {
  const env = process.env.HV_LANG;
  if (isLang(env)) return env;
  try {
    cfg ??= loadConfig();
    const saved = savedLanguage(cfg);
    if (saved) return saved;
    if (isLang(cfg.ui.language)) return cfg.ui.language;
  } catch {
    /* a config file with a mistake in it must not take `hv help` or `hv ctl` down too */
  }
  return /^pt/i.test(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "") ? "pt" : "en";
}
