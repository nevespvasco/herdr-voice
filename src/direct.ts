// Modo direto: tudo o que dizes vai para um terminal (um Claude Code que o hv abriu, por exemplo) e a resposta
// dele é-te lida em voz. Aqui ficam as partes puras: comandos de voz, escolha do terminal e leitura do ecrã.
import { norm } from "./speech/intent.js";

export type DirectCommand = { kind: "on"; spec: string } | { kind: "off" };

// "fala (diretamente) com o terminal docs", "talk to that terminal": exige uma palavra de terminal, para não
// apanhar "fala com o João sobre isto".
const ON =
  /^(?:fala|falar|fale|falas|conversa|conversar|talk|speak|chat)(?: diretamente| directamente| directly)? (?:com|to|with)(?: o| a| os| as| esse| este| aquele| that| the| this)* (terminal|separador|tab|claude code|claude|agente|agent|codex|gemini|ele|it)\b ?(.*)$/;
const OFF =
  /^(?:volta|voltar|volta para mim|sai|sair|sai do terminal|terminar|back|go back|exit|i m back|stop talking to (?:it|that|the terminal|him))(?: por favor| please| agora| now)?$/;

/** Só se fala diretamente com agentes de código. Numa shell, tudo o que o reconhecimento ouvisse seria executado como comando. */
export const AGENT_APP = /(claude|codex|gemini|opencode|aider|\bamp\b|goose|copilot|cursor)/i;
export const isAgentApp = (app: string | undefined | null) => AGENT_APP.test(String(app ?? ""));

export function parseDirect(text: string): DirectCommand | null {
  const t = norm(text);
  if (t.split(" ").length > 10) return null;
  if (OFF.test(t)) return { kind: "off" };
  const m = ON.exec(t);
  if (!m) return null;
  const kw = m[1];
  const rest = m[2].trim();
  // "terminal docs" → "docs"; "claude code" → "claude"; "esse terminal" → ""
  // «fala com o Claude Code e diz-lhe que…» é um pedido, não «liga-me a»: segue para o agente (terminal_send)
  if (rest.split(" ").filter(Boolean).length > 2) return null;
  const spec = ["terminal", "separador", "tab", "ele", "it"].includes(kw) ? rest : [kw, rest].filter(Boolean).join(" ");
  return { kind: "on", spec: spec.replace(/\b(code|de codigo)$/, "").trim() };
}

export interface TermInfo {
  id: string;
  /** Nome falável: o do separador, ou o programa. */
  name: string;
  app: string;
  tab: string;
}

/** Terminais da árvore do `herdr-app ls`. */
export function terminalsOf(tree: any): TermInfo[] {
  const out: TermInfo[] = [];
  for (const sp of tree?.spaces ?? [])
    for (const tb of sp.tabs ?? [])
      for (const tm of tb.terminals ?? []) {
        if (!tm.terminal) continue;
        const app = String(tm.app ?? "");
        out.push({ id: String(tm.terminal), name: String(tb.name ?? "") || app || String(tm.terminal), app, tab: String(tb.name ?? "") });
      }
  return out;
}

const THAT = /^(|esse|este|aquele|that|this|the|ultimo|last|ele|it|him|o ultimo|o que abriste|you opened)$/;
const lastAgent = (all: TermInfo[]) => [...all].reverse().find((t) => isAgentApp(t.app));

/** Que terminal é "docs", "o Claude Code", "t1w", "esse"? Sem pista, o último que o hv abriu. */
export function pickTerminal(spec: string, all: TermInfo[], lastOpened?: string): TermInfo | undefined {
  const s = norm(spec);
  if (THAT.test(s)) return all.find((t) => t.id === lastOpened && isAgentApp(t.app)) ?? lastAgent(all);
  const byId = all.find((t) => norm(t.id) === s);
  if (byId) return byId;
  const words = s.split(" ");
  const hits = all.filter((t) => {
    const hay = norm(`${t.tab} ${t.app} ${t.name}`);
    return words.every((w) => hay.includes(w) || (w === "claude" && /claude/.test(norm(t.app))));
  });
  // entre os que servem, os agentes primeiro; se só houver shells, devolve-a para o pedido poder ser recusado com um motivo
  const pool = hits.some((t) => isAgentApp(t.app)) ? hits.filter((t) => isAgentApp(t.app)) : hits;
  return pool.find((t) => t.id === lastOpened) ?? pool[pool.length - 1];
}

// ---------- ler o ecrã de um terminal ----------

// Uma pergunta normal («Do you want to put it in a folder?») não conta: só a lista de opções numerada ou um (y/n), nas últimas linhas.
const OPTIONS = /^\s*(?:[❯>›]\s*)?1\.\s*yes\b[\s\S]*?^\s*(?:[❯>›]\s*)?[23]\.\s*\S/im;
const YN = /[\(\[]y\/n[\)\]]/i;
const WORKING = /(esc to interrupt|ctrl\+c to interrupt|[✻✽✶✳✢·]\s*\S+…)/i; // «✻ Churned for 2s · done» (sem …) é um turno acabado
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;
const BOX = /^[\s─━│┃╭╮╰╯┌┐└┘├┤┬┴┼═║╔╗╚╝\-_|+]*$/;
const CHROME = /(\? for shortcuts|\bshortcuts\b.*\bfor\b|auto-accept|accept edits|bypass permissions|shift\+tab|tokens?\b.*\b(left|used)|context (left|low)|ctrl\+[a-z] to|esc to interrupt|\/help|\/clear)/i;
const PROMPT_LINE = /^\s*[│|]?\s*(>|❯|›)\s*(.*?)\s*[│|]?\s*$/;
const TOOL = /^\s*[●⏺]\s*[A-Za-z][\w.-]*\(/;
const BULLET = /^\s*[●⏺]\s+/;

export interface ScreenReading {
  /** O que o terminal respondeu desde a tua mensagem (vazio se ainda nada). */
  reply: string;
  /** Está a pedir uma aprovação (não lhe escrevas por cima). */
  approval: boolean;
  /** Ainda está a trabalhar. */
  working: boolean;
}

/** Há um diálogo de aprovação aberto? Só olha às últimas linhas. */
export function hasApproval(screen: string): boolean {
  const tail = screen.replace(ANSI, "").split("\n").slice(-15).join("\n");
  return OPTIONS.test(tail) || YN.test(tail);
}

/** Lê o que vem depois da tua mensagem `sent` no ecrã: o último bloco de texto do assistente, sem chamadas a ferramentas nem moldura. */
export function readScreen(screen: string, sent: string): ScreenReading {
  const clean = screen.replace(ANSI, "").replace(/\r/g, "").replace(/<\/?hc\b[^>]*>/g, "");
  const lines = clean.split("\n");
  const approval = hasApproval(clean);
  const working = WORKING.test(lines.slice(-12).join("\n"));
  const key = norm(sent).slice(0, 30);
  let from = -1;
  if (key) {
    // a tua mensagem aparece como «> texto»; a resposta pode repeti-la, por isso procura primeiro a linha do prompt
    for (const onlyPrompt of [true, false]) {
      for (let i = lines.length - 1; i >= 0 && from < 0; i--) {
        if (norm(lines[i]).includes(key) && (!onlyPrompt || /^\s*[│|]?\s*(>|❯|›)\s/.test(lines[i]))) from = i;
      }
    }
  }
  const body = (from >= 0 ? lines.slice(from + 1) : lines.slice(-60)).filter((l) => !BOX.test(l) && !CHROME.test(l));
  // fica só o texto do assistente: blocos que começam por ● (que não sejam ferramentas) e as linhas que os continuam
  const blocks: string[][] = [];
  let cur: string[] | null = null;
  for (const l of body) {
    if (PROMPT_LINE.test(l)) {
      cur = null; // a caixa de escrever: acabou a resposta
      continue;
    }
    if (TOOL.test(l)) {
      cur = null;
      continue;
    }
    if (/^\s*⎿/.test(l)) continue; // resultado de ferramenta
    if (/^\s*[✻✽✶✳✢]/.test(l)) continue; // «✻ Churned for 2s · done»: estado, não resposta
    if (BULLET.test(l)) {
      cur = [l.replace(BULLET, "").trim()];
      blocks.push(cur);
    } else if (cur && l.trim()) cur.push(l.trim());
    else if (!l.trim()) cur = cur; // linha vazia no meio de um bloco
  }
  const last = blocks[blocks.length - 1];
  const reply = (last ?? []).join(" ").replace(/\s+/g, " ").trim().slice(0, 700);
  return { reply, approval, working };
}
