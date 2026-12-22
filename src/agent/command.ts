// Shell commands as the permission rules see them: which program (and subcommand) runs, whether one «always» can
// safely cover it, and how to say it out loud without hiding a part of it.
import { isReadOnlyBash, parseSimple } from "./readonly.js";
import { riskyCommand } from "../risk.js";
import { t, type Lang } from "../i18n.js";
import type { Grant } from "../permissions.js";

/** Programs whose first word says too little: `git add` and `git push` are different permissions. */
const SUBCOMMANDS = new Set([
  "git", "npm", "pnpm", "yarn", "bun", "deno", "docker", "podman", "gh", "cargo", "go", "kubectl", "helm", "terraform",
  "pip", "pip3", "uv", "poetry", "systemctl", "brew", "apt", "apt-get", "make", "ollama", "vercel", "aws", "gcloud",
]);
/** Programs that run whatever they are given: an «always» for them would be an «always» for everything. */
const RUNNERS = new Set([
  "sh", "bash", "zsh", "dash", "fish", "python", "python3", "node", "deno", "bun", "ruby", "perl", "php", "env", "sudo", "doas", "su",
  "xargs", "npx", "pnpx", "bunx", "uvx", "eval", "exec", "command", "nohup", "time", "timeout", "watch", "ssh", "tsx", "find",
]);

const base = (w: string) => w.split("/").pop() || w;

/** «git push», «npm run build», «mkdir»; undefined when an option hides the subcommand (`git -C x push`). */
function nameOf(words: string[]): string | undefined {
  const prog = base(words[0] ?? "");
  if (!prog || prog.includes("=")) return undefined;
  if (!SUBCOMMANDS.has(prog)) return prog;
  const sub = words[1];
  if (!sub) return prog;
  if (sub.startsWith("-")) return undefined;
  return sub === "run" && words[2] && !words[2].startsWith("-") ? `${prog} run ${words[2]}` : `${prog} ${sub}`;
}

const grant = (name: string): Grant => ({ key: `Bash:${name}`, label: name });

/**
 * What an «always» would cover, or undefined when it can only be approved this once (several commands, redirections,
 * substitutions, programs that run other programs). `cd folder && x` and `x 2>&1 | tail` count as x.
 */
export function commandGrant(cmd: string): Grant | undefined {
  const c = cmd
    .trim()
    .replace(/^cd\s+[\w./~-]+\s*&&\s*/, "")
    .replace(/\s+2>(&1|\s*\/dev\/null)(?=\s|$)/g, "");
  const segs = parseSimple(c);
  if (!segs) return undefined;
  if (segs.length > 1 && !(c.includes("|") && !c.includes(";") && isReadOnlyBash(c.slice(c.indexOf("|") + 1)))) return undefined;
  const words = segs[0];
  // `find` only reads unless it is told to act; the acting options are risky and never covered by a rule
  if (RUNNERS.has(base(words[0])) && !(base(words[0]) === "find" && !riskyCommand(c))) return undefined;
  const name = nameOf(words);
  return name ? grant(name) : undefined;
}

const WRAPPERS = /^\s*(?:(?:sudo|doas|env|nohup|time|command|exec|xargs|then|do|else)\s+|(?:ba|z|da)?sh\s+-\w*c\s+|[A-Za-z_]\w*=\S*\s+|["'({!\s]+)/;

/** Every program a command line mentions, to match «never» rules: a rule must also hold inside `a && b`, `$(…)` or `sh -c`. */
export function commandKeys(cmd: string): string[] {
  const keys = new Set<string>();
  for (let seg of cmd.split(/&&|\|\||[;|&\n`]|\$\(|<\(|(?<=\s-\w*c\s+)["']/)) {
    for (let i = 0; i < 8 && WRAPPERS.test(seg); i++) seg = seg.replace(WRAPPERS, "");
    const words = seg.trim().split(/\s+/).map((w) => w.replace(/^["']+|["')}]+$/g, "")).filter(Boolean);
    if (!words.length) continue;
    const prog = base(words[0]);
    keys.add(`Bash:${prog}`);
    if (SUBCOMMANDS.has(prog)) {
      const rest = words.slice(1);
      // git -C folder push: any later word may be the subcommand; refusing too much is the safe side here
      for (const w of rest[0]?.startsWith("-") ? rest : rest.slice(0, 1)) if (/^[\w-]+$/.test(w) && !w.startsWith("-")) keys.add(`Bash:${prog} ${w}`);
      if (rest[0] === "run" && rest[1]) keys.add(`Bash:${prog} run ${rest[1]}`);
    }
  }
  return [...keys];
}

/** Text that is safe to show and to speak: no escape sequences or control characters. */
export const plain = (s: string): string => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();

const SPOKEN = 80;
const cut = (s: string, n = SPOKEN) => (s.length > n ? s.slice(0, n) + "…" : s);

/** The part that makes a command risky, on its own. */
function riskyPart(cmd: string): string | undefined {
  if (!riskyCommand(cmd)) return undefined;
  const parts = cmd.split(/&&|\|\||[;\n]/).map((s) => s.trim()).filter(Boolean);
  return parts.find((p) => riskyCommand(p)) ?? cmd.replace(/\s+/g, " ");
}

/** The spoken question, plus the whole command for the screen when the question cannot hold all of it. */
export function commandQuestion(raw: string, lang: Lang): { question: string; detail?: string } {
  const cmd = plain(raw);
  const lines = cmd.split("\n").map((l) => l.trim()).filter(Boolean);
  const first = lines[0] ?? "";
  if (lines.length <= 1 && first.length <= SPOKEN) return { question: t(lang, "permBash", { cmd: first }) };
  const risk = riskyPart(cmd);
  const start = cut(first, risk && !cut(first).includes(risk) ? 40 : SPOKEN);
  const question = risk && !start.includes(risk) ? t(lang, "permBashRisk", { cmd: start, risk: cut(risk) }) : t(lang, "permBashLong", { cmd: start });
  return { question, detail: cmd };
}
