// Converte eventos de ferramentas em frases curtas de progresso, com limite de ritmo.
import { t, type Lang } from "../i18n.js";
import { describeAppTool } from "../app/describe.js";

const SILENT = new Set([
  "Read",
  "Grep",
  "Glob",
  "LS",
  "TodoWrite",
  "TodoRead",
  "NotebookRead",
  "ToolSearch",
  "BashOutput",
  "Monitor",
  "TaskOutput",
]);

const base = (p: unknown, lang: Lang) => (typeof p === "string" ? p.split("/").filter(Boolean).pop() ?? p : lang === "en" ? "a file" : "um ficheiro");

/** Frase de progresso para uma ferramenta, ou null se não vale a pena dizer nada. */
export function describeProgress(name: string, input: any, lang: Lang = "pt"): string | null {
  if (SILENT.has(name)) return null;
  switch (name) {
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return t(lang, "progEdit", { file: spokenFile(input?.file_path ?? input?.notebook_path, lang) });
    case "Write":
      return t(lang, "progWrite", { file: spokenFile(input?.file_path, lang) });
    case "Bash":
      return bashPhrase(String(input?.command ?? ""), lang);
    case "Task":
    case "Agent":
      return t(lang, "progSubagent");
    case "WebFetch":
      return t(lang, "progFetch");
    case "WebSearch":
      return t(lang, "progSearch");
    default:
      if (name.startsWith("mcp__herdr__")) return describeAppTool(name.slice("mcp__herdr__".length), input, lang);
      if (name.startsWith("mcp__")) return t(lang, "progTool", { tool: name.split("__")[1] ?? "tool" });
      return null;
  }
}

function spokenFile(p: unknown, lang: Lang): string {
  return base(p, lang).replace(/\./g, t(lang, "dot"));
}

function bashPhrase(cmd: string, lang: Lang): string | null {
  const c = cmd.trim();
  if (/^(ls|cat|head|tail|pwd|echo|grep|rg|find|wc|which|sed -n)\b/.test(c)) return null;
  if (/\b(test|vitest|jest|pytest|mocha|playwright)\b/.test(c)) return t(lang, "progTests");
  if (/\b(lint|eslint|biome|prettier|tsc)\b/.test(c)) return t(lang, "progLint");
  if (/\b(build|compile|make)\b/.test(c)) return t(lang, "progBuild");
  if (/\b(npm|pnpm|yarn|bun)\s+(i|install|add)\b|\bpip install\b/.test(c)) return t(lang, "progInstall");
  if (/\bgit\s+commit\b/.test(c)) return t(lang, "progCommit");
  if (/\bgit\s+push\b/.test(c)) return t(lang, "progPush");
  if (/^git\s+(status|diff|log|show)\b/.test(c)) return null;
  return t(lang, "progCommand");
}

export class Narrator {
  private last = -Infinity;
  enabled: boolean;
  lang: Lang = "pt";

  constructor(
    enabled: boolean,
    private minIntervalMs: number,
    private now: () => number = Date.now,
  ) {
    this.enabled = enabled;
  }

  /** Fala no máximo uma vez a cada minIntervalMs e só para ferramentas com significado. */
  maybeSay(e: { name: string; input: unknown }, say: (s: string) => void): void {
    if (!this.enabled) return;
    const phrase = describeProgress(e.name, e.input, this.lang);
    if (!phrase) return;
    const t = this.now();
    if (t - this.last < this.minIntervalMs) return;
    this.last = t;
    say(phrase);
  }
}

/** Pergunta de permissão falada. */
export function describePermission(tool: string, input: any, lang: Lang = "pt"): string {
  switch (tool) {
    case "Bash": {
      const cmd = String(input?.command ?? "").split("\n")[0];
      const short = cmd.length > 80 ? cmd.slice(0, 80) + "…" : cmd;
      return t(lang, "permBash", { cmd: short });
    }
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return t(lang, "permEdit", { file: spokenFile(input?.file_path ?? input?.notebook_path, lang) });
    case "Write":
      return t(lang, "permWrite", { file: spokenFile(input?.file_path, lang) });
    case "WebFetch": {
      let host: string;
      try {
        host = new URL(String(input?.url)).hostname;
      } catch {
        host = t(lang, "permWebPage");
      }
      return t(lang, "permFetch", { host });
    }
    default:
      return t(lang, "permTool", { tool: tool.startsWith("mcp__") ? tool.split("__").slice(1).join(" ") : tool });
  }
}
