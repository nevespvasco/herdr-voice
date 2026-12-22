#!/usr/bin/env node
// hv: talk to Claude Code out loud. `hv --help` lists everything (help() below).
// Every message has both languages side by side: L("português", "English").
import { existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../src/config.js";
import { watchApp } from "../src/app/alive.js";
import { cliLang } from "../src/cli-lang.js";
import { PLUGIN_ACTIONS, notify, openPane, pluginCwd } from "../src/herdr/plugin.js";
import { COMMANDS, NotRunning, send } from "../src/control/socket.js";
import { UserError } from "../src/errors.js";
import { problems } from "../src/preflight.js";
import { lastSession, loadVoice, resolveLanguage, resolveModel, saveModel } from "../src/state.js";

const argv = process.argv.slice(2);
let ui: ReturnType<typeof cliLang> | undefined;
const L = (pt: string, en: string): string => ((ui ??= cliLang()) === "en" ? en : pt);
/** The app's keys use this to tell «not running» from any other failure. */
const EXIT_NOT_RUNNING = 3;

async function main() {
  const sub = argv[0];
  if (sub === "ctl") return ctl(argv.slice(1));
  if (sub === "plugin") return plugin(argv[1] ?? "");
  if (sub === "spike") return (await import("../src/spike.js")).spike(loadConfig(), cliLang());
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
  console.log(`${L("Saída", "Output")}: ${out.current.desc} (${out.current.kind})${out.current.kind === "digital" ? L(" — atenção: é digital", " (careful: digital)") : ""}`);
  const tts = await Tts.create(cfg.modelsDir, cfg.tts.speed, cfg.voices[lang], lang);
  const sp = new Speaker(() => out.target);
  const prefs = loadVoice();
  tts.rate = prefs.rate;
  sp.volume = prefs.volume;
  const phrase = text.trim() || (lang === "en" ? "Testing the voice. Can you hear me?" : "A testar a voz. Consegues ouvir-me?");
  sp.enqueue(tts.synth(phrase), phrase);
  await new Promise((r) => sp.once("drained", r));
  process.exit(0);
}

/** The actions of herdr-plugin.toml: `voice` also starts hv, in a pane next to the one you are in. */
async function plugin(action: string) {
  if (!PLUGIN_ACTIONS.includes(action)) {
    console.error(`hv plugin <${PLUGIN_ACTIONS.join("|")}>`);
    process.exit(2);
  }
  try {
    const r = await send(action);
    console.log(r.msg);
    if (r.ok) return;
    process.exitCode = 1;
    notify(r.msg);
  } catch (e) {
    if (e instanceof NotRunning && action === "voice") return openPane();
    const text = e instanceof NotRunning ? L("O hv não está a correr. Liga primeiro a voz.", "hv is not running. Turn the voice on first.") : (e as Error).message;
    console.error(text);
    notify(text);
    process.exitCode = 1;
  }
}

async function ctl(args: string[]) {
  const [cmd, ...rest] = args;
  if (!cmd || !(COMMANDS as readonly string[]).includes(cmd)) {
    console.error(`${L("uso", "usage")}: hv ctl <${COMMANDS.join("|")}>`);
    process.exit(2);
  }
  try {
    const r = await send(cmd, rest.join(" "));
    console.log(r.msg);
    process.exit(r.ok ? 0 : 1);
  } catch (e) {
    if (!(e instanceof NotRunning)) {
      console.error((e as Error).message);
      process.exit(1);
    }
    const pt = "O hv não está a correr. Abre um terminal e corre: hv";
    const text = L(pt, "hv is not running. Open a terminal and run: hv");
    // keys installed in the Herdr app before the exit code existed look for the Portuguese text to start hv
    console.error(process.stderr.isTTY || text === pt ? text : `${text} (${pt})`);
    process.exit(EXIT_NOT_RUNNING);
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
      continue: { type: "boolean", short: "c", default: false },
    },
  });
  const from = values.cwd ?? pluginCwd();
  if (from === null) {
    console.error(L("✖ A pasta deste painel já não existe. Abre o hv a partir de um painel numa pasta que exista.", "✖ This pane's folder no longer exists. Open hv from a pane in a folder that does."));
    process.exit(1);
  }
  const cwd = resolve(from ?? process.cwd());
  const cfg = loadConfig(cwd);
  const bad = problems(cfg, { textMode: values.text!, silent: values.silent!, lang: resolveLanguage(cfg), ui: cliLang(cfg) });
  if (bad.length) {
    console.error(L("✖ O hv ainda não pode arrancar:", "✖ hv cannot start yet:"));
    for (const b of bad) console.error(`  • ${L("falta", "missing:")} ${b.label}${b.fix ? ` → ${b.fix}` : ""}`);
    console.error(L("  Depois corre: hv doctor", "  Then run: hv doctor"));
    process.exit(1);
  }
  if (!values.text) {
    // falha cedo (antes de carregar os modelos) se já houver um hv a ouvir
    const other = await send("status").catch(() => undefined);
    if (other?.ok) {
      console.error(L("✖ Já há um hv a correr. Duas instâncias a ouvir o mesmo microfone confundem-se.", "✖ hv is already running. Two instances listening to the same microphone get confused."));
      console.error(L("  Usa o outro, ou arranca uma à parte: HV_SOCK=/tmp/outro.sock hv", "  Use that one, or start a separate one: HV_SOCK=/tmp/other.sock hv"));
      process.exit(1);
    }
  }
  const resume = values.resume ?? (values.continue ? lastSession(cwd) : undefined);
  if (values.continue && !resume) console.error(L("Ainda não há uma conversa nesta pasta: começo uma nova.", "There is no conversation in this folder yet: starting a new one."));
  const { Hv } = await import("../src/main.js");
  const hv = new Hv({ cwd, cfg, textMode: values.text!, silent: values.silent!, resume });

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
    // sem terminal nenhum: foi a app Herdr que o lançou em segundo plano, e fecha com ela
    if (hv.background && !process.stdin.isTTY && !process.stdout.isTTY && !process.stderr.isTTY) watchApp(() => quit());
    hv.on("entry", (kind: string, text: string) => console.log(`[${kind}] ${text}`));
    hv.fsm.onChange((to) => console.log(`[${L("estado", "state")}] ${to}`));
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
    ok(out.kind !== "digital", `${L("Saída de áudio", "Audio output")}: ${out.desc} (${out.kind})${out.kind === "digital" ? L(": saída digital, provavelmente sem nada ligado; liga os auscultadores ou usa audio.speaker", ": digital output, probably with nothing connected; connect headphones or set audio.speaker") : ""}`);
  }
  ok(existsSync(join(cfg.modelsDir, "silero_vad.onnx")), "Silero VAD");
  ok(existsSync(join(cfg.modelsDir, "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8")), "Parakeet TDT v3");
  ok(existsSync(join(cfg.modelsDir, cfg.voices.pt, "tokens.txt")), `Piper ${cfg.voices.pt.replace(/^vits-piper-/, "")} (${L("voz em português", "Portuguese voice")})`);
  ok(existsSync(join(cfg.modelsDir, cfg.voices.en, "tokens.txt")), `Piper ${cfg.voices.en.replace(/^vits-piper-/, "")} (${L("voz em inglês", "English voice")})`);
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
    ok(!w || (venv && model && (gpu || cfg.stt.device === "cpu")), `Whisper (${L("reconhecimento melhor", "better recognition")}, ${cfg.stt.device}): ${w ? (venv ? (model ? (gpu ? L("pronto", "ready") : L("sem GPU visível", "no GPU found")) : L(`modelo ${cfg.stt.model} não está na cache`, `model ${cfg.stt.model} is not in the cache`)) : L(`falta o Python em ${cfg.stt.python}`, `no Python at ${cfg.stt.python}`)) : L("desligado (stt.engine = parakeet)", "off (stt.engine = parakeet)")}`);
  }
  ok(has("hc"), L("hc (herdr-core: escrever em terminais já abertos)", "hc (herdr-core: type into terminals that are already open)"));
  ok(has("claude"), L("Claude Code (login partilhado com o Agent SDK)", "Claude Code (login shared with the Agent SDK)"));
  const { findHerdrApp } = await import("../src/app/tools.js");
  const appBin = findHerdrApp(cfg.app.bin);
  ok(appBin.includes("/") ? existsSync(appBin) : has(appBin), `herdr-app (${L("o agente abre terminais por ti", "the agent opens terminals for you")}): ${appBin}`);
  const { findEchoCancelSource, defaultNode } = await import("../src/audio/devices.js");
  const aec = findEchoCancelSource();
  const mic = cfg.audio.mic || defaultNode("source");
  ok(!!mic, `${L("microfone", "microphone")}: ${mic || L("nenhum", "none")}${cfg.audio.mic ? " (config)" : L(" (defeito do sistema)", " (system default)")}`);
  ok(!!aec, aec ? `echo-cancel: ${aec}` : L("sem fonte echo-cancel (usa headphones ou vê docs/reference.md)", "no echo-cancel source (use headphones or see docs/reference.md)"));
  const where = process.env.HERDR_ENV === "1"
    ? `herdr (${L("consola", "console")}), pane ${process.env.HERDR_PANE_ID}`
    : process.env.HC_TERMINAL_ID
      ? L(`app Herdr, terminal ${process.env.HC_TERMINAL_ID} (estado por OSC 7501)`, `Herdr app, terminal ${process.env.HC_TERMINAL_ID} (state through OSC 7501)`)
      : "";
  ok(!!where, where || L("fora do herdr (funciona igual, sem estado no sidebar)", "outside herdr (works the same, without state in the sidebar)"));
}

async function showLog(args: string[]) {
  const { readSession, formatRow, logDir } = await import("../src/log/session-log.js");
  const n = Math.max(1, Number(args[0]) || 1);
  const s = readSession(logDir(), n);
  if (!s) {
    console.log(L(`Ainda não há sessões gravadas em ${logDir()}.`, `No sessions recorded yet in ${logDir()}.`));
    return;
  }
  console.log(`# ${s.file}\n`);
  for (const r of s.rows) console.log(formatRow(r, cliLang()));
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
  console.log(`${L("Modelo atual", "Current model")}: ${cur || L("(o do teu Claude Code)", "(your Claude Code default)")}\n`);
  for (const m of all) {
    const mark = m.value === cur ? "●" : " ";
    const note = m.kind === "claude" ? L("nuvem", "cloud") : `local, ${m.gb ?? "?"} GB${m.tools === false ? L(", sem ferramentas (não serve)", ", no tool support (will not work)") : ""}`;
    console.log(` ${mark} ${m.value.padEnd(28)} ${note}`);
  }
  if (!all.some((m) => m.kind === "local")) console.log(L("\n  (nenhum modelo local: arranca o Ollama e faz «ollama pull mistral», por exemplo)", "\n  (no local models: start Ollama and run `ollama pull mistral`, for example)"));
  console.log(L("\nMuda em Settings > Look (hv: modelo), com `hv model NOME`, ou em hv.config.toml ([agent] model).", "\nChange it in Settings > Look, with `hv model NAME`, or in hv.config.toml ([agent] model)."));
}

/** `hv model NOME`: troca o modelo do hv que está a correr; sem hv a correr, fica guardado para o próximo arranque. */
async function model(name: string) {
  const cfg = loadConfig();
  if (!name.trim()) return void console.log(L(`Modelo: ${resolveModel(cfg) || "(o do teu Claude Code)"}. Escolhe com hv model NOME (hv models lista-os).`, `Model: ${resolveModel(cfg) || "(your Claude Code default)"}. Choose with hv model NAME (hv models lists them).`));
  const r = await send("model", name.trim()).catch(() => undefined);
  if (r?.ok) return void console.log(r.msg);
  if (r && !r.ok) {
    console.error(r.msg);
    process.exit(1);
  }
  if (!(await import("../src/models.js")).validModel(name.trim())) {
    console.error(L(`Não conheço o modelo «${name.trim().slice(0, 40)}». Usa sonnet, opus, haiku ou ollama:NOME (hv models lista os teus).`, `I don't know the model "${name.trim().slice(0, 40)}". Use sonnet, opus, haiku or ollama:NAME (hv models lists yours).`));
    process.exit(1);
  }
  saveModel(cfg, name.trim());
  console.log(L(`Modelo guardado: ${name.trim()} (o hv usa-o quando arrancar).`, `Model saved: ${name.trim()} (hv will use it when it starts).`));
}

async function mics() {
  const { listAudioNodes, defaultNode } = await import("../src/audio/devices.js");
  const cfg = loadConfig();
  const def = { source: defaultNode("source"), sink: defaultNode("sink") };
  for (const kind of ["source", "sink"] as const) {
    console.log(kind === "source" ? L("\nMicrofones (audio.mic):", "\nMicrophones (audio.mic):") : L("\nSaídas (audio.speaker):", "\nOutputs (audio.speaker):"));
    for (const n of listAudioNodes().filter((x) => x.kind === kind)) {
      const used = (kind === "source" ? cfg.audio.mic : cfg.audio.speaker) || def[kind];
      console.log(`  ${n.name === used ? "▶" : " "} ${n.description}\n      ${n.name}`);
    }
  }
  console.log(L("\n▶ = o que o hv usa. Para mudar, põe o nome em hv.config.toml ([audio] mic / speaker).", "\n▶ = what hv uses. To change it, put the name in hv.config.toml ([audio] mic / speaker)."));
}

function help() {
  const rows: [string, string, string][] = [
    ["hv", "arranca no diretório atual", "start in the current folder"],
    ["hv --continue, -c", "continua a última conversa desta pasta", "continue the last conversation in this folder"],
    ["hv --resume ID", "retoma uma sessão do Claude Code", "resume a Claude Code session"],
    ["hv --cwd DIR", "trabalha noutro projeto", "work in another project"],
    ["hv --text", "sem microfone: escreves em vez de falar", "no microphone: type instead of talking"],
    ["hv --silent", "sem voz (só transcrição)", "no voice (text only)"],
    ["hv --no-ui", "registo simples em vez da interface", "plain log instead of the interface"],
    ["", "", ""],
    ["hv doctor", "verifica modelos, áudio e GPU", "check models, audio and GPU"],
    ["hv say \"...\"", "fala uma frase, para testares a saída", "speak a phrase, to test the output"],
    ["hv mics", "lista microfones e saídas", "list microphones and outputs"],
    ["hv models", "os modelos que podes usar", "the models you can use"],
    ["hv model NAME", "escolhe o modelo", "choose the model"],
    ["hv log [n]", "a sessão mais recente, ou a n-ésima", "the latest session, or the n-th"],
    ["hv spike", "teste de voz: fala e transcreve", "voice test: speaks and transcribes"],
    ["", "", ""],
    ["hv ctl <cmd>", "comanda o hv que está a correr:", "control the hv that is running:"],
  ];
  console.log(`${L("hv — conversa por voz com o Claude Code", "hv: talk to Claude Code out loud")}\n`);
  for (const [cmd, pt, en] of rows) console.log(cmd ? `  ${cmd.padEnd(20)} ${L(pt, en)}` : "");
  console.log(`    ${COMMANDS.join(" | ")}`);
  console.log(L("    language [pt|en|auto] · allow [ask|do|auto|off] · speed [+|-] · volume [+|-] · direct [nome|off]", "    language [pt|en|auto] · allow [ask|do|auto|off] · speed [+|-] · volume [+|-] · direct [name|off]"));
  console.log(L("\n  HV_LANG=pt|en escolhe a língua. HV_DEBUG=1 mostra latências.", "\n  HV_LANG=pt|en chooses the language. HV_DEBUG=1 shows timings."));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
