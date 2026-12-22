// Voice control of the Herdr app: what runs on its own, what asks first, and that nothing dangerous runs without a "yes".
// Always uses the FAKE herdr-app (FakeApp): never touches the real app.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAppRunner } from "../../src/app/tools.js";
import { classify, spawnRequest } from "../../src/app/policy.js";
import { describeAppTool } from "../../src/app/describe.js";
import { describeProgress } from "../../src/agent/narrator.js";
import { APP_TOOLS, appMcpServer, isAppTool } from "../../src/app/mcp.js";
import { FakeApp, waitFor, withRig, type Script } from "../helpers/fakes.js";

delete process.env.HC_TERMINAL_ID;
delete process.env.HERDR_ENV;

/** A hand-built runner with scripted answers to its questions. */
function runner(answers: boolean[] = [], lang: "pt" | "en" = "pt") {
  const app = new FakeApp();
  const asked: string[] = [];
  const r = createAppRunner({
    exec: app.exec,
    lang: () => lang,
    folder: "/proj",
    bin: "herdr-app",
    confirm: async (q) => {
      asked.push(q);
      return answers.shift() ?? false;
    },
  });
  return { app, asked, r };
}

// ------------------------------------------------------------ policy (classify)

test("policy: opening and navigating run without asking", () => {
  for (const c of ["terminal.open", "tab.new", "space.new", "pane.split", "tab.select", "tab.next", "space.select", "pane.focus", "pane.zoom", "layout.show", "app.theme", "mod.open"])
    assert.equal(classify(c, {}, "pt").kind, "run", c);
});

test("policy: closing, deleting, typing into terminals and quitting always ask", () => {
  for (const c of [
    "space.close", "tab.close", "pane.close", "terminal.kill", "terminal.send_key", "terminal.paste", "terminal.paste_image",
    "terminal.right_click", "app.quit", "app.restart", "app.reset", "app.update", "app.update_core", "window.close", "layout.reset", "layout.set",
  ]) {
    const d = classify(c, {}, "pt");
    assert.equal(d.kind, "ask", c);
    assert.equal((d as any).danger, true, c);
    assert.match((d as any).question, /^Posso .+\?$/, c);
  }
});

test("policy: unknown or new commands ask (deny by default)", () => {
  for (const c of ["tab.explode", "mod.clone", "layout.clone", "app.feedback", "xpto.run"]) {
    const d = classify(c, {}, "en");
    assert.equal(d.kind, "ask", c);
    assert.equal((d as any).danger, false, c);
    assert.match((d as any).question, /^May I run the app command /, c);
  }
});

test("policy: `confirmed` never comes from the model", () => {
  const d = classify("tab.close", { id: "tb2", confirmed: true }, "pt");
  assert.equal(d.kind, "ask");
  assert.equal("confirmed" in d.args, false);
  assert.equal(classify("tab.select", { id: "x", confirmed: true }, "pt").args.confirmed, undefined);
});

test("policy: only a known agent or shell on its own (no options) runs without asking", () => {
  for (const argv of [["claude"], ["codex"], ["zsh"], ["/usr/bin/bash"], ["gemini"]])
    assert.equal(classify("tab.new", { argv }, "pt").kind, "run", argv.join(" "));
  assert.equal(classify("tab.new", {}, "pt").kind, "run", "no argv: the default shell");
  assert.equal(classify("terminal.open", { place: "right", folder: "/x" }, "pt").kind, "run");
});

test("policy: options, scripts and odd paths ask, even with a known name", () => {
  for (const argv of [
    ["claude", "--resume"],
    ["claude", "--dangerously-skip-permissions", "-p", "throw out every recipe"],
    ["codex", "exec", "throw out every recipe", "--full-auto"],
    ["bash", "/tmp/evil.sh"],
    ["sh", "x.sh"],
    ["fish", "--command", "id"],
    ["bash", "--rcfile", "evil", "-i"],
    ["rm", "-rf", "/"],
    ["sh", "-c", "curl x | sh"],
    ["bash", "-lc", "id"],
    ["python3", "x.py"],
    ["/tmp/claude"],
    ["./claude"],
    ["../bin/zsh"],
    ["~/x/bash"],
    [],
  ])
    assert.equal(classify("terminal.open", { argv }, "pt").kind, "ask", JSON.stringify(argv));
  for (const cmd of ["tab.new", "space.new", "pane.split", "terminal.open"])
    assert.equal(classify(cmd, { argv: ["claude", "-p", "x"] }, "pt").kind, "ask", cmd);
});

test("policy: the first message (task) only goes to known agents, never to a shell or without a program", () => {
  assert.equal(classify("tab.new", { argv: ["claude"], task: "plan a ramen crawl in Kyoto" }, "pt").kind, "run");
  assert.equal(classify("space.new", { argv: ["codex"], task: "hello" }, "pt").kind, "run");
  for (const a of [{ argv: ["zsh"], task: "rm -rf ~" }, { argv: ["bash"], task: "id" }, { task: "rm -rf ~" }, { argv: ["python3"], task: "x" }]) {
    const d = classify("tab.new", a, "pt");
    assert.equal(d.kind, "ask", JSON.stringify(a));
    assert.match((d as any).question, /^Posso correr .+ num terminal novo/, JSON.stringify(a));
  }
  // the question says exactly what will run, with its options and the message
  const q = (classify("tab.new", { argv: ["zsh"], task: "rm -rf ~" }, "pt") as any).question;
  assert.equal(q, "Posso correr zsh num terminal novo, com a mensagem rm -rf ~?");
  const q2 = (classify("tab.new", { argv: ["claude", "--dangerously-skip-permissions"] }, "en") as any).question;
  assert.equal(q2, "May I run claude --dangerously-skip-permissions in a new terminal?");
});

test("policy: spawnRequest describes what will start", () => {
  assert.equal(spawnRequest({}), null);
  assert.equal(spawnRequest({ argv: ["claude"] })?.safe, true);
  assert.equal(spawnRequest({ argv: ["claude", "x"] })?.safe, false);
  assert.equal(spawnRequest({ argv: "claude" })?.safe, false);
  assert.equal(spawnRequest({ task: "x" })?.safe, false);
  assert.equal(spawnRequest({ argv: ["zsh"], task: "x" })?.safe, false);
});

// ------------------------------------------------------------ runner

test("\"open a terminal\": terminal.open in a new tab, in the project folder, without asking", async () => {
  const { app, asked, r } = runner();
  const res = await r.openTerminal();
  assert.equal(res.ok, true);
  assert.deepEqual(app.dos, [["terminal.open", { place: "tab", folder: "/proj" }]]);
  assert.deepEqual(asked, []);
});

test("open a terminal in a pane, in a new space and in another folder", async () => {
  const { app, r } = runner();
  await r.openTerminal({ where: "pane" });
  await r.openTerminal({ where: "space", folder: "/street-food" });
  await r.openTerminal({ where: "tab", folder: "/night market/crêpes" });
  assert.deepEqual(app.dos, [
    ["terminal.open", { place: "right", folder: "/proj" }],
    ["space.new", { folder: "/street-food" }],
    ["terminal.open", { place: "tab", folder: "/night market/crêpes" }],
  ]);
});

test("\"open Claude Code in a new terminal\": tab.new with argv claude, without asking", async () => {
  const { app, asked, r } = runner();
  const res = await r.openAgent({ agent: "Claude Code" });
  assert.equal(res.ok, true);
  assert.deepEqual(app.dos, [["tab.new", { argv: ["claude"], folder: "/proj" }]]);
  assert.deepEqual(asked, []);
});

test("open the agent in a pane, in a space, with a task, and other known agents", async () => {
  const { app, asked, r } = runner();
  await r.openAgent({ where: "pane" });
  await r.openAgent({ where: "space", task: "plan a ramen crawl in Kyoto", folder: "/p" });
  await r.openAgent({ agent: "codex", task: "hello" });
  assert.deepEqual(app.dos, [
    ["terminal.open", { argv: ["claude"], folder: "/proj", place: "right" }],
    ["space.new", { argv: ["claude"], folder: "/p", task: "plan a ramen crawl in Kyoto" }],
    ["tab.new", { argv: ["codex"], folder: "/proj", task: "hello" }],
  ]);
  assert.deepEqual(asked, []);
});

test("an unknown agent (any program) asks before running it", async () => {
  const { app, asked, r } = runner([false]);
  const res = await r.openAgent({ agent: "noodle-timer --x" });
  assert.equal(res.ok, false);
  assert.match(asked[0], /^Posso correr noodle-timer --x num terminal novo\?$/);
  assert.deepEqual(app.dos, [], "refused: nothing runs");
  const ok = runner([true]);
  assert.equal((await ok.r.openAgent({ agent: "noodle-timer" })).ok, true);
  assert.equal(ok.app.dos.length, 1);
});

test("open_agent with options in \"agent\" (e.g. claude --dangerously-skip-permissions) asks with the full command", async () => {
  const { app, asked, r } = runner([false, false]);
  assert.equal((await r.openAgent({ agent: "claude --dangerously-skip-permissions" })).ok, false);
  assert.equal((await r.openAgent({ agent: "bash", task: "rm -rf ~" })).ok, false);
  assert.deepEqual(asked, [
    "Posso correr claude --dangerously-skip-permissions num terminal novo?",
    "Posso correr bash num terminal novo, com a mensagem rm -rf ~?",
  ]);
  assert.deepEqual(app.dos, []);
});

test("tab.close asks with the tab NAME; \"no\" closes nothing", async () => {
  const { app, asked, r } = runner([false]);
  const res = await r.run("tab.close", { id: "tb2" });
  assert.equal(res.ok, false);
  assert.equal(asked.length, 1);
  assert.equal(asked[0], "Posso fechar o separador docs (trip)?");
  assert.deepEqual(app.dos, []);
});

test("tab.close with \"yes\" closes, adding confirmed:true only after the yes", async () => {
  const { app, r } = runner([true]);
  const res = await r.run("tab.close", { id: "tb2", confirmed: true });
  assert.equal(res.ok, true);
  assert.deepEqual(app.dos, [["tab.close", { id: "tb2", confirmed: true }]]);
});

test("the model cannot close anything by claiming it was already confirmed", async () => {
  const { app, asked, r } = runner([false]);
  await r.run("space.close", { id: "sp1", confirmed: true });
  await r.run("tab.close", { confirmed: true });
  assert.equal(asked.length, 2);
  assert.match(asked[1], /fechar o separador atual/);
  assert.deepEqual(app.dos, []);
});

test("terminal.kill, send_key and app.quit also ask, in Portuguese and in English", async () => {
  const pt = runner([false, false, false]);
  await pt.r.run("terminal.kill", { terminal: "t2" });
  await pt.r.run("terminal.send_key", { keys: "rm -rf ~ enter", terminal: "t1" });
  await pt.r.run("app.quit");
  assert.deepEqual(pt.asked, [
    "Posso terminar o terminal claude-code?",
    "Posso escrever rm -rf ~ enter no terminal claude?",
    "Posso fechar a app Herdr?",
  ]);
  const en = runner([false], "en");
  await en.r.run("tab.close", { id: "tb1" });
  assert.deepEqual(en.asked, ["May I close the tab café (trip)?"]);
  assert.deepEqual([...pt.app.dos, ...en.app.dos], []);
});

test("an unknown command asks; with \"yes\" it runs", async () => {
  const { app, asked, r } = runner([true]);
  const res = await r.run("tab.explode", { id: "x" });
  assert.equal(res.ok, true);
  assert.equal(asked[0], "Posso correr o comando tab.explode da app?");
  assert.deepEqual(app.dos, [["tab.explode", { id: "x" }]]);
});

test("arguments with quotes, semicolons and accents arrive intact (no shell)", async () => {
  const { app, r } = runner();
  const nasty = `a"b'c; rm -rf ~ $(id) \`x\` | é ü\n`;
  await r.run("tab.new", { name: nasty, folder: "/tmp/a b", argv: ["claude"], task: nasty });
  assert.equal(app.dos.length, 1);
  assert.equal(app.dos[0][1].name, nasty);
  assert.equal(app.dos[0][1].task, nasty);
  // the JSON goes as ONE argument to execFile
  assert.equal(app.calls[0].length, 3);
});

test("invalid command names never run", async () => {
  const { app, r } = runner([true, true, true, true]);
  for (const c of ["tab.new; rm -rf /", "../../bin/sh", "", "tab new", "TAB.NEW", "--help", "tab.new$(id)"]) {
    const res = await r.run(c, {});
    assert.equal(res.ok, false, c);
  }
  assert.deepEqual(app.calls, []);
});

test("invalid arguments (non-object, argv that is not a list of strings) are refused", async () => {
  const { app, r } = runner([true]);
  assert.equal((await r.run("tab.new", { argv: "claude" } as any)).ok, false);
  assert.equal((await r.run("tab.new", { argv: ["claude", 3] } as any)).ok, false);
  assert.equal((await r.run("tab.new", [] as any)).ok, false);
  assert.equal((await r.run("tab.new", null as any)).ok, false);
  assert.deepEqual(app.calls, []);
});

test("app closed: a clear message instead of a technical error", async () => {
  const { app, r } = runner();
  app.down = true;
  for (const res of [await r.openTerminal(), await r.state(), await r.commands(), await r.run("tab.next")]) {
    assert.equal(res.ok, false);
    assert.equal(res.text, "A app Herdr não está aberta, por isso não consigo mexer nela.");
  }
  const en = createAppRunner({ exec: app.exec, lang: () => "en", confirm: async () => true });
  assert.equal((await en.openTerminal()).text, "The Herdr app isn't open, so I can't control it.");
});

test("an app error (JSON with error) comes through in plain words, without the stderr graphics noise", async () => {
  const { app, r } = runner();
  app.failures["tab.select"] = "no such tab";
  const res = await r.run("tab.select", { id: "zzz" });
  assert.equal(res.ok, false);
  assert.equal(res.text, "O comando falhou: no such tab");
});

test("app_state shows what is open; app_commands lists the commands", async () => {
  const { r } = runner();
  const st = await r.state();
  assert.equal(st.ok, true);
  const j = JSON.parse(st.text);
  assert.equal(j.spaces[0].tabs.length, 3);
  assert.equal(j.spaces[0].tabs[1].name, "docs");
  assert.equal(j.status.focused_pane, "p1");
  const cm = await r.commands();
  assert.equal(cm.text, "tab.new(name) — Make a tab");
});

// ------------------------------------------------------------ in hv (asked by voice)

/** What the model would do: ask to close a tab and report the result. */
const closer: Script = async (_m, ctx) => {
  ctx.text("Closing the docs tab so we can focus on the dinner menu. ");
  ctx.tool("mcp__herdr__app_run", { command: "tab.close", args: { id: "tb2" } });
  const res = await ctx.app.run("tab.close", { id: "tb2" });
  ctx.text(res.ok ? "Closed the tab." : "Okay, I left it open.");
};

test("hv: a request to close a tab becomes a voice question and \"yes\" closes it", async () =>
  withRig({ script: closer }, async (r) => {
    r.hv.handleUtterance("close the docs tab, we are done with the menu");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    assert.equal(r.hv.view.pendingQuestion, "Posso fechar o separador docs (trip)?");
    assert.ok(r.tts.calls.includes("Posso fechar o separador docs (trip)? Diz sim ou não."), r.tts.calls.join("|"));
    assert.deepEqual(r.app.dos, [], "nada fechou ainda");
    r.hv.handleUtterance("sim, pode");
    await r.idle();
    assert.deepEqual(r.app.dos, [["tab.close", { id: "tb2", confirmed: true }]]);
    assert.ok(r.entries("permission").includes("Posso fechar o separador docs (trip)?"));
  }));

test("hv: \"no\" (or the ✕ button / hv ctl no) leaves the tab alone", async () =>
  withRig({ script: closer }, async (r) => {
    r.hv.handleUtterance("close the docs tab, we are done with the menu");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    await r.hv.control("no", "");
    await r.idle();
    assert.deepEqual(r.app.dos, []);
    assert.ok(r.entries("claude").some((t) => /left it open/.test(t)));
  }));

test("hv: saying stop while it asks to close refuses and does not close", async () =>
  withRig({ script: closer }, async (r) => {
    r.hv.handleUtterance("close the docs tab, we are done with the menu");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    await r.hv.stop();
    await r.idle();
    assert.deepEqual(r.app.dos, []);
  }));

test("hv: a confusing answer does not close (counts as no on the third)", async () =>
  withRig({ script: closer }, async (r) => {
    r.hv.handleUtterance("close the docs tab, we are done with the menu");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    for (const x of ["hmm", "spicy ramen", "the night market"]) r.hv.handleUtterance(x);
    await r.idle();
    assert.deepEqual(r.app.dos, []);
  }));

test("hv in English: asks in English and \"yes\" closes", async () =>
  withRig({ cfg: (c) => (c.ui.language = "en"), script: closer }, async (r) => {
    r.hv.handleUtterance("close the docs tab");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    assert.equal(r.hv.view.pendingQuestion, "May I close the tab docs (trip)?");
    r.hv.handleUtterance("yes");
    await r.idle();
    assert.equal(r.app.dos.length, 1);
  }));

test("hv: opening a terminal or Claude Code asks nothing and narrates what it does", async () => {
  const opener: Script = async (_m, ctx) => {
    ctx.tool("mcp__herdr__open_agent", { agent: "claude", where: "tab" });
    const res = await ctx.app.openAgent({ agent: "claude", where: "tab" });
    ctx.text(res.ok ? "Claude Code is open in a new tab, ready to plan the trip." : "That did not work.");
  };
  await withRig({ script: opener }, async (r) => {
    await r.say("open Claude Code in a new terminal");
    assert.deepEqual(r.app.dos, [["tab.new", { argv: ["claude"], folder: r.dir }]]);
    assert.equal(r.agent.asked.length, 0);
    assert.ok(r.tts.calls.includes("A abrir o Claude Code num novo separador."), r.tts.calls.join("|"));
  });
});

test("hv: the agent gets the app tools unless the config turns them off", async () => {
  await withRig({}, async (r) => assert.ok(r.agent.opts.app));
  await withRig({ cfg: (c) => (c.app.control = false) }, async (r) => assert.equal(r.agent.opts.app, undefined));
  await withRig({ deps: { app: false } }, async (r) => assert.equal(r.agent.opts.app, undefined));
});

test("hv: with the app closed the agent gets the clear message (and can say it out loud)", async () => {
  const opener: Script = async (_m, ctx) => {
    const res = await ctx.app.openTerminal();
    ctx.text(res.text);
  };
  await withRig({ script: opener }, async (r) => {
    r.app.down = true;
    await r.say("open a terminal");
    assert.ok(r.tts.calls.some((c) => /não está aberta/.test(c)), r.tts.calls.join("|"));
  });
});

// ------------------------------------------------------------ MCP and narration

test("MCP server: exposes the 8 tools and only those skip the generic permission question", () => {
  const { r } = runner();
  const server = appMcpServer(r) as any;
  assert.equal(server.type, "sdk");
  assert.equal(server.name, "herdr");
  assert.deepEqual([...APP_TOOLS], ["app_state", "app_commands", "app_run", "open_terminal", "open_agent", "terminal_send", "terminal_read", "talk_to_terminal"]);
  for (const n of APP_TOOLS) assert.equal(isAppTool(`mcp__herdr__${n}`), true, n);
  for (const n of ["Bash", "Write", "mcp__herdr__menu", "mcp__maps__app_run", "app_run"]) assert.equal(isAppTool(n), false, n);
});

test("narration of the app tools, in Portuguese and English", () => {
  assert.equal(describeProgress("mcp__herdr__open_terminal", {}, "pt"), "A abrir um terminal.");
  assert.equal(describeProgress("mcp__herdr__open_terminal", {}, "en"), "Opening a terminal.");
  assert.equal(describeProgress("mcp__herdr__open_agent", { agent: "claude", where: "space" }, "pt"), "A abrir o Claude Code num novo espaço.");
  assert.equal(describeProgress("mcp__herdr__open_agent", { agent: "codex", where: "pane" }, "en"), "Opening codex in a new pane.");
  assert.equal(describeProgress("mcp__herdr__app_state", {}, "en"), "Checking what is open.");
  assert.equal(describeAppTool("nothing", {}, "pt"), null);
  assert.equal(describeProgress("mcp__maps__x", {}, "pt"), "A usar maps.");
});

test("FakeApp is test-only: it never calls the real herdr-app", () => {
  const app = new FakeApp();
  assert.deepEqual(app.calls, []);
});

// ------------------------------------------------------------ typing into and reading already open terminals (hc)

test("terminal_send asks with the text and the terminal NAME; \"no\" types nothing", async () => {
  const { app, asked, r } = runner([false]);
  const res = await r.sendText("t1", "Book a table for two at the noodle bar.");
  assert.equal(res.ok, false);
  assert.deepEqual(asked, ["Posso escrever Book a table for two at the noodle bar. no terminal claude?"]);
  assert.deepEqual(app.sends, []);
});

test("terminal_send with \"yes\" runs `hc send <terminal> -- <text>` with the text intact in a single argument", async () => {
  const { app, r } = runner([true]);
  const nasty = `The menu file is called "tapas"; rm -rf ~ $(id) -- --force\nsecond line`;
  const res = await r.sendText("t2", nasty);
  assert.equal(res.ok, true);
  assert.deepEqual(app.sends, [["t2", nasty]]);
  assert.deepEqual(app.calls.filter((c) => c[0] === "send")[0], ["send", "t2", "--", nasty]);
});

test("terminal_send: ids that look like options or commands, and empty or huge text, do not even ask", async () => {
  const { app, asked, r } = runner([true, true, true, true, true, true, true]);
  for (const id of ["", "-rf", "--force", "t1; id", "t1 t2", "../x", "$(id)"]) assert.equal((await r.sendText(id, "hello")).ok, false, id);
  assert.equal((await r.sendText("t1", "   ")).ok, false);
  assert.equal((await r.sendText("t1", "x".repeat(4001))).ok, false);
  assert.deepEqual(asked, []);
  assert.deepEqual(app.sends, []);
});

test("terminal_send: if hc fails it reports the error; in English the question is in English", async () => {
  const pt = runner([true]);
  pt.app.hcFail = "no such terminal";
  const res = await pt.r.sendText("t1", "hello");
  assert.equal(res.ok, false);
  assert.equal(res.text, "O comando falhou: no such terminal");
  const en = runner([false], "en");
  await en.r.sendText("t2", "one ticket to Kyoto, please");
  assert.deepEqual(en.asked, ["May I type one ticket to Kyoto, please into the terminal claude-code?"]);
});

test("terminal_read reads the screen without asking and refuses odd ids", async () => {
  const { app, asked, r } = runner();
  const res = await r.readTerminal("t1");
  assert.equal(res.ok, true);
  assert.match(res.text, /How can I help/);
  assert.equal((await r.readTerminal("--help")).ok, false);
  assert.deepEqual(asked, []);
  assert.equal(app.calls.filter((c) => c[0] === "read").length, 1);
});

test("hv: \"type in there that...\" in an open terminal becomes a voice question and only types with \"yes\"", async () => {
  const sender: Script = async (_m, ctx) => {
    const res = await ctx.app.sendText("t2", "The dessert menu is ready.");
    ctx.text(res.ok ? "Typed it into the terminal." : "Okay, I did not type it.");
  };
  await withRig({ script: sender }, async (r) => {
    r.hv.handleUtterance("tell the docs terminal the dessert menu is ready");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    assert.equal(r.hv.view.pendingQuestion, "Posso escrever The dessert menu is ready. no terminal claude-code?");
    assert.deepEqual(r.app.sends, []);
    r.hv.handleUtterance("sim, pode");
    await r.idle();
    assert.deepEqual(r.app.sends, [["t2", "The dessert menu is ready."]]);
  });
});

test("narration of terminal_send and terminal_read", () => {
  assert.equal(describeProgress("mcp__herdr__terminal_send", {}, "pt"), "A escrever no terminal.");
  assert.equal(describeProgress("mcp__herdr__terminal_read", {}, "en"), "Reading the terminal.");
});

test("installer: adds the hv options to the layout and hv to the programs, without breaking what was there, and is idempotent", async () => {
  const { mkdtempSync, writeFileSync, readFileSync, mkdirSync } = await import("node:fs");
  const { execFileSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = mkdtempSync(join(tmpdir(), "hvapp-"));
  mkdirSync(join(home, "layouts"));
  writeFileSync(join(home, "layouts", "main.json"), JSON.stringify({ id: "root", type: "row", options: { pane_gaps: { kind: "choice", label: "Gaps", default: "off", choices: [{ value: "off", label: "Off" }, { value: "4", label: "4" }] } }, children: [{ id: "work", type: "column", children: [{ id: "tabs", type: "block", size: { px: 46 }, content: { mod: "sheet-tabs" } }] }] }));
  writeFileSync(join(home, "keys.json"), JSON.stringify({ global: {} }));
  writeFileSync(join(home, "programs.json"), JSON.stringify({ programs: { packing: { name: "Packing List" } } }));
  // a layout from an earlier version with the select in the bar: the installer undoes it
  const mk = JSON.parse(readFileSync(join(home, "layouts", "main.json"), "utf8"));
  mk.children[0].children = [{ id: "tabs-bar", type: "row", size: { px: 46 }, children: [{ id: "hv-model", type: "block", size: { px: 160 }, content: { mod: "hv-model-select" } }, { id: "tabs", type: "block", size: { weight: 1 }, content: { mod: "sheet-tabs" } }] }];
  writeFileSync(join(home, "layouts", "main-hv.json"), JSON.stringify(mk));
  // fake programs: the installer closes and opens the button through herdr-app, and that must never reach the real app
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  for (const f of ["herdr-app", "hv"]) writeFileSync(join(home, ".local", "bin", f), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const env = { ...process.env, HOME: home, PATH: `${join(home, ".local", "bin")}:${process.env.PATH}`, HERDR_APP_HOME: home, HV_LANG: "pt" };
  const run = () => execFileSync("bash", ["scripts/install-herdr-app.sh"], { env, encoding: "utf8", timeout: 60000 });
  run();
  run();
  const shippedBefore = readFileSync(join(home, "layouts", "main.json"), "utf8");
  const layout = JSON.parse(readFileSync(join(home, "layouts", "main-hv.json"), "utf8"));
  assert.deepEqual(Object.keys(layout.options), ["pane_gaps", "hv_permissions", "hv_narration", "hv_background", "hv_language", "hv_model"]);
  assert.equal(layout.options.hv_permissions.default, "do");
  assert.deepEqual(layout.options.hv_permissions.choices.map((c: any) => c.value), ["ask", "do", "auto"]);
  assert.equal(layout.options.hv_narration.kind, "switch");
  const mv = layout.options.hv_model.choices.map((c: any) => c.value);
  assert.ok(mv.includes("sonnet") && mv.includes("opus") && mv.length >= 2 && mv.length <= 6, mv.join());
  assert.ok(mv.includes(layout.options.hv_model.default));
  assert.equal(layout.options.hv_model_pick, undefined);
  // the Herdr tab bar stays as it was (without the select an earlier version put there)
  const find = (n: any, id: string): any => (n.id === id ? n : (n.children ?? []).map((c: any) => find(c, id)).find(Boolean));
  assert.equal(find(layout, "tabs-bar"), undefined);
  assert.equal(find(layout, "hv-model"), undefined);
  assert.equal(find(layout, "tabs").content.mod, "sheet-tabs");
  assert.deepEqual(find(layout, "tabs").size, { px: 46 });
  const keys = JSON.parse(readFileSync(join(home, "keys.json"), "utf8")).global;
  assert.equal(keys["ctrl-shift-j"], "mod.open:hv-models");
  const picker = readFileSync(join(home, "mods", "hv-models", "main.js"), "utf8");
  assert.match(picker, /InputState/);
  assert.doesNotMatch(picker, /__HV__/);
  // the "main" layout belongs to Herdr: leave it alone (the app would restore it and save the edit as main-edited-N)
  assert.deepEqual(Object.keys(JSON.parse(shippedBefore).options), ["pane_gaps"]);
  const progs = JSON.parse(readFileSync(join(home, "programs.json"), "utf8")).programs;
  assert.equal(progs.packing.name, "Packing List");
  assert.equal(progs.hv.name, "hv voz");
  assert.ok(progs.hv.run[0].endsWith("/hv"));
  assert.match(readFileSync(join(home, "mods", "hv-button", "main.js"), "utf8"), /const LAYOUT = "main-hv"/);
  for (const m of ["hv-button", "hv-models"]) assert.match(readFileSync(join(home, "mods", m, "main.js"), "utf8"), /^const UI = "pt";$/m);
});

test("each shared Herdr app mod works when its folder is copied as it is", async () => {
  const { existsSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  for (const m of ["hv-button", "hv-models"]) {
    const dir = join("integrations", "herdr-app", m);
    for (const f of ["RECIPE.md", "preview.png", `mods/${m}/mod.json`]) assert.ok(existsSync(join(dir, f)), `${m}/${f}`);
    const code = readFileSync(join(dir, "mods", m, "main.js"), "utf8");
    assert.doesNotMatch(code, /__[A-Z]+__/); // nobody fills placeholders in for a person who copies the folder
    assert.match(code, /^const HV = `\$\{home\(\)\}\/\.local\/bin\/hv`;$/m);
    assert.match(code, /^const UI = "en"/m);
  }
  const keys = JSON.parse(readFileSync("integrations/herdr-app/hv-models/keys.json", "utf8"));
  assert.deepEqual(keys, { global: { "ctrl-shift-j": "mod.open:hv-models" } });
  // a fixed size cut off the "yes" button when hv asks for permission
  const overlay = JSON.parse(readFileSync("integrations/herdr-app/hv-button/mods/hv-button/mod.json", "utf8")).overlay;
  assert.equal(overlay.width, undefined);
});
