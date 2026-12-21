/**
 * O que o agente pode fazer sem perguntar por voz: só ler.
 * A regra é conservadora: na dúvida, pergunta (devolve false).
 */

const READ_TOOLS = new Set(["Read", "Glob", "Grep", "LS", "NotebookRead"]);

/** Caminhos onde mora coisa secreta: nunca se lêem sem perguntar (e muito menos se leem em voz alta). */
const SENSITIVE = /(^|[\/\s=])(\.ssh|\.gnupg|\.aws|\.netrc|\.npmrc|\.pypirc|\.docker|\.kube|\.config\/(gh|gcloud|hv)|\.claude\/\.credentials|\.git-credentials|id_(rsa|ed25519|ecdsa|dsa)|[^\/\s]*\.pem|[^\/\s]*\.key|\.env[^\/\s]*|[^\/\s]*(secret|credential|password|token)[^\/\s]*)(\/|$|\s)/i;

export function isSensitivePath(s: string): boolean {
  return SENSITIVE.test(s) || SENSITIVE.test(s + "/");
}

import { homedir } from "node:os";

/** Onde o hv corre e qual é a pasta pessoal (uma pesquisa recursiva a partir daí lê tudo, segredos incluídos). */
export interface Ctx {
  cwd?: string;
  home?: string;
}

/** Comandos de leitura permitidos (primeira palavra de cada segmento). */
const SAFE = new Set(["ls", "cat", "head", "tail", "wc", "grep", "rg", "stat", "file", "pwd", "find", "du", "df", "whoami", "realpath", "basename", "dirname", "git"]);
const FIND_BAD = new Set(["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint", "-fprint0", "-fprintf", "-fls"]);
const GIT_OK = new Set(["status", "log", "diff", "show"]);

/** Parte `cmd` em segmentos separados por | ou ;, cada um em palavras. null se tiver algo que não se aceita. */
export function parseSimple(cmd: string): string[][] | null {
  const segs: string[][] = [];
  let words: string[] = [];
  let cur = "";
  let has = false; // a palavra atual existe (mesmo vazia, "")
  let q: "" | "'" | '"' = "";
  let star = false; // a palavra atual tem um * fora de aspas
  let bad = false;
  const endWord = () => {
    // um * em qualquer componente escondido (.ssh, .*, ~/.s*) pode apanhar segredos que o nome não mostra
    if (star && /(^|\/)\./.test(cur)) bad = true;
    if (has) words.push(cur);
    cur = "";
    has = false;
    star = false;
  };
  const endSeg = () => {
    endWord();
    if (!words.length) return false;
    segs.push(words);
    words = [];
    return true;
  };
  for (const ch of cmd) {
    if (q === "'") {
      if (ch === "'") q = "";
      else cur += ch;
      continue;
    }
    if (q === '"') {
      if (ch === '"') q = "";
      else if (ch === "$" || ch === "`" || ch === "\\") return null;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      q = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (ch === "\n" || ch === "\r") return null;
      endWord();
    } else if (ch === "|" || ch === ";") {
      if (!endSeg()) return null; // `||`, `;;` ou vazio
    } else if (/[<>&`$(){}\\!#?\[\]]/.test(ch)) {
      return null; // redirecionamentos, substituições, execução em fundo, grupos, e ?/[ ] (globs que escondem o nome)
    } else {
      if (ch === "*") star = true;
      cur += ch;
      has = true;
    }
  }
  if (q) return null;
  if (!endSeg()) return null;
  return bad ? null : segs;
}

const WIDE = (home: string) => new Set(["~", "~/", "/", "/home", "/root", "/etc", "/var", "/usr", home, home + "/"]);

/** grep/rg que varrem a pasta pessoal inteira (ou o sistema): leem segredos sem os nomear. */
function sweepsEverything(cmd: string, args: string[], ctx: Ctx): boolean {
  const home = ctx.home ?? homedir();
  const recursive = cmd === "rg" || args.some((a) => a === "--recursive" || /^-[a-zA-Z]*[rR]/.test(a));
  if (!recursive) return false;
  if (cmd === "rg" && args.some((a) => a === "--hidden" || a === "--no-ignore" || /^-[a-zA-Z]*[uH]/.test(a) || a.startsWith("--no-ignore"))) return true;
  // os caminhos são o que sobra depois de tirar as opções e o padrão (o primeiro argumento que não é opção)
  const rest: string[] = [];
  let sawPattern = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-e" || a === "-f" || a === "--regexp" || a === "--file") {
      i++;
      sawPattern = true;
    } else if (a === "-A" || a === "-B" || a === "-C" || a === "-m" || a === "-g" || a === "--glob" || a === "--include" || a === "--exclude") i++;
    else if (a.startsWith("-")) continue;
    else if (!sawPattern) sawPattern = true;
    else rest.push(a);
  }
  const wide = WIDE(home);
  if (rest.some((p) => wide.has(p.replace(/\/+$/, "") || "/") || wide.has(p))) return true;
  // sem caminho (ou «.»): varre a pasta atual, que pode ser a pessoal
  const cwd = (ctx.cwd ?? "").replace(/\/+$/, "");
  if ((!rest.length || rest.every((p) => p === "." || p === "./")) && (cwd === "" || wide.has(cwd))) return true;
  return false;
}

function safeSegment(w: string[], ctx: Ctx): boolean {
  const cmd = w[0];
  const args = w.slice(1);
  if (!SAFE.has(cmd)) return false;
  if (args.some(isSensitivePath)) return false;
  switch (cmd) {
    case "find":
      return !args.some((a) => FIND_BAD.has(a));
    case "rg":
    case "grep":
      if (sweepsEverything(cmd, args, ctx)) return false;
      return !args.some((a) => a === "--pre" || a.startsWith("--pre=") || a === "--hostname-bin" || a.startsWith("--hostname-bin="));
    case "tail":
      return !args.some((a) => /^-[a-zA-Z]*[fF]/.test(a) || a === "--follow" || a.startsWith("--follow="));
    case "git":
      return GIT_OK.has(args[0] ?? "") && !args.some((a) => a.startsWith("--output") || a === "--ext-diff" || a === "--textconv" || a === "-o" || a.startsWith("--exec"));
    default:
      return true;
  }
}

/** Um comando de shell só de leitura: tudo na lista, ligado só por | e ; e sem redirecionamentos nem substituições. */
export function isReadOnlyBash(cmd: string, ctx: Ctx = {}): boolean {
  if (typeof cmd !== "string" || !cmd.trim() || cmd.length > 600) return false;
  const segs = parseSimple(cmd);
  return !!segs && segs.every((s) => safeSegment(s, ctx));
}

/** true: pode correr sem perguntar. */
export function isReadOnly(tool: string, input: Record<string, unknown>, ctx: Ctx = {}): boolean {
  if (READ_TOOLS.has(tool)) {
    for (const k of ["file_path", "path", "notebook_path", "pattern", "glob"]) {
      const v = input[k];
      if (typeof v === "string" && (k === "pattern" ? tool === "Glob" : true) && isSensitivePath(v)) return false;
    }
    return true;
  }
  if (tool === "Bash") return isReadOnlyBash(String(input.command ?? ""), ctx) && input.run_in_background !== true;
  return false;
}
