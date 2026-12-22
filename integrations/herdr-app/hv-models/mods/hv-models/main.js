// herdr-voice: escolher o modelo do agente com uma caixa de pesquisa e uma lista (Ctrl+Shift+J, ou clique direito no botão do hv).
// Mostra o Claude e os modelos que tens na máquina (Ollama), com o atual marcado. Funciona tal como está; scripts/install-herdr-app.sh só ajusta UI.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, notify, theme, props, closeOverlay, checking, home } from "herdr";

const HV = `${home()}/.local/bin/hv`;
const UI = "en";
const L = (pt, en) => (UI === "pt" ? pt : en);
const MISSING = L("O hv não está instalado. Vê github.com/nevespvasco/herdr-voice", "hv is not installed. See github.com/nevespvasco/herdr-voice");

export default class HvModels extends View {
  init(_props, cx) {
    this.filter = "";
    this.at = 0;
    this.models = null; // [{value,label,kind,gb}]
    this.current = "";
    this.error = "";
    this.input = InputState.new({ placeholder: L("Procurar um modelo…", "Search for a model…") });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this.at = 0;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.pick(this.rows()[this.at], cx));
    this.input.focus();
    cx.timer.after(400, () => this.input.focus());
    this.handle = cx.focus_handle();
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        const there = await exec("test", ["-x", HV], { timeout: 3000 });
        if (there.code !== 0) throw new Error(MISSING);
        const r = await exec(HV, ["models", "--json"], { timeout: 6000 });
        const j = JSON.parse(r.stdout);
        this.models = j.all ?? [];
        this.current = j.current || "";
        // o modelo do hv que está a correr manda sobre o da config
        const s = await exec(HV, ["ctl", "status"], { timeout: 3000 }).catch(() => null);
        if (s && s.code === 0) {
          try {
            this.current = JSON.parse(s.stdout).model ?? this.current;
          } catch {}
        }
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.models = [];
      }
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  rows() {
    const f = this.filter.trim().toLowerCase();
    const all = this.models ?? [];
    const hit = (m) => !f || `${m.label} ${m.value} ${m.kind === "local" ? "local ollama" : "nuvem claude"}`.toLowerCase().includes(f);
    const rows = all.filter(hit);
    // um nome que não está na lista mas é válido (ollama:x, um id completo do Claude) escolhe-se a escrever
    const typed = this.filter.trim();
    if (typed && !all.some((m) => m.value === typed) && /^(ollama:\S+|claude-\S+)$/i.test(typed)) rows.push({ value: typed, label: typed, kind: typed.startsWith("ollama:") ? "local" : "claude", custom: true });
    return rows;
  }

  pick(m, cx) {
    if (!m) return;
    this.close();
    exec(HV, ["model", m.value], { timeout: 8000 }).then((r) => {
      const out = (r.stdout || r.stderr || "").trim();
      notify({ title: L("hv: modelo", "hv: model"), body: out || m.label, level: r.code === 0 ? "info" : "error" });
    });
  }

  render() {
    const t = theme();
    const rows = this.rows();
    if (this.at >= rows.length) this.at = Math.max(0, rows.length - 1);
    const note = (m) => (m.kind === "local" ? `${L("na tua máquina", "on your machine")}${m.gb ? ` · ${m.gb} GB` : ""}` : L("nuvem · Claude", "cloud · Claude"));

    const row = (m, i) =>
      h_flex()
        .id(`hvm-${m.value}`)
        .mx(4)
        .px(10)
        .h(44)
        .rounded(8)
        .gap(10)
        .items_center()
        .cursor_pointer()
        .when(i === this.at, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.pick(m, cx))
        .child(div().w(14).text_color(t.accent).child(m.value === this.current ? "●" : ""))
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .child(div().truncate().text_color(t.foreground).font_semibold().child(m.label))
            .child(div().truncate().text_size(11).text_color(t.dim).child(m.custom ? L("usar este nome", "use this name") : note(m))),
        );

    return v_flex()
      .id("hv-models")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(18)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (!rows.length) return;
        if (k === "down") this.at = (this.at + 1) % rows.length;
        else if (k === "up") this.at = (this.at + rows.length - 1) % rows.length;
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        h_flex()
          .items_center()
          .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(L("Modelo do hv", "hv model")))
          .child(div().id("hvm-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc")),
      )
      .child(
        h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
          .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)),
      )
      .child(
        v_flex()
          .id("hvm-list")
          .min_h(0)
          .overflow_hidden()
          .children(
            this.models === null
              ? [div().px(14).py(8).text_color(t.dim).child(L("A procurar os modelos…", "Looking for models…"))]
              : rows.length
                ? rows.map(row)
                : [div().px(14).py(8).text_color(t.dim).child(this.error ? `${L("Erro", "Error")}: ${this.error}` : L("Nenhum modelo com esse nome. Para um local, escreve ollama:NOME.", "No model with that name. For a local one, type ollama:NAME."))],
          ),
      );
  }
}
