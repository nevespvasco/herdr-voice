// O que, mesmo no modo «faz o que digo», continua a pedir confirmação: o irreversível ou o que sai da máquina.
// É uma lista do que perguntar (não uma fronteira de segurança): o resto corre porque foi o utilizador a pedir.

const RISKY_TEXT: RegExp[] = [
  /\brm\s+(-\S*\s+)*(-\S*[rf]\S*|--recursive|--force)\b/, // rm -r, rm -f, rm -rf
  /\brm\s+(\S+\s+)*(\/|~|\$HOME|\*)(\s|$)/, // rm na raiz, na home ou com *
  /\b(sudo|doas|su\s+-)\b/,
  /\b(mkfs|fdisk|parted|wipefs|shred|dd\s+if=)/,
  />\s*\/dev\/(sd|nvme|disk)/,
  /\bgit\s+push\b[^\n;|&]*(--force|-f\b|--delete|\s:\S)/,
  /\bgit\s+(reset\s+--hard|clean\s+-\S*f|checkout\s+--\s+\.|branch\s+-D|stash\s+(drop|clear))/,
  /\b(chmod|chown)\s+(-\S*R|--recursive)/,
  /\b(shutdown|reboot|poweroff|halt|init\s+0)\b/,
  /\b(kill|pkill|killall)\s+-9\b/,
  /\b(curl|wget)\b[^\n]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/,
  /\b(drop\s+(table|database|schema)|truncate\s+table)\b/i,
  /:\(\)\s*\{/,
];

/** Um comando de shell (ou texto escrito num terminal) que não se corre sem perguntar. */
export function riskyCommand(text: string): boolean {
  return RISKY_TEXT.some((re) => re.test(text));
}

/** Verbos de ferramentas externas (MCP) que enviam, publicam ou apagam fora desta máquina. */
const EXTERNAL_VERB = /(send|post|publish|delete|remove|destroy|email|mail|message|reply|pay|transfer|purchase|buy|merge|deploy|share|invite|archive)/i;

const SYSTEM_PATH = /^(\/etc|\/usr|\/bin|\/sbin|\/boot|\/sys|\/proc|\/var\/lib)\b|\/\.ssh\/|\/\.gnupg\/|\/\.config\/(systemd|autostart)\//;

/** Uma ferramenta do agente que continua a perguntar no modo «faz o que digo». */
export function riskyTool(tool: string, input: Record<string, unknown>): boolean {
  if (tool === "Bash") return riskyCommand(String(input.command ?? ""));
  if (tool === "Write" || tool === "Edit" || tool === "MultiEdit" || tool === "NotebookEdit") {
    const p = String(input.file_path ?? input.notebook_path ?? "");
    return SYSTEM_PATH.test(p.replace(/^~/, process.env.HOME ?? "~"));
  }
  if (tool.startsWith("mcp__herdr__")) return false; // a app Herdr tem a sua própria lista (app/policy.ts)
  if (tool.startsWith("mcp__")) return EXTERNAL_VERB.test(tool.split("__").slice(2).join("_"));
  if (tool === "WebFetch" || tool === "WebSearch" || tool === "Task" || tool === "Agent") return false;
  return false;
}
