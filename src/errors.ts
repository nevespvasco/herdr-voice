// Erros que o utilizador consegue resolver: mensagem clara + o que fazer, sem stack trace.
import { t, type Lang } from "./i18n.js";

export class UserError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = "UserError";
  }
}

export interface FriendlyError {
  text: string;
  /** Repetir não adianta (login, limites, instalação): não tentar reenviar. */
  fatal: boolean;
}

export function friendlyAgentError(message: string, lang: Lang = "pt"): FriendlyError {
  const m = message || "";
  if (/not logged in|please run \/login|\/login|authenticat|unauthori[sz]ed|\b401\b|invalid api key|credential/i.test(m))
    return { text: t(lang, "errLogin"), fatal: true };
  if (/rate.?limit|\b429\b|overloaded|\b529\b|usage limit/i.test(m))
    return { text: t(lang, "errLimits"), fatal: true };
  if (/ENOENT|not found|executable|spawn/i.test(m))
    return { text: t(lang, "errSpawn", { m: m.slice(0, 120) }), fatal: true };
  return { text: m || t(lang, "errUnknown"), fatal: false };
}

export function friendlyMicError(e: Error, lang: Lang = "pt"): string {
  const m = e.message || "";
  if (/ENOENT/.test(m)) return t(lang, "errMicMissing");
  if (/saiu/.test(m)) return t(lang, "errMicStopped");
  return t(lang, "errMic", { m });
}
