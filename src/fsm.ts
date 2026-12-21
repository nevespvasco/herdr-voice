// Máquina de estados explícita da conversa: decide quem fala e quando.

export type State =
  | "idle" // à espera que fales
  | "listening" // VAD detetou fala
  | "thinking" // mensagem enviada, sem texto ainda
  | "speaking" // TTS a tocar a resposta
  | "working" // agente a usar ferramentas, narração ativa
  | "awaiting_permission"; // pergunta feita, à espera de sim/não

export const TURN_STATES: readonly State[] = ["thinking", "speaking", "working", "awaiting_permission"];

const ALLOWED: Record<State, readonly State[]> = {
  idle: ["listening", "thinking", "speaking", "working", "awaiting_permission"],
  listening: ["idle", "thinking", "awaiting_permission", "working", "speaking"],
  thinking: ["listening", "speaking", "working", "awaiting_permission", "idle"],
  speaking: ["listening", "working", "awaiting_permission", "idle", "thinking"],
  working: ["listening", "speaking", "awaiting_permission", "idle", "thinking"],
  awaiting_permission: ["listening", "working", "speaking", "thinking", "idle"],
};

export class Fsm {
  private s: State = "idle";
  private listeners: ((to: State, from: State) => void)[] = [];

  get state(): State {
    return this.s;
  }

  is(...states: State[]): boolean {
    return states.includes(this.s);
  }

  inTurn(): boolean {
    return TURN_STATES.includes(this.s);
  }

  can(to: State): boolean {
    return to === this.s || ALLOWED[this.s].includes(to);
  }

  /** Transita; devolve false (e não muda) se a transição não for válida. */
  go(to: State): boolean {
    if (to === this.s) return true;
    if (!ALLOWED[this.s].includes(to)) return false;
    const from = this.s;
    this.s = to;
    for (const l of this.listeners) l(to, from);
    return true;
  }

  onChange(l: (to: State, from: State) => void): void {
    this.listeners.push(l);
  }
}
