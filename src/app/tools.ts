// O que o agente pode fazer na app Herdr. Único sítio que corre o `herdr-app`; sem shell (execFile),
// por isso nenhum argumento vira um comando. A política (policy.ts) decide o que precisa de confirmação.
import { riskyCommand } from "../risk.js";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { t, type Lang } from "../i18n.js";
import { hasApproval, isAgentApp, pickTerminal, readScreen, terminalsOf, type TermInfo } from "../direct.js";
import { AGENTS, TAKES_CONFIRMED, classify, validCommand, type Args, type Names } from "./policy.js";

export interface AppResult {
  ok: boolean;
  text: string;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}
export type ExecFn = (bin: string, args: string[], opts?: { timeoutMs?: number }) => Promise<ExecResult>;

/** Resposta de uma frase enviada em modo direto. */
export interface DirectResult extends AppResult {
  /** O que o terminal respondeu (já limpo, pronto a ler em voz). */
  reply?: string;
  /** O terminal está a pedir uma aprovação: nada foi escrito. */
  approval?: boolean;
  /** Ainda estava a trabalhar quando deixámos de esperar. */
  working?: boolean;
  /** O terminal já não existe. */
  gone?: boolean;
}

export interface AppRunner {
  state(): Promise<AppResult>;
  commands(): Promise<AppResult>;
  run(command: string, args?: Args): Promise<AppResult>;
  openTerminal(o?: { where?: string; folder?: string }): Promise<AppResult>;
  openAgent(o?: { agent?: string; where?: string; folder?: string; task?: string }): Promise<AppResult>;
  /** Escreve texto num terminal que já existe e carrega Enter (`hc send`). Pergunta sempre. */
  sendText(terminal: string, text: string): Promise<AppResult>;
  /** Lê o ecrã de um terminal (`hc read`). */
  readTerminal(terminal: string): Promise<AppResult>;
  /** Escolhe um terminal pelo nome ("docs", "o Claude Code", "t3"); sem pista, o último que o hv abriu. */
  findTerminal(spec: string): Promise<TermInfo | undefined>;
  /** Pergunta uma vez e liga o modo direto a esse terminal (chama `onDirect`). */
  talkTo(spec: string): Promise<AppResult>;
  /** Modo direto: escreve a frase no terminal, espera pela resposta e devolve-a. Não pergunta (já se perguntou ao ligar). */
  direct(terminal: string, text: string): Promise<DirectResult>;
}

export interface AppRunnerOptions {
  /** Pergunta ao utilizador (por voz) e devolve a resposta. */
  /** `risky`: pergunta mesmo no modo «faz o que digo». */
  confirm: (question: string, risky?: boolean) => Promise<boolean>;
  lang: () => Lang;
  /** Caminho do herdr-app; por omissão o que houver no PATH ou em ~/.local/bin. */
  bin?: string;
  /** Caminho do `hc` (herdr-core), para falar com terminais já abertos. */
  hcBin?: string;
  exec?: ExecFn;
  /** Pasta onde abrir coisas quando o pedido não diz nenhuma. */
  folder?: string;
  /** O utilizador aceitou falar diretamente com este terminal. */
  onDirect?: (t: TermInfo) => void;
}

export function findHerdrApp(configured = ""): string {
  const fromEnv = process.env.HV_HERDR_APP;
  if (configured) return configured;
  if (fromEnv) return fromEnv;
  const local = join(homedir(), ".local/bin/herdr-app");
  return existsSync(local) ? local : "herdr-app";
}

export function findHc(): string {
  if (process.env.HV_HC) return process.env.HV_HC;
  const local = join(homedir(), ".local/bin/hc");
  return existsSync(local) ? local : "hc";
}

/**
 * O hv corre num terminal do herdr, que é um agente («hv») para o core: o que o `hc send` escreve noutro agente
 * vem embrulhado numa etiqueta `<hc from="t23">…</hc>`, que aparece no contexto dele. Sem a identidade do
 * terminal de origem, o texto vai como o de uma pessoa: só o que disseste.
 */
export const hcEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => {
  const e = { ...env };
  delete e.HC_TERMINAL_ID;
  delete e.HC_SCOPE;
  return e;
};

const defaultExec: ExecFn = (bin, args, opts) =>
  new Promise((resolve) => {
    execFile(bin, args, { timeout: opts?.timeoutMs ?? 15000, maxBuffer: 4 * 1024 * 1024, env: hcEnv() }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === "number" ? (err as any).code : 127) : 0;
      resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? err?.message ?? "") });
    });
  });

/** A janela do Herdr escreve avisos de gráficos no stderr; não interessam a ninguém. */
const NOISE = /pci id|libEGL|MESA|DRI|vkEnumerate/i;
const cleanErr = (s: string) =>
  s
    .split("\n")
    .filter((l) => l.trim() && !NOISE.test(l))
    .join(" ")
    .slice(0, 300);

export function createAppRunner(o: AppRunnerOptions): AppRunner {
  const bin = findHerdrApp(o.bin);
  const hc = o.hcBin || findHc();
  const exec = o.exec ?? defaultExec;
  const lang = () => o.lang();

  const noApp = (r: ExecResult) => /no Herdr window|ENOENT|not found|ECONNREFUSED/i.test(r.stderr + r.stdout) || r.code === 127;

  /** Corre o herdr-app e traduz o resultado (JSON com `error`, ou texto) para algo que o modelo e o utilizador percebam. */
  async function call(args: string[]): Promise<{ ok: boolean; text: string; json?: any }> {
    const r = await exec(bin, args);
    if (noApp(r)) return { ok: false, text: t(lang(), "appNoApp") };
    let json: any;
    try {
      json = JSON.parse(r.stdout);
    } catch {
      /* texto simples */
    }
    if (r.code !== 0 || json?.error) {
      return { ok: false, text: t(lang(), "appFailed", { err: String(json?.error ?? (cleanErr(r.stderr) || r.stdout.trim() || r.code)) }) };
    }
    return { ok: true, text: (r.stdout.trim() || t(lang(), "appDone")).slice(0, 8000), json };
  }

  /** `herdr-app ls` → nomes para as perguntas ("fechar o separador docs", não "tb3f9…"). */
  async function names(): Promise<Names> {
    const r = await exec(bin, ["ls"]).catch(() => undefined);
    let tree: any;
    try {
      tree = r && r.code === 0 ? JSON.parse(r.stdout) : undefined;
    } catch {
      tree = undefined;
    }
    const map = new Map<string, string>();
    for (const sp of tree?.spaces ?? []) {
      if (sp.id && sp.name) map.set(`space:${sp.id}`, sp.name);
      for (const tb of sp.tabs ?? []) {
        if (tb.id && tb.name) map.set(`tab:${tb.id}`, `${tb.name}${sp.name ? ` (${sp.name})` : ""}`);
        for (const tm of tb.terminals ?? []) {
          const label = tm.name || tm.app || tm.terminal;
          if (tm.terminal) map.set(`terminal:${tm.terminal}`, label);
          if (tm.pane) map.set(`pane:${tm.pane}`, label);
        }
      }
    }
    return (kind, id) => (id == null ? undefined : map.get(`${kind}:${id}`));
  }

  async function run(command: string, input: Args = {}): Promise<AppResult> {
    if (!validCommand(command)) return { ok: false, text: t(lang(), "appBadCommand", { cmd: String(command).slice(0, 40) }) };
    if (input === null || typeof input !== "object" || Array.isArray(input))
      return { ok: false, text: t(lang(), "appBadArgs", { why: "object expected" }) };
    if (input.argv !== undefined && !(Array.isArray(input.argv) && input.argv.every((x) => typeof x === "string")))
      return { ok: false, text: t(lang(), "appBadArgs", { why: "argv must be a list of strings" }) };

    let decision = classify(command, input, lang());
    if (decision.kind === "ask") decision = classify(command, input, lang(), await names()); // nomes só quando vai perguntar
    let args = decision.args;
    if (decision.kind === "ask") {
      const yes = await o.confirm(decision.question, decision.risky);
      if (!yes) return { ok: false, text: t(lang(), "appDenied") };
      if (TAKES_CONFIRMED.has(command)) args = { ...args, confirmed: true };
    }
    const r = await call(["do", command, JSON.stringify(args)]);
    return { ok: r.ok, text: r.text };
  }

  const TERMINAL_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,40}$/; // t7, nomes simples; nunca algo que pareça uma opção

  async function sendText(terminal: string, text: string): Promise<AppResult> {
    if (typeof terminal !== "string" || !TERMINAL_RE.test(terminal)) return { ok: false, text: t(lang(), "appBadTerminal", { id: String(terminal).slice(0, 30) }) };
    if (typeof text !== "string" || !text.trim() || text.length > 4000) return { ok: false, text: t(lang(), "appBadText") };
    const nm = await names();
    const who = nm("terminal", terminal) ?? terminal;
    // a pergunta diz exatamente o que vai ser escrito e onde
    const q = t(lang(), "appAsk", { what: t(lang(), "appSendText", { text: text.trim().slice(0, 120), id: who }) });
    if (!(await o.confirm(q, riskyCommand(text)))) return { ok: false, text: t(lang(), "appDenied") };
    const r = await exec(hc, ["send", terminal, "--", text]);
    if (r.code === 127) return { ok: false, text: t(lang(), "appFailed", { err: "hc" }) };
    if (r.code !== 0) return { ok: false, text: t(lang(), "appFailed", { err: cleanErr(r.stderr) || r.stdout.trim() || r.code }) };
    return { ok: true, text: r.stdout.trim().slice(0, 500) || t(lang(), "appDone") };
  }

  async function readTerminal(terminal: string): Promise<AppResult> {
    if (typeof terminal !== "string" || !TERMINAL_RE.test(terminal)) return { ok: false, text: t(lang(), "appBadTerminal", { id: String(terminal).slice(0, 30) }) };
    const r = await exec(hc, ["read", terminal]);
    if (r.code !== 0) return { ok: false, text: t(lang(), "appFailed", { err: cleanErr(r.stderr) || r.stdout.trim() || r.code }) };
    return { ok: true, text: r.stdout.slice(-4000) };
  }

  let lastOpened: string | undefined;
  const remember = (r: AppResult): AppResult => {
    if (r.ok) {
      try {
        const id = JSON.parse(r.text)?.terminal;
        if (typeof id === "string") lastOpened = id;
      } catch {
        /* resultado em texto */
      }
    }
    return r;
  };

  async function allTerminals(): Promise<TermInfo[]> {
    const r = await exec(bin, ["ls"]).catch(() => undefined);
    try {
      return r && r.code === 0 ? terminalsOf(JSON.parse(r.stdout)) : [];
    } catch {
      return [];
    }
  }

  const findTerminal = async (spec: string) => pickTerminal(spec, await allTerminals(), lastOpened);

  async function talkTo(spec: string): Promise<AppResult> {
    const all = await allTerminals();
    if (!all.length) return { ok: false, text: t(lang(), "appNoApp") };
    const tm = pickTerminal(spec, all, lastOpened);
    if (!tm) return { ok: false, text: t(lang(), "directNotFound", { x: spec.slice(0, 40) || "?" }) };
    // numa shell, cada frase ouvida seria executada como comando: só se fala com agentes
    if (!isAgentApp(tm.app)) return { ok: false, text: t(lang(), "directNotAgent", { name: tm.name }) };
    if (!(await o.confirm(t(lang(), "directAsk", { name: tm.name }), false))) return { ok: false, text: t(lang(), "appDenied") };
    o.onDirect?.(tm);
    return { ok: true, text: t(lang(), "directOn", { name: tm.name }) };
  }

  async function direct(terminal: string, text: string): Promise<DirectResult> {
    if (typeof terminal !== "string" || !TERMINAL_RE.test(terminal)) return { ok: false, text: t(lang(), "appBadTerminal", { id: String(terminal).slice(0, 30) }) };
    if (typeof text !== "string" || !text.trim() || text.length > 4000) return { ok: false, text: t(lang(), "appBadText") };
    const gone = (r: ExecResult) => r.code !== 0 && /no such|not found|unknown terminal|does not exist|ENOENT/i.test(r.stderr + r.stdout);
    const before = await exec(hc, ["read", terminal]);
    if (before.code !== 0) return { ok: false, gone: gone(before) || before.code === 127, text: t(lang(), "appFailed", { err: cleanErr(before.stderr) || before.stdout.trim() || before.code }) };
    // um diálogo de aprovação aberto: o que dissesses ia parar ali dentro
    if (hasApproval(before.stdout)) return { ok: false, approval: true, text: t(lang(), "directApproval") };
    const sent = await exec(hc, ["send", "--wait", "--timeout", "120", terminal, "--", text], { timeoutMs: 135000 });
    if (sent.code !== 0) return { ok: false, gone: gone(sent), text: t(lang(), "appFailed", { err: cleanErr(sent.stderr) || sent.stdout.trim() || sent.code }) };
    const after = await exec(hc, ["read", terminal, "--lines", "80"]);
    if (after.code !== 0) return { ok: false, gone: gone(after), text: t(lang(), "appFailed", { err: cleanErr(after.stderr) || after.code }) };
    const s = readScreen(after.stdout, text);
    if (s.approval) return { ok: true, approval: true, reply: s.reply, text: t(lang(), "directApproval") };
    return { ok: true, reply: s.reply, working: s.working, text: s.reply };
  }

  const place = (where?: string) => (where === "pane" || where === "right" ? "right" : where === "down" ? "down" : "tab");

  return {
    async state() {
      const [ls, st] = await Promise.all([call(["ls"]), call(["status"])]);
      if (!ls.ok) return { ok: false, text: ls.text };
      const status = st.json ? { focused_pane: st.json.focused_pane, layout: st.json.layout, errors: st.json.errors } : undefined;
      return { ok: true, text: JSON.stringify({ ...ls.json, status }, null, 1).slice(0, 8000) };
    },

    async commands() {
      const r = await call(["commands"]);
      if (!r.ok) return r;
      const list: any[] = Array.isArray(r.json) ? r.json : (r.json?.commands ?? []);
      if (!list.length) return r;
      return {
        ok: true,
        text: list
          .map((c) => `${c.name}(${(c.args ?? []).map((a: any) => a.name + (a.required ? "*" : "")).join(", ")}) — ${String(c.about ?? "").split(". ")[0].slice(0, 140)}`)
          .join("\n"),
      };
    },

    run: async (c, a) => remember(await run(c, a)),
    sendText,
    readTerminal,
    findTerminal,
    talkTo,
    direct,

    openTerminal({ where, folder } = {}) {
      const f = folder || o.folder;
      if (where === "space") return run("space.new", f ? { folder: f } : {}).then(remember);
      return run("terminal.open", { place: place(where), ...(f ? { folder: f } : {}) }).then(remember);
    },

    openAgent({ agent = "claude", where, folder, task } = {}) {
      const key = agent.trim().toLowerCase();
      const argv = AGENTS[key] ?? agent.trim().split(/\s+/).filter(Boolean); // desconhecido: a política pergunta
      const f = folder || o.folder;
      const common = { argv, ...(f ? { folder: f } : {}), ...(task ? { task } : {}) };
      if (where === "space") return run("space.new", common).then(remember);
      if (where === "pane" || where === "right" || where === "down") {
        // terminal.open não tem `task`: num painel novo o agente arranca sem primeira mensagem
        const { task: _task, ...rest } = common as Args;
        return run("terminal.open", { ...rest, place: place(where) }).then(remember);
      }
      return run("tab.new", common).then(remember);
    },
  };
}
