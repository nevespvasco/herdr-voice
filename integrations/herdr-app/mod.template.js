// herdr-voice: tecla da app Herdr para `hv ctl __CMD__`. Gerado por scripts/install-herdr-app.sh.
import { View, div } from "gpui-kit";
import { exec, notify, props, closeOverlay, run, panes, layoutOptions } from "herdr";

const HV = "__HV__";
const CMD = "__CMD__";
const LABEL = "__LABEL__";
const L = (pt, en) => ("__UI__" === "pt" ? pt : en);
const START_IF_DOWN = __STARTFLAG__;

export default class HvCtl extends View {
  init(_props, cx) {
    const overlay = props()?.overlay;
    cx.spawn(async () => {
      try {
        const r = await exec(HV, ["ctl", CMD], { timeout: 5000 });
        const out = (r.stdout || r.stderr || "").trim();
        if (r.code === 3 || (r.code !== 0 && /não está a correr/.test(out))) {
          if (START_IF_DOWN) {
            // abre o hv num pane à direita, na pasta do terminal focado
            // «hv: em segundo plano» (Settings > Look) arranca-o sem interface; senão, num pane à direita
            if (layoutOptions().hv_background === true) exec("sh", ["-c", `setsid -f "${HV}" --no-ui >/dev/null 2>&1`], { timeout: 5000 });
            else if (panes().length) run("pane.split", { direction: "right", argv: [HV] });
            else run("space.new", { argv: [HV] });
            notify({ title: "hv", body: L("A ligar a voz…", "Turning voice on…"), level: "info" });
          } else {
            notify({ title: `hv: ${LABEL}`, body: L("O hv não está a correr. Ctrl+Shift+M liga-o.", "hv is not running. Ctrl+Shift+M starts it."), level: "warning" });
          }
        } else {
          notify({ title: `hv: ${LABEL}`, body: out || "ok", level: r.code === 0 ? "info" : "error" });
        }
      } catch (e) {
        notify({ title: `hv: ${LABEL}`, body: String(e?.message ?? e), level: "error" });
      }
      if (overlay) closeOverlay(overlay);
    });
  }

  render() {
    return div();
  }
}
