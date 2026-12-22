#!/usr/bin/env python3
"""Servidor de reconhecimento de voz do hv (faster-whisper).

Uma linha JSON por pedido no stdin:
  {"id": 1, "audio": "<float32 16 kHz em base64>", "lang": "pt" | "en" | null, "prompt": "vocabulário"}
Uma linha JSON por resposta no stdout:
  {"id": 1, "text": "...", "language": "pt", "prob": 0.98, "nsp": 0.01, "lp": -0.2}
A primeira linha é {"ready": true} (ou {"error": "..."}). Tudo o resto vai para o stderr.
Nunca vai à rede: o modelo tem de estar na cache do Hugging Face.
"""
import base64
import json
import os
import sys

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")



def _cuda_libs_env():
    """O venv traz o cuBLAS/cuDNN em site-packages/nvidia/*/lib, mas o ctranslate2 só os acha com LD_LIBRARY_PATH.
    Se faltar, volta a arrancar-se a si próprio com ele definido (uma vez)."""
    import glob
    import importlib.util

    spec = importlib.util.find_spec("nvidia")
    dirs = []
    for base in (list(spec.submodule_search_locations) if spec and spec.submodule_search_locations else []):
        dirs += sorted(glob.glob(os.path.join(base, "*", "lib")))
    if not dirs:
        return
    cur = os.environ.get("LD_LIBRARY_PATH", "")
    have = set(cur.split(":")) if cur else set()
    if all(d in have for d in dirs) or os.environ.get("HV_WHISPER_REEXEC"):
        return
    os.environ["LD_LIBRARY_PATH"] = ":".join(dirs + ([cur] if cur else []))
    os.environ["HV_WHISPER_REEXEC"] = "1"
    os.execv(sys.executable, [sys.executable, "-I", *sys.argv])


_cuda_libs_env()

import numpy as np  # noqa: E402

LANGS = ("pt", "en")


def out(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main():
    model_name = sys.argv[1] if len(sys.argv) > 1 else "mobiuslabsgmbh/faster-whisper-large-v3-turbo"
    device = sys.argv[2] if len(sys.argv) > 2 else "cuda"
    try:
        from faster_whisper import WhisperModel

        compute = "float16" if device == "cuda" else "int8"
        model = WhisperModel(model_name, device=device, compute_type=compute)
        # aquece (compila os kernels) para a primeira frase real não demorar
        silence = np.zeros(16000, dtype=np.float32)
        model.detect_language(silence, language_detection_segments=1)
        list(model.transcribe(silence, language="pt", beam_size=1, without_timestamps=True)[0])
    except Exception as e:  # noqa: BLE001
        out({"error": f"{type(e).__name__}: {e}"})
        return 1
    out({"ready": True, "device": device, "model": model_name})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get("id")
            audio = np.frombuffer(base64.b64decode(req["audio"]), dtype=np.float32)
            lang = req.get("lang")
            prompt = req.get("prompt") or None
            prefer = req.get("prefer") if req.get("prefer") in LANGS else "pt"

            def run(l):
                segs, _info = model.transcribe(
                    audio,
                    language=l,
                    initial_prompt=prompt,
                    beam_size=5,
                    temperature=0.0,
                    vad_filter=False,
                    condition_on_previous_text=False,
                    without_timestamps=True,
                )
                segs = list(segs)
                text = " ".join(s.text.strip() for s in segs).strip()
                nsp = max((s.no_speech_prob for s in segs), default=1.0)
                lp = sum(s.avg_logprob for s in segs) / len(segs) if segs else -9.0
                return text, float(nsp), float(lp)

            prob = 1.0
            if lang in LANGS:
                text, nsp, lp = run(lang)
            elif len(audio) < 16000 * 2.0:
                # frase curta: a deteção de língua engana-se ("Para." → inglês). Transcreve nas duas e fica
                # com a mais confiante, com uma ligeira preferência pela língua atual. Se a atual já sai confiante,
                # a outra nunca lhe ganhava (o máximo de avg_logprob é 0): poupa-se essa passagem
                best = None
                for l in sorted(LANGS, key=lambda x: x != prefer):
                    if best is not None and best[0] >= 0.0:
                        break
                    text, nsp, lp = run(l)
                    score = lp + (0.4 if l == prefer else 0.0)
                    if best is None or score > best[0]:
                        best = (score, l, text, nsp, lp)
                _, lang, text, nsp, lp = best
                prob = 0.6  # incerta: o hv não troca de idioma por frases curtas
            else:
                # só português ou inglês: escolhe o mais provável dos dois
                _, _, allp = model.detect_language(audio, language_detection_segments=1)
                p = {l: pr for l, pr in allp}
                pt, en = p.get("pt", 0.0), p.get("en", 0.0)
                tot = (pt + en) or 1.0
                lang = "pt" if pt >= en else "en"
                prob = max(pt, en) / tot
                text, nsp, lp = run(lang)
            out({"id": rid, "text": text, "language": lang, "prob": round(prob, 3), "nsp": round(nsp, 3), "lp": round(lp, 3)})
        except Exception as e:  # noqa: BLE001
            out({"id": rid, "error": f"{type(e).__name__}: {e}"})
    return 0


if __name__ == "__main__":
    sys.exit(main())
