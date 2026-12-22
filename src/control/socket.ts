// Socket Unix local para comandos: `hv ctl mute`, etc. Protocolo: uma linha JSON por pedido e resposta.
import { existsSync, unlinkSync } from "node:fs";
import { createConnection, createServer, type Server } from "node:net";
import { join } from "node:path";

export const COMMANDS = ["voice", "mute", "stop", "narrate", "repeat", "language", "direct", "resume-tui", "status", "yes", "no", "say", "allow", "quit", "model", "new", "speed", "volume"] as const;
export type Command = (typeof COMMANDS)[number];

export function socketPath(): string {
  if (process.env.HV_SOCK) return process.env.HV_SOCK;
  const dir = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 0}`;
  return join(dir, "hv.sock");
}

export type Handler = (cmd: Command, arg: string) => Promise<string> | string;

export function serve(handler: Handler, path = socketPath()): Promise<Server> {
  return new Promise((resolve, reject) => {
    const start = () => {
      const srv = createServer((c) => {
        let buf = "";
        c.on("data", async (d) => {
          buf += d;
          const nl = buf.indexOf("\n");
          if (nl < 0) return;
          const line = buf.slice(0, nl);
          buf = "";
          try {
            const { cmd, arg } = JSON.parse(line);
            if (!COMMANDS.includes(cmd)) throw new Error(`comando desconhecido: ${cmd}`);
            c.end(JSON.stringify({ ok: true, msg: await handler(cmd, String(arg ?? "")) }) + "\n");
          } catch (e) {
            c.end(JSON.stringify({ ok: false, msg: (e as Error).message }) + "\n");
          }
        });
        c.on("error", () => undefined);
      });
      srv.once("error", reject);
      srv.listen(path, () => resolve(srv));
    };
    if (!existsSync(path)) return start();
    // há um socket: se ninguém responde, é de um hv que morreu
    const probe = createConnection(path);
    probe.once("connect", () => {
      probe.destroy();
      reject(new Error(`já há um hv a correr (${path})`));
    });
    probe.once("error", () => {
      try {
        unlinkSync(path);
      } catch {
        /* ignora */
      }
      start();
    });
  });
}

/** Ninguém responde no socket: o hv não está a correr. */
export class NotRunning extends Error {}

export function send(cmd: string, arg = "", path = socketPath()): Promise<{ ok: boolean; msg: string }> {
  return new Promise((resolve, reject) => {
    const c = createConnection(path);
    let buf = "";
    c.on("connect", () => c.write(JSON.stringify({ cmd, arg }) + "\n"));
    c.on("data", (d) => (buf += d));
    c.on("end", () => {
      try {
        resolve(JSON.parse(buf));
      } catch {
        reject(new Error("resposta inválida do hv"));
      }
    });
    c.on("error", (e: NodeJS.ErrnoException) =>
      reject(
        e.code === "ECONNREFUSED" || e.code === "ENOENT"
          ? new NotRunning("O hv não está a correr. Abre um terminal e corre: hv")
          : new Error(`Não consegui falar com o hv (${e.message})`),
      ),
    );
  });
}
