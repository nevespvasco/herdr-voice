// Liga o AppRunner ao Agent SDK como servidor MCP em processo (`mcp__herdr__*`).
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { AppResult, AppRunner } from "./tools.js";

export const APP_TOOLS = ["app_state", "app_commands", "app_run", "open_terminal", "open_agent", "terminal_send", "terminal_read", "talk_to_terminal"] as const;
const APP_TOOL_NAMES: string[] = APP_TOOLS.map((n) => `mcp__herdr__${n}`);

/**
 * Estas ferramentas aprovam-se no canUseTool sem perguntar ao utilizador: quem pergunta (por voz) é o policy.ts,
 * só quando o comando o merece. (Em `allowedTools` o SDK avisa no stderr que o canUseTool fica sombreado.)
 */
export const isAppTool = (tool: string): boolean => APP_TOOL_NAMES.includes(tool);

const reply = (r: AppResult) => ({ content: [{ type: "text" as const, text: r.text }], isError: !r.ok });
const where = z.enum(["tab", "pane", "space"]).optional();

export function appMcpServer(r: AppRunner) {
  return createSdkMcpServer({
    name: "herdr",
    version: "1.0.0",
    tools: [
      tool("app_state", "What is open in the Herdr app: spaces, tabs, terminals and agents (JSON).", {}, async () => reply(await r.state())),
      tool("app_commands", "List every command the Herdr app understands, with its arguments.", {}, async () => reply(await r.commands())),
      tool(
        "app_run",
        "Run any Herdr app command, e.g. command 'tab.select' with args {id}. Commands that close or delete things ask the user by voice first.",
        { command: z.string().describe("name like tab.new, see app_commands"), args: z.record(z.string(), z.unknown()).optional() },
        async ({ command, args }) => reply(await r.run(command, args as Record<string, unknown> | undefined)),
      ),
      tool(
        "open_terminal",
        "Open a new terminal: in a new tab (default), a pane next to the current one, or a new space.",
        { where, folder: z.string().optional().describe("start folder; default: the project folder") },
        async (a) => reply(await r.openTerminal(a)),
      ),
      tool(
        "open_agent",
        "Open a coding agent (default: Claude Code) in a new tab, pane or space, optionally with a first message (task).",
        {
          agent: z.string().optional().describe("claude (default), codex, gemini, opencode, pi, aider"),
          where,
          folder: z.string().optional(),
          task: z.string().optional().describe("first message for the agent (tab and space only)"),
        },
        async (a) => reply(await r.openAgent(a)),
      ),
      tool(
        "terminal_send",
        "Type text into a terminal that is ALREADY open (e.g. a message to a Claude Code tab) and press Enter. Use the terminal id from app_state (like t7). Always asks the user by voice first.",
        { terminal: z.string().describe("terminal id from app_state, e.g. t7"), text: z.string().describe("exact text to type") },
        async ({ terminal, text }) => reply(await r.sendText(terminal, text)),
      ),
      tool(
        "talk_to_terminal",
        "Switch to DIRECT MODE: everything the user says next goes straight to that terminal (e.g. a Claude Code tab you opened) and its answers are read aloud, until the user says back. Asks the user once. Use when the user wants to talk with that terminal. Leave terminal empty for the one you opened last.",
        { terminal: z.string().optional().describe("name or id of the terminal (docs, t3); empty = the last one opened") },
        async ({ terminal }) => reply(await r.talkTo(terminal ?? "")),
      ),
      tool(
        "terminal_read",
        "Read what a terminal currently shows (its screen and recent history).",
        { terminal: z.string().describe("terminal id from app_state, e.g. t7") },
        async ({ terminal }) => reply(await r.readTerminal(terminal)),
      ),
    ],
  });
}
