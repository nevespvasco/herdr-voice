// Junta tokens em frases completas e limpa markdown para leitura em voz.
import { t as tr, type Lang } from "../i18n.js";

const FENCE = "```";
const MIN_LEN = 12;

export class Sentencer {
  private buf = "";
  private inCode = false;
  lang: Lang = "pt";

  constructor(private minLen = MIN_LEN) {}

  reset(): void {
    this.buf = "";
    this.inCode = false;
  }

  push(delta: string, emit: (s: string) => void): void {
    this.buf += delta;
    for (;;) {
      if (this.inCode) {
        const end = this.buf.indexOf(FENCE);
        if (end < 0) {
          // guarda só o suficiente para apanhar uma cerca partida entre deltas
          this.buf = this.buf.slice(-2);
          return;
        }
        this.inCode = false;
        this.buf = this.buf.slice(end + FENCE.length).replace(/^[^\n]*\n?/, "");
        continue;
      }
      const fence = this.buf.indexOf(FENCE);
      const region = fence >= 0 ? this.buf.slice(0, fence) : this.buf;
      const cut = this.findCut(region, fence < 0);
      if (cut > 0) {
        say(this.buf.slice(0, cut), emit, this.lang);
        this.buf = this.buf.slice(cut);
        continue;
      }
      if (fence >= 0) {
        say(region, emit, this.lang);
        emit(tr(this.lang, "codeOnScreen"));
        this.inCode = true;
        this.buf = this.buf.slice(fence + FENCE.length);
        continue;
      }
      return;
    }
  }

  flush(emit: (s: string) => void): void {
    if (!this.inCode) say(this.buf.replace(/`{1,2}$/, ""), emit, this.lang);
    this.reset();
  }

  /** Posição a seguir ao fim da primeira frase com pelo menos minLen carateres; 0 se ainda não há. */
  private findCut(s: string, open: boolean): number {
    const re = /[.!?…:;]+(?=\s)|\n/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      const end = m.index + m[0].length;
      const piece = s.slice(0, end).trim();
      if (m[0] === "\n") {
        if (piece.length > 0 && (piece.length >= this.minLen || /^\s*([-*•]|\d+[.)]|#)/.test(piece) || /[.!?]$/.test(piece)))
          return end;
        if (piece.length === 0) return end; // linhas vazias
        continue;
      }
      if (piece.length >= this.minLen) return end;
    }
    // sem terminador: se a região é fechada por uma cerca, quem decide é o chamador
    void open;
    return 0;
  }
}

function say(text: string, emit: (s: string) => void, lang: Lang): void {
  const c = clean(text, lang);
  if (c) emit(c);
}

/** Remove markdown e coisas que soam mal em voz alta. Devolve "" se não houver nada para dizer. */
export function clean(text: string, lang: Lang = "pt"): string {
  let t = text
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(\s[^<>]*)?\/?>/g, "") // etiquetas HTML/XML (<hc from=…>, <b>…): lê-se o texto, não a marcação
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, tr(lang, "aLink"))
    .replace(/`([^`]*)`/g, "$1")
    .replace(/`/g, "")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s*([-*•+]|\d+[.)])\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\*\*|__|~~/g, "")
    .replace(/(^|\s)[*_](\S[^*_]*?)[*_](?=\s|[.,!?:;]|$)/g, "$1$2")
    .replace(/\|/g, " ")
    .replace(/-{3,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(t)) return "";
  // tira ":" final, que soa a frase cortada
  t = t.replace(/:\s*$/, ".");
  return t;
}
