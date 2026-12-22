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

// «ok», «obrigado», «continua» ditos enquanto o hv trabalha: sinal de que estás a ouvir, não um pedido novo
const BACK_WORD =
  "(ok|okay|obrigad[oa]|muito obrigad[oa]|esta bem|tudo bem|muito bem|certo|claro|sim|fixe|boa|bom|otimo|perfeito|entendi|percebi|percebido|continua|podes continuar|vai|thanks|thank you|thanks a lot|yeah|yes|yep|sure|alright|all right|cool|great|nice|good|perfect|got it|i see|right|fine|sounds good|go on|keep going|continue|carry on|uh huh|mm hmm|hm+)";
const BACK_RE = new RegExp(`^${BACK_WORD}( ${BACK_WORD}){0,2}( hv| claude)?$`);
export const isBackchannel = (text: string): boolean => BACK_RE.test(norm(text));

const STATUS_RE =
  /^((entao |e |so |and )?((o )?que (e que )?(estas|andas) a fazer|como (vai|esta) (isso|a correr)|como e que (isso )?(vai|esta)( isso)?|em que (ponto )?estas|ainda (estas ai|falta muito)|falta muito|ja (acabaste|esta)|what are you (doing|up to)|what s (happening|going on)|how is it going|how s it going|how s that going|are you (still )?(there|working|done)( yet)?|still working|is it (done|ready)( yet)?|how much longer))( agora| now| por favor| please)?$/;
/** «O que estás a fazer?», «how is it going?»: durante um turno responde-se com o ponto da situação, sem o interromper. */
export const isStatusQuestion = (text: string): boolean => STATUS_RE.test(norm(text));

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
export type VoiceCommand = "stop" | "repeat" | "lang:pt" | "lang:en" | "new" | "slower" | "faster" | "quieter" | "louder";

const BIT = "(um pouco |um bocado |um bocadinho |a bit |a little |a little bit )?";
const POLITE = "( por favor| please)?";
/** «fala mais devagar», «sobe o volume»: é mesmo da voz que falas, não uma resposta como «mais rápido». */
export const aboutVoice = (text: string): boolean => /\b(fala|le|volume|speak|talk|read)\b/i.test(text);

const PREFS: [VoiceCommand, RegExp][] = [
  // «começa de novo» fica de fora: a meio de um trabalho é um pedido para o refazer
  ["new", new RegExp(`^((comeca|comecar|abre|inicia|vamos comecar) )?(uma )?(nova (conversa|sessao)|(conversa|sessao) nova)${POLITE}$|^((let s )?(start|begin|open) )?(a )?new (conversation|session|chat)${POLITE}$`)],
  ["slower", new RegExp(`^((fala|le|vai) )?${BIT}mais (devagar|lento|lentamente)${POLITE}$|^((speak|talk|read|go) )?${BIT}(slower|more slowly)${POLITE}$|^slow down${POLITE}$`)],
  ["faster", new RegExp(`^((fala|le|vai) )?${BIT}mais (depressa|rapido|rapidamente)${POLITE}$|^((speak|talk|read|go) )?${BIT}(faster|more quickly)${POLITE}$|^speed up${POLITE}$`)],
  ["quieter", new RegExp(`^(fala )?${BIT}mais baixo${POLITE}$|^(baixa|diminui) o volume${POLITE}$|^((speak|talk) )?${BIT}(quieter|softer|more quietly)${POLITE}$|^(volume down|turn (it|the volume) down|lower the volume)${POLITE}$`)],
  ["louder", new RegExp(`^(fala )?${BIT}mais alto${POLITE}$|^(sobe|aumenta) o volume${POLITE}$|^((speak|talk) )?${BIT}louder${POLITE}$|^(speak up|volume up|turn (it|the volume) up|raise the volume)${POLITE}$`)],
];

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
  const pref = PREFS.find(([, re]) => re.test(t));
  if (pref) return pref[0];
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

// palavras em que ninguém acaba uma frase: vem mais a seguir
const OPEN_END: Record<Lang, RegExp> = {
  pt: /\b(e|ou|mas|que|de|do|da|dos|das|em|no|na|nos|nas|num|numa|para|por|pelo|pela|com|sem|a|o|as|os|ao|aos|um|uma|uns|umas|se|como|quando|porque|entao|tambem|meu|minha|teu|tua|seu|sua|ate|desde|entre|sobre|muito|mais|h+m+|uh+|ah+)$/,
  en: /\b(and|or|but|the|a|an|to|of|in|on|at|for|with|without|from|by|that|which|if|when|because|so|then|also|my|your|his|her|their|our|is|very|more|about|between|u+h+m*|u+m+|h+m+)$/,
};

/** A frase parece acabada: dá para responder já, sem esperar pela pausa toda. Na dúvida, não. */
export function isComplete(text: string, lang: Lang): boolean {
  const raw = text.trim();
  const cmd = voiceCommand(raw);
  if (cmd === "stop" || cmd === "repeat") return true;
  if (!/[.!?]["»”)]*$/.test(raw) || /(\.\.\.|…)["»”)]*$/.test(raw)) return false;
  const t = norm(raw);
  return t.split(" ").length >= 3 && !OPEN_END[lang].test(t);
}

/** O mesmo para a resposta a uma pergunta: um «não» vale já; um «sim» espera pela pausa toda («sim… não, espera»). */
export function isFinalAnswer(text: string, lang: Lang): boolean {
  const a = classifyAnswer(text, lang);
  return a === "no" || a === "cancel" || a === "no_always";
}

export function applySubstitutions(text: string, subs: Record<string, string>): string {
  let out = text;
  for (const [from, to] of Object.entries(subs)) {
    const re = new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:'?s)?\\b`, "giu");
    out = out.replace(re, to);
  }
  return out;
}
