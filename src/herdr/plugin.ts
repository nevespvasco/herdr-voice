// hv as a plugin of the terminal Herdr (herdr-plugin.toml). Herdr runs plugin commands in the plugin's own folder and
// says in HERDR_PLUGIN_* where you really were.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

export const PLUGIN_ACTIONS = ["voice", "stop", "mute", "narrate", "repeat", "new"];
/** Must match `id` in [[panes]] of herdr-plugin.toml. */
const PANE = "hv";

/**
 * The folder of the pane you were in when hv was opened as a plugin pane; undefined when hv was started any other way.
 * Null when that folder is gone: hv must not start then, because it would work in the plugin's own folder, which
 * Herdr replaces on every update.
 */
export function pluginCwd(env: NodeJS.ProcessEnv = process.env): string | null | undefined {
  if (env.HERDR_PLUGIN_ENTRYPOINT_ID !== PANE) return undefined;
  try {
    const c = JSON.parse(env.HERDR_PLUGIN_CONTEXT_JSON ?? "{}");
    return [c.focused_pane_cwd, c.workspace_cwd].find((d) => typeof d === "string" && d && existsSync(d)) ?? null;
  } catch {
    return null;
  }
}

const herdr = (args: string[]): string => execFileSync(process.env.HERDR_BIN_PATH || "herdr", args, { encoding: "utf8", timeout: 5000 });

export function openPane(): void {
  herdr(["plugin", "pane", "open", "--plugin", process.env.HERDR_PLUGIN_ID || "nevespvasco.hv", "--entrypoint", PANE]);
}

/** An action has no window: what went wrong shows as a Herdr notification (if the person has them on). */
export function notify(text: string): void {
  try {
    herdr(["notification", "show", "hv", "--body", text.slice(0, 200)]);
  } catch {
    /* it is in the plugin log too */
  }
}
