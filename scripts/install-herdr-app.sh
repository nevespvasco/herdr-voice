#!/usr/bin/env bash
# Instala o hv na app Herdr: o botão flutuante "falar com o Claude" (mod hv-button, uma janela sem moldura) e as teclas (mods mínimas hv-*, atalhos em keys.json). Faz cópia de segurança do que altera.
# Ctrl+Shift+M (e o botão) ligam a conversa e arrancam o hv se não estiver a correr.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOME_APP="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
HV="$HOME/.local/bin/hv"
LAYOUT_NAME="${HV_LAYOUT:-main-hv}"
# messages in Portuguese or English: HV_LANG, else the system language
case "${HV_LANG:-${LC_ALL:-${LANG:-}}}" in pt*) UI=pt ;; *) UI=en ;; esac
L() { if [ "$UI" = pt ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }
# quem já instalou em português fica com as etiquetas como estão
if [ -z "${HV_LANG:-}" ] && grep -q '"hv: perguntas"' "$HOME_APP/layouts/$LAYOUT_NAME.json" 2>/dev/null; then UI=pt; fi
TPL="$ROOT/integrations/herdr-app/mod.template.js"
[ -x "$HV" ] || { echo "$(L "falta $HV: corre primeiro scripts/install-bin.sh" "$HV is missing: run scripts/install-bin.sh first")"; exit 1; }

make_mod() { # nome comando etiqueta startflag
  local d="$HOME_APP/mods/hv-$1"; mkdir -p "$d"
  printf '{ "place": "none", "title": "hv: %s", "overlay": { "kind": "popup", "at": "top", "offset": 40, "width": 1, "height": 1 } }\n' "$3" > "$d/mod.json"
  sed -e "s|__HV__|$HV|g" -e "s|__CMD__|$2|g" -e "s|__LABEL__|$3|g" -e "s|__STARTFLAG__|$4|g" -e "s|__UI__|$UI|g" "$TPL" > "$d/main.js"
}
make_mod voice   voice       "$(L Voz Voice)"                      true
make_mod stop    stop        "$(L Parar Stop)"                     false
make_mod narrate narrate     "$(L Narração Narration)"             false
make_mod tui     resume-tui  "$(L "Abrir no TUI" "Open in the TUI")" false
# escolher o modelo: caixa de pesquisa + lista (Ctrl+Shift+O, ou clique direito no botão)
M="$HOME_APP/mods/hv-models"; mkdir -p "$M"
SRC="$ROOT/integrations/herdr-app/hv-models/mods/hv-models"
cp "$SRC/mod.json" "$M/"
sed -e "s|^const UI = .*|const UI = \"$UI\";|" "$SRC/main.js" > "$M/main.js"
rm -rf "$HOME_APP/mods/hv-model-select" # o select na barra foi retirado: o modelo escolhe-se nas Settings ou com Ctrl+Shift+J

KEYS="$HOME_APP/keys.json"
[ -f "$KEYS.bak-hv" ] || cp "$KEYS" "$KEYS.bak-hv"
python3 - "$KEYS" "$UI" <<'PY'
import json, sys
p = sys.argv[1]; k = json.load(open(p)); g = k.setdefault("global", {})
want = {"ctrl-shift-m": "mod.open:hv-voice", "ctrl-shift-s": "mod.open:hv-stop",
        "ctrl-shift-y": "mod.open:hv-narrate", "ctrl-shift-u": "mod.open:hv-tui", "ctrl-shift-j": "mod.open:hv-models"}
for key, action in want.items():
    if g.get(key, action) != action:
        print(f"aviso: {key} já estava ligado a {g[key]}; substituído" if sys.argv[2] == "pt" else f"warning: {key} was bound to {g[key]}; replaced")
    g[key] = action
json.dump(k, open(p, "w"), indent=2, ensure_ascii=False); open(p, "a").write("\n")
PY
rm -rf "$HOME_APP/mods/hv-mute" # nome antigo
for m in voice stop narrate tui models; do herdr-app check "$HOME_APP/mods/hv-$m" >/dev/null 2>&1 || ~/.local/bin/herdr-app check "$HOME_APP/mods/hv-$m"; done
echo "$(L "instalado: Ctrl+Shift+M (liga/desliga a voz), Ctrl+Shift+S (parar), Ctrl+Shift+Y (narração), Ctrl+Shift+U (TUI), Ctrl+Shift+J (modelo)" "installed: Ctrl+Shift+M (voice on/off), Ctrl+Shift+S (stop), Ctrl+Shift+Y (narration), Ctrl+Shift+U (TUI), Ctrl+Shift+J (model)")"

# --- botão flutuante ---
B="$HOME_APP/mods/hv-button"; mkdir -p "$B"
SRC="$ROOT/integrations/herdr-app/hv-button/mods/hv-button"
cp "$SRC/mod.json" "$SRC"/*.svg "$B/"
sed -e "s|^const UI = .*|const UI = \"$UI\";|" -e "s|^const LAYOUT = .*|const LAYOUT = \"$LAYOUT_NAME\";|" "$SRC/main.js" > "$B/main.js"
# o botão é uma janela sem moldura nem fundo (só o ícone; fundo ao passar o rato) que a app guarda e reabre sozinha.
# Versões intermédias puseram-no num bloco flutuante do layout (a app desenha-lhe uma moldura): tira-o de lá
LAYOUT="$HOME_APP/layouts/main.json"
if [ -f "$LAYOUT" ] && grep -q '"hv-button"' "$LAYOUT"; then
  python3 - "$LAYOUT" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p))
def walk(n):
    if "floating" in n:
        n["floating"] = [f for f in n["floating"] if f.get("id") != "hv-button"]
        if not n["floating"]: del n["floating"]
    for c in n.get("children", []): walk(c)
walk(d)
json.dump(d, open(p, "w"), indent=2, ensure_ascii=False); open(p, "a").write("\n")
PY
fi

# --- integração na app: opções em Settings > Look e o hv no menu de programas ---
# O layout «main» é da Herdr: se for editado, no arranque seguinte a app repõe o original e guarda a edição em main-edited-N.
# Por isso as opções vão para uma cópia pessoal (main-hv), que é nossa e nunca é atualizada pela app.
SHIPPED="$HOME_APP/layouts/main.json"
LAYOUT="$HOME_APP/layouts/$LAYOUT_NAME.json"
if [ -f "$SHIPPED" ] && grep -q '"hv_permissions"' "$SHIPPED" && [ -f "$SHIPPED.bak-hv" ] && ! grep -q '"hv_permissions"' "$SHIPPED.bak-hv"; then
  cp "$SHIPPED.bak-hv" "$SHIPPED" # versões anteriores do instalador editavam o main
fi
if [ -f "$SHIPPED" ] || [ -f "$LAYOUT" ]; then
  [ -f "$LAYOUT" ] || cp "$SHIPPED" "$LAYOUT"
  # os modelos que há nesta máquina (Claude e os do Ollama) para a fila «hv: modelo»; sem o hv instalado, só o Claude
MODELS_JSON="$("$HV" models --json 2>/dev/null || echo '{}')"
python3 - "$LAYOUT" "$MODELS_JSON" "$UI" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); o = d.setdefault("options", {})
L = lambda pt, en: pt if sys.argv[3] == "pt" else en
try:
    m = json.loads(sys.argv[2])
except Exception:
    m = {}
choices = (m.get("choices") or [{"value": "sonnet", "label": "Sonnet"}, {"value": "opus", "label": "Opus"}])[:6]
cur = m.get("current") or "sonnet"
o.pop("hv_model", None) # reinsere-se no fim (depois de «hv: língua»)
o.pop("hv_model_pick", None) # tentativa antiga: um interruptor que abria a lista
o["hv_permissions"] = {"kind": "choice", "label": L("hv: perguntas", "hv: questions"), "description": L("Fazer: executa o que pedes e só pergunta nas dúvidas. Livre: nunca pergunta.", "Do: does what you ask and only checks when in doubt. Free: never asks."), "default": "do",
  "choices": [{"value": "ask", "label": L("Perguntar", "Ask")}, {"value": "do", "label": L("Fazer", "Do")}, {"value": "auto", "label": L("Livre", "Free")}]}
o["hv_narration"] = {"kind": "switch", "label": L("hv: narração", "hv: narration"), "description": L("Diz o que está a fazer enquanto trabalha.", "Says what it is doing while it works."), "default": True}
o["hv_background"] = {"kind": "switch", "label": L("hv: em segundo plano", "hv: in the background"), "description": L("Sem pane nem tab: só o ouves. Ao mudar, reinicia na mesma sessão.", "No pane or tab: you only hear it. Changing it restarts hv in the same session."), "default": False}
o["hv_language"] = {"kind": "choice", "label": L("hv: língua", "hv: language"), "description": L("Automática responde na tua língua.", "Auto answers in the language you speak."), "default": "auto",
  "choices": [{"value": "auto", "label": "Auto"}, {"value": "pt", "label": "PT"}, {"value": "en", "label": "EN"}]}
# versões anteriores puseram um select do modelo na barra da app: volta a barra de separadores da Herdr como estava
def unwrap(n):
    ch = n.get("children", [])
    for i, c in enumerate(ch):
        if c.get("id") == "tabs-bar" and c.get("type") == "row":
            tabs = next((x for x in c.get("children", []) if x.get("id") == "tabs"), None)
            if tabs:
                tabs["size"] = {"px": 46}
                ch[i] = tabs
                return True
        if unwrap(c):
            return True
    return False
unwrap(d)
o["hv_model"] = {"kind": "choice", "label": L("hv: modelo", "hv: model"), "description": L("Sonnet e Opus são na nuvem; os outros correm na tua máquina. Com pesquisa: Ctrl+Shift+J.", "Sonnet and Opus run in the cloud; the others on your machine. With search: Ctrl+Shift+J."),
  "default": cur if any(c["value"] == cur for c in choices) else choices[0]["value"], "choices": choices}
json.dump(d, open(p, "w"), indent=2, ensure_ascii=False); open(p, "a").write("\n")
PY
  echo "$(L "layout «$LAYOUT_NAME»: cópia do main com as opções do hv (muda para ele em Settings > Look, ou palette: Switch layout)" "layout $LAYOUT_NAME: a copy of main with the hv options (switch to it in Settings > Look, or palette: Switch layout)")"
else
  echo "$(L "aviso: não encontrei o layout main; sem as opções do hv em Settings > Look" "warning: the main layout was not found; no hv options in Settings > Look")"
fi
PROGS="$HOME_APP/programs.json"
[ -f "$PROGS" ] && { [ -f "$PROGS.bak-hv" ] || cp "$PROGS" "$PROGS.bak-hv"; }
python3 - "$PROGS" "$HV" "$(L "hv voz" "hv voice")" <<'PY'
import json, os, sys
p, hv = sys.argv[1], sys.argv[2]
d = json.load(open(p)) if os.path.exists(p) else {}
d.setdefault("programs", {})["hv"] = {"name": sys.argv[3], "icon": "mods/hv-button/waves.svg", "tint": True, "tile": "#1f6feb", "color": "#ffffff", "match": ["hv"], "run": [hv]}
json.dump(d, open(p, "w"), indent=2, ensure_ascii=False); open(p, "a").write("\n")
PY
herdr-app check "$B" >/dev/null 2>&1 || ~/.local/bin/herdr-app check "$B"
APP="$(command -v herdr-app || echo "$HOME/.local/bin/herdr-app")"
"$APP" do overlay.close '{"id":"hv-button"}' >/dev/null 2>&1 || true
"$APP" do mod.open '{"name":"hv-button"}' >/dev/null 2>&1 || true
echo "$(L "instalado: botão hv (só o ícone; arrasta-o para onde quiseres), opções do hv em Settings > Look e o hv no menu de programas" "installed: the hv button (only the icon; drag it anywhere), the hv options in Settings > Look, and hv in the programs menu")"
