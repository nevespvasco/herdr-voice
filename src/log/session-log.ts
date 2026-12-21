// Registo de cada sessão do hv em ~/.local/state/hv/sessions/<data>-<hora>.jsonl, só no teu disco: o que disseste,
// o que o reconhecimento percebeu (língua, motor), as perguntas de permissão e por onde foram respondidas.
// Serve para perceber o que correu mal. O áudio nunca é guardado.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function logDir(): string {
  return process.env.HV_LOG_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "hv", "sessions");
}

const pad = (n: number) => String(n).padStart(2, "0");
export const stamp = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

export class SessionLog {
  readonly path: string;
  private failed = false;

  constructor(dir: string | false = logDir()) {
    this.path = dir === false ? "" : join(dir, `${stamp()}-${process.pid}.jsonl`);
    if (dir !== false) {
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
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
export function formatRow(r: Record<string, any>): string {
  const d = new Date(r.t);
  const hh = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const kind: Record<string, string> = { you: "tu", claude: "claude", tool: "ferramenta", permission: "pergunta", info: "info", error: "ERRO" };
  switch (r.type) {
    case "entry":
      return `${hh} ${kind[r.kind] ?? r.kind}: ${r.text}`;
    case "heard":
      return `${hh}   ouvido [${r.engine ?? "?"}${r.lang ? " " + r.lang + (r.prob != null ? " " + r.prob : "") : ""}, ${r.ms ?? "?"} ms${r.rms != null ? `, nível ${r.rms}` : ""}]: ${r.text}`;
    case "permission_answer":
      return `${hh}   resposta: ${r.ok ? "sim" : "não"} (por ${r.via})${r.silent ? " em silêncio" : ""}`;
    case "language":
      return `${hh}   idioma → ${r.lang}${r.auto ? " (automático)" : ""}`;
    case "direct":
      return `${hh}   modo direto: ${r.on ? "ligado a " + r.name : "desligado"}`;
    case "ignored":
      return `${hh}   ignorado (${r.why}): ${r.text}`;
    case "speak":
      return `${hh}   fala [${r.sink ?? "?"}]: ${r.text}`;
    case "output":
      return `${hh}   saída de áudio: ${r.desc} (${r.kind})${r.changed ? " — mudou" : ""}`;
    case "start":
      return `${hh} ── arranque (${r.version ?? ""}) idioma=${r.lang} auto=${r.auto} stt=${r.stt}`;
    default:
      return `${hh} ${r.type}: ${JSON.stringify(r)}`;
  }
}
