// Interpretação de respostas curtas e filtro de ruído, em português e inglês.
import type { Lang } from "../i18n.js";

export const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

const YES_PT = new Set([
  "sim",
  "sim sim",
  "sim pode",
  "sim podes",
  "pode",
  "podes",
  "pode ser",
  "claro",
  "claro que sim",
  "sim claro",
  "avanca",
  "sim avanca",
  "ok",
  "okay",
  "esta bem",
  "sim esta bem",
  "faz",
  "sim faz",
  "autorizo",
  "confirmo",
  "aprovado",
]);

const YES_EN = new Set([
  "yes",
  "yes yes",
  "yeah",
  "yep",
  "yup",
  "sure",
  "of course",
  "go ahead",
  "yes go ahead",
  "yes please",
  "please do",
  "do it",
  "yes do it",
  "ok",
  "okay",
  "alright",
  "all right",
  "sounds good",
  "approved",
  "confirm",
  "confirmed",
  "i confirm",
  "proceed",
  "go for it",
  "you can",
  "yes you can",
  "fine",
  "yes fine",
  "yes sure",
  "yes of course",
]);

const YES: Record<Lang, Set<string>> = { pt: YES_PT, en: YES_EN };

const NEGATION: Record<Lang, RegExp> = {
  pt: /\b(nao|nunca|cancela|cancelar|para|espera|negativo|nem pensar|recusa)\b/,
  en: /\b(no|nope|nah|never|cancel|stop|wait|negative|dont|don t|do not|deny|refuse|hold on|not now)\b/,
};

const YES_PREFIX: Record<Lang, RegExp> = {
  pt: /^sim( por favor| obrigad[oa]| pode| podes| avanca| faz| claro)*$/,
  en: /^(yes|yeah|yep|yup|sure)( please| thanks| thank you| go ahead| do it| sure| of course| you can)*$/,
};

const CANCEL: Record<Lang, RegExp> = {
  pt: /\b(cancela|cancelar|para tudo|esquece)\b/,
  en: /\b(cancel|stop everything|stop all|forget it|never mind)\b/,
};

const PLAIN_NO: Record<Lang, RegExp> = {
  pt: /^(nao|no|nope)\b/,
  en: /^(no|nope|nah)\b/,
};

/** Só um "sim" claro aprova. Qualquer dúvida conta como não. */
export function isYes(text: string, lang: Lang = "pt"): boolean {
  const t = norm(text);
  if (!t || NEGATION[lang].test(t)) return false;
  if (YES[lang].has(t)) return true;
  // "sim, por favor", "sim obrigado"
  return YES_PREFIX[lang].test(t);
}

export type Answer = "yes" | "no" | "cancel" | "unclear" | "yes_always" | "yes_all" | "no_always";

// «sempre» (esta ferramenta), «aceita tudo» (todas) e «nunca» (recusa esta daqui para a frente)
const YES_ALL: Record<Lang, RegExp> = {
  pt: /^(sim )?((aceita|aceito|autoriza|permite|diz que sim a) tudo|sim a tudo|tudo sim|aceita tudo sempre)( daqui para a frente| a partir de agora| por favor)?$/,
  en: /^(yes )?((accept|allow|approve|yes to) (all|everything)|yes to all|everything is fine)( from now on| please)?$/,
};
const YES_ALWAYS: Record<Lang, RegExp> = {
  pt: /^(sim )?((aceita|autoriza|permite) )?sempre( esta| isto| essa)?( ferramenta| coisa)?( por favor)?$/,
  en: /^(yes )?((allow|accept|approve) )?always( allow)?( this| that)?( please)?$/,
};
const NO_ALWAYS: Record<Lang, RegExp> = {
  pt: /^(nao )?(nunca|sempre nao|(recusa|nega|bloqueia) sempre)( esta| isto| essa)?( ferramenta| coisa)?$/,
  en: /^(no )?((always )?(deny|refuse|block)( always)?|never)( this| that)?$/,
};

/** Acima disto, uma frase já não é uma resposta curta de sim/não. */
const LONG_ANSWER_WORDS = 6;

/** "unclear" não aprova nada: o hv volta a perguntar e, à terceira, conta como não. */
export function classifyAnswer(text: string, lang: Lang = "pt"): Answer {
  const t = norm(text);
  if (CANCEL[lang].test(t)) return "cancel";
  if (YES_ALL[lang].test(t)) return "yes_all";
  if (YES_ALWAYS[lang].test(t)) return "yes_always";
  if (NO_ALWAYS[lang].test(t)) return "no_always";
  if (isYes(text, lang)) return "yes";
  // numa frase comprida, um «não» no meio («não estou a entender») é conversa, não a resposta: só conta se a frase abre com ele
  const long = t.split(" ").length > LONG_ANSWER_WORDS;
  if (PLAIN_NO[lang].test(t) || (!long && NEGATION[lang].test(t))) return "no";
  return "unclear";
}

// palavras sozinhas que valem como comando (as duas línguas: o STT percebe ambas)
const SHORT_OK =
  /^(sim|nao|para|pare|cancela|continua|obrigad[oa]|ok|pode|espera|stop|repete|repita|chega|basta|yes|no|cancel|continue|thanks|okay|wait|repeat|enough|sure|yeah|yep|nope|ola|alo|oi|hello|hi|hey|ei|ouves|percebeste)$/;

/** Ruído: segmentos curtos de mais, ou com poucas palavras (exceto comandos curtos válidos). */
export function isNoise(text: string, durationMs: number, opts = { minSegmentMs: 400, minWords: 2 }): boolean {
  const t = norm(text);
  if (!t) return true;
  if (SHORT_OK.test(t)) return false;
  if (durationMs < opts.minSegmentMs) return true;
  return t.split(" ").length < opts.minWords;
}

const FILLER_LEAD = "(so|well|and|then|anyway|right|ok|okay|entao|pronto|bom|bem|e|ora|pois)";
const FILLER_TAIL = "(let me know|tell me|let s see|diz me|avisa me|vamos ver)";
const FILLER_RE = new RegExp(`^(${FILLER_LEAD}( ${FILLER_LEAD})? ${FILLER_TAIL}|(hm+|uh+|um+|ah+|er+|pois|pronto|right|well|okay then|ok then|so)( ${FILLER_LEAD})?)$`);

/** Fragmentos de conversa («ok, then», «pronto», «hmm») que não são um pedido nem um comando. */
export function isFiller(text: string): boolean {
  const t = norm(text);
  return t.split(" ").length <= 4 && FILLER_RE.test(t);
}

const AUTO_ON: Record<Lang, RegExp> = {
  pt: /^((podes )?(faz|fazer) tudo sem (me )?(perguntar|pedir)( nada)?|nao me (perguntes|peças|pecas|pergunta|pecas) nada|nao quero (mais )?perguntas|modo (automatico|autonomo)|passa (ao|para o) modo (automatico|autonomo))$/,
  en: /^((you can )?do everything without asking( me)?|don t ask me anything|stop asking me( anything)?|(switch to |go to )?(automatic|auto|autonomous) mode)$/,
};
const AUTO_OFF: Record<Lang, RegExp> = {
  pt: /^((volta|passa) a (perguntar|pedir)( tudo)?|pergunta me (tudo|outra vez|as coisas importantes)|modo (normal|seguro|de permissoes|com perguntas))$/,
  en: /^(ask me again|(go |switch )?back to asking|(back to |switch to )?(normal|safe|ask) mode|ask me (first|before)( doing anything)?)$/,
};

/** «Não me perguntes nada» liga o modo automático; «volta a perguntar» repõe as perguntas. */
const DO_ON: Record<Lang, RegExp> = {
  pt: /^(faz (o que|aquilo que) (eu )?(digo|peco|pedir)( e so perguntas? se tiveres duvidas?)?|so perguntas? se tiveres duvidas?|pergunta so se tiveres duvidas?|modo (fazer|confianca))$/,
  en: /^(just do what i (say|ask)( and only ask if you re unsure)?|only ask (me )?if you re (unsure|in doubt)|(do )?what i say mode)$/,
};

/** «Faz o que digo»: do what they ask, ask only when in doubt. */
export function autonomyCommand(text: string, lang: Lang): "auto" | "ask" | "do" | null {
  const t = norm(text);
  if (DO_ON[lang].test(t) || DO_ON[lang === "pt" ? "en" : "pt"].test(t)) return "do";
  if (AUTO_OFF[lang].test(t) || AUTO_OFF[lang === "pt" ? "en" : "pt"].test(t)) return "ask";
  if (AUTO_ON[lang].test(t) || AUTO_ON[lang === "pt" ? "en" : "pt"].test(t)) return "auto";
  return null;
}

/** Comandos de voz que não vão para o agente. */
export type VoiceCommand = "stop" | "repeat" | "lang:pt" | "lang:en";

const REPEAT_RE =
  /^(repete|repita|repetir|podes repetir|repete la|diz outra vez|diz de novo|volta a dizer|repeat|repeat that|say that again|say it again|say again|can you repeat( that)?|come again)( por favor| please)?$/;
const STOP_RE =
  /^(((para|pare)( para)*|cala te|calate|silencio|stop|chega|basta)( ja| por favor| ai)?|(stop( it| talking)?|be quiet|quiet|silence|hush|enough|that s enough|shut up)( now| please)?)$/;

const LANG_WORD: [RegExp, Lang][] = [
  [/\b(ingles|english|inglesa)\b/, "en"],
  [/\b(portugues|portuguese|portuguesa)\b/, "pt"],
];
const LANG_VERB = /\b(fala|falar|fale|falas|speak|talk|switch|change|muda|mudar|passa|passar|troca|trocar|responde|responder|reply|answer|usa)\b/;
const LANG_ONLY = /^(em |in )?(ingles|english|portugues|portuguese)( por favor| please)?$/;

/**
 * "speak English", "fala português"…: só frases curtas e explícitas, para não apanhar conversa normal.
 * Por voz (`voice`) o reconhecimento come o verbo ("Peak English", "Oh English"), por isso frases de até
 * 3 palavras sobre uma língua também contam.
 */
export function languageCommand(text: string, voice = false): Lang | null {
  const t = norm(text);
  const words = t.split(" ").length;
  if (!t || words > 7) return null;
  const hits = LANG_WORD.filter(([re]) => re.test(t));
  // pedir os dois idiomas na mesma frase ("traduz de inglês para português") não é um comando
  if (hits.length !== 1) return null;
  const [, lang] = hits[0];
  if (LANG_ONLY.test(t) || LANG_VERB.test(t)) return lang;
  return voice && words <= 3 ? lang : null;
}

export function voiceCommand(text: string, voice = false): VoiceCommand | null {
  const t = norm(text);
  if (REPEAT_RE.test(t)) return "repeat";
  if (STOP_RE.test(t)) return "stop";
  const lang = languageCommand(text, voice);
  if (lang) return `lang:${lang}`;
  return null;
}

const EN_WORDS = new Set("the i you to and of in that is it want can write open there now with for on my please what how this uh new file called same would could should let make create tell".split(" "));
const PT_WORDS = new Set("o os as de do da que um uma para com nao em eu quero abre cria escreve isso esse ficheiro separador por favor ja agora faz tu mas diz podes queria vamos".split(" "));

/** Palpite sobre a língua de uma frase falada (só quando é claro; senão null). Serve para sugerir a troca de idioma. */
export function guessLanguage(text: string): Lang | null {
  const w = norm(text).split(" ").filter(Boolean);
  if (w.length < 4) return null;
  const en = w.filter((x) => EN_WORDS.has(x)).length;
  const pt = w.filter((x) => PT_WORDS.has(x)).length;
  if (en >= 3 && en / w.length >= 0.4 && pt === 0) return "en";
  if (pt >= 3 && pt / w.length >= 0.4 && en === 0) return "pt";
  return null;
}

export function applySubstitutions(text: string, subs: Record<string, string>): string {
  let out = text;
  for (const [from, to] of Object.entries(subs)) {
    const re = new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:'?s)?\\b`, "giu");
    out = out.replace(re, to);
  }
  return out;
}
