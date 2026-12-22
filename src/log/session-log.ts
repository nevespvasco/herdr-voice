// Registo de cada sessão do hv em ~/.local/state/hv/sessions/<data>-<hora>.jsonl, só no teu disco: o que disseste,
// o que o reconhecimento percebeu (língua, motor), as perguntas de permissão e por onde foram respondidas.
// Serve para perceber o que correu mal. O áudio nunca é guardado.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Lang } from "../i18n.js";

export function logDir(): string {
  return process.env.HV_LOG_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "hv", "sessions");
}

const pad = (n: number) => String(n).padStart(2, "0");
export const stamp = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

export class SessionLog {
  readonly path: string;
  private failed = false;

  /** `keepDays`: apaga os registos do hv mais antigos do que isto (0 = guarda todos). */
  constructor(dir: string | false = logDir(), keepDays = 0) {
    this.path = dir === false ? "" : join(dir, `${stamp()}-${process.pid}.jsonl`);
    if (dir !== false) {
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        if (keepDays > 0) prune(dir, keepDays);
      } catch {
        this.failed = true;
      }
    } else this.failed = true;
  }

  /** Acrescenta uma linha; nunca deita nada abaixo (um registo não pode partir a conversa). */
  write(type: string, data: Record<string, unknown> = {}): void {
    if (this.failed) return;
    try {
      appendFileSync(this.path, JSON.stringify({ t: Date.now(), type, ...data }) + "\n", { mode: 0o600 });
    } catch {
      this.failed = true;
    }
  }
}

/** Só ficheiros com o nome que o hv lhes dá: o que mais estiver na pasta não é nosso. */
const OURS = /^\d{4}-\d\d-\d\d-\d{6}-\d+\.jsonl$/;

function prune(dir: string, keepDays: number): void {
  const oldest = Date.now() - keepDays * 86_400_000;
  for (const f of readdirSync(dir)) {
    if (!OURS.test(f)) continue;
    try {
      if (statSync(join(dir, f)).mtimeMs < oldest) unlinkSync(join(dir, f));
    } catch {
      /* outro hv já o apagou */
    }
  }
}

/** A sessão mais recente (ou a n-ésima mais recente) e as suas linhas já lidas. */
export function readSession(dir = logDir(), nth = 1): { file: string; rows: Record<string, any>[] } | undefined {
  let files: string[];
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => join(dir, f))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  } catch {
    return undefined;
  }
  const file = files[nth - 1];
  if (!file) return undefined;
  const rows: Record<string, any>[] = [];
  for (const l of readFileSync(file, "utf8").split("\n")) {
    try {
      if (l.trim()) rows.push(JSON.parse(l));
    } catch {
      /* linha cortada */
    }
  }
  return { file, rows };
}

/** Uma linha legível por entrada: «13:22:42 você: texto». */
export function formatRow(r: Record<string, any>, lang: Lang = "pt"): string {
  const L = (pt: string, en: string) => (lang === "en" ? en : pt);
  const d = new Date(r.t);
  const hh = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const kind: Record<string, string> = { you: L("tu", "you"), claude: "claude", tool: L("ferramenta", "tool"), permission: L("pergunta", "question"), info: "info", error: L("ERRO", "ERROR") };
  // os motivos e as origens ficam gravados em português; aqui só se traduzem os fixos
  const EN: Record<string, string> = { ruído: "noise", fragmento: "fragment", eco: "echo", "a acompanhar": "acknowledgement", voz: "voice", nunca: "never", sempre: "always", parar: "stop", tecla: "key", texto: "text", outro: "other", abortado: "aborted", "modo automático": "automatic mode", "faz o que digo": "do what I say", "ctl/botão": "ctl/button" };
  const w = (x: unknown) => (lang === "en" ? (EN[String(x)] ?? String(x)) : String(x));
  switch (r.type) {
    case "entry":
      return `${hh} ${kind[r.kind] ?? r.kind}: ${r.text}`;
    case "heard":
      return `${hh}   ${L("ouvido", "heard")} [${r.engine ?? "?"}${r.lang ? " " + r.lang + (r.prob != null ? " " + r.prob : "") : ""}, ${r.ms ?? "?"} ms${r.rms != null ? `, ${L("nível", "level")} ${r.rms}` : ""}]: ${r.text}`;
    case "permission_answer":
      return `${hh}   ${L("resposta", "answer")}: ${r.ok ? L("sim", "yes") : L("não", "no")} (${L("por", "by")} ${w(r.via)})${r.silent ? L(" em silêncio", ", silent") : ""}`;
    case "language":
      return `${hh}   ${L("idioma", "language")} → ${r.lang}${r.auto ? L(" (automático)", " (automatic)") : ""}`;
    case "direct":
      return `${hh}   ${L("modo direto", "direct mode")}: ${r.on ? L("ligado a ", "connected to ") + r.name : L("desligado", "off")}`;
    case "ignored":
      return `${hh}   ${L("ignorado", "ignored")} (${w(r.why)}): ${r.text}`;
    case "speak":
      return `${hh}   ${L("fala", "says")} [${r.sink ?? "?"}]: ${r.text}`;
    case "output":
      return `${hh}   ${L("saída de áudio", "audio output")}: ${r.desc} (${r.kind})${r.changed ? L(" — mudou", " (changed)") : ""}`;
    case "start":
      return `${hh} ── ${L("arranque", "start")} (${r.version ?? ""}) ${L("idioma", "language")}=${r.lang} auto=${r.auto} stt=${r.stt}`;
    default:
      return `${hh} ${r.type}: ${JSON.stringify(r)}`;
  }
}
