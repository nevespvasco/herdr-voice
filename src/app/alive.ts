// Quits with the Herdr app: an hv that the app started in the background has no window of its own, so nobody would
// see that it stayed behind after the app closed.
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

export const appSocket = (): string => join(process.env.HERDR_APP_HOME || join(homedir(), ".config/herdr-app"), "herdr-app.sock");

/** False only when nobody is listening; anything else (busy, slow) counts as open. */
export function appOpen(path = appSocket()): Promise<boolean> {
  return new Promise((done) => {
    const s = connect(path);
    const end = (open: boolean) => {
      s.destroy();
      done(open);
    };
    s.setTimeout(2000, () => end(true));
    s.once("connect", () => end(true));
    s.once("error", (e: NodeJS.ErrnoException) => end(e.code !== "ECONNREFUSED" && e.code !== "ENOENT"));
  });
}

/**
 * Calls `closed` once the app has been gone for `graceMs` in a row (restarting it takes a few seconds).
 * An app that was never open does not count. Returns the function that stops watching.
 */
export function watchApp(closed: () => void, o: { path?: string; everyMs?: number; graceMs?: number } = {}): () => void {
  const { path = appSocket(), everyMs = 2000, graceMs = 10_000 } = o;
  let seen = false;
  let misses = 0;
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  const check = async () => {
    const open = await appOpen(path);
    if (stopped) return;
    if (open) {
      seen = true;
      misses = 0;
    } else if (seen && ++misses * everyMs > graceMs) {
      stopped = true;
      return closed();
    }
    timer = setTimeout(check, everyMs);
    timer.unref?.();
  };
  void check();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
