// Que saída de áudio o hv usa e se vale a pena avisar. Sem isto, o pw-play "toca" com sucesso numa
// saída digital sem nada ligado (IEC958/HDMI) e ninguém ouve.
import { EventEmitter } from "node:events";
import { defaultNode, listAudioNodes, readSinks, type AudioNode } from "./devices.js";

export type SinkKind = "digital" | "bluetooth" | "other";

export interface Output {
  /** node.name do sink onde a voz toca ("" = o que o sistema tiver por omissão, a seguir mudanças). */
  target: string;
  /** o sink que vai mesmo tocar */
  name: string;
  desc: string;
  kind: SinkKind;
}

export const sinkKind = (n: { name: string; description?: string }): SinkKind => {
  const s = `${n.name} ${n.description ?? ""}`;
  if (/iec958|hdmi|displayport|spdif|digital/i.test(s)) return "digital";
  if (/bluez|bluetooth/i.test(s)) return "bluetooth";
  return "other";
};

/**
 * `setting`: "" ou "auto" (evita saídas digitais quando há outra), "default" (o do sistema, sem mexer)
 * ou o node.name de um sink. Função pura, para testar com listas simuladas.
 */
export function chooseOutput(sinks: AudioNode[], defaultName: string, setting = ""): Output {
  const byName = (n: string) => sinks.find((s) => s.name === n);
  const mk = (n: AudioNode | undefined, name: string, target: string): Output => ({
    target,
    name,
    desc: n?.description || name || "?",
    kind: sinkKind({ name, description: n?.description }),
  });
  const s = setting.trim();
  if (s && s !== "auto" && s !== "default") {
    const n = byName(s);
    return mk(n, s, s);
  }
  const def = byName(defaultName);
  if (s === "default" || !sinks.length) return mk(def, defaultName, "");
  if (def && sinkKind(def) !== "digital") return mk(def, defaultName, "");
  // o por omissão é digital (ou desconhecido): prefere Bluetooth, depois qualquer outro não digital
  const alt = sinks.find((x) => sinkKind(x) === "bluetooth") ?? sinks.find((x) => sinkKind(x) === "other");
  if (alt) return mk(alt, alt.name, alt.name);
  return mk(def, defaultName, "");
}

export interface OutputDeps {
  list?: () => AudioNode[];
  def?: () => string;
  /** leitura periódica, sem bloquear */
  read?: () => Promise<{ sinks: AudioNode[]; def: string }>;
}

/** Vigia a saída de 5 em 5 s e avisa quando muda (os auscultadores ligam ou desligam). */
export class OutputWatcher extends EventEmitter {
  current: Output;
  private timer?: ReturnType<typeof setInterval>;
  private list: () => AudioNode[];
  private def: () => string;
  private read: () => Promise<{ sinks: AudioNode[]; def: string }>;
  private polling = false;

  constructor(private setting = "", deps: OutputDeps = {}) {
    super();
    this.list = deps.list ?? (() => listAudioNodes().filter((n) => n.kind === "sink"));
    this.def = deps.def ?? (() => defaultNode("sink"));
    this.read = deps.read ?? (deps.list ? async () => ({ sinks: this.list(), def: this.def() }) : readSinks);
    this.current = this.compute();
  }

  private compute(): Output {
    return chooseOutput(this.list(), this.def(), this.setting);
  }

  /** O alvo para o pw-play, calculado de novo a cada frase (barato: usa o último valor). */
  get target(): string {
    return this.current.target;
  }

  refresh(): void {
    this.update(this.compute());
  }

  /** O mesmo, em segundo plano; uma leitura de cada vez. */
  async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const { sinks, def } = await this.read();
      // uma leitura falhada (PipeWire a reiniciar) não é uma mudança de saída
      if (this.timer && (sinks.length || def)) this.update(chooseOutput(sinks, def, this.setting));
    } finally {
      this.polling = false;
    }
  }

  private update(next: Output): void {
    const changed = next.name !== this.current.name || next.target !== this.current.target;
    this.current = next;
    if (changed) this.emit("change", next);
  }

  start(everyMs = 5000): void {
    this.stop();
    this.timer = setInterval(() => void this.poll(), everyMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
