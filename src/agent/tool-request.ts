// What a tool use by the agent turns into: runs without asking, or a permission question (with its tool and risk).
// canUseTool (the real SDK) and the fake agent in the tests both go through here, so the composition is tested once.
import { isAppTool } from "../app/mcp.js";
import { riskyTool } from "../risk.js";
import type { Lang } from "../i18n.js";
import type { PermRequest } from "../permissions.js";
import { commandGrant, commandKeys, commandQuestion } from "./command.js";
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

/** What «always» would cover; undefined when this can only be approved once (compound commands, `bash -c`…). */
export function grantOf(tool: string, input: Record<string, unknown>): { key: string; label: string } | undefined {
  if (tool === "Bash") return commandGrant(String(input.command ?? ""));
  return { key: tool, label: tool.replace(/^mcp__/, "").replace(/__/g, " ") };
}

export function toolRequest(tool: string, input: Record<string, unknown>, ctx: ToolRequestCtx): { allow: true } | (PermRequest & { question: string }) {
  if (ctx.app && isAppTool(tool)) return { allow: true };
  if (ctx.readOnlyAuto && isReadOnly(tool, input, { cwd: ctx.cwd })) return { allow: true };
  const grant = grantOf(tool, input);
  const risky = riskyTool(tool, input);
  if (tool !== "Bash") return { question: describePermission(tool, input, ctx.lang, ctx.cwd), grant, risky };
  const command = String(input.command ?? "");
  return { ...commandQuestion(command, ctx.lang), grant, denyKeys: commandKeys(command), risky, tool: true };
}
