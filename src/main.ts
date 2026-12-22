// Liga tudo: Mic → VAD → STT → Agent → Sentencer/Narrator → TTS → Speaker, com a FSM no meio.
import { modelSetup, validModel } from "./models.js";
import { EventEmitter } from "node:events";
import { unlinkSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { createAppRunner, type AppRunner, type ExecFn } from "./app/tools.js";
import { AgentSession, type AgentEvent, type AgentLike, type SessionOptions } from "./agent/session.js";
import { Narrator, describeActivity } from "./agent/narrator.js";
import { findEchoCancelSource } from "./audio/devices.js";
import { Mic } from "./audio/mic.js";
import { Speaker } from "./audio/speaker.js";
import { OutputWatcher, type Output } from "./audio/pipewire.js";
import { boost, levelOf } from "./audio/gain.js";
import { heard as heardOf, type EarconKind, type Heard, type MicLike, type SpeakerLike, type SttLike, type TtsLike } from "./audio/types.js";
import { UserError, friendlyAgentError, friendlyMicError } from "./errors.js";
import type { Config, EchoMode } from "./config.js";
import { serve, socketPath, type Command } from "./control/socket.js";
import { HOLD_WORDS, PermissionGate, type PermMode, type PermRequest, type Resolved } from "./permissions.js";
import { Fsm, type State } from "./fsm.js";
import { isLang, t, type Key, type Lang } from "./i18n.js";
import { parseDirect, type TermInfo } from "./direct.js";
import { SessionLog } from "./log/session-log.js";
import { RATE, VOLUME, loadVoice, resolveLangMode, resolveModel, saveLanguage, saveModel, saveSession, saveVoice, statePath, type VoicePrefs } from "./state.js";
import { HerdrStatus, openResumeTui } from "./herdr/status.js";
import { aboutVoice, applySubstitutions, autonomyCommand, classifyAnswer, guessLanguage, isBackchannel, isComplete, isFiller, isFinalAnswer, isNoise, isStatusQuestion, languageCommand, voiceCommand } from "./speech/intent.js";
import { Sentencer } from "./speech/sentencer.js";
import { Stt } from "./voice/stt.js";
import { FallbackStt, WhisperStt } from "./voice/whisper.js";
import { Tts } from "./voice/tts.js";
import { SAMPLE_RATE, Vad } from "./voice/vad.js";

const BARGE_KEEP_MS = 400;
/** Sem fala nem reconhecimento em curso durante este tempo, afinal não disseste nada: a voz continua. */
const QUIET_MS = 500;
/** Uma frase completa segue ao fim desta pausa (ms), mesmo que o texto chegue antes. */
const COMPLETE_MS = 600;
/** Trabalho em silêncio há este tempo: um toque baixo a cada WAIT_MS diz que o hv continua lá. */
const WAIT_MS = 8000;
/** Retomar uma conversa que o Claude Code já não tem. */
const NO_SESSION = /no conversation found/i;

interface Recognised {
  h: Heard;
  text: string;
  ms: number;
}

export type Entry =
  | { kind: "you"; text: string; at: number }
  | { kind: "claude"; text: string; at: number }
  | { kind: "tool"; text: string; at: number }
  | { kind: "permission"; text: string; at: number; answer?: "sim" | "não" }
  | { kind: "info"; text: string; at: number }
  | { kind: "error"; text: string; at: number };

export interface View {
  state: State;
  entries: Entry[];
  partial: string; // texto do agente ainda a chegar
  muted: boolean;
  voice: boolean; // conversa por voz ligada (ouvir + falar)
  narrate: boolean;
  echo: EchoMode;
  micLevel: number;
  sessionId: string;
  model: string;
  cwd: string;
  pendingQuestion?: string;
  textMode: boolean;
  ready: boolean;
  language: Lang;
  /** Língua automática: responde na língua em que falaste. */
  auto: boolean;
  /** Modo automático: faz tudo sem perguntar (ferramentas do agente e app Herdr). */
  autonomous: boolean;
  /** Modo «faz o que digo»: só pergunta o irreversível ou o que sai da máquina (src/risk.ts). */
  trust: boolean;
  /** Motor de reconhecimento em uso. */
  stt: "whisper" | "parakeet";
  /** Modo direto: o que dizes vai para este terminal. */
  direct?: { terminal: string; name: string };
}

export interface HerdrLike {
  sessionId: string;
  report(s: State, message?: string): void;
  release(): void;
}

/** Peças substituíveis (os testes trocam-nas por versões falsas). */
export interface HvDeps {
  agent?: (o: SessionOptions) => AgentLike;
  mic?: MicLike;
  speaker?: SpeakerLike;
  stt?: SttLike;
  /** Uma voz para todos os idiomas, ou uma função que dá a voz de cada idioma. */
  tts?: TtsLike | ((lang: Lang) => TtsLike | Promise<TtsLike>);
  herdr?: HerdrLike;
  /** Caminho do socket de controlo; false = sem socket. */
  socketPath?: string | false;
  /** Onde guardar o idioma escolhido; false = não guardar (testes). */
  /** Pasta do registo da sessão; false = sem registo (os testes usam uma pasta temporária). */
  logDir?: string | false;
  /** saída de áudio (testes) */
  output?: OutputWatcher;
  statePath?: string | false;
  /** Controlo da app Herdr: um runner à medida, false para desligar, ou só trocar o executor do herdr-app. */
  app?: AppRunner | false;
  appExec?: ExecFn;
}

export interface HvOptions {
  cwd: string;
  cfg: Config;
  textMode: boolean; // sem microfone: escreves em vez de falar
  silent: boolean; // sem TTS
  resume?: string;
  deps?: HvDeps;
}

export class Hv extends EventEmitter {
  readonly fsm = new Fsm();
  private sentencer = new Sentencer();
  private narrator: Narrator;
  private agent?: AgentLike;
  private mic?: MicLike;
  private vad?: Vad;
  private stt?: SttLike;
  private tts?: TtsLike;
  private ttsByLang: Partial<Record<Lang, TtsLike>> = {};
  private appRunner?: AppRunner;
  private hinted = new Set<Lang>(); // sugestões de idioma já feitas nesta sessão
  private agentStale = false; // idioma mudou: o agente é recriado quando não houver turno em curso
  private speaker: SpeakerLike;
  private herdr: HerdrLike;
  private server?: Server;
  private sockPath = "";
  private lastPublished = "";
  private heartbeat?: ReturnType<typeof setInterval>;
  private output?: OutputWatcher;
  private warnedSink = "";
  /** Permissions: the mode, the «always/never» rules and the questions waiting for an answer. */
  readonly perms: PermissionGate;
  private slog: SessionLog;
  private held: { text: string; durationMs: number }[] = []; // frases ditas durante uma pergunta de permissão
  private backlog: string[] = [];
  // Turnos: cada mensagem enviada dá um resultado. `drop` = resultados de turnos interrompidos
  // que ainda vão chegar e cujo conteúdo se ignora (sem isto, a voz antiga misturava-se com a nova).
  private outstanding = 0;
  private drop = 0;
  private watchdog?: ReturnType<typeof setTimeout>;
  private lastSent = "";
  private retriedMsg = "";
  private turnSpoken: string[] = [];
  private lastReply = "";
  private echoMode: Exclude<EchoMode, "auto"> = "headphones";
  private firstTokenAt = 0;
  private firstSpeechLogged = false;
  private bargeAt = 0;
  private transcribing = 0;
  private quietTimer?: ReturnType<typeof setInterval>;
  private askedAt = 0; // quando apareceu a pergunta em curso
  private turnAt = 0; // quando começou o turno em curso
  private activity = ""; // a última coisa que o agente começou a fazer
  private micTarget = "";
  private waitTimer?: ReturnType<typeof setInterval>;
  private soundAt = 0; // último som (voz ou toque)
  private prefs: VoicePrefs;
  private resumeId: string;
  private agentAlive = false; // o agente atual já disse que arrancou
  private lastPlaybackEnd = 0;
  readonly view: View;

  get lang(): Lang {
    return this.view.language;
  }

  private tr(key: Key, vars?: Record<string, string | number>): string {
    return t(this.lang, key, vars);
  }

  private get stateFile(): string | false {
    return this.o.deps?.statePath ?? statePath();
  }

  private get agentDone(): boolean {
    return this.outstanding === 0;
  }

  constructor(private o: HvOptions) {
    super();
    this.modelSpec = resolveModel(o.cfg, o.deps?.statePath ?? statePath());
    const { lang, auto } = resolveLangMode(o.cfg, o.deps?.statePath ?? statePath());
    this.prefs = loadVoice(this.stateFile);
    this.resumeId = o.resume ?? "";
    this.slog = new SessionLog(o.deps?.logDir ?? (o.cfg.log.enabled ? undefined : false), o.cfg.log.keepDays);
    this.slog.write("start", { lang, auto, stt: o.cfg.stt.engine, pid: process.pid });
    this.narrator = new Narrator(o.cfg.narration.enabled, o.cfg.narration.minIntervalSec * 1000);
    this.narrator.lang = lang;
    this.sentencer.lang = lang;
    this.output = o.deps?.output ?? (!o.deps?.speaker && !o.textMode ? new OutputWatcher(o.cfg.audio.speaker) : undefined);
    this.speaker = o.deps?.speaker ?? new Speaker(this.output ? () => this.output!.target : o.cfg.audio.speaker);
    this.speaker.volume = this.prefs.volume;
    this.herdr = o.deps?.herdr ?? new HerdrStatus();
    this.view = {
      state: "idle",
      entries: [],
      partial: "",
      muted: false,
      voice: true,
      narrate: o.cfg.narration.enabled,
      autonomous: o.cfg.permissions.mode === "auto",
      trust: o.cfg.permissions.mode === "do",
      echo: o.cfg.echo.mode,
      micLevel: 0,
      sessionId: o.resume ?? "",
      model: "",
      cwd: o.cwd,
      textMode: o.textMode,
      ready: false,
      language: lang,
      auto,
      stt: "parakeet",
    };
    if (o.deps?.app) this.appRunner = o.deps.app;
    else if (o.cfg.app.control && o.deps?.app !== false)
      this.appRunner = createAppRunner({
        confirm: (q, risky) => this.perms.ask({ question: q, risky }),
        lang: () => this.lang,
        bin: o.cfg.app.bin,
        exec: o.deps?.appExec,
        folder: o.cwd,
        onDirect: (tm) => this.enterDirect(tm),
      });
    this.perms = new PermissionGate(o.cfg.permissions.mode);
    this.wirePermissions();
    this.fsm.onChange((to) => {
      this.view.state = to;
      // a ouvir enquanto o agente trabalha continua a ser "a trabalhar" para o herdr
      const shown = to === "listening" && !this.agentDone ? "working" : to;
      this.herdr.report(shown, to === "awaiting_permission" ? this.perms.pending?.question : undefined);
      this.changed();
    });
  }

  // ---------- arranque ----------

  async start(): Promise<void> {
    const { cfg } = this.o;
    const d = this.o.deps ?? {};
    this.log("info", this.tr("loading"));
    const t0 = Date.now();
    try {
      const [stt, tts] = await Promise.all([
        d.stt ?? (this.o.textMode ? undefined : this.createStt()),
        this.o.silent ? undefined : this.voiceFor(this.lang),
      ]);
      this.stt = stt;
      this.tts = tts;
    } catch (e) {
      throw new UserError(this.tr("modelsFail", { err: (e as Error).message.split("\n")[0] }), this.tr("modelsHint"));
    }

    if (d.socketPath !== false) {
      const path = d.socketPath ?? socketPath();
      try {
        this.server = await serve((cmd, arg) => this.control(cmd, arg), path);
        this.sockPath = path; // só passa a ser nosso se o abrirmos (senão apagávamos o de outro hv)
        this.publish(true);
        // o botão da app lê este ficheiro; o batimento deixa-o saber que o hv ainda está vivo
        this.heartbeat = setInterval(() => this.publish(true), 2000);
        this.heartbeat.unref?.();
      } catch (e) {
        if (!this.o.textMode) {
          throw new UserError(this.tr("socketBusy", { err: (e as Error).message }), this.tr("socketBusyHint"));
        }
        this.log("error", this.tr("socketOff", { err: (e as Error).message }));
      }
    }

    if (!this.o.textMode) {
      this.micTarget = this.resolveMic();
      const mic = d.mic ?? new Mic(this.micTarget);
      this.vad = new Vad(
        { modelsDir: cfg.modelsDir, threshold: cfg.vad.threshold, minSilence: cfg.vad.minSilence, earlySilence: cfg.vad.earlySilence, minSpeech: cfg.vad.minSpeech },
        cfg.echo.duckThreshold,
      );
      this.mic = mic;
      this.wireVoice();
      this.mic.start();
    }

    if (cfg.narration.waitSound && !this.o.silent) {
      this.waitTimer = setInterval(() => this.waitSound(), 1000);
      this.waitTimer.unref?.();
    }
    this.speaker.on("drained", () => {
      this.soundAt = Date.now();
      // logo a seguir a um barge-in o VAD já foi limpo (guardando o início da tua frase): não o apagar
      if (Date.now() - this.bargeAt > 1500) {
        this.lastPlaybackEnd = Date.now();
        // em duck, o que o VAD ouviu durante a reprodução é eco: esquece-o
        if (this.echoMode === "duck") this.vad?.clear();
      }
      this.onDrained();
    });
    this.speaker.on("start", (text?: string) => {
      this.soundAt = Date.now();
      this.slog.write("speak", { text: String(text ?? "").slice(0, 80), sink: this.output?.current.desc, kind: this.output?.current.kind });
      if (this.firstTokenAt && !this.firstSpeechLogged) {
        this.firstSpeechLogged = true;
        this.debug(`1.ª frase ouvida ${Date.now() - this.firstTokenAt} ms depois do 1.º token`);
      }
    });
    this.speaker.on("error", (e) => this.log("error", `${this.tr("uiSpeaker")}: ${(e as Error).message}`));

    if (this.output) {
      this.output.on("change", (out: Output) => this.onOutput(out, true));
      this.output.start();
      this.onOutput(this.output.current, false);
    }

    this.ensureAgent(); // aquece o processo do agente
    this.view.ready = true;
    this.herdr.report("idle");
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    if (cfg.ignored.length) this.log("info", this.tr("folderIgnored", { x: cfg.ignored.join(", ") }));
    if (this.view.autonomous) this.log("info", this.tr("autoOn"));
    this.log("info", this.o.textMode ? this.tr("readyText", { s: secs }) : this.tr("readyVoice", { s: secs, echo: this.view.echo }));
    if (!this.o.textMode && cfg.ui.greeting) this.say(this.tr("greeting"));
    for (const t of this.backlog.splice(0)) this.handleUtterance(t);
  }

  /** Escolhe o microfone: o configurado, ou uma fonte echo-cancel se existir. Fixa o modo de eco. */
  private resolveMic(): string {
    const { cfg } = this.o;
    const mode = cfg.echo.mode;
    let target = cfg.audio.mic;
    const aecSource = mode === "auto" || mode === "aec" ? findEchoCancelSource() : "";
    if (mode === "auto") {
      if (aecSource && !target) target = aecSource;
      // com auscultadores (Bluetooth) a voz não volta ao microfone: sem «duck», que só deixava entrar voz alta
      // enquanto o hv fala e descartava o resto como eco
      this.echoMode = aecSource ? "aec" : this.output?.current.kind === "bluetooth" ? "headphones" : "duck";
    } else {
      this.echoMode = mode;
      if (mode === "aec" && !target && aecSource) target = aecSource;
    }
    this.view.echo = this.echoMode;
    if (this.echoMode === "duck") this.log("info", this.tr("duckInfo"));
    return target;
  }

  // ---------- voz ----------

  private wireVoice(): void {
    const vad = this.vad!;
    this.wireMic(this.mic!);
    vad.on("speech_start", (rms: number) => this.onSpeechStart("normal", rms));
    vad.on("strict_start", (rms: number) => this.onSpeechStart("strict", rms));
    vad.on("pause", (pcm: Float32Array, end: number) => this.onPause(pcm, end));
    vad.on("segment", (pcm: Float32Array, end?: number) => void this.onSegment(pcm, end));
  }

  private wireMic(mic: MicLike): void {
    const vad = this.vad!;
    let levelTick = 0;
    mic.on("frame", (f: Float32Array) => {
      if (this.view.muted || !this.view.voice) return;
      // half-duplex: o microfone não conta enquanto a voz toca
      if (this.echoMode === "mute" && this.speaker.busy) return;
      vad.accept(f);
      if (++levelTick % 4 === 0) {
        let s = 0;
        for (let i = 0; i < f.length; i++) s += f[i] * f[i];
        const level = Math.sqrt(s / f.length);
        // só redesenha quando a barra muda de nível (menos redesenhos do Ink)
        const bucket = (x: number) => Math.min(10, Math.round(Math.sqrt(x) * 25));
        const changed = bucket(level) !== bucket(this.view.micLevel);
        this.view.micLevel = level;
        if (changed) this.emit("level");
      }
    });
    mic.on("error", (e: Error) => {
      this.log("error", friendlyMicError(e, this.lang));
      this.view.micLevel = 0;
      if (this.view.voice) {
        this.view.voice = false;
        this.speaker.stop();
        vad.clear();
        this.beep("error");
        this.log("info", this.tr("voiceOffMic"));
      }
    });
  }

  /** Enquanto falas a voz está em pausa; se afinal não deu frase nenhuma (tosse, fala curta demais), continua. */
  private watchQuiet(): void {
    if (this.quietTimer) return;
    let last = Date.now();
    this.quietTimer = setInterval(() => {
      if (!this.speaker.paused && !this.fsm.is("listening")) this.unwatchQuiet();
      else if (this.vad?.speaking || this.transcribing) last = Date.now();
      else if (Date.now() - last >= QUIET_MS) this.nothingSaid();
    }, 100);
    this.quietTimer.unref?.();
  }

  private unwatchQuiet(): void {
    if (this.quietTimer) clearInterval(this.quietTimer);
    this.quietTimer = undefined;
  }

  /** O que se ouviu não era para mim: retoma a voz onde estava e volta ao estado de antes. */
  private nothingSaid(): void {
    this.unwatchQuiet();
    if (this.speaker.paused) {
      this.bargeAt = 0;
      this.speaker.resume();
    }
    if (this.fsm.is("listening")) this.fsm.go(this.speaker.busy ? "speaking" : this.agentDone ? "idle" : "working");
    if (!this.speaker.busy) this.onDrained();
  }

  /** A pensar ou a ler há muito tempo sem dizer nada: um toque baixo, para saberes que não morreu. */
  private waitSound(): void {
    if (!this.view.voice || this.speaker.busy || this.speaker.paused || !this.fsm.is("thinking", "working")) return;
    if (Date.now() - Math.max(this.soundAt, this.turnAt) >= WAIT_MS) this.beep("wait");
  }

  private beep(kind: EarconKind): void {
    this.soundAt = Date.now();
    this.speaker.beep(kind);
    this.emit("beep", kind);
  }

  private onSpeechStart(kind: "normal" | "strict", rms: number): void {
    const playing = this.speaker.busy;
    if (kind === "strict" && playing) this.debug(`VAD rigoroso: rms ${rms.toFixed(3)} (mínimo ${this.o.cfg.echo.duckMinRms})`);
    if (playing && this.echoMode === "duck") {
      // sem AEC, o VAD normal ouve a própria voz: só o rigoroso + voz alta fazem barge-in
      if (kind !== "strict" || rms < this.o.cfg.echo.duckMinRms) return;
    } else if (kind === "strict") return;

    if (playing || this.fsm.is("speaking", "working", "thinking")) this.bargeIn();
    this.speaker.pause(); // o que o hv tiver para dizer espera que acabes
    if (!this.fsm.is("awaiting_permission")) this.fsm.go("listening");
    this.watchQuiet();
  }

  /**
   * Falaste por cima: cala a voz já (< 300 ms), sem esquecer o que faltava dizer. Só quando a frase fecha e é mesmo
   * um pedido é que a voz se deita fora e o agente é interrompido (ver handleUtterance); com tosse ou «ok» continua.
   */
  private bargeIn(): void {
    this.bargeAt = Date.now();
    const wasPlaying = this.speaker.busy;
    this.speaker.pause();
    this.early = undefined; // o áudio recomeça a contar
    if (this.echoMode === "duck") {
      // o segmento em curso tem eco misturado: recomeça só com o último bocado (o início da tua frase),
      // e conta esse bocado como depois da voz (senão seria descartado como eco)
      this.vad?.clear(BARGE_KEEP_MS);
      this.lastPlaybackEnd = Date.now() - BARGE_KEEP_MS - 100;
    } else this.lastPlaybackEnd = Date.now();
    if (wasPlaying) this.debug(`barge-in: voz parada em ${Date.now() - this.bargeAt} ms`);
  }

  /** Transcrição adiantada, feita numa pausa curta: vale se a frase acabou mesmo aí. */
  private early?: { end: number; busy: boolean; result: Promise<Recognised> };

  /**
   * Pausa curta: transcreve já, sem dizer nem registar nada. Se a frase parece completa segue logo; senão espera-se pela
   * pausa toda e, se não disseres mais nada, o texto já está pronto.
   */
  private onPause(pcm: Float32Array, end: number): void {
    const vad = this.vad!;
    const { earlySilence } = this.o.cfg.vad;
    const durationMs = (pcm.length / SAMPLE_RATE) * 1000;
    if (this.early?.busy || !this.view.ready || this.isEcho(durationMs, earlySilence)) return;
    const pausedAt = Date.now() - earlySilence * 1000;
    const early = { end, busy: true, result: this.recognise(pcm) };
    this.early = early;
    const still = () => this.early === early && vad.speaking && !vad.talking;
    early.result.then(
      async (r) => {
        early.busy = false;
        const lang = r.h.lang ?? this.lang;
        if (!(this.perms.pending ? isFinalAnswer(r.text, this.lang) : isComplete(r.text, lang))) return;
        const wait = pausedAt + COMPLETE_MS - Date.now();
        if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
        if (!still()) return; // continuaste a falar, ou a pausa toda já a fechou
        this.early = undefined;
        vad.clear(300); // guarda o início do que comeces a dizer agora
        this.transcribing++;
        await this.take(pcm, r, pausedAt - durationMs).finally(() => this.transcribing--);
      },
      () => {
        if (this.early === early) this.early = undefined; // tenta-se outra vez quando a frase fechar
      },
    ).catch((e) => this.log("error", String((e as Error)?.message ?? e)));
  }

  private async recognise(pcm: Float32Array): Promise<Recognised> {
    const t = Date.now();
    const h = heardOf(await this.stt!.transcribe(boost(pcm), { answer: !!this.perms.pending }));
    return { h, text: applySubstitutions(h.text, this.o.cfg.substitutions), ms: Date.now() - t };
  }

  /** Em «duck», o que começou antes de a voz acabar é eco (o barge-in limpa o VAD, por isso o que dizes depois não conta). */
  private isEcho(durationMs: number, silence: number): boolean {
    if (this.echoMode !== "duck") return false;
    return this.speaker.busy || Date.now() - durationMs - silence * 1000 < this.lastPlaybackEnd - 300;
  }

  private async onSegment(pcm: Float32Array, end?: number): Promise<void> {
    this.transcribing++;
    try {
      await this.hearSegment(pcm, end);
    } catch (e) {
      this.log("error", this.tr("errStt", { err: String((e as Error)?.message ?? e).split("\n")[0] }));
      this.beep("error");
      this.nothingSaid();
    } finally {
      this.transcribing--;
    }
  }

  private async hearSegment(pcm: Float32Array, end?: number): Promise<void> {
    const early = this.early;
    this.early = undefined;
    const durationMs = (pcm.length / SAMPLE_RATE) * 1000;
    if (this.isEcho(durationMs, this.o.cfg.vad.minSilence)) {
      // palavras curtas como "para" não chegam a disparar o VAD rigoroso: ouve na mesma
      // e, se for só um comando de paragem, obedece (o eco raramente dá uma palavra isolada)
      if (durationMs < 1500) {
        const h = heardOf(await this.stt!.transcribe(pcm));
        const heard = h.text.trim();
        if (voiceCommand(heard) === "stop" && heard.split(/\s+/).length <= 3) {
          this.debug(`comando de paragem ouvido por cima da voz: "${heard}"`);
          this.log("you", heard);
          void this.stop();
          return;
        }
        this.debug(`segmento descartado como eco (${Math.round(durationMs)} ms): "${heard}"`);
        this.slog.write("ignored", { text: heard, why: "eco", ms: Math.round(durationMs) });
      } else this.debug(`segmento descartado como eco (${Math.round(durationMs)} ms)`);
      if (this.fsm.is("listening")) this.nothingSaid();
      return;
    }
    const startedAt = Date.now() - durationMs - this.o.cfg.vad.minSilence * 1000;
    // o texto adiantado serve se não disseste mais nada entretanto (as duas deteções acabam no mesmo sítio)
    const reuse = early && end !== undefined && Math.abs(end - early.end) < 0.15 * SAMPLE_RATE;
    const r = (reuse && (await early.result.catch(() => undefined))) || (await this.recognise(pcm));
    await this.take(pcm, r, startedAt);
  }

  /** Uma frase fechada e transcrita: regista-a e responde-lhe. */
  private async take(pcm: Float32Array, { h, text, ms }: Recognised, startedAt: number): Promise<void> {
    const durationMs = (pcm.length / SAMPLE_RATE) * 1000;
    const level = levelOf(pcm);
    this.debug(`STT ${ms} ms para ${(durationMs / 1000).toFixed(1)} s [${h.lang ?? "?"} ${h.prob ?? ""}]: "${text}"`);
    this.slog.write("heard", { text, engine: this.view.stt, lang: h.lang, prob: h.prob, ms, audioMs: Math.round(durationMs), rms: +level.rms.toFixed(4), peak: +level.peak.toFixed(3) });
    await this.followLanguage(text, h);
    this.handleUtterance(text, durationMs, false, startedAt);
  }

  /** Há um turno em curso (sem contar os que já foram interrompidos). */
  private get inTurn(): boolean {
    return this.outstanding > this.drop;
  }

  /** O que o hv disse por último foi uma pergunta: um «ok» é a resposta dela. */
  private get justAsked(): boolean {
    return /\?\s*$/.test(this.turnSpoken[this.turnSpoken.length - 1] ?? "");
  }

  /** Uma frase completa do utilizador (voz transcrita ou texto escrito). `startedAt`: quando começaste a dizê-la. */
  handleUtterance(text: string, durationMs = Infinity, replay = false, startedAt = Infinity): void {
    this.respondTo(text.trim(), durationMs, replay, startedAt);
    if (this.speaker.paused && !this.vad?.speaking) this.nothingSaid(); // nada do que estava em pausa foi substituído: continua
  }

  private respondTo(text: string, durationMs: number, replay: boolean, startedAt: number): void {
    const voice = Number.isFinite(durationMs);
    if (!this.view.ready) {
      if (text) this.backlog.push(text);
      return;
    }
    if (this.fsm.is("awaiting_permission") && this.perms.pending) {
      if (!text) return;
      this.log("you", text);
      // (a deteção recua o início da fala até uns 300 ms)
      if (startedAt + 500 < this.askedAt) {
        // começaste a falar antes de ouvires a pergunta: um «sim» desses não a aprova. Faz-se agora
        if (text.split(/\s+/).length >= HOLD_WORDS) this.held.push({ text, durationMs });
        return;
      }
      if (this.speaker.paused) this.speaker.stop(); // respondeste: não é preciso acabar de ler a pergunta
      const h = this.perms.hear(text, this.lang, "voz");
      if (h.kind === "unclear" || h.kind === "not_a_tool") this.say(this.tr("notUnderstood")); // «sempre» só vale para ferramentas
      else if (h.kind === "hold") {
        // uma frase comprida sem sim nem não não é uma resposta nem um «não»: fica em espera,
        // repete-se a pergunta e a frase segue como pedido normal depois de responderes
        this.held.push({ text, durationMs });
        this.say(this.tr("holdAsk", { q: h.question }));
      } else if (h.kind === "answered" && h.cancel) void this.stop();
      return;
    }
    // o filtro de ruído é para voz transcrita; o que escreves conta sempre
    const cmd = voiceCommand(text, voice);
    if (!text || (voice && !cmd && isNoise(text, durationMs, this.o.cfg.stt))) {
      if (text) this.slog.write("ignored", { text, why: "ruído", ms: Math.round(durationMs) });
      this.nothingSaid();
      return;
    }
    if (voice && !replay && isFiller(text)) {
      // «pronto», «hmm»: conversa solta, não um pedido
      this.slog.write("ignored", { text, why: "fragmento" });
      this.debug(`fragmento ignorado: "${text}"`);
      this.nothingSaid();
      return;
    }
    if (voice && !replay && isBackchannel(text) && !this.justAsked && (this.inTurn || this.speaker.pending)) {
      // «ok», «obrigado» a meio do trabalho: é para continuar, não para mudar de assunto
      this.slog.write("ignored", { text, why: "a acompanhar" });
      this.nothingSaid();
      return;
    }
    if (this.inTurn && !this.view.direct && isStatusQuestion(text)) {
      this.log("you", text);
      const s = this.statusText();
      this.log("info", s);
      this.say(s, false, true);
      return;
    }
    if (!replay) this.log("you", text); // o que ficou em espera já foi escrito no log
    const au = autonomyCommand(text, this.lang);
    if (au === "ask" || au === "do") {
      this.setPermMode(au, "voz");
      return;
    }
    if (au === "auto") {
      if (this.view.autonomous) return void this.say(this.tr("autoAlready"));
      // por voz pede uma confirmação (um erro de reconhecimento não pode tirar as perguntas sozinho); escrito, vale logo
      if (!voice) this.setAutonomous(true, "texto");
      else void this.perms.ask({ question: this.tr("autoConfirm") }).then((ok) => ok && this.setAutonomous(true, "voz"));
      return;
    }
    if (cmd === "stop") {
      void this.stop();
      return;
    }
    if (cmd === "repeat") {
      this.repeat();
      return;
    }
    if (cmd === "lang:pt" || cmd === "lang:en") {
      void this.setLanguage(cmd === "lang:en" ? "en" : "pt");
      return;
    }
    if (cmd === "new") {
      this.newConversation();
      return;
    }
    // «mais rápido ou mais barato?» «mais rápido»: aí é a resposta, a não ser que fales da voz
    if ((cmd === "slower" || cmd === "faster" || cmd === "quieter" || cmd === "louder") && !(this.justAsked && !aboutVoice(text))) {
      this.say(this.adjustVoice(cmd), false, true);
      return;
    }
    const dc = parseDirect(text);
    if (dc?.kind === "on" && this.appRunner) {
      void this.startDirect(dc.spec);
      return;
    }
    if (dc?.kind === "off" && this.view.direct) {
      this.exitDirect();
      return;
    }
    if (this.view.direct && this.appRunner) {
      this.directSend(text);
      return;
    }
    this.speaker.stop();
    this.sentencer.reset();
    this.commitPartial();
    if (voice) this.suggestLanguage(text);
    if (voice && this.view.voice) this.beep("heard");
    if (this.outstanding > 0 && this.o.cfg.agent.interruptAgentOnBargeIn) {
      // pediste outra coisa a meio de um turno: os resultados que faltam são do turno antigo
      this.drop = this.outstanding;
      this.armWatchdog();
      void this.agent?.interrupt();
      this.log("info", this.tr("interrupted"));
    }
    this.sendToAgent(text);
  }

  /** «Mais devagar», «mais alto»: muda um passo, fica guardado e responde já na voz nova. */
  private adjustVoice(cmd: "slower" | "faster" | "quieter" | "louder"): string {
    const isRate = cmd === "slower" || cmd === "faster";
    const { min, max, step } = isRate ? RATE : VOLUME;
    const now = isRate ? this.prefs.rate : this.prefs.volume;
    const next = Math.min(max, Math.max(min, +(now + (cmd === "slower" || cmd === "quieter" ? -step : step)).toFixed(2)));
    if (next === now) return this.tr("prefLimit");
    this.setVoice(isRate ? { ...this.prefs, rate: next } : { ...this.prefs, volume: next });
    return this.tr(({ slower: "rateSlower", faster: "rateFaster", quieter: "volQuieter", louder: "volLouder" } as const)[cmd]);
  }

  private setVoice(v: VoicePrefs): void {
    this.prefs = v;
    this.speaker.volume = v.volume;
    for (const voice of Object.values(this.ttsByLang)) voice.rate = v.rate;
    saveVoice(v, this.stateFile);
    this.slog.write("voice", { ...v });
  }

  /** Esquece esta conversa e começa outra (a antiga continua no Claude Code: `hv --resume ID`). */
  newConversation(): string {
    this.speaker.stop();
    this.sentencer.reset();
    this.commitPartial();
    this.exitDirect(true);
    const old = this.agent;
    this.agent = undefined; // o que ainda vier do antigo ignora-se
    this.outstanding = this.drop = 0;
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = undefined;
    // antes de fechar a pergunta: ao resolver-se, ela manda o que estava à espera
    this.held = [];
    this.turnSpoken = [];
    this.lastReply = this.lastSent = this.retriedMsg = "";
    this.resumeId = this.view.sessionId = this.view.model = this.herdr.sessionId = "";
    this.perms.cancelAll("parar");
    saveSession(this.o.cwd, "", this.stateFile);
    try {
      old?.close();
    } catch {
      /* já fechado */
    }
    this.agentStale = false;
    this.ensureAgent();
    this.fsm.go("idle");
    const msg = this.tr("newDone");
    this.log("info", msg);
    this.say(msg);
    return msg;
  }

  /** O ponto da situação de um turno: o que está a fazer e há quanto tempo. */
  private statusText(): string {
    const secs = Math.round((Date.now() - this.turnAt) / 1000);
    const since = secs < 5 ? "" : secs < 90 ? this.tr("statusSecs", { n: secs }) : this.tr("statusMins", { n: Math.round(secs / 60) });
    return `${this.activity || this.tr("statusThinking")} ${since}`.trim();
  }

  // ---------- modo direto: o que dizes vai para um terminal ----------

  private directChain: Promise<void> = Promise.resolve();

  private enterDirect(tm: TermInfo): void {
    this.view.direct = { terminal: tm.id, name: tm.name };
    this.slog.write("direct", { on: true, name: tm.name, terminal: tm.id });
    const msg = this.tr("directOn", { name: tm.name });
    this.log("info", msg);
    this.say(msg);
    this.publish();
    this.changed();
  }

  private exitDirect(silent = false): void {
    if (!this.view.direct) return;
    this.slog.write("direct", { on: false, name: this.view.direct.name });
    this.view.direct = undefined;
    if (!silent) {
      this.log("info", this.tr("directOff"));
      this.say(this.tr("directOff"));
    }
    this.publish();
    this.changed();
  }

  private async startDirect(spec: string): Promise<void> {
    this.speaker.stop();
    this.sentencer.reset();
    this.fsm.go("thinking");
    try {
      const r = await this.appRunner!.talkTo(spec);
      if (!r.ok) {
        this.log("info", r.text);
        this.say(r.text);
      }
    } finally {
      this.onDrained();
    }
  }

  /** Escreve a frase no terminal, espera pela resposta dele e lê-ta. As frases seguem uma de cada vez. */
  private directSend(text: string): void {
    const target = this.view.direct!;
    this.speaker.stop();
    this.sentencer.reset();
    this.fsm.go("thinking");
    this.changed();
    const run = async (): Promise<void> => {
      if (this.view.direct?.terminal !== target.terminal) return; // saíste entretanto
      const r = await this.appRunner!.direct(target.terminal, text);
      if (this.view.direct?.terminal !== target.terminal) return;
      if (r.gone) {
        this.exitDirect(true);
        this.log("info", this.tr("directGone"));
        this.say(this.tr("directGone"));
      } else if (r.approval || !r.ok) {
        this.log(r.ok || r.approval ? "info" : "error", r.text);
        this.say(r.text);
      } else if (r.reply) {
        this.log("claude", r.reply);
        this.sentencer.push(r.reply, (s) => this.say(s, true));
        this.sentencer.flush((s) => this.say(s, true));
        if (r.working) this.say(this.tr("directWorking"));
        if (this.fsm.is("thinking")) this.fsm.go("speaking");
      } else this.say(this.tr(r.working ? "directWorking" : "directNoReply"));
    };
    this.directChain = this.directChain
      .then(run)
      .catch((e) => this.log("error", String((e as Error).message ?? e)))
      .finally(() => this.onDrained());
  }

  private sendToAgent(text: string): void {
    if (this.turnSpoken.length) this.lastReply = this.turnSpoken.join(" ");
    this.turnSpoken = [];
    this.lastSent = text;
    this.turnAt = Date.now();
    this.activity = "";
    this.outstanding++;
    this.firstTokenAt = 0;
    this.firstSpeechLogged = false;
    this.fsm.go("thinking"); // antes de enviar: o agente pode responder (ou pedir permissão) de seguida
    this.ensureAgent().send(text);
  }

  /** Se o interrupt não trouxer o resultado do turno antigo, repõe a contagem em vez de ficar calado para sempre. */
  private armWatchdog(): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      this.watchdog = undefined;
      if (this.drop > 0) {
        this.debug(`sem resultado do turno interrompido; a repor (${this.drop})`);
        this.outstanding = Math.max(0, this.outstanding - this.drop);
        this.drop = 0;
        this.onDrained();
      }
    }, 6000);
    this.watchdog.unref?.();
  }

  private repeat(): void {
    const text = this.turnSpoken.length ? this.turnSpoken.join(" ") : this.lastReply;
    this.speaker.stop();
    this.sentencer.reset();
    if (!text) {
      this.say(this.tr("nothingSaid"));
      return;
    }
    for (const part of text.split(/(?<=[.!?…])\s+/)) this.say(part);
    this.fsm.go("speaking");
  }

  // ---------- agente ----------

  private ensureAgent(): AgentLike {
    if (this.agent) return this.agent;
    const opts: SessionOptions = {
      cwd: this.o.cwd,
      model: this.setup.model,
      env: this.setup.env,
      permissionMode: this.o.cfg.agent.permissionMode,
      resume: this.view.sessionId || this.resumeId || undefined,
      askByVoice: (req, signal) => this.perms.ask(req, signal),
      trust: () => this.view.trust,
      lang: () => this.lang,
      auto: () => this.view.auto,
      app: this.appRunner,
      readOnlyAuto: this.o.cfg.permissions.readOnlyAuto,
    };
    const a = this.o.deps?.agent ? this.o.deps.agent(opts) : new AgentSession(opts);
    a.on("event", (e: AgentEvent) => {
      if (this.agent === a) this.onAgent(e); // ignora o que vem de um agente já substituído
    });
    this.agent = a;
    this.agentAlive = false;
    return a;
  }

  private onAgent(e: AgentEvent): void {
    switch (e.t) {
      case "init":
        this.agentAlive = true;
        if (e.sessionId === this.view.sessionId && this.view.model) break;
        this.view.sessionId = e.sessionId;
        this.view.model = e.model;
        this.herdr.sessionId = e.sessionId;
        saveSession(this.o.cwd, e.sessionId, this.stateFile);
        this.herdr.report(this.fsm.state);
        this.debug(`sessão ${e.sessionId} · ${e.model} · credencial: ${e.apiKeySource}`);
        break;
      case "agent_text": {
        if (this.drop > 0) break; // restos do turno interrompido
        if (!this.firstTokenAt) this.firstTokenAt = Date.now();
        this.view.partial += e.delta;
        this.sentencer.push(e.delta, (s) => this.say(s, true));
        if (this.fsm.is("thinking", "working")) this.fsm.go("speaking");
        this.changed();
        break;
      }
      case "agent_tool":
        if (this.drop > 0) break;
        this.commitPartial();
        this.activity = describeActivity(e.name, e.input, this.lang);
        this.log("tool", toolLabel(e.name, e.input));
        this.sentencer.flush((s) => this.say(s, true));
        this.narrator.maybeSay(e, (s) => this.say(s));
        if (this.fsm.is("thinking", "speaking", "listening")) this.fsm.go("working");
        break;
      case "agent_done":
        // retomar uma conversa que já não existe: o erro vem a seguir e trata do pedido (recover)
        if (!e.ok && !this.agentAlive && NO_SESSION.test(e.result ?? "")) break;
        this.outstanding = Math.max(0, this.outstanding - 1);
        if (this.drop > 0) {
          // fim de um turno que interrompemos; o novo já está a caminho
          if (--this.drop === 0 && this.watchdog) {
            clearTimeout(this.watchdog);
            this.watchdog = undefined;
          }
          this.sentencer.reset();
          this.onDrained();
          break;
        }
        this.commitPartial();
        if (!e.interrupted) this.sentencer.flush((s) => this.say(s, true));
        else this.sentencer.reset();
        if (!e.ok && !e.interrupted) this.log("error", this.tr("turnError", { detail: e.result ? `: ${e.result}` : "." }));
        if (this.outstanding > 0 && this.fsm.is("speaking", "working")) this.fsm.go("thinking");
        this.onDrained();
        break;
      case "agent_error":
        this.recover(e.message);
        break;
    }
  }

  /** O agente morreu (processo, rede, login). Recria-o com a mesma sessão e tenta a última mensagem uma vez. */
  private recover(message: string): void {
    const f = friendlyAgentError(message, this.lang);
    const lost = NO_SESSION.test(message) && !!(this.view.sessionId || this.resumeId);
    if (!lost) this.log("error", this.tr("agentError", { text: f.text }));
    const wanted = this.outstanding - this.drop > 0 ? this.lastSent : "";
    this.outstanding = 0;
    this.drop = 0;
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = undefined;
    this.perms.cancelAll("parar");
    this.commitPartial();
    this.sentencer.reset();
    const old = this.agent;
    this.agent = undefined; // o próximo envio cria um agente novo (com resume)
    try {
      old?.close();
    } catch {
      /* já morto */
    }
    if (lost) {
      // pediste para retomar uma conversa que já não existe: segue numa nova, sem perder o que disseste
      this.resumeId = this.view.sessionId = "";
      this.log("info", this.tr("resumeLost"));
      this.say(this.tr("resumeLost"));
      if (wanted) this.sendToAgent(wanted);
      else {
        this.fsm.go("idle");
        this.ensureAgent();
      }
      return;
    }
    this.beep("error");
    if (!f.fatal && wanted && wanted !== this.retriedMsg) {
      this.retriedMsg = wanted;
      this.say(this.tr("lostConnection"));
      this.log("info", this.tr("resending"));
      this.sendToAgent(wanted);
      return;
    }
    if (f.fatal) this.say(f.text);
    this.fsm.go("idle");
  }

  private onDrained(): void {
    this.refreshAgentIfStale();
    if (this.speaker.busy || this.speaker.paused) return;
    if (this.agentDone && this.fsm.is("speaking", "working", "thinking")) this.fsm.go("idle");
    else if (!this.agentDone && this.fsm.is("speaking")) this.fsm.go("working");
    // frases que disseste enquanto esperavas uma resposta de permissão: seguem agora que o turno acabou
    if (this.agentDone && !this.perms.pending && this.held.length && this.fsm.is("idle")) {
      const h = this.held.shift()!;
      setImmediate(() => this.handleUtterance(h.text, h.durationMs, true));
    }
  }

  get permMode(): PermMode {
    return this.perms.mode;
  }

  /** Muda o modo de permissões: «ask» pergunta o que é importante; «do» faz o que dizes (só o irreversível pergunta); «auto» nunca pergunta. */
  setPermMode(mode: PermMode, via = "outro", quiet = false): string {
    if (!this.perms.setMode(mode, via, quiet)) return this.tr(({ ask: "askAlready", do: "doAlready", auto: "autoAlready" } as const)[mode]);
    return this.tr(({ ask: "askOn", do: "doOn", auto: "autoOn" } as const)[mode]);
  }

  /** Liga ou desliga o modo automático (compatibilidade: desligar volta a perguntar). */
  setAutonomous(on: boolean, via = "outro", quiet = false): string {
    return this.setPermMode(on ? "auto" : "ask", via, quiet);
  }

  /** Avisa (uma vez por saída) quando a voz vai para uma saída digital sem nada ligado, ou quando a saída muda. */
  private onOutput(out: Output, changed: boolean): void {
    this.slog.write("output", { name: out.name, desc: out.desc, kind: out.kind, changed });
    if (out.kind === "digital" && this.warnedSink !== out.name) {
      this.warnedSink = out.name;
      const msg = this.tr("outDigital", { name: out.desc });
      this.log("info", msg);
      this.say(msg);
    } else if (changed && out.kind !== "digital") {
      this.warnedSink = "";
      this.log("info", this.tr("outChanged", { name: out.desc }));
    }
    if (changed) this.refreshEcho();
  }

  /** Outra saída pode pedir outra proteção de eco (tiraste os auscultadores) e outro microfone. */
  private refreshEcho(): void {
    if (!this.mic || this.o.cfg.echo.mode !== "auto") return;
    const before = this.echoMode;
    const target = this.resolveMic();
    if (this.echoMode !== before) {
      this.vad?.clear();
      this.slog.write("echo", { mode: this.echoMode });
      if (this.echoMode !== "duck") this.log("info", this.tr("echoNow", { echo: this.echoMode })); // «duck» já se explica em resolveMic
    }
    if (target !== this.micTarget && !this.o.deps?.mic) {
      this.micTarget = target;
      this.mic.stop();
      this.mic.removeAllListeners();
      this.mic.on("error", () => undefined); // o fecho do antigo não é uma avaria
      this.mic = new Mic(target);
      this.wireMic(this.mic);
      if (this.view.voice) this.mic.start();
    }
  }

  /** `next`: já a seguir, antes do que está à espera de ser dito. */
  private say(text: string, reply = false, next = false): void {
    if (reply) this.turnSpoken.push(text);
    if (!this.tts || !this.view.voice) return;
    this.speaker.enqueue(this.tts.synth(text), text, next);
  }

  // ---------- idioma ----------

  /** Voz (TTS) de um idioma: a das deps (testes) ou o Piper configurado para esse idioma; fica em cache. */
  private async voiceFor(lang: Lang): Promise<TtsLike | undefined> {
    const cached = this.ttsByLang[lang];
    if (cached) return cached;
    const dep = this.o.deps?.tts;
    const voice = dep
      ? typeof dep === "function"
        ? await dep(lang)
        : dep
      : await Tts.create(this.o.cfg.modelsDir, this.o.cfg.tts.speed, this.o.cfg.voices[lang], lang);
    if (voice) voice.rate = this.prefs.rate;
    this.ttsByLang[lang] = voice;
    return voice;
  }

  /**
   * Muda a língua falada e percebida: voz, comandos (sim/não/para), narração e instruções do agente.
   * Carrega a voz nova antes de trocar; se faltar o modelo, fica tudo como estava.
   */
  async setLanguage(lang: Lang, auto = false): Promise<string> {
    if (lang === this.lang) {
      if (this.view.auto !== auto) this.setAuto(auto);
      return t(lang, "langName");
    }
    let voice: TtsLike | undefined = this.tts;
    if (!this.o.silent) {
      try {
        if (!this.ttsByLang[lang]) this.log("info", t(lang, "langLoading"));
        voice = await this.voiceFor(lang);
      } catch (e) {
        this.log("error", `${t(lang, "langNoVoice")} (${(e as Error).message.split("\n")[0]})`);
        return t(lang, "langNoVoice");
      }
    }
    this.view.language = lang;
    this.narrator.lang = lang;
    this.sentencer.lang = lang;
    this.tts = voice;
    this.view.auto = auto;
    this.slog.write("language", { lang, auto });
    saveLanguage(this.o.cfg, lang, this.stateFile, auto);
    // o prompt do agente é no idioma antigo: recria-se quando não houver turno em curso. Em automático não é preciso:
    // o prompt já manda responder na língua da última mensagem (e recriar o agente a cada troca seria um arranque a frio)
    if (!auto) {
      this.agentStale = true;
      this.refreshAgentIfStale();
    }
    this.log("info", t(lang, "langSwitched"));
    this.say(t(lang, "langSwitched"));
    this.changed();
    return t(lang, "langName");
  }

  private setAuto(auto: boolean): void {
    this.view.auto = auto;
    saveLanguage(this.o.cfg, this.lang, this.stateFile, auto);
    this.agentStale = true; // o prompt muda ("responde na língua do utilizador")
    this.refreshAgentIfStale();
    this.changed();
  }

  /** Língua automática: se a frase é clara e noutra língua, passa-se para ela antes de a frase seguir para o agente. */
  private async followLanguage(text: string, h: Heard): Promise<void> {
    if (!this.view.auto || !text || this.fsm.is("awaiting_permission")) return;
    if (text.split(/\s+/).length < 3) return; // frases curtas enganam a deteção
    const lang = h.lang && (h.prob ?? 0) >= 0.7 ? h.lang : h.lang ? undefined : guessLanguage(text);
    // um motor que não deteta a língua (Parakeet) só muda com palavras inequívocas
    if (lang && lang !== this.lang) await this.setLanguage(lang, true);
  }

  /** O Parakeet arranca logo; o Whisper (GPU) carrega em segundo plano e passa a mandar quando estiver pronto. */
  private async createStt(): Promise<SttLike> {
    const { cfg } = this.o;
    const parakeet = await Stt.create(cfg.modelsDir);
    if (cfg.stt.engine !== "whisper") return parakeet;
    const w = WhisperStt.create({
      python: cfg.stt.python,
      model: cfg.stt.model,
      device: cfg.stt.device,
      vocabulary: cfg.stt.vocabulary,
      vocabularyEn: cfg.stt.vocabularyEn,
      prefer: () => this.lang,
      onLog: (m) => this.debug(`whisper: ${m}`),
    });
    return new FallbackStt(parakeet, w, (msg, kind) => {
      if (kind === "ready") {
        this.view.stt = "whisper";
        this.log("info", this.tr("sttWhisper"));
      } else {
        this.view.stt = "parakeet";
        this.log("info", this.tr("sttFallback", { err: msg }));
      }
      this.changed();
    });
  }

  /** Falaste noutra língua: diz uma vez (por língua e por sessão) como mudar. O pedido segue na mesma. */
  private suggestLanguage(text: string): void {
    if (this.view.auto) return;
    const g = guessLanguage(text);
    if (!g || g === this.lang || this.hinted.has(g)) return;
    this.hinted.add(g);
    const msg = this.tr(g === "en" ? "langHintToEn" : "langHintToPt");
    this.log("info", msg);
    this.say(msg);
  }

  /** Recria o agente (com a mesma sessão) para ele passar a responder no idioma novo. */
  private refreshAgentIfStale(): void {
    if (!this.agentStale) return;
    if (!this.agent) {
      this.agentStale = false; // ainda não há agente: o próximo já nasce no idioma novo
      return;
    }
    if (this.outstanding > 0 || this.perms.busy) return;
    this.agentStale = false;
    const old = this.agent;
    this.agent = undefined;
    try {
      old.close();
    } catch {
      /* já fechado */
    }
    if (this.view.ready) this.ensureAgent(); // aquece o novo, para a primeira resposta não esperar
  }

  private commitPartial(): void {
    const t = this.view.partial.trim();
    if (t) this.log("claude", t);
    this.view.partial = "";
  }

  // ---------- permissões ----------

  /** What the PermissionGate decides is presented here: the question spoken, the FSM, the log. */
  private wirePermissions(): void {
    const g = this.perms;
    g.on("mode", (mode: PermMode, via: string, quiet: boolean) => {
      const trustChanged = this.view.trust !== (mode === "do");
      this.view.autonomous = mode === "auto";
      this.view.trust = mode === "do";
      this.slog.write("autonomy", { mode, via });
      const msg = this.tr(({ ask: "askOn", do: "doOn", auto: "autoOn" } as const)[mode]);
      this.log("info", msg);
      if (!quiet) this.say(msg);
      if (trustChanged) {
        // só o «faz o que digo» muda o prompt do agente: recria-se (quando não houver turno) só ao entrar ou sair dele
        this.agentStale = true;
        this.refreshAgentIfStale();
      }
      this.publish();
      this.changed();
    });
    g.on("decided", (req: PermRequest, ok: boolean, via: string) => {
      this.log("info", this.tr(ok ? "autoAllowed" : "autoDenied", { q: req.question }));
      this.slog.write("permission_answer", { ok, silent: true, via, question: req.question });
    });
    g.on("asking", (req: PermRequest) => {
      this.askedAt = Date.now();
      this.commitPartial();
      this.sentencer.flush((s) => this.say(s, true));
      this.view.pendingQuestion = req.question;
      if (req.detail) this.log("info", req.detail.slice(0, 2000)); // a pergunta não diz tudo: o resto vê-se
      this.log("permission", req.question);
      this.fsm.go("awaiting_permission");
      this.say(req.question + this.tr("askSuffix"));
      this.changed();
    });
    g.on("remembered", (grant: { label: string }, ok: boolean) => {
      const msg = this.tr(ok ? "grantTool" : "denyTool", { what: grant.label });
      this.say(msg);
      this.log("info", msg);
    });
    g.on("once", (_req: PermRequest, ok: boolean) => this.say(this.tr(ok ? "onceOnly" : "onceDenied")));
    g.on("resolved", (r: Resolved) => {
      this.slog.write("permission_answer", { ok: r.ok, silent: r.reason !== "user", via: r.via, question: r.req.question });
      this.view.pendingQuestion = undefined;
      const last = [...this.view.entries].reverse().find((e) => e.kind === "permission" && !e.answer);
      if (last && last.kind === "permission") last.answer = r.ok ? "sim" : "não";
      if (!r.ok && r.reason === "user" && !r.scope) this.say(this.tr("okNotDoing"));
    });
    g.on("settled", (r: Resolved) => {
      if (!g.pending) this.fsm.go(this.agentDone ? "idle" : "working");
      this.changed();
      // cancelar/parar descarta o que ficou em espera; senão, essas frases seguem depois de a ação aprovada acabar
      // (já, interromperia o turno a que acabaste de dizer «sim»)
      if (r.reason === "cancel") this.held = [];
      else if (!g.pending && this.agentDone) this.onDrained(); // nenhum turno à espera: seguem já
    });
  }

  /** Answers the question in progress (the y/n keys, the button). */
  answerPermission(ok: boolean, via = "outro"): void {
    this.perms.answer(ok, via);
  }

  // ---------- controlo ----------

  async control(cmd: Command, arg: string): Promise<string> {
    switch (cmd) {
      case "voice":
        return this.toggleVoice();
      case "mute":
        return this.toggleMute();
      case "stop":
        await this.stop();
        return this.tr("retStopped");
      case "narrate": {
        const a = arg.trim().toLowerCase();
        if (a === "on" || a === "off") return this.view.narrate === (a === "on") ? this.tr(this.view.narrate ? "retNarrationOn" : "retNarrationOff") : this.toggleNarrate();
        return this.toggleNarrate();
      }
      case "repeat":
        this.repeat();
        return this.tr("retRepeating");
      case "language": {
        const a = arg.trim().toLowerCase();
        if (!a) return this.setLanguage(this.lang === "pt" ? "en" : "pt");
        if (a === "auto" || a === "automatico" || a === "automático") {
          this.setAuto(true);
          return this.tr("langAuto");
        }
        const want = isLang(a) ? a : languageCommand(a);
        if (!want) return this.tr("langBad", { x: a.slice(0, 30) });
        return this.setLanguage(want);
      }
      case "direct": {
        const a = arg.trim();
        if (/^(off|volta|back|sai)$/i.test(a)) {
          if (!this.view.direct) return this.tr("directOff");
          this.exitDirect();
          return this.tr("directOff");
        }
        if (!this.appRunner) return this.tr("appNoApp");
        if (!a && this.view.direct) return this.tr("directOn", { name: this.view.direct.name });
        void this.startDirect(a);
        return this.tr("retAnswered");
      }
      case "resume-tui":
        return this.resumeTui();
      case "yes":
      case "no":
        if (!this.perms.pending) return this.tr("retNoPending");
        this.log("you", this.tr(cmd === "yes" ? "yesCmd" : "noCmd"));
        this.perms.answer(cmd === "yes", "ctl/botão");
        return this.tr("retAnswered");
      case "allow": {
        const a = arg.trim().toLowerCase();
        if (a === "off" || a === "reset") {
          this.perms.clearRules();
          this.setAutonomous(false, "ctl/botão", true);
          return this.tr("grantsOff");
        }
        if (a === "auto" || a === "all") return this.setPermMode("auto", "ctl/botão");
        if (a === "ask") return this.setPermMode("ask", "ctl/botão");
        if (a === "do") return this.setPermMode("do", "ctl/botão");
        const rules = this.perms.rules();
        return rules.length ? this.tr("grantsList", { x: rules.join(", ") }) : this.tr("grantsNone");
      }
      case "model": {
        const a = arg.trim();
        return a ? this.setModel(a) : this.tr("modelNow", { x: this.modelSpec || "default" });
      }
      case "new":
        return this.newConversation();
      case "speed":
      case "volume": {
        const a = arg.trim().toLowerCase();
        const down = /^(-|down|slower|quieter|menos)$/.test(a);
        if (down || /^(\+|up|faster|louder|mais)$/.test(a)) this.adjustVoice(cmd === "speed" ? (down ? "slower" : "faster") : down ? "quieter" : "louder");
        return this.tr(cmd === "speed" ? "speedNow" : "volumeNow", { x: cmd === "speed" ? this.prefs.rate : this.prefs.volume });
      }
      case "quit":
        setTimeout(() => this.emit("quit"), 150); // deixa a resposta chegar a quem pediu
        return this.tr("retQuit");
      case "say":
        if (!arg.trim()) return this.tr("retEmpty");
        this.handleUtterance(arg);
        return this.tr("retSent");
      case "status":
        return JSON.stringify({
          state: this.fsm.state,
          voice: this.view.voice,
          muted: this.view.muted,
          lang: this.lang,
          auto: this.view.auto,
          autonomous: this.view.autonomous,
          mode: this.permMode,
          model: this.modelSpec,
          background: this.background,
          stt: this.view.stt,
          direct: this.view.direct ?? null,
          narrate: this.view.narrate,
          echo: this.view.echo,
          sessionId: this.view.sessionId,
          pending: this.view.pendingQuestion ?? null,
          ready: this.view.ready,
        });
    }
  }

  /** Liga ou desliga a conversa: ouvir + falar. Desligada, o microfone fecha e a resposta só aparece no ecrã. */
  toggleVoice(): string {
    this.view.voice = !this.view.voice;
    if (this.view.voice) {
      if (this.view.muted) this.view.muted = false;
      this.mic?.start();
      this.beep("listen");
      this.log("info", this.tr("voiceOn"));
      this.changed();
      return this.tr("retListening");
    }
    this.speaker.stop();
    this.sentencer.reset();
    this.mic?.stop();
    this.vad?.clear();
    this.view.micLevel = 0;
    if (this.fsm.is("listening")) this.fsm.go(this.agentDone ? "idle" : "working");
    this.beep("end");
    this.log("info", this.tr("voiceOff"));
    this.changed();
    return this.tr("retVoiceOff");
  }

  toggleMute(): string {
    this.view.muted = !this.view.muted;
    if (this.view.muted) this.vad?.clear();
    this.log("info", this.tr(this.view.muted ? "micOff" : "micOn"));
    return this.tr(this.view.muted ? "retMuted" : "retListening");
  }

  toggleNarrate(): string {
    this.narrator.enabled = this.view.narrate = !this.view.narrate;
    this.log("info", this.tr(this.view.narrate ? "narrationOn" : "narrationOff"));
    return this.tr(this.view.narrate ? "retNarrationOn" : "retNarrationOff");
  }

  /** O modelo escolhido («sonnet», «opus», «ollama:mistral»…); muda-se a meio com `hv ctl model` ou nas Settings da app. */
  modelSpec = "";
  private get setup() {
    return modelSetup(this.modelSpec, this.o.cfg.agent.ollamaUrl);
  }

  /** Troca de modelo: o agente é recriado (na mesma sessão) quando não houver turno em curso. */
  setModel(spec: string): string {
    const s = spec.trim();
    if (!validModel(s)) return this.tr("modelBad", { x: s.slice(0, 40) });
    if (s === this.modelSpec) return this.tr("modelAlready", { x: s || "default" });
    this.modelSpec = s;
    this.view.model = "";
    this.slog.write("model", { model: s });
    saveModel(this.o.cfg, s, this.stateFile);
    this.agentStale = true;
    this.refreshAgentIfStale();
    const msg = this.tr("modelNow", { x: s || "default" });
    this.log("info", msg);
    return msg;
  }

  /** Sem interface (hv --no-ui): corre em segundo plano. */
  background = false;

  resumeTui(): string {
    if (!this.view.sessionId) return this.tr("retNoSession");
    const msg = openResumeTui(this.view.sessionId, this.o.cwd);
    this.log("info", msg);
    return msg;
  }

  /** Cala a voz e interrompe o agente. */
  async stop(): Promise<void> {
    this.speaker.stop();
    this.sentencer.reset();
    this.perms.cancelAll("parar");
    if (this.view.direct) this.exitDirect(true);
    if (this.outstanding > 0) {
      // o que ainda chegar deste turno é para ignorar
      this.drop = this.outstanding;
      this.armWatchdog();
      await this.agent?.interrupt();
    }
    this.commitPartial();
    this.fsm.go("idle");
    this.beep("end");
    this.log("info", this.tr("stopped"));
  }

  shutdown(): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.unwatchQuiet();
    if (this.waitTimer) clearInterval(this.waitTimer);
    this.output?.stop();
    this.speaker.stop();
    this.mic?.stop();
    this.agent?.close();
    this.server?.close();
    if (this.sockPath) {
      try {
        unlinkSync(`${this.sockPath}.status`);
      } catch {
        /* nunca existiu */
      }
      try {
        unlinkSync(this.sockPath);
      } catch {
        /* já foi */
      }
    }
    this.herdr.release();
  }

  // ---------- registo ----------

  private log(kind: Entry["kind"], text: string): void {
    this.view.entries.push({ kind, text, at: Date.now() } as Entry);
    this.slog.write("entry", { kind, text });
    if (this.view.entries.length > 500) this.view.entries.splice(0, 100);
    this.emit("entry", kind, text);
    this.changed();
  }

  private debug(text: string): void {
    if (process.env.HV_DEBUG) this.log("info", `· ${text}`);
  }

  private changed(): void {
    this.publish();
    this.emit("change");
  }

  /** Estado para o botão da app Herdr: ficheiro ao lado do socket (`hv.sock.status`). */
  private publish(force = false): void {
    if (!this.sockPath) return;
    const v = this.view;
    const body = {
      state: this.fsm.state,
      voice: v.voice,
      muted: v.muted,
      lang: this.lang,
      auto: v.auto,
      autonomous: v.autonomous,
      mode: this.permMode,
      model: this.modelSpec,
      narrate: v.narrate,
      background: this.background,
      sessionId: v.sessionId,
      direct: v.direct?.name ?? null,
      pending: v.pendingQuestion ?? null,
      ready: v.ready,
      pid: process.pid,
    };
    const key = JSON.stringify(body);
    if (!force && key === this.lastPublished) return;
    this.lastPublished = key;
    try {
      writeFileSync(`${this.sockPath}.status`, JSON.stringify({ ...body, ts: Date.now() }));
    } catch {
      /* sem permissão: o botão fica sem estado, nada mais */
    }
  }
}

function toolLabel(name: string, input: any): string {
  const i = input ?? {};
  const arg = i.file_path ?? i.command ?? i.pattern ?? i.url ?? i.query ?? i.description ?? "";
  const s = String(arg).split("\n")[0];
  return `${name}${s ? ` ${s.length > 90 ? s.slice(0, 90) + "…" : s}` : ""}`;
}
