// herdr-voice: botão "falar com o Claude". Funciona tal como está; scripts/install-herdr-app.sh só ajusta UI e LAYOUT.
// Um só gesto: o clique faz o que faz sentido no momento (ligar, desligar ou parar).
// O estado vem do ficheiro que o hv escreve ao lado do socket (hv.sock.status), sem lançar processos.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, notify, readTextFile, writeTextFile, run, checking, panes, placement, layoutOptions, appHome, home } from "herdr";

const HV = `${home()}/.local/bin/hv`;
const UI = "en"; // idioma das dicas enquanto o hv não está a correr
const LAYOUT = "main-hv"; // o layout onde as opções do hv aparecem (Settings > Look)
const FRESH_MS = 6000; // o hv escreve de 2 em 2 s; sem isso está desligado
const ICON = (n) => `mods/hv-button/${n}.svg`;

const GREEN = "#3fb950";
const OFF = "#6e7681";

// Dicas no idioma do hv (o ficheiro de estado traz `lang`; sem hv a correr usa UI).
const TIPS = {
  pt: {
    starting: "A ligar a voz…",
    start: "Falar com o Claude (liga a voz)",
    voiceOff: "Voz desligada: clica para ligar",
    muted: "Microfone mudo: clica para ouvir",
    listening: "A ouvir… (clica para desligar a voz)",
    thinking: "A pensar… clica para parar",
    working: "A trabalhar… clica para parar",
    speaking: "A falar… clica para calar",
    idle: "À escuta: fala à vontade (clica para desligar)",
    direct: "Ligado ao terminal {name}: diz «volta» para sair",
    yes: "Sim",
    no: "Não",
    error: "erro",
    missing: "O hv não está instalado. Vê github.com/nevespvasco/herdr-voice",
  },
  en: {
    starting: "Turning voice on…",
    start: "Talk to Claude (turns voice on)",
    voiceOff: "Voice off: click to turn it on",
    muted: "Microphone muted: click to listen",
    listening: "Listening… (click to turn voice off)",
    thinking: "Thinking… click to stop",
    working: "Working… click to stop",
    speaking: "Speaking… click to stop",
    idle: "Listening: speak freely (click to turn off)",
    direct: "Connected to terminal {name}: say “back” to leave",
    yes: "Yes",
    no: "No",
    error: "error",
    missing: "hv is not installed. See github.com/nevespvasco/herdr-voice",
  },
};
const tips = (st) => TIPS[(st ? st.lang : UI) === "pt" ? "pt" : "en"];

// icon: o que mostra; color: fundo; tip: o que diz ao passar o rato; act: o que o clique faz
function look(st, starting) {
  const T = tips(st);
  if (starting) return { icon: "dots", color: "#d29922", tip: T.starting, act: "none" };
  if (!st) return { icon: "waves", color: OFF, tip: T.start, act: "start" };
  if (!st.voice) return { icon: "waves", color: OFF, tip: T.voiceOff, act: "voice" };
  if (st.muted) return { icon: "mic-off", color: "#f85149", tip: T.muted, act: "mute" };
  switch (st.state) {
    case "listening": return { icon: "waves", color: GREEN, tip: T.listening, act: "voice", pulse: true };
    case "thinking": return { icon: "stop", color: "#d29922", tip: T.thinking, act: "stop" };
    case "working": return { icon: "stop", color: "#1f6feb", tip: T.working, act: "stop" };
    case "speaking": return { icon: "stop", color: "#0e9aa7", tip: T.speaking, act: "stop" };
    default: return { icon: "waves", color: GREEN, tip: st.direct ? T.direct.replace("{name}", st.direct) : T.idle, act: "voice" };
  }
}

export default class HvButton extends View {
  init(_props, cx) {
    this.status = null;
    this.key = "";
    this.starting = 0; // até quando mostramos "a ligar…"
    this.file = "";
    this.last = null; // últimas opções vistas (para saber o que a pessoa mudou nas Settings)
    this.settleUntil = 0;
    this.hvSeen = false;
    this.restarting = null;
    if (checking()) return;
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", 'printf %s "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"'], { timeout: 3000 });
      this.file = `${r.stdout.trim()}/hv.sock.status`;
      await this.poll(cx);
    });
    cx.timer.every(900, (cx) => cx.spawn(async (cx) => this.poll(cx)));
  }

  async poll(cx) {
    if (!this.file) return;
    let st = null;
    try {
      const text = await readTextFile(this.file);
      if (text) {
        const j = JSON.parse(text);
        if (Date.now() - j.ts < FRESH_MS && j.ready) st = j;
      }
    } catch {
      st = null;
    }
    const key = st ? `${st.state}|${st.voice}|${st.muted}|${st.pending}|${st.lang}|${st.direct}` : this.starting > Date.now() ? "starting" : "off";
    if (st) this.starting = 0;
    if (st) await this.syncOptions(st);
    else {
      this.hvSeen = false;
      if (this.restarting) {
        // o hv acabou de sair por causa da mudança nas Settings: volta já, na outra forma e na mesma sessão
        const r = this.restarting;
        this.restarting = null;
        this.starting = Date.now() + 15000;
        this.startHv(r.sid);
      }
    }
    if (key !== this.key) {
      this.key = key;
      this.status = st;
      cx.notify();
    }
  }

  // Arranca o hv: em segundo plano (sem interface, «hv: em segundo plano» nas Settings) ou num pane à direita
  startHv(resume) {
    const bg = layoutOptions().hv_background === true;
    const args = resume ? ["--resume", resume] : [];
    if (bg) {
      exec("sh", ["-c", `setsid -f "${HV}" --no-ui ${args.map((a) => `'${a}'`).join(" ")} >/dev/null 2>&1`], { timeout: 5000 }).catch(() => {});
    } else if (panes().length) run("pane.split", { direction: "right", argv: [HV, ...args] });
    else run("space.new", { argv: [HV, ...args] });
  }

  // As opções do hv em Settings > Look (hv_permissions, hv_narration, hv_language) e o hv ficam iguais:
  // o que a pessoa muda nas Settings aplica-se ao hv (e ao arrancar o hv aplicam-se as guardadas);
  // o que muda no hv (voz, tecla, botão) escreve-se de volta nas Settings.
  async syncOptions(st) {
    let o;
    try {
      o = layoutOptions();
    } catch {
      return;
    }
    if (o.hv_permissions === undefined) return; // o layout não tem as opções (instalador por correr)
    const have = { hv_permissions: st.mode || (st.autonomous ? "auto" : "ask"), hv_narration: !!st.narrate, hv_language: st.auto ? "auto" : st.lang, hv_model: typeof st.model === "string" ? st.model || "sonnet" : undefined };
    const want = { hv_permissions: o.hv_permissions, hv_narration: o.hv_narration, hv_language: o.hv_language, hv_model: o.hv_model ?? have.hv_model };
    const cmds = {
      hv_permissions: (v) => ["allow", v === "auto" || v === "do" ? v : "ask"],
      hv_narration: (v) => ["narrate", v ? "on" : "off"],
      hv_language: (v) => ["language", v],
      hv_model: (v) => ["model", v],
    };
    const first = !this.hvSeen;
    this.hvSeen = true;
    // «em segundo plano» (hv_background): só se aplica quando a pessoa o muda nas Settings, reiniciando o hv na mesma sessão
    if (this.last && this.last.hv_background !== o.hv_background && !!st.background !== (o.hv_background === true) && !this.restarting) {
      this.restarting = { sid: st.sessionId };
      exec(HV, ["ctl", "quit"], { timeout: 5000 }).catch(() => {});
    }
    const back = {};
    for (const k of Object.keys(have)) {
      // um hv mais antigo não diz o modelo (nem o modo): sem saber o que ele tem, não se mexe nas Settings
      if (have[k] === undefined || want[k] === have[k]) continue;
      const optionChanged = this.last && this.last[k] !== want[k];
      if (first || optionChanged) {
        this.settleUntil = Date.now() + 4000;
        exec(HV, ["ctl", ...cmds[k](want[k])], { timeout: 5000 }).catch(() => {});
      } else if (Date.now() > this.settleUntil) back[k] = have[k];
    }
    this.last = { ...want, hv_background: o.hv_background };
    if (Object.keys(back).length) await this.writeBack(back);
  }

  async writeBack(values) {
    try {
      const path = `${appHome()}/settings.json`;
      const text = await readTextFile(path);
      const j = text ? JSON.parse(text) : {};
      j.layouts = j.layouts || {};
      j.layouts[LAYOUT] = { ...(j.layouts[LAYOUT] || {}), ...values };
      await writeTextFile(path, JSON.stringify(j, null, 2) + "\n", text);
      this.last = { ...this.last, ...values };
    } catch {
      // a app mudou o ficheiro entretanto: tenta-se de novo no próximo ciclo
    }
  }

  ctl(cmd) {
    const fail = (body) => notify({ title: "hv", body, level: "error" });
    exec(HV, ["ctl", cmd], { timeout: 5000 })
      .then((r) => r.code !== 0 && fail((r.stderr || r.stdout || tips(this.status).error).trim()))
      .catch((e) => fail(String(e?.message ?? e)));
  }

  act(a, cx) {
    if (a === "start") {
      // hv desligado: arranca-o num pane à direita; já fica a ouvir
      this.starting = Date.now() + 15000;
      this.key = "starting";
      // sem nenhum espaço aberto não há pane para dividir: cria um espaço novo com o hv
      cx.spawn(async (cx) => {
        const r = await exec("test", ["-x", HV], { timeout: 3000 }).catch(() => ({ code: 1 }));
        if (r.code === 0) return this.startHv();
        this.starting = 0;
        notify({ title: "hv", body: tips(null).missing, level: "error" });
        cx.notify();
      });
      cx.notify();
    } else if (a !== "none") this.ctl(a);
  }

  render() {
    const st = this.status;
    const starting = !st && Date.now() < this.starting;

    // pergunta de permissão: duas respostas redondas, sem texto a mais
    if (st && st.state === "awaiting_permission") {
      const round = (id, icon, color, cmd, tip) =>
        h_flex().id(id).size(34).flex_none().items_center().justify_center().text_color(color).rounded(10)
          .cursor_pointer().hover((s) => s.bg(color + "30")).tooltip(tip)
          .on_click(() => this.ctl(cmd)).child(svg(ICON(icon)).size(26));
      // o bloco flutua num canto da janela e a app trata de o manter lá; nas arestas laterais empilha-se
      const box = placement()?.vertical ? v_flex() : h_flex();
      return box.gap(8).p(2).items_center()
        .child(round("hv-no", "x", "#da3633", "no", `${tips(st).no} — ${st.pending ?? ""}`))
        .child(round("hv-yes", "check", GREEN, "yes", `${tips(st).yes} — ${st.pending ?? ""}`));
    }

    const l = look(st, starting);
    return h_flex().p(2).items_center()
      .child(
        h_flex().id("hv-main").size(34).flex_none().items_center().justify_center()
          .text_color(l.color).rounded(10).cursor_pointer().hover((s) => s.bg(l.color + "30")).tooltip(l.tip)
          .on_click((_e, cx) => this.act(l.act, cx))
          .on_mouse_down("right", () => run("mod.open", { name: "hv-models" })) // clique direito: escolher o modelo
          .child(svg(ICON(l.icon)).size(l.icon === "waves" ? 16 : 26)),
      );
  }
}
