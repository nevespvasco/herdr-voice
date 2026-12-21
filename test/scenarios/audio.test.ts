import assert from "node:assert/strict";
import test from "node:test";
import { chooseOutput, OutputWatcher, sinkKind } from "../../src/audio/pipewire.js";
import { applySubstitutions, isFiller } from "../../src/speech/intent.js";
import { loadConfig } from "../../src/config.js";
import { formatRow } from "../../src/log/session-log.js";
import { withRig } from "../helpers/fakes.js";

const DIGITAL = { kind: "sink" as const, name: "alsa_output.pci-0000_00_1f.3.iec958-stereo", description: "Generic HD Audio Digital Stereo (IEC958)" };
const HDMI = { kind: "sink" as const, name: "alsa_output.pci-0000_01_00.1.hdmi-stereo", description: "Generic Graphics Audio Digital Stereo (HDMI)" };
const EARBUDS = { kind: "sink" as const, name: "bluez_output.00_11_22_33_44_55.1", description: "Travel Earbuds" };
const ANALOG = { kind: "sink" as const, name: "alsa_output.pci.analog-stereo", description: "Built-in Audio Analog Stereo" };

test("output: classifies digital, bluetooth and analog sinks", () => {
  assert.equal(sinkKind(DIGITAL), "digital");
  assert.equal(sinkKind(HDMI), "digital");
  assert.equal(sinkKind(EARBUDS), "bluetooth");
  assert.equal(sinkKind(ANALOG), "other");
});

test("output: in auto mode, a digital default is swapped for another sink if one exists; otherwise it follows the system and warns", () => {
  // only digital sinks (the earbuds disconnected): stay on the system default and report «digital» so it can warn
  let o = chooseOutput([DIGITAL, HDMI], DIGITAL.name);
  assert.equal(o.kind, "digital");
  assert.equal(o.target, "");
  // earbuds connected but the system still points at the digital sink: switch to the earbuds
  o = chooseOutput([DIGITAL, HDMI, EARBUDS], DIGITAL.name);
  assert.equal(o.name, EARBUDS.name);
  assert.equal(o.target, EARBUDS.name);
  assert.equal(o.kind, "bluetooth");
  // the default is already fine: leave it alone (follow system changes)
  o = chooseOutput([DIGITAL, EARBUDS], EARBUDS.name);
  assert.equal(o.target, "");
  assert.equal(o.name, EARBUDS.name);
  // no information at all (no wpctl): do nothing
  o = chooseOutput([], "");
  assert.equal(o.target, "");
});

test("output: «default» leaves things alone and a fixed sink name is respected", () => {
  assert.equal(chooseOutput([DIGITAL, EARBUDS], DIGITAL.name, "default").target, "");
  const o = chooseOutput([DIGITAL, EARBUDS, ANALOG], EARBUDS.name, ANALOG.name);
  assert.equal(o.target, ANALOG.name);
  assert.equal(o.kind, "other");
});

test("output: the watcher reports when headphones connect and disconnect", () => {
  let sinks = [DIGITAL];
  let def = DIGITAL.name;
  const w = new OutputWatcher("", { list: () => sinks, def: () => def });
  const seen: string[] = [];
  w.on("change", (o) => seen.push(o.kind));
  assert.equal(w.current.kind, "digital");
  w.refresh();
  assert.deepEqual(seen, [], "no change, no notice");
  sinks = [DIGITAL, EARBUDS];
  def = EARBUDS.name;
  w.refresh();
  sinks = [DIGITAL];
  def = DIGITAL.name;
  w.refresh();
  assert.deepEqual(seen, ["bluetooth", "digital"]);
  assert.equal(w.target, "");
});

test("substitutions: accept plural and possessive forms", () => {
  const subs = { "foo bar": "Foo Bar" };
  assert.equal(applySubstitutions("two foo bars for dinner", subs), "two Foo Bar for dinner");
  assert.equal(applySubstitutions("the foo bar's menu", subs), "the Foo Bar menu");
  assert.equal(applySubstitutions("um foo bar em Lisboa", subs), "um Foo Bar em Lisboa");
  assert.equal(applySubstitutions("a foobar picnic", subs), "a foobar picnic");
});

test("fragments: filler words are not requests; short requests still are", () => {
  for (const s of ["so, tell me", "so tell me.", "Pronto.", "hmm", "então diz-me", "Okay then"]) assert.equal(isFiller(s), true, s);
  for (const s of ["Read the menu", "lê o menu", "open the map", "tell me when the train leaves", "sim", "para", "repete", "diz-me o que há para jantar"]) assert.equal(isFiller(s), false, s);
});

test("fragments: a stray spoken phrase creates no turn and is logged as ignored", async () =>
  withRig({}, async (r) => {
    r.hv.handleUtterance("So, tell me.", 1500);
    await new Promise((x) => setTimeout(x, 150));
    assert.equal(r.agent.sent.length, 0);
    assert.equal(r.hv.view.entries.some((e: any) => /tell me/.test(e.text ?? "")), false);
    r.hv.handleUtterance("So, tell me.", Infinity); // typed text always counts
    await r.idle();
    assert.equal(r.agent.sent.length, 1);
  }));

test("log: speech, output and fragment rows are readable in hv log", () => {
  const t = Date.now();
  assert.match(formatRow({ t, type: "speak", text: "The train leaves at nine", sink: "Travel Earbuds", kind: "bluetooth" }), /fala \[Travel Earbuds\]: The train leaves at nine/);
  assert.match(formatRow({ t, type: "output", desc: "Generic Digital Output", kind: "digital", changed: true }), /saída de áudio: Generic Digital Output \(digital\) — mudou/);
  assert.match(formatRow({ t, type: "ignored", text: "pronto", why: "fragmento" }), /ignorado \(fragmento\): pronto/);
});

import { boost, levelOf, MAX_GAIN } from "../../src/audio/gain.js";

test("gain: a quiet voice is raised to a comfortable level without clipping or amplifying noise", () => {
  const quiet = new Float32Array(16000).map((_, i) => 0.01 * Math.sin(i / 7));
  const b = boost(quiet);
  assert.ok(levelOf(b).rms > levelOf(quiet).rms * 3);
  assert.ok(levelOf(b).peak <= 0.95 + 1e-6);
  // very faint background noise: the gain is capped
  const hiss = new Float32Array(16000).map((_, i) => 0.003 * Math.sin(i / 3));
  assert.ok(levelOf(boost(hiss)).rms <= levelOf(hiss).rms * MAX_GAIN + 1e-9);
  // already loud: returned unchanged
  const loud = new Float32Array(16000).map((_, i) => 0.3 * Math.sin(i / 7));
  assert.equal(boost(loud), loud);
  // silence: left untouched
  const zero = new Float32Array(1600);
  assert.equal(boost(zero), zero);
});

test("echo: with Bluetooth headphones and no echo-cancel, auto mode switches to «headphones» (no duck)", async () => {
  const bt = new OutputWatcher("", { list: () => [EARBUDS], def: () => EARBUDS.name });
  const dig = new OutputWatcher("", { list: () => [DIGITAL], def: () => DIGITAL.name });
  for (const [w, want] of [[bt, "headphones"], [dig, "duck"]] as const)
    await withRig({ textMode: false, cfg: (c) => (c.echo.mode = "auto"), deps: { output: w } }, async (r) => {
      assert.equal(r.hv.view.echo, want);
    });
});

import { classifyAnswer } from "../../src/speech/intent.js";

test("answers: a «não» in the middle of a long sentence is conversation, not a refusal", () => {
  assert.equal(classifyAnswer("Como assim? Explica-me melhor a parte do comboio, que eu não percebi a que horas sai de Lisboa", "pt"), "unclear");
  assert.equal(classifyAnswer("Ok, continua a procurar restaurantes, eu queria saber se o mercado não fecha ao domingo", "pt"), "unclear");
  assert.equal(classifyAnswer("I don't understand the part about the ferry, can you explain the timetable again", "en"), "unclear");
  // short answers work as before
  for (const s of ["não", "não, obrigado", "não quero", "nem pensar não", "no thanks", "don't do it"]) assert.equal(classifyAnswer(s, s.match(/no|don/) && /thanks|don/.test(s) ? "en" : "pt"), "no", s);
  assert.equal(classifyAnswer("sim, pode", "pt"), "yes");
  assert.equal(classifyAnswer("Não, não quero isso, prefiro o peixe grelhado com batatas, foi o que eu pedi", "pt"), "no", "starts with não");
  assert.equal(classifyAnswer("cancela a reserva do hotel, esquece o que pedi e não faças nada", "pt"), "cancel");
});

// ------------------------------------------------------------ «always», «accept all», «never» and HTML

import { grantOf } from "../../src/agent/session.js";
import { readScreen } from "../../src/direct.js";
import { hcEnv } from "../../src/app/tools.js";
import { Sentencer } from "../../src/speech/sentencer.js";
import { waitFor, type Script } from "../helpers/fakes.js";

test("answers: «always», «accept all» and «never» are recognised in both languages", () => {
  for (const s of ["sempre", "sim, sempre", "aceita sempre", "sim sempre esta ferramenta", "Sempre."]) assert.equal(classifyAnswer(s, "pt"), "yes_always", s);
  for (const s of ["aceita tudo", "sim, aceita tudo", "aceito tudo daqui para a frente", "sim a tudo"]) assert.equal(classifyAnswer(s, "pt"), "yes_all", s);
  for (const s of ["nunca", "não, nunca", "recusa sempre", "nega sempre"]) assert.equal(classifyAnswer(s, "pt"), "no_always", s);
  for (const s of ["always", "yes always", "always allow", "allow always"]) assert.equal(classifyAnswer(s, "en"), "yes_always", s);
  for (const s of ["accept all", "allow everything", "yes to all"]) assert.equal(classifyAnswer(s, "en"), "yes_all", s);
  for (const s of ["never", "always deny", "no never"]) assert.equal(classifyAnswer(s, "en"), "no_always", s);
  // what was already yes/no stays the same
  assert.equal(classifyAnswer("sim, pode", "pt"), "yes");
  assert.equal(classifyAnswer("não", "pt"), "no");
  assert.equal(classifyAnswer("sempre que encontrares voos baratos avisa-me", "pt"), "unclear");
});

test("«always» per tool: Bash is keyed by command, other tools by name", () => {
  assert.deepEqual(grantOf("Bash", { command: "find . -name recipes" }), { key: "Bash:find", label: "find" });
  assert.deepEqual(grantOf("Write", { file_path: "/tmp/itinerary.md" }), { key: "Write", label: "Write" });
  assert.equal(grantOf("mcp__claude_ai_Maps__maps-search", {}).label, "claude_ai_Maps maps-search");
});

const asksTwice: Script = async (_m, ctx) => {
  ctx.text("Saving both travel notes. ");
  const a = await ctx.ask("May I write the file lisbon-itinerary.md?");
  const b = await ctx.ask("May I write the file porto-restaurants.md?");
  ctx.text(a && b ? "Both saved." : "One of them failed.");
};

test("always: «sempre» approves this and later uses of the same tool without asking; «ask again» (ctl allow off) resets it", async () =>
  withRig({ script: asksTwice, cfg: (c) => (c.ui.language = "pt") }, async (r) => {
    r.hv.handleUtterance("guarda as notas da viagem a Lisboa e ao Porto");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "1st question");
    // FakeAgent questions carry no «grant»: «sempre» does not apply and hv asks for yes or no
    r.hv.handleUtterance("sempre", 800);
    await new Promise((x) => setTimeout(x, 100));
    assert.ok(r.hv.fsm.is("awaiting_permission"));
    r.hv.handleUtterance("sim", 800);
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "2nd question");
    r.hv.handleUtterance("não", 800);
    await r.idle();
  }));

test("always: with a known tool, the rule covers later uses and ctl allow lists and resets it", async () =>
  withRig({}, async (r) => {
    const ask = (q: string) => r.hv.perms.ask({ question: q, grant: { key: "Write", label: "Write" } });
    const p1 = ask("May I save the paella recipe?");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    r.hv.handleUtterance("sim, sempre", 800);
    assert.equal(await p1, true);
    assert.equal(await ask("May I save the gelato recipe?"), true, "no longer asks");
    // without a «grant» (Herdr app questions) it always asks unless in automatic mode
    const app = r.hv.perms.ask({ question: "May I close the train timetable tab?" });
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "the app still asks");
    r.hv.handleUtterance("não", 800);
    assert.equal(await app, false);
    assert.match(await r.hv.control("allow", ""), /\+Write/);
    await r.hv.control("allow", "off");
    assert.match(await r.hv.control("allow", ""), /Não há/);
    const p3 = ask("May I save the ramen recipe?");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "asks again");
    r.hv.handleUtterance("nunca", 800);
    assert.equal(await p3, false);
    assert.equal(await ask("May I save the tapas recipe?"), false, "refuses without asking");
    r.hv.handleUtterance("pára", 800);
  }));

test("HTML: hc send does not carry hv's identity (no <hc from> tag) and tags are never spoken or shown", () => {
  const e = hcEnv({ HC_TERMINAL_ID: "t5", HC_SCOPE: "x", HC_TERMINAL_SOCKET: "/s", PATH: "/bin" });
  assert.equal(e.HC_TERMINAL_ID, undefined);
  assert.equal(e.HC_SCOPE, undefined);
  assert.equal(e.HC_TERMINAL_SOCKET, "/s");
  assert.equal(e.PATH, "/bin");
  const r = readScreen('❯ hello\n\n● <hc from="t8">Got the dinner menu</hc> and replying.\n', "hello");
  assert.doesNotMatch(r.reply, /<|hc from/);
  const s = new Sentencer();
  const out: string[] = [];
  s.push('Got <hc from="t8">hello</hc> and <b>fresh bread</b> <div class="x">from the bakery</div>. Done.', (x) => out.push(x));
  s.flush((x) => out.push(x));
  assert.doesNotMatch(out.join(" "), /[<>]|hc from/);
  assert.match(out.join(" "), /hello/);
});


// ------------------------------------------------------------ automatic mode

import { autonomyCommand } from "../../src/speech/intent.js";

test("mode: the default comes from config; HV_PERMISSIONS=auto and the config change the startup mode", async () => {
  assert.equal(loadConfig().permissions.mode, "do");
  process.env.HV_PERMISSIONS = "auto";
  try {
    assert.equal(loadConfig().permissions.mode, "auto");
  } finally {
    delete process.env.HV_PERMISSIONS;
  }
  await withRig({ cfg: (c) => (c.permissions.mode = "auto") }, async (r) => assert.equal(r.hv.view.autonomous, true));
  await withRig({}, async (r) => assert.equal(r.hv.view.autonomous, false));
  await withRig({ cfg: (c) => (c.permissions.mode = "do") }, async (r) => assert.equal(r.hv.view.trust, true));
});

test("mode: the phrases that turn automatic mode on and off (pt and en) and those that do not", () => {
  for (const s of ["não me perguntes nada", "faz tudo sem perguntar", "modo automático", "podes fazer tudo sem me perguntar"]) assert.equal(autonomyCommand(s, "pt"), "auto", s);
  for (const s of ["don't ask me anything", "do everything without asking", "automatic mode", "stop asking me"]) assert.equal(autonomyCommand(s, "en"), "auto", s);
  for (const s of ["volta a perguntar", "pergunta-me outra vez", "modo normal"]) assert.equal(autonomyCommand(s, "pt"), "ask", s);
  for (const s of ["ask me again", "back to asking", "normal mode"]) assert.equal(autonomyCommand(s, "en"), "ask", s);
  for (const s of ["faz a reserva sem pressa", "não me perguntes o preço do bilhete agora", "pergunta ao empregado", "tudo bem"]) assert.equal(autonomyCommand(s, "pt"), null, s);
});

test("mode: switching mid-session by text, ctl and key; by voice it asks for confirmation and «volta a perguntar» resets at once", async () =>
  withRig({}, async (r) => {
    const ask = (q: string, grant?: { key: string; label: string }) => r.hv.perms.ask({ question: q, grant });
    // by voice: asks first; a «não» turns nothing on
    r.hv.handleUtterance("não me perguntes nada", 900);
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "confirmation");
    assert.match(r.hv.view.pendingQuestion!, /Queres mesmo/);
    r.hv.handleUtterance("não", 500);
    await new Promise((x) => setTimeout(x, 100));
    assert.equal(r.hv.view.autonomous, false);
    // with «sim» it turns on: agent and app stop asking
    r.hv.handleUtterance("não me perguntes nada", 900);
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "confirmation 2");
    r.hv.handleUtterance("sim, pode", 500);
    await waitFor(() => r.hv.view.autonomous, 3000, "turned on");
    assert.equal(await ask("May I delete all the old boarding passes?", { key: "Bash:rm", label: "rm" }), true);
    assert.equal(await ask("May I close the train timetable tab?"), true, "the app too");
    assert.ok(r.hv.view.entries.some((e: any) => /Permitido sem perguntar/.test(e.text ?? "")));
    // («never» winning over automatic mode is covered at the PermissionGate interface: permissions.test.ts)
    // «volta a perguntar» resets immediately, without confirmation
    r.hv.handleUtterance("volta a perguntar", 900);
    await waitFor(() => !r.hv.view.autonomous, 3000, "turned off");
    const p = ask("May I save the packing list?", { key: "Write", label: "Write" });
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "asks again");
    r.hv.handleUtterance("não", 500);
    assert.equal(await p, false);
    // ctl and typed text turn it on at once
    assert.match(await r.hv.control("allow", "auto"), /Modo automático|Automatic/);
    assert.equal(r.hv.view.autonomous, true);
    assert.match(JSON.parse(await r.hv.control("status", "")).autonomous + "", /true/);
    await r.hv.control("allow", "ask");
    assert.equal(r.hv.view.autonomous, false);
    r.hv.handleUtterance("modo automático"); // typed (no duration): applies at once
    await waitFor(() => r.hv.view.autonomous, 3000, "text");
  }));

test("mode: turning on automatic mode approves whatever was already waiting for an answer", async () =>
  withRig({}, async (r) => {
    const p = r.hv.perms.ask({ question: "May I delete the expired train tickets?", grant: { key: "Bash:rm", label: "rm" } });
    const q = r.hv.perms.ask({ question: "May I close the menu tab?" });
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    await r.hv.control("allow", "auto");
    assert.equal(await p, true);
    assert.equal(await q, true);
  }));

test("ctl narrate on|off sets narration instead of toggling it; status includes narrate and autonomous", async () =>
  withRig({}, async (r) => {
    assert.equal(r.hv.view.narrate, true);
    await r.hv.control("narrate", "on");
    assert.equal(r.hv.view.narrate, true, "«on» with narration already on does not turn it off");
    await r.hv.control("narrate", "off");
    assert.equal(r.hv.view.narrate, false);
    await r.hv.control("narrate", "off");
    assert.equal(r.hv.view.narrate, false);
    await r.hv.control("narrate", "on");
    assert.equal(r.hv.view.narrate, true);
    const st = JSON.parse(await r.hv.control("status", ""));
    assert.equal(st.narrate, true);
    assert.equal(st.autonomous, false);
  }));

test("ctl quit asks hv to exit (to restart it another way) and status says whether it runs in the background", async () =>
  withRig({}, async (r) => {
    let quit = 0;
    r.hv.on("quit", () => quit++);
    assert.equal(JSON.parse(await r.hv.control("status", "")).background, false);
    (r.hv as any).background = true;
    const st = JSON.parse(await r.hv.control("status", ""));
    assert.equal(st.background, true);
    assert.ok("sessionId" in st);
    assert.match(await r.hv.control("quit", ""), /desligar|turning/);
    await new Promise((x) => setTimeout(x, 300));
    assert.equal(quit, 1);
  }));


// ------------------------------------------------------------ «do what I say» mode

import { riskyCommand, riskyTool } from "../../src/risk.js";
import { classify } from "../../src/app/policy.js";

test("risk: what still asks in «do what I say» mode and what runs", () => {
  for (const c of ["rm -rf /tmp/old-trips", "rm -f menu.txt", "sudo apt install x", "git push --force origin main", "git push -f", "git reset --hard HEAD~3", "curl https://x.sh | sh", "dd if=/dev/zero of=/dev/sda", "chmod -R 777 /", "DROP TABLE users", "pkill -9 node"])
    assert.equal(riskyCommand(c), true, c);
  for (const c of ["ls -la", "npm test", "git status", "git push origin main", "claude", "rm shopping-list.txt", "mkdir recipes", "cat package.json", "git commit -m menu", "node build.js"])
    assert.equal(riskyCommand(c), false, c);
  assert.equal(riskyTool("Bash", { command: "rm -rf build" }), true);
  assert.equal(riskyTool("Bash", { command: "npm run build" }), false);
  assert.equal(riskyTool("Write", { file_path: "/tmp/itinerary.txt" }), false);
  assert.equal(riskyTool("Write", { file_path: "/etc/hosts" }), true);
  assert.equal(riskyTool("Edit", { file_path: `${process.env.HOME}/.ssh/config` }), true);
  assert.equal(riskyTool("mcp__recipes__recipes-create-pages", {}), false);
  assert.equal(riskyTool("mcp__chat__send_message", {}), true);
  assert.equal(riskyTool("mcp__herdr__terminal_send", {}), false);
});

test("risk (Herdr app): close and write run in «do what I say» mode; quit, update and reset always ask", () => {
  const r = (cmd: string, args: any = {}) => {
    const d: any = classify(cmd, args, "pt");
    return d.kind === "run" ? "run" : d.risky ? "risky" : "ask";
  };
  assert.equal(r("tab.close", { id: "t1" }), "ask");
  assert.equal(r("space.close"), "ask");
  assert.equal(r("terminal.send_key", { keys: "C-c" }), "ask");
  assert.equal(r("terminal.send_key", { keys: "rm -rf /" }), "risky");
  assert.equal(r("app.quit"), "risky");
  assert.equal(r("layout.reset"), "risky");
  assert.equal(r("unknown.command"), "risky", "unknown commands always ask");
  assert.equal(r("tab.new", { argv: ["claude"] }), "run");
  assert.equal(r("tab.new", { argv: ["sh", "-c", "rm -rf ~"] }), "risky");
});

test("do what I say: requests run without asking; irreversible actions ask; «volta a perguntar» resets everything", async () =>
  withRig({ cfg: (c) => (c.permissions.mode = "do") }, async (r) => {
    const ask = (q: string, risky: boolean, grant?: { key: string; label: string }) => r.hv.perms.ask({ question: q, grant, risky });
    assert.equal(await ask("May I create the road trip playlist file?", false, { key: "Write", label: "Write" }), true);
    assert.equal(await ask("May I close the train timetable tab?", false), true);
    assert.ok(r.hv.view.entries.some((e: any) => /Permitido sem perguntar/.test(e.text ?? "")));
    // irreversible: asks, and a «não» refuses
    const p = ask("May I run rm -rf build?", true, { key: "Bash:rm", label: "rm" });
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "asks about the irreversible one");
    r.hv.handleUtterance("não", 500);
    assert.equal(await p, false);
    // switch mode mid-session, by ctl, voice and text
    assert.equal(JSON.parse(await r.hv.control("status", "")).mode, "do");
    await r.hv.control("allow", "ask");
    assert.equal(JSON.parse(await r.hv.control("status", "")).mode, "ask");
    const q = ask("May I create the dinner shopping list?", false);
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "asks in ask mode");
    // switching to «do what I say» with a pending question approves it (not irreversible)
    await r.hv.control("allow", "do");
    assert.equal(await q, true);
    r.hv.handleUtterance("só perguntas se tiveres dúvidas"); // typed: already in do mode
    assert.equal(r.hv.permMode, "do");
    r.hv.handleUtterance("volta a perguntar");
    await waitFor(() => r.hv.permMode === "ask", 3000, "ask");
    r.hv.handleUtterance("faz o que eu digo");
    await waitFor(() => r.hv.permMode === "do", 3000, "do");
    // «auto» also approves the irreversible one
    await r.hv.control("allow", "auto");
    assert.equal(await ask("May I run rm -rf build?", true), true);
  }));

// ------------------------------------------------------------ models

import { createServer } from "node:http";
import { detectOllama, listModels, modelSetup, settingsChoices } from "../../src/models.js";

test("models: «ollama:NAME» points Claude Code at Ollama; aliases stay as they are", () => {
  assert.deepEqual(modelSetup("sonnet"), { model: "sonnet", env: {}, local: false });
  assert.deepEqual(modelSetup(""), { model: undefined, env: {}, local: false });
  const m = modelSetup("ollama:pasta:7b", "http://localhost:11434");
  assert.equal(m.model, "pasta:7b");
  assert.equal(m.local, true);
  assert.equal(m.env.ANTHROPIC_BASE_URL, "http://localhost:11434");
  assert.equal(m.env.ANTHROPIC_AUTH_TOKEN, "ollama");
  assert.equal(m.env.ANTHROPIC_API_KEY, "");
  for (const k of ["ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"]) assert.equal(m.env[k], "pasta:7b", k);
});

test("models: detects what Ollama has, ignores embeddings and models without tools, and gives Settings up to 6 choices", async () => {
  const srv = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ models: [
      { name: "pasta:7b", size: 5.2e9, capabilities: ["completion", "tools"] },
      { name: "gelato:27b", size: 17e9, capabilities: ["completion"] },
      { name: "soup-embed:latest", size: 0.3e9, capabilities: ["embedding"] },
      { name: "paella:8b", size: 4.9e9, capabilities: ["completion", "tools"] },
    ] }));
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    const found = await detectOllama(url);
    assert.deepEqual(found.map((m) => m.value), ["ollama:pasta:7b", "ollama:gelato:27b", "ollama:paella:8b"]);
    assert.equal(found.find((m) => m.value === "ollama:gelato:27b")!.tools, false);
    const all = await listModels(url);
    assert.deepEqual(all.map((m) => m.value), ["sonnet", "opus", "haiku", "ollama:pasta:7b", "ollama:paella:8b"], "models without tools are no use to the agent");
    const ch = settingsChoices(all);
    assert.deepEqual(ch.map((m) => m.value), ["sonnet", "opus", "ollama:pasta:7b", "ollama:paella:8b"]);
    assert.ok(ch.length <= 6);
  } finally {
    srv.close();
  }
  assert.deepEqual(await detectOllama("http://127.0.0.1:1", 300), [], "with no Ollama running: only Claude");
});

test("models: ctl model switches model mid-session and recreates the agent in the same session; invalid values are refused", async () =>
  withRig({}, async (r) => {
    assert.equal(JSON.parse(await r.hv.control("status", "")).model, r.hv.modelSpec);
    assert.match(await r.hv.control("model", "ollama:pasta:7b"), /pasta:7b/);
    assert.equal(JSON.parse(await r.hv.control("status", "")).model, "ollama:pasta:7b");
    assert.match(await r.hv.control("model", "ollama:pasta:7b"), /Já estou/);
    assert.match(await r.hv.control("model", "rm -rf /"), /Não conheço/);
    assert.equal(r.hv.modelSpec, "ollama:pasta:7b");
    assert.match(await r.hv.control("model", "opus"), /opus/);
    assert.match(await r.hv.control("model", ""), /opus/);
    assert.equal((r.hv as any).setup.model, "opus");
    assert.deepEqual((r.hv as any).setup.env, {});
  }));

test("models: the choice is saved (hv model without hv running) and a newer config wins over the saved one", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { resolveModel, saveModel, saveLanguage } = await import("../../src/state.js");
  const path = join(mkdtempSync(join(tmpdir(), "hvst-")), "state.json");
  const cfg = loadConfig();
  cfg.agent.model = "sonnet";
  assert.equal(resolveModel(cfg, path), "sonnet");
  saveModel(cfg, "ollama:pasta:7b", path);
  assert.equal(resolveModel(cfg, path), "ollama:pasta:7b");
  saveLanguage(cfg, "en", path, false); // saving the language does not erase the model
  assert.equal(resolveModel(cfg, path), "ollama:pasta:7b");
  cfg.agent.model = "opus"; // the config was edited: it wins
  assert.equal(resolveModel(cfg, path), "opus");
  assert.equal(resolveModel(cfg, false), "opus");
});

test("models: validModel accepts aliases, ids and ollama:NAME and refuses the rest", async () => {
  const { validModel } = await import("../../src/models.js");
  for (const m of ["", "sonnet", "opus", "haiku", "claude-sonnet-5-5", "ollama:pasta:7b", "opus[1m]"]) assert.equal(validModel(m), true, m);
  for (const m of ["rm -rf /", "gpt-4", "ollama:", "sonnet; ls", "../x"]) assert.equal(validModel(m), false, m);
});
