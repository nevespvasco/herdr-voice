#!/usr/bin/env node
// hv — conversa por voz com o Claude Code.
//   hv [--cwd DIR] [--text] [--silent] [--no-ui] [--resume ID]
//   hv ctl <voice|mute|stop|narrate|repeat|language [pt|en|auto]|direct [nome|off]|resume-tui|status|yes|no|say TEXTO>
//   hv spike     teste de voz: TTS lê uma frase e o microfone transcreve o que disseres
//   hv doctor    verifica modelos, PipeWire e herdr
//   hv say "frase"  fala uma frase pela saída de áudio escolhida (para confirmares que ouves)
//   hv models [--json]  os modelos que podes usar (Claude e os do Ollama que tens na máquina); escolhe-se em Settings > Look ou com hv ctl model NOME
//   hv log [n]   mostra a sessão mais recente (ou a n-ésima): o que disseste, o que foi percebido, as perguntas e respostas
import { existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../src/config.js";
import { COMMANDS, send } from "../src/control/socket.js";
import { UserError } from "../src/errors.js";
import { problems } from "../src/preflight.js";
import { resolveLanguage, resolveModel, saveModel } from "../src/state.js";

const argv = process.argv.slice(2);

async function main() {
  const sub = argv[0];
  if (sub === "ctl") return ctl(argv.slice(1));
  if (sub === "spike") return (await import("../src/spike.js")).spike(loadConfig());
  if (sub === "doctor") return doctor();
  if (sub === "log") return showLog(argv.slice(1));
  if (sub === "say") return say(argv.slice(1).join(" "));
  if (sub === "mics") return mics();
  if (sub === "models") return models(argv.slice(1));
  if (sub === "model") return model(argv.slice(1).join(" "));
  if (sub === "-h" || sub === "--help" || sub === "help") return help();
  return run();
}

async function say(text: string) {
  const cfg = loadConfig();
  const { OutputWatcher } = await import("../src/audio/pipewire.js");
  const { Speaker } = await import("../src/audio/speaker.js");
  const { Tts } = await import("../src/voice/tts.js");
  const out = new OutputWatcher(cfg.audio.speaker);
  const lang = resolveLanguage(cfg);
  console.log(`Saída: ${out.current.desc} (${out.current.kind})${out.current.kind === "digital" ? " — atenção: é digital" : ""}`);
  const tts = await Tts.create(cfg.modelsDir, cfg.tts.speed, cfg.voices[lang], lang);
  const sp = new Speaker(() => out.target);
  const phrase = text.trim() || (lang === "en" ? "Testing the voice. Can you hear me?" : "A testar a voz. Consegues ouvir-me?");
  sp.enqueue(tts.synth(phrase), phrase);
  await new Promise((r) => sp.once("drained", r));
  process.exit(0);
}

async function ctl(args: string[]) {
  const [cmd, ...rest] = args;
  if (!cmd || !(COMMANDS as readonly string[]).includes(cmd)) {
    console.error(`uso: hv ctl <${COMMANDS.join("|")}>`);
    process.exit(2);
  }
  try {
    const r = await send(cmd, rest.join(" "));
    console.log(r.msg);
    process.exit(r.ok ? 0 : 1);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}

async function run() {
  const { values } = parseArgs({
    args: argv,
    options: {
      cwd: { type: "string" },
      text: { type: "boolean", default: false },
      silent: { type: "boolean", default: false },
      "no-ui": { type: "boolean", default: false },
      resume: { type: "string" },
    },
  });
  const cwd = resolve(values.cwd ?? process.cwd());
  const cfg = loadConfig(cwd);
  const bad = problems(cfg, { textMode: values.text!, silent: values.silent!, lang: resolveLanguage(cfg) });
  if (bad.length) {
    console.error("✖ O hv ainda não pode arrancar:");
    for (const b of bad) console.error(`  • falta ${b.label}${b.fix ? ` → ${b.fix}` : ""}`);
    console.error("  Depois corre: hv doctor");
    process.exit(1);
  }
  if (!values.text) {
    // falha cedo (antes de carregar os modelos) se já houver um hv a ouvir
    const other = await send("status").catch(() => undefined);
    if (other?.ok) {
      console.error("✖ Já há um hv a correr. Duas instâncias a ouvir o mesmo microfone confundem-se.");
      console.error("  Usa o outro, ou arranca uma à parte: HV_SOCK=/tmp/outro.sock hv");
      process.exit(1);
    }
  }
  const { Hv } = await import("../src/main.js");
  const hv = new Hv({ cwd, cfg, textMode: values.text!, silent: values.silent!, resume: values.resume });

  let done = false;
  const quit = (code = 0) => {
    if (done) return;
    done = true;
    hv.shutdown();
    setTimeout(() => process.exit(code), 100);
  };
  hv.on("quit", () => quit());
  process.on("SIGINT", () => quit());
  process.on("SIGTERM", () => quit());

  if (values["no-ui"] || !process.stdout.isTTY) {
    hv.background = !values.text;
    hv.on("entry", (kind: string, text: string) => console.log(`[${kind}] ${text}`));
    hv.fsm.onChange((to) => console.log(`[estado] ${to}`));
    if (values.text) {
      const rl = (await import("node:readline")).createInterface({ input: process.stdin });
      rl.on("line", (l) => hv.handleUtterance(l));
      rl.on("close", () => {
        // espera pelo fim do turno antes de sair (útil em pipes: echo "olá" | hv --text --no-ui)
        const check = () => (hv.fsm.is("idle") ? quit() : setTimeout(check, 300));
        setTimeout(check, 1000);
      });
    }
    try {
      await hv.start();
    } catch (e) {
      fail(e);
      quit(1);
    }
    return;
  }

  const React = await import("react");
  const { render } = await import("ink");
  const { App } = await import("../src/ui/App.js");
  const app = render(React.createElement(App, { hv }), { exitOnCtrlC: false });
  void app.waitUntilExit().then(() => quit());
  try {
    await hv.start();
  } catch (e) {
    app.unmount();
    fail(e);
    quit(1);
  }
}

function fail(e: unknown) {
  if (e instanceof UserError) {
    console.error(`✖ ${e.message}`);
    if (e.hint) console.error(`  → ${e.hint}`);
  } else console.error(e);
}

async function doctor() {
  const { execFileSync } = await import("node:child_process");
  const cfg = loadConfig();
  const ok = (b: boolean, s: string) => console.log(`${b ? "✔" : "✖"} ${s}`);
  const has = (c: string) => {
    try {
      execFileSync("sh", ["-c", `command -v ${c}`], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };
  ok(Number(process.versions.node.split(".")[0]) >= 22, `Node ${process.versions.node}`);
  ok(has("pw-record") && has("pw-play"), "pw-record / pw-play");
  {
    const { OutputWatcher } = await import("../src/audio/pipewire.js");
    const out = new OutputWatcher(cfg.audio.speaker).current;
    ok(out.kind !== "digital", `Saída de áudio: ${out.desc} (${out.kind})${out.kind === "digital" ? ": saída digital, provavelmente sem nada ligado; liga os auscultadores ou usa audio.speaker" : ""}`);
  }
  ok(existsSync(join(cfg.modelsDir, "silero_vad.onnx")), "Silero VAD");
  ok(existsSync(join(cfg.modelsDir, "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8")), "Parakeet TDT v3");
  ok(existsSync(join(cfg.modelsDir, cfg.voices.pt, "tokens.txt")), "Piper pt_PT tugão (voz em português)");
  ok(existsSync(join(cfg.modelsDir, cfg.voices.en, "tokens.txt")), `Piper ${cfg.voices.en.replace(/^vits-piper-/, "")} (voz em inglês: só para "speak English")`);
  {
    const py = cfg.stt.python.replace(/^~/, process.env.HOME ?? "");
    const venv = existsSync(py);
    let gpu = false;
    let model = false;
    if (venv) {
      try {
        const out = execFileSync(py, ["-I", "-c", "import ctranslate2,glob,os;print(ctranslate2.get_cuda_device_count());print(any(glob.glob(os.path.expanduser('~/.cache/huggingface/hub/models--'+'" + cfg.stt.model.replace("/", "--") + "'+'/snapshots/*/model.bin')))) "], { encoding: "utf8", timeout: 20000 }).split("\n");
        gpu = Number(out[0]) > 0;
        model = out[1]?.trim() === "True";
      } catch {
        /* sem faster-whisper */
      }
    }
    const w = cfg.stt.engine === "whisper";
    ok(!w || (venv && model && (gpu || cfg.stt.device === "cpu")), `Whisper (reconhecimento melhor, ${cfg.stt.device}): ${w ? (venv ? (model ? (gpu ? "pronto" : "sem GPU visível") : `modelo ${cfg.stt.model} não está na cache`) : `falta o Python em ${cfg.stt.python}`) : "desligado (stt.engine = parakeet)"}`);
  }
  ok(has("hc"), "hc (herdr-core: escrever em terminais já abertos)");
  ok(has("claude"), "Claude Code (login partilhado com o Agent SDK)");
  const { findHerdrApp } = await import("../src/app/tools.js");
  const appBin = findHerdrApp(cfg.app.bin);
  ok(appBin.includes("/") ? existsSync(appBin) : has(appBin), `herdr-app (o agente abre terminais por ti): ${appBin}`);
  const { findEchoCancelSource, defaultNode } = await import("../src/audio/devices.js");
  const aec = findEchoCancelSource();
  const mic = cfg.audio.mic || defaultNode("source");
  ok(!!mic, `microfone: ${mic || "nenhum"}${cfg.audio.mic ? " (config)" : " (defeito do sistema)"}`);
  ok(!!aec, aec ? `echo-cancel: ${aec}` : "sem fonte echo-cancel (usa headphones ou vê o README)");
  const where = process.env.HERDR_ENV === "1"
    ? `herdr (consola), pane ${process.env.HERDR_PANE_ID}`
    : process.env.HC_TERMINAL_ID
      ? `app Herdr, terminal ${process.env.HC_TERMINAL_ID} (estado por OSC 7501)`
      : "";
  ok(!!where, where || "fora do herdr (funciona igual, sem estado no sidebar)");
}

async function showLog(args: string[]) {
  const { readSession, formatRow, logDir } = await import("../src/log/session-log.js");
  const n = Math.max(1, Number(args[0]) || 1);
  const s = readSession(logDir(), n);
  if (!s) {
    console.log(`Ainda não há sessões gravadas em ${logDir()}.`);
    return;
  }
  console.log(`# ${s.file}\n`);
  for (const r of s.rows) console.log(formatRow(r));
}

async function models(args: string[]) {
  const cfg = loadConfig();
  const { listModels, settingsChoices } = await import("../src/models.js");
  const all = await listModels(cfg.agent.ollamaUrl);
  if (args.includes("--json")) {
    console.log(JSON.stringify({ current: resolveModel(cfg), all: all.map((m) => ({ value: m.value, label: m.label, kind: m.kind, gb: m.gb })), choices: settingsChoices(all).map((m) => ({ value: m.value, label: m.label })) }));
    return;
  }
  const cur = resolveModel(cfg);
  console.log(`Modelo atual: ${cur || "(o do teu Claude Code)"}\n`);
  for (const m of all) {
    const mark = m.value === cur ? "●" : " ";
    const note = m.kind === "claude" ? "nuvem" : `local, ${m.gb ?? "?"} GB${m.tools === false ? ", sem ferramentas (não serve)" : ""}`;
    console.log(` ${mark} ${m.value.padEnd(28)} ${note}`);
  }
  if (!all.some((m) => m.kind === "local")) console.log("\n  (nenhum modelo local: arranca o Ollama e faz «ollama pull mistral», por exemplo)");
  console.log("\nMuda em Settings > Look (hv: modelo), com `hv ctl model NOME`, ou em hv.config.toml ([agent] model).");
}

/** `hv model NOME`: troca o modelo do hv que está a correr; sem hv a correr, fica guardado para o próximo arranque. */
async function model(name: string) {
  const cfg = loadConfig();
  if (!name.trim()) return void console.log(`Modelo: ${resolveModel(cfg) || "(o do teu Claude Code)"}. Escolhe com hv model NOME (hv models lista-os).`);
  const r = await send("model", name.trim()).catch(() => undefined);
  if (r?.ok) return void console.log(r.msg);
  if (r && !r.ok) {
    console.error(r.msg);
    process.exit(1);
  }
  if (!(await import("../src/models.js")).validModel(name.trim())) {
    console.error(`Não conheço o modelo «${name.trim().slice(0, 40)}». Usa sonnet, opus, haiku ou ollama:NOME (hv models lista os teus).`);
    process.exit(1);
  }
  saveModel(cfg, name.trim());
  console.log(`Modelo guardado: ${name.trim()} (o hv usa-o quando arrancar).`);
}

async function mics() {
  const { listAudioNodes, defaultNode } = await import("../src/audio/devices.js");
  const cfg = loadConfig();
  const def = { source: defaultNode("source"), sink: defaultNode("sink") };
  for (const kind of ["source", "sink"] as const) {
    console.log(kind === "source" ? "\nMicrofones (audio.mic):" : "\nSaídas (audio.speaker):");
    for (const n of listAudioNodes().filter((x) => x.kind === kind)) {
      const used = (kind === "source" ? cfg.audio.mic : cfg.audio.speaker) || def[kind];
      console.log(`  ${n.name === used ? "▶" : " "} ${n.description}\n      ${n.name}`);
    }
  }
  console.log("\n▶ = o que o hv usa. Para mudar, põe o nome em hv.config.toml ([audio] mic / speaker).");
}

function help() {
  console.log(`hv — conversa por voz com o Claude Code

  hv                     arranca no diretório atual (UI no terminal)
  hv --cwd DIR           trabalha noutro projeto
  hv --text              sem microfone: escreves em vez de falar
  hv --silent            sem voz (só transcrição)
  hv --no-ui             registo simples em vez da UI
  hv --resume ID         retoma uma sessão do Claude Code
  hv ctl <cmd>           ${COMMANDS.join(" | ")}
                         (voice liga/desliga a conversa: é o "clicar para falar";
                          language [pt|en|auto] muda a língua falada e percebida; direct [nome|off] fala direto com um terminal)
  hv spike               teste de voz (fase 0)
  hv say "frase"         fala pela saída escolhida (diz qual é)
  hv doctor              verifica dependências
  hv log [n]             a sessão mais recente (ou a n-ésima): o que foi ouvido, perguntas e respostas
  hv mics                lista microfones e saídas

  HV_DEBUG=1 mostra latências (STT, 1.ª frase, barge-in).`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
