// Política de segurança do controlo da app Herdr. Vive em código, não no prompt: o modelo não a consegue contornar.
//   seguro      → corre sem perguntar (abrir, navegar, mostrar)
//   perigoso    → pergunta sempre ao utilizador, por voz (fechar, apagar, escrever em terminais, sair da app)
//   desconhecido → também pergunta (comandos novos da app não ficam livres por omissão)
import { homedir } from "node:os";
import { dirname } from "node:path";
import { t, type Lang } from "../i18n.js";
import { riskyCommand } from "../risk.js";

export type Args = Record<string, unknown>;

export type Decision =
  | { kind: "run"; args: Args }
  /** `risky`: pergunta mesmo no modo «faz o que digo» (irreversível, desconhecido ou texto perigoso). */
  | { kind: "ask"; danger: boolean; risky: boolean; question: string; args: Args };

/** Comandos que só abrem, navegam ou mostram. */
const SAFE = new Set([
  "terminal.open", "tab.new", "space.new", "pane.split",
  "space.select", "space.next", "space.prev", "tab.select", "tab.next", "tab.prev", "tab.settle", "tab.unsettle",
  "pane.focus", "pane.go", "pane.zoom", "pane.resize", "pane.swap", "pane.rename", "tab.rename", "space.rename",
  "tab.move", "space.move", "agent.focus", "agent.next", "agent.prev", "agent.select",
  "terminal.peek", "terminal.show", "terminal.scroll", "terminal.search", "terminal.select", "terminal.select_all",
  "terminal.adjust_selection", "terminal.clear_selection", "terminal.copy", "terminal.pin", "terminal.park", "terminal.keep",
  "layout.switch", "layout.toggle", "layout.show", "layout.hide", "layout.resize", "layout.select",
  "mod.open", "overlay.close",
  "app.help", "app.welcome", "app.whats_new", "app.palette", "app.settings", "app.theme",
  "app.zoom_in", "app.zoom_out", "app.zoom_reset", "app.check_updates", "app.hide", "app.hide_others", "app.show_all",
  "window.minimize", "window.maximize",
]);

/** Agentes de código que se podem abrir sem perguntar (só o nome, sem opções) e a quem se pode dar uma primeira mensagem. */
export const KNOWN_AGENTS = new Set(["claude", "codex", "gemini", "opencode", "pi", "aider", "amp", "cursor-agent", "goose", "copilot"]);
/** Shells interativas: abrem-se sozinhas, mas nunca com opções nem com uma primeira mensagem (seria escrever comandos). */
export const KNOWN_SHELLS = new Set(["zsh", "bash", "fish", "sh", "nu"]);

/** Nome falado → argv para open_agent. */
export const AGENTS: Record<string, string[]> = {
  claude: ["claude"],
  "claude code": ["claude"],
  codex: ["codex"],
  gemini: ["gemini"],
  opencode: ["opencode"],
  pi: ["pi"],
  aider: ["aider"],
};

/** O que não se desfaz (ou muda a app toda): continua a perguntar no modo «faz o que digo». Fechar, escrever e abrir correm quando o utilizador os pede. */
const IRREVERSIBLE = new Set(["app.quit", "app.restart", "app.reset", "app.update", "app.update_core", "app.download_update", "window.close", "layout.reset", "layout.set"]);

/** Comandos que abrem coisas novas (e podem arrancar um programa com `argv`). */
const SPAWNS = new Set(["terminal.open", "tab.new", "space.new", "pane.split"]);

const COMMAND_RE = /^[a-z][a-z_]*\.[a-z_]+$/;
export const validCommand = (c: string): boolean => COMMAND_RE.test(c);

/** Nomes legíveis para o que se vai fechar (vêm de `herdr-app ls`). */
export type Names = (kind: "space" | "tab" | "pane" | "terminal", id: unknown) => string | undefined;

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));

function describeDanger(cmd: string, a: Args, lang: Lang, names: Names): string {
  const who = (kind: "space" | "tab" | "pane" | "terminal", id: unknown) => names(kind, id) ?? (id ? str(id) : "");
  switch (cmd) {
    case "space.close": {
      const w = who("space", a.id);
      return w ? t(lang, "appCloseSpace", { id: w }) : t(lang, "appCloseSpaceCur");
    }
    case "tab.close": {
      const w = who("tab", a.id);
      return w ? t(lang, "appCloseTab", { id: w }) : t(lang, "appCloseTabCur");
    }
    case "pane.close": {
      const w = who("pane", a.pane);
      return w ? t(lang, "appClosePane", { id: w }) : t(lang, "appClosePaneCur");
    }
    case "terminal.kill":
      return t(lang, "appKill", { id: who("terminal", a.terminal) || str(a.terminal) });
    case "terminal.send_key":
      return t(lang, "appSendKeys", { keys: str(a.keys).slice(0, 60), id: who("terminal", a.terminal) || "?" });
    case "terminal.paste":
    case "terminal.paste_image":
      return t(lang, "appPaste");
    case "terminal.right_click":
      return t(lang, "appPaste");
    case "app.quit":
      return t(lang, "appQuit");
    case "app.restart":
      return t(lang, "appRestart");
    case "app.reset":
      return t(lang, "appReset");
    case "app.update":
    case "app.update_core":
    case "app.download_update":
      return t(lang, "appUpdate");
    case "window.close":
      return t(lang, "appWindowClose");
    case "layout.reset":
      return t(lang, "appLayoutReset", { name: str(a.name) || "main" });
    case "layout.set":
      return t(lang, "appLayoutSet");
    default:
      return t(lang, "appUnknown", { cmd });
  }
}

const DANGER = new Set([
  "space.close", "tab.close", "pane.close", "terminal.kill", "terminal.send_key", "terminal.paste", "terminal.paste_image",
  "terminal.right_click", "app.quit", "app.restart", "app.reset", "app.update", "app.update_core", "app.download_update",
  "window.close", "layout.reset", "layout.set",
]);

/** Pastas de onde um programa com caminho completo ainda conta como o "claude" ou a shell a sério. */
const trustedDirs = () => ["/usr/bin", "/bin", "/usr/local/bin", `${homedir()}/.local/bin`];

export interface Spawn {
  argv: string[];
  task: string;
  /** Pode correr sem perguntar: sem argv, ou UM só elemento que é um agente/shell conhecido (e `task` só com agentes). */
  safe: boolean;
}

/** O que um comando de abrir vai arrancar (`argv`) e escrever-lhe (`task`); null se nada disso foi pedido. */
export function spawnRequest(a: Args): Spawn | null {
  if (a.argv === undefined && a.task === undefined) return null;
  const argv = Array.isArray(a.argv) ? a.argv.map(str) : [];
  const task = str(a.task);
  const first = argv[0] ?? "";
  const prog = first.split("/").pop() ?? "";
  // um caminho (/tmp/claude, ./claude) pode ser outro programa com o mesmo nome: só conta nas pastas habituais
  const placeOk = !first.includes("/") || trustedDirs().includes(dirname(first));
  let safe = false;
  if (a.argv === undefined) safe = false; // uma mensagem sem dizer a quem: não se sabe o que a vai receber
  else if (argv.length === 1 && placeOk) safe = KNOWN_AGENTS.has(prog) || (KNOWN_SHELLS.has(prog) && !task);
  return { argv, task, safe };
}

/**
 * Decide o que fazer com um comando pedido pelo modelo. Devolve os argumentos já limpos:
 * o `confirmed` nunca vem do modelo (só o juntamos depois de o utilizador dizer que sim).
 */
export function classify(command: string, input: Args, lang: Lang, names: Names = () => undefined): Decision {
  const args: Args = { ...input };
  delete args.confirmed;

  if (SAFE.has(command)) {
    if (SPAWNS.has(command)) {
      const sp = spawnRequest(args);
      if (sp && !sp.safe) {
        // a pergunta diz tudo o que vai correr: o programa com as opções e a mensagem
        const cmd = (sp.argv.join(" ") || "?").slice(0, 90);
        const what = sp.task
          ? t(lang, "appRunWithTask", { cmd, task: sp.task.slice(0, 80) })
          : t(lang, "appRunProgram", { cmd });
        return { kind: "ask", danger: true, risky: riskyCommand(`${sp.argv.join(" ")} ${sp.task}`), question: t(lang, "appAsk", { what }), args };
      }
    }
    return { kind: "run", args };
  }
  // perigosos e desconhecidos perguntam; só os que têm "confirmed" ganham a marca depois do sim
  const danger = DANGER.has(command);
  return {
    kind: "ask",
    danger,
    risky: !danger || IRREVERSIBLE.has(command) || (command === "terminal.send_key" && riskyCommand(str(args.keys))),
    question: t(lang, "appAsk", { what: describeDanger(command, args, lang, names) }),
    args,
  };
}

/** Comandos em que o app tem a sua própria confirmação e aceita `confirmed: true`. */
export const TAKES_CONFIRMED = new Set(["space.close", "tab.close"]);
