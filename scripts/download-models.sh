#!/usr/bin/env bash
# Descarrega os modelos do sherpa-onnx para HV_MODELS, ./models se já existir, ou ~/.local/share/hv/models (como src/config.ts).
set -euo pipefail
# messages in Portuguese or English: HV_LANG, else the system language
case "${HV_LANG:-${LC_ALL:-${LANG:-}}}" in pt*) UI=pt ;; *) UI=en ;; esac
L() { if [ "$UI" = pt ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }
cd "$(dirname "$0")/.."
DIR="${HV_MODELS:-}"
if [ -z "$DIR" ]; then
  if [ -d models ]; then DIR=models; else DIR="${XDG_DATA_HOME:-$HOME/.local/share}/hv/models"; fi
fi
mkdir -p "$DIR"
cd "$DIR"
# só ganha o nome final depois de completo: um download interrompido repete-se
PART="$(mktemp -d .part.XXXXXX)"
trap 'rm -rf "$PART"' EXIT
BASE=https://github.com/k2-fsa/sherpa-onnx/releases/download

get() { # url, marker
  if [ -e "$2" ]; then echo "ok: $2"; return; fi
  echo "$(L "a descarregar" downloading) $1"
  case "$1" in
    *.tar.bz2) curl -fL --retry 3 "$1" | tar xj -C "$PART" ;;
    *) curl -fL --retry 3 -o "$PART/$2" "$1" ;;
  esac
  mv "$PART/$2" "$2"
}

get "$BASE/asr-models/silero_vad.onnx" silero_vad.onnx
get "$BASE/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2" sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8
get "$BASE/tts-models/vits-piper-pt_PT-tugao-medium.tar.bz2" vits-piper-pt_PT-tugao-medium
# voz em inglês (só é usada se escolheres inglês: "speak English" ou language = "en")
get "$BASE/tts-models/vits-piper-en_US-lessac-medium.tar.bz2" vits-piper-en_US-lessac-medium
echo "$(L "modelos prontos em" "models ready in") $(pwd)"
