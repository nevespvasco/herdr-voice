// Modelos que o agente do hv pode usar: os do Claude (alias do Claude Code) e os que tens na máquina (Ollama).
// Um modelo é um texto: «sonnet», «opus», «haiku», ou «ollama:NOME» para um modelo local.

export interface ModelChoice {
  value: string;
  label: string;
  /** `claude` (na nuvem) ou `local` (na tua máquina) */
  kind: "claude" | "local";
  /** local: se o modelo sabe usar ferramentas (sem isso o agente não consegue ler nem escrever ficheiros) */
  tools?: boolean;
  /** local: tamanho em GB */
  gb?: number;
}

export const CLAUDE_MODELS: ModelChoice[] = [
  { value: "sonnet", label: "Sonnet", kind: "claude" },
  { value: "opus", label: "Opus", kind: "claude" },
  { value: "haiku", label: "Haiku", kind: "claude" },
];

/** Um nome de modelo aceite: alias do Claude Code, um id completo ou «ollama:NOME» (vazio = o por defeito). */
export const validModel = (s: string): boolean => s === "" || /^(ollama:\S+|claude-\S+|sonnet|opus|haiku|default|best|opusplan|sonnet\[1m\]|opus\[1m\])$/i.test(s);

export const OLLAMA_URL = "http://localhost:11434";

export interface ModelSetup {
  /** nome passado ao Claude Code */
  model: string | undefined;
  /** variáveis de ambiente do agente (vazio para o Claude) */
  env: Record<string, string>;
  local: boolean;
}

/** «ollama:mistral» → modelo + as variáveis que apontam o Claude Code ao Ollama (que fala o formato da Anthropic em /v1/messages). */
export function modelSetup(spec: string, ollamaUrl = OLLAMA_URL): ModelSetup {
  const s = (spec ?? "").trim();
  if (!s.startsWith("ollama:")) return { model: s || undefined, env: {}, local: false };
  const name = s.slice("ollama:".length).trim();
  return {
    model: name,
    local: true,
    env: {
      ANTHROPIC_BASE_URL: ollamaUrl,
      ANTHROPIC_AUTH_TOKEN: "ollama",
      ANTHROPIC_API_KEY: "",
      // o Claude Code usa um modelo pequeno para tarefas de fundo: tem de ser também um que o Ollama conheça
      ANTHROPIC_DEFAULT_SONNET_MODEL: name,
      ANTHROPIC_DEFAULT_OPUS_MODEL: name,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: name,
      ANTHROPIC_SMALL_FAST_MODEL: name,
      CLAUDE_CODE_SUBAGENT_MODEL: name,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    },
  };
}

/** Os modelos do Ollama que estão na máquina (vazio se o Ollama não estiver a correr). */
export async function detectOllama(url = OLLAMA_URL, timeoutMs = 1500): Promise<ModelChoice[]> {
  try {
    const r = await fetch(`${url.replace(/\/$/, "")}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return [];
    const j = (await r.json()) as { models?: { name: string; size?: number; capabilities?: string[]; details?: { parameter_size?: string } }[] };
    return (j.models ?? [])
      .filter((m) => typeof m.name === "string" && !/embed/i.test(m.name))
      .map((m) => ({
        value: `ollama:${m.name}`,
        label: m.name.replace(/:latest$/, ""),
        kind: "local" as const,
        tools: m.capabilities ? m.capabilities.includes("tools") : undefined,
        gb: m.size ? Math.round((m.size / 1e9) * 10) / 10 : undefined,
      }));
  } catch {
    return [];
  }
}

/** Tudo o que se pode escolher agora: o Claude e os modelos locais que usam ferramentas, os maiores primeiro. */
export async function listModels(ollamaUrl = OLLAMA_URL): Promise<ModelChoice[]> {
  const local = (await detectOllama(ollamaUrl)).filter((m) => m.tools !== false).sort((a, b) => (b.gb ?? 0) - (a.gb ?? 0));
  return [...CLAUDE_MODELS, ...local];
}

/** Máximo de escolhas num interruptor das Settings da app. */
export const MAX_CHOICES = 6;

/** As escolhas para as Settings: Sonnet e Opus primeiro, depois até 4 locais (o resto fica para `hv models`). */
export function settingsChoices(all: ModelChoice[]): ModelChoice[] {
  const claude = all.filter((m) => m.kind === "claude" && m.value !== "haiku");
  const local = all.filter((m) => m.kind === "local").slice(0, MAX_CHOICES - claude.length);
  return [...claude, ...local];
}
