// PermissionGate: the one place that decides «may this run without asking?» and keeps the questions waiting for an answer.
// Hv only presents what the gate emits (speaks the question, moves the FSM, writes the log).
import { EventEmitter } from "node:events";
import { classifyAnswer } from "./speech/intent.js";
import type { Lang } from "./i18n.js";

export type PermMode = "ask" | "do" | "auto";
export interface Grant {
  key: string;
  label: string;
}
export interface PermRequest {
  question: string;
  /** the agent tool an «always»/«never» applies to (Herdr app questions have none) */
  grant?: Grant;
  /** irreversible or leaves the machine: still asks in «do» mode (default true) */
  risky?: boolean;
  /** what a «never» rule must match, when it is more than `grant` (every program in a compound command) */
  denyKeys?: string[];
  /** an agent tool even without a `grant`: «always» approves it, but only this time */
  tool?: boolean;
  /** everything the question refers to, for the screen, when it is too long to say */
  detail?: string;
}
/** Why a question stopped waiting: the user answered, it was cancelled (stop, abort), or a rule/mode now decides it. */
export type Reason = "user" | "cancel" | "rule" | "mode";
export interface Resolved {
  req: PermRequest;
  ok: boolean;
  reason: Reason;
  via: string;
  scope?: "tool" | "all";
}
/** What a heard sentence did to the question in progress. */
export type Heard =
  | { kind: "answered"; ok: boolean; cancel: boolean }
  | { kind: "hold"; question: string } // a long sentence without yes/no: keep it for later and ask again
  | { kind: "unclear" } // say «didn't understand»
  | { kind: "not_a_tool" } // «always» to a question that is not about a tool
  | { kind: "none" }; // no question in progress

/** Sentences this long that are neither yes nor no are held, not counted as an answer. */
export const HOLD_WORDS = 4;

interface Waiting {
  req: PermRequest;
  resolve: (ok: boolean) => void;
}

/**
 * Events:
 * - `asking` (req): a question becomes the one in progress (present it)
 * - `resolved` (Resolved): the question in progress stopped waiting (before the next one is asked)
 * - `settled` (Resolved): after that, once the queue was handled (the next question, if any, is already asked)
 * - `decided` (req, ok, via): a question was answered by a rule or the mode, without asking
 * - `mode` (mode, via, quiet): the mode changed
 * - `remembered` (grant, ok): an «always»/«never» rule was added
 * - `once` (req, ok): the answer was «always»/«never», but it only holds for this question
 */
export class PermissionGate extends EventEmitter {
  private _mode: PermMode;
  private allow = new Map<string, string>();
  private deny = new Map<string, string>();
  private active?: Waiting;
  private queue: Waiting[] = [];
  private unclear = 0;

  constructor(mode: PermMode = "ask") {
    super();
    this._mode = mode;
  }

  get mode(): PermMode {
    return this._mode;
  }
  /** The question in progress. */
  get pending(): PermRequest | undefined {
    return this.active?.req;
  }
  /** Anything still waiting (in progress or queued). */
  get busy(): boolean {
    return !!this.active || this.queue.length > 0;
  }

  private denied(req: PermRequest): boolean {
    return (!!req.grant && this.deny.has(req.grant.key)) || !!req.denyKeys?.some((k) => this.deny.has(k));
  }

  /** «Always» covers a tool, never something risky: `git push` accepted once and for all is not `git push --force`. */
  private allowed(req: PermRequest): boolean {
    return !!req.grant && req.risky !== true && this.allow.has(req.grant.key);
  }

  /** The rule, in one place: «never» wins, then auto, then «always», then «do» for what is not risky; otherwise ask. */
  decide(req: PermRequest): boolean | undefined {
    if (this.denied(req)) return false;
    if (this._mode === "auto") return true;
    if (this.allowed(req)) return true;
    if (this._mode === "do" && req.risky === false) return true;
    return undefined;
  }

  private viaOf(req: PermRequest): string {
    if (this.denied(req)) return "nunca";
    if (this.allowed(req)) return "sempre";
    return this._mode === "auto" ? "modo automático" : "faz o que digo";
  }

  ask(req: PermRequest, signal?: AbortSignal): Promise<boolean> {
    const verdict = this.decide(req);
    if (verdict !== undefined) {
      this.emit("decided", req, verdict, this.viaOf(req));
      return Promise.resolve(verdict);
    }
    return new Promise((resolve) => {
      const w: Waiting = { req, resolve };
      if (this.active) this.queue.push(w);
      else this.activate(w);
      signal?.addEventListener("abort", () => this.cancel(w), { once: true });
    });
  }

  private activate(w: Waiting): void {
    this.active = w;
    this.unclear = 0;
    this.emit("asking", w.req);
  }

  private cancel(w: Waiting): void {
    if (this.active === w) this.resolveActive(false, "cancel", "abortado");
    else {
      const i = this.queue.indexOf(w);
      if (i >= 0) this.queue.splice(i, 1);
      w.resolve(false);
    }
  }

  /** Resolve the question in progress; queued ones that a rule now decides go too, then the next is asked. */
  private resolveActive(ok: boolean, reason: Reason, via: string, scope?: "tool" | "all"): void {
    const w = this.active;
    if (!w) return;
    this.active = undefined;
    if (scope === "all" && ok) this.setMode("auto", via);
    else if (scope === "tool" && w.req.grant && !(ok && w.req.risky === true)) this.remember(w.req.grant, ok);
    else if (scope === "tool") this.emit("once", w.req, ok);
    w.resolve(ok);
    const r: Resolved = { req: w.req, ok, reason, via, scope };
    this.emit("resolved", r);
    this.drain();
    this.emit("settled", r);
  }

  private remember(grant: Grant, ok: boolean): void {
    (ok ? this.allow : this.deny).set(grant.key, grant.label);
    (ok ? this.deny : this.allow).delete(grant.key);
    this.emit("remembered", grant, ok);
  }

  /** Queued questions that the current rules decide resolve now; then the next one is asked. */
  private drain(): void {
    const keep: Waiting[] = [];
    for (const w of this.queue.splice(0)) {
      const v = this.decide(w.req);
      if (v === undefined) keep.push(w);
      else {
        this.emit("decided", w.req, v, this.viaOf(w.req));
        w.resolve(v);
      }
    }
    this.queue.push(...keep);
    if (!this.active) {
      const next = this.queue.shift();
      if (next) this.activate(next);
    }
  }

  /** A yes/no from a button, a key or `hv ctl`. `scope`: «always/never» for this tool, or «accept everything». */
  answer(ok: boolean, via: string, scope?: "tool" | "all"): boolean {
    if (!this.active) return false;
    this.resolveActive(ok, "user", via, scope);
    return true;
  }

  /** A sentence heard while a question is in progress. */
  hear(text: string, lang: Lang, via = "voz"): Heard {
    const w = this.active;
    if (!w) return { kind: "none" };
    const a = classifyAnswer(text, lang);
    if ((a === "yes_always" || a === "no_always") && !w.req.grant && !w.req.tool) return { kind: "not_a_tool" };
    if (a === "unclear" && text.trim().split(/\s+/).length >= HOLD_WORDS) return { kind: "hold", question: w.req.question };
    if (a === "unclear" && ++this.unclear < 3) return { kind: "unclear" };
    const ok = a === "yes" || a === "yes_always" || a === "yes_all";
    const cancel = a === "cancel";
    const scope = a === "yes_always" || a === "no_always" ? "tool" : a === "yes_all" ? "all" : undefined;
    this.resolveActive(ok, cancel ? "cancel" : "user", via, scope);
    return { kind: "answered", ok, cancel };
  }

  /** Changes the mode; what the new mode decides (and no «never» forbids) resolves at once. Returns false if it was already that mode. */
  setMode(mode: PermMode, via = "outro", quiet = false): boolean {
    if (this._mode === mode) return false;
    this._mode = mode;
    this.emit("mode", mode, via, quiet);
    if (this.active) {
      const v = this.decide(this.active.req);
      if (v !== undefined) {
        this.resolveActive(v, "mode", mode === "do" ? "faz o que digo" : mode === "auto" ? "modo automático" : via);
        return true;
      }
    }
    this.drain();
    return true;
  }

  /** Stop: everything waiting is refused. */
  cancelAll(via = "parar"): void {
    for (const w of this.queue.splice(0)) w.resolve(false);
    if (this.active) this.resolveActive(false, "cancel", via);
  }

  /** Forget every «always»/«never» rule. */
  clearRules(): void {
    this.allow.clear();
    this.deny.clear();
  }

  /** Mode and rules, for `hv ctl allow`. */
  rules(): string[] {
    return [
      ...(this._mode === "auto" ? ["tudo"] : this._mode === "do" ? ["faz o que digo"] : []),
      ...[...this.allow.values()].map((x) => `+${x}`),
      ...[...this.deny.values()].map((x) => `-${x}`),
    ];
  }
}
