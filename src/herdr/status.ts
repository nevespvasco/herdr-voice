// Estado do hv no herdr. Dois mundos:
//  - herdr da consola (HERDR_ENV=1): `herdr pane report-agent`, o mecanismo documentado.
//  - app Herdr / herdr-core (HC_TERMINAL_ID): OSC 7501 escrito no próprio terminal,
//    `ESC ] 7501 ; state=…:app=hv[:kind=permission] BEL`.
// Fora dos dois não faz nada. Falhas são ignoradas.
import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { State } from "../fsm.js";

type HerdrState = "idle" | "working" | "blocked";

const inHerdrCore = () => !!process.env.HC_TERMINAL_ID;

const inHerdr = () =>
  process.env.HERDR_ENV === "1" && !!process.env.HERDR_PANE_ID && !!process.env.HERDR_BIN_PATH;

export function herdrStateFor(s: State): HerdrState {
  if (s === "awaiting_permission") return "blocked";
  if (s === "thinking" || s === "working" || s === "speaking") return "working";
  return "idle";
}

function onPath(cmd: string): boolean {
  try {
    execFileSync("sh", ["-c", `command -v ${cmd}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export class HerdrStatus {
  readonly enabled = inHerdr();
  private last?: string;
  private inflight = false;
  private queued?: string[];
  private resumable = onPath("hv");
  sessionId = "";

  private lastOsc?: string;
  private wasBusy = false;

  /** OSC 7501 para a app Herdr. "done" no fim de um turno; a app passa-o a idle quando olhas. */
  private osc(s: State): void {
    if (!inHerdrCore() || !process.stdout.isTTY) return;
    const busy = s === "thinking" || s === "working" || s === "speaking";
    let rec: string;
    if (s === "awaiting_permission") rec = "state=blocked:app=hv:kind=permission";
    else if (busy) rec = "state=working:app=hv";
    else rec = this.wasBusy ? "state=done:app=hv" : "state=idle:app=hv";
    if (s !== "listening") this.wasBusy = busy || s === "awaiting_permission";
    if (s === "listening") return; // ouvir não muda o estado do agente
    if (rec === this.lastOsc) return;
    this.lastOsc = rec;
    process.stdout.write(`\x1b]7501;${rec}\x07`);
  }

  report(s: State, message?: string): void {
    this.osc(s);
    if (!this.enabled) return;
    const state = herdrStateFor(s);
    const key = `${state}|${message ?? ""}|${this.sessionId}`;
    if (key === this.last) return;
    this.last = key;
    const args = [
      "pane",
      "report-agent",
      process.env.HERDR_PANE_ID!,
      "--source",
      "hv",
      "--agent",
      "hv",
      "--state",
      state,
      "--seq",
      String(Date.now()),
    ];
    if (message) args.push("--message", message.replace(/'/g, "’").slice(0, 200));
    if (this.sessionId) {
      args.push("--agent-session-id", this.sessionId);
      if (this.resumable) args.push("--", "hv", "--resume", this.sessionId);
    }
    this.run(args);
  }

  release(): void {
    if (!this.enabled) return;
    try {
      execFileSync(
        process.env.HERDR_BIN_PATH!,
        ["pane", "release-agent", process.env.HERDR_PANE_ID!, "--source", "hv", "--agent", "hv", "--seq", String(Date.now())],
        { stdio: "ignore", timeout: 1500 },
      );
    } catch {
      /* ignora */
    }
  }

  /** Só manda o último estado; descarta os intermédios enquanto há um relatório em curso. */
  private run(args: string[]): void {
    if (this.inflight) {
      this.queued = args;
      return;
    }
    this.inflight = true;
    execFile(process.env.HERDR_BIN_PATH!, args, { timeout: 2000 }, () => {
      this.inflight = false;
      const next = this.queued;
      this.queued = undefined;
      if (next) this.run(next);
    });
  }
}

/** Abre a sessão no TUI normal do Claude Code num pane novo (ou devolve o comando, fora do herdr). */
export function openResumeTui(sessionId: string, cwd: string): string {
  const cmd = `claude --resume ${sessionId}`;
  if (!inHerdr() && inHerdrCore()) {
    try {
      const app = [join(homedir(), ".local/bin/herdr-app")].find((f) => existsSync(f)) ?? "herdr-app";
      execFileSync(
        app,
        ["do", "pane.split", JSON.stringify({ direction: "right", argv: ["claude", "--resume", sessionId] })],
        { stdio: "ignore", timeout: 4000 },
      );
      return `Aberto num pane à direita: ${cmd}`;
    } catch (e) {
      return `Falhou abrir o pane na app (${(e as Error).message}). Corre: ${cmd}`;
    }
  }
  if (!inHerdr()) return `Corre noutro terminal: cd ${cwd} && ${cmd}`;
  const bin = process.env.HERDR_BIN_PATH!;
  try {
    const out = execFileSync(
      bin,
      ["pane", "split", process.env.HERDR_PANE_ID!, "--direction", "right", "--cwd", cwd],
      { encoding: "utf8", timeout: 3000 },
    );
    const id = findPaneId(out);
    if (!id) return `Pane criado, mas não consegui ler o id. Corre lá: ${cmd}`;
    execFileSync(bin, ["pane", "run", id, cmd], { stdio: "ignore", timeout: 3000 });
    return `Aberto no pane ${id}: ${cmd}`;
  } catch (e) {
    return `Falhou abrir o pane (${(e as Error).message}). Corre: ${cmd}`;
  }
}

function findPaneId(out: string): string | undefined {
  try {
    const j = JSON.parse(out);
    const id = j?.result?.pane?.pane_id ?? j?.pane?.pane_id ?? j?.pane_id ?? j?.id ?? j?.result?.pane_id;
    if (id) return String(id);
  } catch {
    /* não é JSON */
  }
  return out.match(/\b(p_[\w-]+|[\w-]*pane[\w-]*\d+)\b/)?.[1] ?? out.trim().split(/\s+/).pop();
}
