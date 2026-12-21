// Frases curtas para a narração das ferramentas da app Herdr (mcp__herdr__*).
import { t, type Lang } from "../i18n.js";

const WHERE: Record<string, "whereTab" | "wherePane" | "whereSpace"> = { tab: "whereTab", pane: "wherePane", space: "whereSpace" };

export function describeAppTool(tool: string, input: any, lang: Lang): string | null {
  switch (tool) {
    case "app_state":
    case "app_commands":
      return t(lang, "progAppState");
    case "terminal_send":
      return t(lang, "progSendText");
    case "talk_to_terminal":
      return t(lang, "progTalkTo");
    case "terminal_read":
      return t(lang, "progReadTerminal");
    case "open_terminal":
      return t(lang, "progOpenTerminal");
    case "open_agent": {
      const agent = String(input?.agent ?? "claude");
      return t(lang, "progOpenAgent", { agent: agent === "claude" ? "Claude Code" : agent, where: t(lang, WHERE[String(input?.where ?? "tab")] ?? "whereTab") });
    }
    case "app_run":
      return t(lang, "progAppCommand");
    default:
      return null;
  }
}
