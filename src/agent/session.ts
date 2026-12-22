// Único ficheiro que fala com o Claude Agent SDK (versão fixada; a API é 0.x).
import { query, type PermissionResult, type SDKUserMessage, type Options } from "@anthropic-ai/claude-agent-sdk";
import { EventEmitter } from "node:events";
import type { AppRunner } from "../app/tools.js";
import { appMcpServer } from "../app/mcp.js";
import type { PermRequest } from "../permissions.js";
import { toolRequest } from "./tool-request.js";
import type { Lang } from "../i18n.js";

const PROMPT: Record<Lang, string> = {
  pt:
    "Estás numa conversa por voz. Responde em português de Portugal, em frases curtas, sem markdown no texto final. " +
    "Código e listas longas vão para ficheiros, não para a resposta. " +
    "A mensagem do utilizador vem de transcrição automática de voz e pode ter erros; se um pedido for ambíguo ou arriscado, pede confirmação numa frase.",
  en:
    "You are in a voice conversation. Reply in English, in short sentences, with no markdown in the final text. " +
    "Code and long lists go into files, not into the reply. " +
    "The user's message comes from automatic speech transcription and may contain errors; if a request is ambiguous or risky, ask for confirmation in one sentence.",
};

const APP_PROMPT: Record<Lang, string> = {
  pt:
    " Tens ferramentas para controlar a app Herdr onde esta conversa está: app_state (ver o que está aberto), open_terminal, open_agent " +
    "(abrir o Claude Code ou outro agente num separador, painel ou espaço novo), terminal_send (escrever texto num terminal JÁ aberto e carregar Enter; vê o id com app_state), terminal_read (ler o que um terminal mostra), talk_to_terminal (modo direto: o que o utilizador disser a seguir vai direto para esse terminal até dizer «volta») e app_run (qualquer comando da app). Nunca uses terminal.send_key para escrever texto: isso carrega teclas soltas. " +
    "Diz numa frase o que vais fazer e faz. Pergunta a pasta só se não der para a deduzir. " +
    "Se acabaste de abrir um terminal ou agente e o utilizador dita algo que é claramente para ele (ex.: «diz-lhe que o ficheiro se chama nota»), envia-o com terminal_send em vez de lhe responderes tu. O hc send junta sozinho ao texto uma etiqueta <hc from=\"tN\"> com o terminal de origem: é normal, não é um erro teu nem do hv. " +
    "Comandos que fecham ou apagam coisas pedem confirmação por voz ao utilizador automaticamente: nunca tentes contornar isso.",
  en:
    " You have tools to control the Herdr app this conversation runs in: app_state (see what is open), open_terminal, open_agent " +
    "(open Claude Code or another agent in a new tab, pane or space), terminal_send (type text into an ALREADY open terminal and press Enter; get its id from app_state), terminal_read (read what a terminal shows), talk_to_terminal (direct mode: what the user says next goes straight to that terminal until they say “back”) and app_run (any app command). Never use terminal.send_key to type text: it presses single keys. " +
    "Say in one sentence what you will do, then do it. Ask for the folder only when you cannot infer it. " +
    "If you just opened a terminal or agent and the user dictates something clearly meant for it (e.g. “tell it the file is called nota”), send it with terminal_send instead of answering it yourself. hc send automatically wraps the text in an <hc from=\"tN\"> tag naming the source terminal: that is normal, not a mistake by you or by hv. " +
    "Commands that close or delete things ask the user for a spoken confirmation automatically: never try to get around that.",
};

/** Instruções de sistema para a conversa por voz, no idioma pedido. */
const AUTO_PROMPT: Record<Lang, string> = {
  pt: " O utilizador fala português e inglês: responde SEMPRE na língua da última mensagem dele (inglês → inglês, português → português).",
  en: " The user speaks both English and Portuguese: ALWAYS reply in the language of their last message (English → English, Portuguese → Portuguese).",
};

const TRUST_PROMPT: Record<Lang, string> = {
  pt: " O utilizador quer que faças o que ele pede, sem pedir confirmação: só perguntas se houver dúvida a sério (vários candidatos, um pedido vago, ou algo irreversível que ele não pediu). Se o pedido é claro, faz.",
  en: " The user wants you to do what they ask without asking for confirmation: only ask when there is real doubt (several candidates, a vague request, or something irreversible they did not ask for). If the request is clear, just do it.",
};

export function voicePrompt(lang: Lang, withApp = false, auto = false, trust = false): string {
  return PROMPT[lang] + (auto ? AUTO_PROMPT[lang] : "") + (trust ? TRUST_PROMPT[lang] : "") + (withApp ? APP_PROMPT[lang] : "");
}

export type AgentEvent =
  | { t: "init"; sessionId: string; model: string; apiKeySource: string }
  | { t: "agent_text"; delta: string }
  | { t: "agent_tool"; name: string; input: unknown; id: string }
  | { t: "agent_done"; ok: boolean; result?: string; costUsd?: number; interrupted: boolean }
  | { t: "agent_error"; message: string };

/** A permission question for the user; resolves true when approved (the PermissionGate decides whether it is even asked). */
export type AskByVoice = (req: PermRequest, signal: AbortSignal) => Promise<boolean>;
export { grantOf } from "./tool-request.js";

class AsyncQueue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: ((r: IteratorResult<T>) => void)[] = [];
  private closed = false;
  push(v: T): void {
    const w = this.waiters.shift();
    if (w) w({ value: v, done: false });
    else this.items.push(v);
  }
  close(): void {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true });
  }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.items.length) return Promise.resolve({ value: this.items.shift()!, done: false });
        if (this.closed) return Promise.resolve({ value: undefined as never, done: true });
        return new Promise((r) => this.waiters.push(r));
      },
    };
  }
}

/** O que o Hv precisa de um agente; o AgentSession é a versão real, os testes usam uma falsa. */
export interface AgentLike extends EventEmitter {
  sessionId: string;
  send(text: string): void;
  interrupt(): Promise<void>;
  close(): void;
}

export interface SessionOptions {
  cwd: string;
  model?: string;
  /** variáveis de ambiente a mais para o agente (ex.: apontar o Claude Code a um modelo local) */
  env?: Record<string, string>;
  permissionMode?: string;
  resume?: string;
  askByVoice: AskByVoice;
  /** Modo «faz o que digo»: o modelo é avisado para só perguntar com dúvidas. */
  trust?: () => boolean;
  /** Idioma atual (lido a cada pergunta de permissão); o prompt usa o do arranque do agente. */
  lang?: () => Lang;
  /** Língua automática: o agente responde na língua da última mensagem. */
  auto?: () => boolean;
  /** Ler (Read, ls, find, git status…) corre sem perguntar; por omissão sim. */
  readOnlyAuto?: boolean;
  /** Controlo da app Herdr: se vier, o agente ganha as ferramentas mcp__herdr__*. */
  app?: AppRunner;
}

export class AgentSession extends EventEmitter implements AgentLike {
  private inbox = new AsyncQueue<SDKUserMessage>();
  private q: ReturnType<typeof query>;
  sessionId = "";
  private interrupting = false;
  private inFlight = 0; // mensagens enviadas ainda sem resultado

  constructor(o: SessionOptions) {
    super();
    // Se o hv correr dentro de uma sessão do Claude Code, o filho não pode herdar estas variáveis.
    const env = { ...process.env };
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    Object.assign(env, o.env ?? {});

    const lang = o.lang ?? (() => "pt" as Lang);
    const options: Options = {
      cwd: o.cwd,
      env,
      includePartialMessages: true,
      settingSources: ["user", "project", "local"],
      systemPrompt: { type: "preset", preset: "claude_code", append: voicePrompt(lang(), !!o.app, o.auto?.() ?? false, o.trust?.() ?? false) },
      ...(o.app ? { mcpServers: { herdr: appMcpServer(o.app) } } : {}),
      canUseTool: async (tool, input, { signal }): Promise<PermissionResult> => {
        const req = toolRequest(tool, input, { cwd: o.cwd, lang: lang(), readOnlyAuto: o.readOnlyAuto !== false, app: !!o.app });
        if ("allow" in req) return { behavior: "allow", updatedInput: input };
        return (await o.askByVoice(req, signal))
          ? { behavior: "allow", updatedInput: input }
          : { behavior: "deny", message: "O utilizador recusou por voz." };
      },
      ...(o.model ? { model: o.model } : {}),
      ...(o.permissionMode ? { permissionMode: o.permissionMode as Options["permissionMode"] } : {}),
      ...(o.resume ? { resume: o.resume } : {}),
    };
    this.q = query({ prompt: this.inbox, options });
    void this.pump();
  }

  private async pump(): Promise<void> {
    try {
      for await (const m of this.q as AsyncIterable<any>) {
        if (m.session_id && m.session_id !== this.sessionId) this.sessionId = m.session_id;
        switch (m.type) {
          case "system":
            if (m.subtype === "init")
              this.out({ t: "init", sessionId: m.session_id, model: m.model, apiKeySource: m.apiKeySource });
            break;
          case "stream_event":
            // só falamos a partir dos deltas; os blocos de texto do "assistant" repetiriam tudo
            if (m.parent_tool_use_id) break; // texto de subagentes não é para ler em voz
            if (m.event?.type === "content_block_delta" && m.event.delta?.type === "text_delta")
              this.out({ t: "agent_text", delta: m.event.delta.text });
            break;
          case "assistant":
            if (m.parent_tool_use_id) break;
            for (const b of m.message?.content ?? [])
              if (b.type === "tool_use") this.out({ t: "agent_tool", name: b.name, input: b.input, id: b.id });
            break;
          case "result":
            this.out({
              t: "agent_done",
              ok: m.subtype === "success" && !m.is_error,
              result: typeof m.result === "string" ? m.result : Array.isArray(m.errors) ? m.errors.join("; ") : undefined,
              costUsd: m.total_cost_usd,
              interrupted: this.interrupting,
            });
            this.inFlight = Math.max(0, this.inFlight - 1);
            this.interrupting = false;
            break;
        }
      }
    } catch (e) {
      this.out({ t: "agent_error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  private out(e: AgentEvent): void {
    this.emit("event", e);
  }

  send(text: string): void {
    this.inFlight++;
    this.inbox.push({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      origin: { kind: "human" },
    } as SDKUserMessage);
  }

  async interrupt(): Promise<void> {
    if (this.inFlight === 0) return; // nada a interromper: não deixar a marca presa
    this.interrupting = true;
    try {
      await this.q.interrupt();
    } catch {
      this.interrupting = false;
    }
  }

  close(): void {
    this.inbox.close();
    try {
      (this.q as any).close?.();
    } catch {
      /* já fechado */
    }
  }
}
