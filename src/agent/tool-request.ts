// What a tool use by the agent turns into: runs without asking, or a permission question (with its tool and risk).
// canUseTool (the real SDK) and the fake agent in the tests both go through here, so the composition is tested once.
import { isAppTool } from "../app/mcp.js";
import { riskyTool } from "../risk.js";
import type { Lang } from "../i18n.js";
import type { PermRequest } from "../permissions.js";
import { describePermission } from "./narrator.js";
import { isReadOnly } from "./readonly.js";

export interface ToolRequestCtx {
  cwd: string;
  lang: Lang;
  /** reading (Read, ls, find, git status…) runs without asking */
  readOnlyAuto: boolean;
  /** the Herdr app tools exist: their own policy (app/policy.ts) asks only what it must */
  app: boolean;
}

export function grantOf(tool: string, input: Record<string, unknown>): { key: string; label: string } {
  if (tool === "Bash") {
    const w = String(input.command ?? "").trim().split(/\s+/)[0] || "?";
    return { key: `Bash:${w}`, label: w };
  }
  return { key: tool, label: tool.replace(/^mcp__/, "").replace(/__/g, " ") };
}

export function toolRequest(tool: string, input: Record<string, unknown>, ctx: ToolRequestCtx): { allow: true } | (PermRequest & { question: string }) {
  if (ctx.app && isAppTool(tool)) return { allow: true };
  if (ctx.readOnlyAuto && isReadOnly(tool, input, { cwd: ctx.cwd })) return { allow: true };
  return { question: describePermission(tool, input, ctx.lang), grant: grantOf(tool, input), risky: riskyTool(tool, input) };
}
