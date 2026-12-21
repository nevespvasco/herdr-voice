import assert from "node:assert/strict";
import test from "node:test";
import { hasApproval, parseDirect, pickTerminal, readScreen, terminalsOf } from "../../src/direct.js";
import { sleep, waitFor, withRig, type Rig } from "../helpers/fakes.js";

// ------------------------------------------------------------ voice commands

test("direct: «fala com o terminal docs» and variants turn it on; «volta» turns it off", () => {
  const on = (s: string) => {
    const d = parseDirect(s);
    return d?.kind === "on" ? d.spec : null;
  };
  assert.equal(on("Fala com o terminal docs."), "docs");
  assert.equal(on("fala diretamente com o terminal docs"), "docs");
  assert.equal(on("Fala diretamente com o Claude Code."), "claude");
  assert.equal(on("fala com esse terminal"), "");
  assert.equal(on("fala com o separador docs"), "docs");
  assert.equal(on("Talk to that terminal."), "");
  assert.equal(on("talk directly to the terminal docs"), "docs");
  assert.equal(on("speak to claude code"), "claude");
  assert.equal(on("fala com o agente"), "agent".replace("agent", "agente"));
  for (const s of ["volta", "Volta.", "sai", "Back.", "go back", "stop talking to it", "volta por favor"])
    assert.deepEqual(parseDirect(s), { kind: "off" }, s);
});

test("direct: ordinary conversation neither turns the mode on nor off", () => {
  for (const s of [
    "fala com o empregado sobre a reserva",
    "fala inglês",
    "speak English",
    "volta a explicar o caminho para a estação",
    "talk to me about the bus terminal",
    "abre um terminal",
    "o terminal do aeroporto está aberto?",
    "Fala com o Claude Code e diz-lhe que a mesa é para as oito",
    "talk to claude code and tell it the table is booked for eight",
    "fala com o terminal docs e pergunta-lhe pelo menu do dia",
    "sai um café",
    "back to the hotel after dinner then",
    "",
  ])
    assert.equal(parseDirect(s), null, s);
});

// ------------------------------------------------------------ picking the terminal

const tree = {
  spaces: [
    {
      tabs: [
        { name: "café", terminals: [{ terminal: "t1", app: "claude-code" }] },
        { name: "docs", terminals: [{ terminal: "t2", app: "zsh" }] },
        { name: "3", terminals: [{ terminal: "t3w", app: "claude-code" }] },
      ],
    },
  ],
};

test("direct: pickTerminal picks by tab name, id, program or «esse» (the last one opened)", () => {
  const all = terminalsOf(tree);
  assert.equal(all.length, 3);
  assert.equal(pickTerminal("docs", all)?.id, "t2", "finds it even though it is a shell (talkTo refuses it)");
  assert.equal(pickTerminal("Café", all)?.id, "t1");
  assert.equal(pickTerminal("t3w", all)?.id, "t3w");
  assert.equal(pickTerminal("claude", all)?.id, "t3w", "the most recent Claude Code");
  assert.equal(pickTerminal("claude", all, "t1")?.id, "t1", "or the last one hv opened");
  assert.equal(pickTerminal("", all, "t1")?.id, "t1");
  assert.equal(pickTerminal("", all, "t2")?.id, "t3w", "the last one opened was a shell: the last agent wins");
  assert.equal(pickTerminal("esse", all)?.id, "t3w", "no hint: the last agent");
  assert.equal(pickTerminal("paella", all), undefined);
  assert.equal(pickTerminal("", [], undefined), undefined);
});

// ------------------------------------------------------------ reading the screen

const TUI = (sent: string, body: string, extra = "") => `
╭───────────────────────────────────────────╮
│ ✻ Welcome to Claude Code!                 │
╰───────────────────────────────────────────╯

> ${sent}

${body}
${extra}
╭──────────────────────────────────────────╮
│ >                                        │
╰──────────────────────────────────────────╯
  ? for shortcuts
`;

test("direct: readScreen returns only the assistant text, without tools or frame", () => {
  const s = TUI("find a ramen place near the station", "● WebSearch(ramen near the station)\n  ⎿  (3 results)\n\n● Found a ramen bar two minutes away.\n  It opens at noon.\n");
  const r = readScreen(s, "find a ramen place near the station");
  assert.equal(r.reply, "Found a ramen bar two minutes away. It opens at noon.");
  assert.equal(r.approval, false);
  assert.equal(r.working, false);
});

test("direct: readScreen keeps the most recent reply when there are several", () => {
  const s = TUI("where does the ferry leave from", "● The ferry leaves from pier two.\n") + TUI("how late is the market open", "● The market closes at nine.\n");
  assert.equal(readScreen(s, "how late is the market open").reply, "The market closes at nine.");
  assert.equal(readScreen(s, "where does the ferry leave from").reply, "The market closes at nine.", "the last occurrence of the phrase wins; without it, the last block");
});

test("direct: readScreen detects a pending approval and work in progress, and does not invent a reply", () => {
  const ap = TUI("book the sleeper train", "● Bash(rm old-itinerary.txt)\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n");
  assert.equal(readScreen(ap, "book the sleeper train").approval, true);
  assert.equal(readScreen(ap, "book the sleeper train").reply, "");
  const wk = TUI("book the sleeper train", "✻ Thinking… (12s · esc to interrupt)\n");
  const r = readScreen(wk, "book the sleeper train");
  assert.equal(r.working, true);
  assert.equal(r.reply, "");
  assert.equal(readScreen("", "x").reply, "");
  assert.equal(readScreen("\u001b[1m● Table for two\u001b[0m\n", "x").reply, "Table for two", "strips the colour codes");
});

// ------------------------------------------------------------ the real conversation

const say = async (r: Rig, text: string) => r.hv.handleUtterance(text);
const asked = (r: Rig) => r.hv.view.pendingQuestion;
const spoken = (r: Rig) => r.speaker.spoken.join(" | ");

async function connect(r: Rig, said = "fala com o terminal docs") {
  await say(r, said);
  await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "connect question");
  r.hv.handleUtterance("sim, pode");
  await waitFor(() => r.hv.view.direct !== undefined, 3000, "connect");
}

test("direct: connects with a single confirmation, later phrases go to the terminal (not the agent) and the reply is read out", async () =>
  withRig({}, async (r) => {
    r.app.replyTo = (t) => `Got it: ${t}.`;
    await say(r, "fala com o terminal docs");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    assert.equal(asked(r), "Posso passar a falar diretamente com o terminal docs? Diz «volta» para saíres.");
    r.hv.handleUtterance("sim, pode");
    await waitFor(() => r.hv.view.direct !== undefined, 3000, "connect");
    assert.deepEqual(r.hv.view.direct, { terminal: "t2", name: "docs" });
    await r.idle();
    assert.match(spoken(r), /Ligado ao terminal docs/);

    await say(r, "the table is booked for eight");
    await waitFor(() => r.app.sends.length === 1, 3000, "send");
    await r.idle();
    assert.deepEqual(r.app.sends, [["t2", "the table is booked for eight"]]);
    assert.match(spoken(r), /Got it: the table is booked for eight/);
    assert.ok(r.entries("claude").some((t) => /Got it: the table/.test(t)), "the reply is kept in the log");
    assert.equal(r.agents.every((a) => a.sent.length === 0), true, "hv's own agent saw nothing");
    assert.equal(r.app.dos.length, 0);
    // asked only once
    assert.equal(r.entries("permission").length, 1);
  }));

test("direct: «não» to the question connects nothing; the next phrase goes to the agent", async () =>
  withRig({}, async (r) => {
    await say(r, "fala com o terminal docs");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    r.hv.handleUtterance("não");
    await r.idle();
    assert.equal(r.hv.view.direct, undefined);
    await say(r, "what time does the museum open");
    await r.idle();
    assert.deepEqual(r.agent.sent, ["what time does the museum open"]);
    assert.deepEqual(r.app.sends, []);
  }));

test("direct: a terminal that does not exist gives a clear message and does not ask", async () =>
  withRig({}, async (r) => {
    await say(r, "fala com o terminal paella");
    await waitFor(() => /paella/.test(spoken(r)), 3000, "warning");
    assert.match(spoken(r), /Não encontrei o terminal «paella»/);
    assert.equal(r.hv.view.direct, undefined);
    assert.equal(r.entries("permission").length, 0);
  }));

test("direct: «volta» disconnects and the next phrase goes to the agent again", async () =>
  withRig({}, async (r) => {
    await connect(r);
    await say(r, "volta");
    await waitFor(() => r.hv.view.direct === undefined, 3000, "disconnect");
    await r.idle();
    assert.match(spoken(r), /Voltei a falar contigo/);
    await say(r, "now find a cheap hostel in Lisbon");
    await r.idle();
    assert.deepEqual(r.agent.sent, ["now find a cheap hostel in Lisbon"]);
    assert.deepEqual(r.app.sends, []);
  }));

test("direct: «para» leaves the mode and stops the voice", async () =>
  withRig({}, async (r) => {
    await connect(r);
    await say(r, "para");
    await waitFor(() => r.hv.view.direct === undefined, 3000, "leave");
    assert.deepEqual(r.app.sends, []);
  }));

test("direct: consecutive phrases are sent in the order they were said", async () =>
  withRig({}, async (r) => {
    r.app.replyTo = (t) => `ok ${t}`;
    r.app.sendDelayMs = 40;
    await connect(r);
    await say(r, "a flat white with oat milk");
    await say(r, "two almond croissants to share");
    await say(r, "and the bill for table six");
    await waitFor(() => r.app.sends.length === 3, 5000, "three sends");
    assert.deepEqual(r.app.sends.map((x) => x[1]), ["a flat white with oat milk", "two almond croissants to share", "and the bill for table six"]);
  }));

test("direct: with an approval dialog open nothing is typed and it warns", async () =>
  withRig({}, async (r) => {
    await connect(r);
    r.app.approval = true;
    await say(r, "sim");
    await waitFor(() => /pedir uma aprovação/.test(spoken(r)), 3000, "warning");
    assert.deepEqual(r.app.sends, [], "did not type over the dialog");
    assert.ok(r.hv.view.direct, "still connected");
  }));

test("direct: if the terminal closes, it leaves the mode and says so", async () =>
  withRig({}, async (r) => {
    await connect(r);
    r.app.closed.add("t2");
    await say(r, "is the kitchen still open");
    await waitFor(() => r.hv.view.direct === undefined, 3000, "leave");
    await r.idle();
    assert.match(spoken(r), /O terminal fechou/);
    await say(r, "then show me the night bus times");
    await r.idle();
    assert.deepEqual(r.agent.sent, ["then show me the night bus times"]);
  }));

test("direct: with no reply yet, or still working, it says so instead of staying silent", async () =>
  withRig({}, async (r) => {
    await connect(r);
    await say(r, "find a vegan bakery nearby");
    await waitFor(() => /Ainda não há resposta/.test(spoken(r)), 3000, "no reply");
    r.app.screen += "\n> and one that serves brunch\n\n✻ Thinking… (3s · esc to interrupt)\n";
    await say(r, "and one that serves brunch");
    await waitFor(() => /Ainda está a trabalhar/.test(spoken(r)), 3000, "working");
  }));

test("direct: hv commands still work on top (switching language) and typed text also goes to the terminal", async () =>
  withRig({}, async (r) => {
    r.app.replyTo = () => "booked";
    await connect(r);
    await say(r, "speak English");
    await waitFor(() => r.hv.lang === "en", 8000, "english");
    assert.ok(r.hv.view.direct, "still connected");
    assert.deepEqual(r.app.sends, []);
    await say(r, "book the window seat now");
    await waitFor(() => r.app.sends.length === 1, 3000, "send");
    assert.deepEqual(r.app.sends[0], ["t2", "book the window seat now"]);
  }));

test("direct: `hv ctl direct` connects (with a question), shows in status and disconnects with off", async () =>
  withRig({}, async (r) => {
    await r.hv.control("direct", "docs");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    await r.hv.control("yes", "");
    await waitFor(() => r.hv.view.direct !== undefined, 3000, "connect");
    const st = JSON.parse(await r.hv.control("status", ""));
    assert.equal(st.direct.name, "docs");
    await r.hv.control("direct", "off");
    assert.equal(r.hv.view.direct, undefined);
    assert.equal(JSON.parse(await r.hv.control("status", "")).direct, null);
  }));

test("direct: talk_to_terminal (agent tool) connects with the same question and with no argument picks the last agent", async () =>
  withRig({
    script: async (_m, ctx) => {
      const res = await ctx.app.talkTo("");
      ctx.text(res.ok ? "Connected." : "No luck.");
    },
  }, async (r) => {
    await say(r, "connect me to the trip planner");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    assert.match(asked(r)!, /^Posso passar a falar diretamente com o terminal /);
    r.hv.handleUtterance("sim");
    await waitFor(() => r.hv.view.direct !== undefined, 3000, "connect");
    assert.equal(r.hv.view.direct!.terminal, "t2", "the last agent in the tree");
    await r.idle();
    await sleep(20);
  }));

test("direct: the approval warning and the texts exist in both languages", async () =>
  withRig({ cfg: (c) => (c.ui.language = "en") }, async (r) => {
    r.app.replyTo = () => "Done, the table is booked.";
    await say(r, "talk to the terminal docs");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    assert.equal(asked(r), "May I talk directly to the terminal docs? Say “back” to leave.");
    r.hv.handleUtterance("yes, go ahead");
    await waitFor(() => r.hv.view.direct !== undefined, 3000, "connect");
    await say(r, "book a table for two at the noodle bar");
    await waitFor(() => /Done, the table is booked/.test(spoken(r)), 3000, "reply");
    await say(r, "back");
    await waitFor(() => r.hv.view.direct === undefined, 3000, "leave");
  }));

// ------------------------------------------------------------ direct mode safety

test("direct: never connects to a shell (anything the recogniser heard would run as a command), neither by voice nor by the tool", async () =>
  withRig({}, async (r) => {
    await say(r, "fala com o terminal shell");
    await waitFor(() => /não é um agente/.test(spoken(r)), 3000, "refusal");
    assert.equal(r.hv.view.direct, undefined);
    assert.equal(r.entries("permission").length, 0, "does not even ask");
    const res = await r.hv.control("direct", "shell");
    void res;
    await sleep(50);
    assert.equal(r.hv.view.direct, undefined);
    assert.deepEqual(r.app.sends, []);
  }));

test("direct: «esse terminal» ignores the last one opened if it is a shell", async () =>
  withRig({}, async (r) => {
    // hv opened a shell last
    r.app.tree.spaces[0].tabs.push({ id: "tb9", name: "spare", active: false, terminals: [{ terminal: "t9", pane: "p9", name: null, app: "zsh" }] });
    r.app.nextTerminal = "t9";
    await (r.hv as any).appRunner.openTerminal({ where: "pane" });
    await say(r, "fala com esse terminal");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "question");
    assert.match(asked(r)!, /terminal docs/, "offers the agent, not the shell");
    r.hv.handleUtterance("não");
  }));

test("direct: the request «fala com o Claude Code e diz-lhe que…» goes to the agent, which forwards it", async () =>
  withRig({}, async (r) => {
    await say(r, "Fala com o Claude Code e diz-lhe que a mesa é para as oito");
    await r.idle();
    assert.deepEqual(r.agent.sent, ["Fala com o Claude Code e diz-lhe que a mesa é para as oito"]);
    assert.equal(r.hv.view.direct, undefined);
  }));

// ------------------------------------------------------------ approval and real screens

test("direct: an ordinary question in the reply («Do you want to…?») is not an approval and the next phrase is sent", async () =>
  withRig({}, async (r) => {
    r.app.replyTo = () => "Do you want to add a dessert to the order?";
    await connect(r);
    await say(r, "order the set menu for two");
    await waitFor(() => r.app.sends.length === 1, 3000, "first send");
    await r.idle();
    assert.match(spoken(r), /add a dessert/);
    await say(r, "yes, add the chocolate cake");
    await waitFor(() => r.app.sends.length === 2, 3000, "second send: no false approval");
    assert.doesNotMatch(spoken(r), /pedir uma aprovação/);
  }));

// A Claude Code 2.1 screen in its real layout (the format `hc read` returns), with invented content.
const REAL = `
 ▐▛███▛█   Claude Code v2.1.353
▝▜██████▀  Opus 5.5 with medium effort · Claude API
 ▝▝   ▝▝   /home/traveler


❯ I want to plan a weekend in Porto.

● Sure! To plan it, I need to know:

  1. Dates and budget: for example Friday to Sunday, under 300 euros.
  2. Where you travel from: by default I assume the train from Lisbon.
  3. Interests: food, wine cellars or museums. Tell me and I suggest a route.

✻ Churned for 2s · done 1:16 PM

────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
❯ 
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  ⏵⏵ auto mode on (shift+tab to cycle)
`;

test("direct: on a real Claude Code screen the reply comes out clean, without the «✻ Churned…» line, and a finished turn does not count as working", () => {
  const r = readScreen(REAL, "I want to plan a weekend in Porto.");
  assert.match(r.reply, /^Sure! To plan it, I need to know: 1\. Dates and budget/);
  assert.match(r.reply, /Interests: food, wine cellars/);
  assert.doesNotMatch(r.reply, /Churned|auto mode|shift\+tab/);
  assert.equal(r.working, false);
  assert.equal(r.approval, false);
});

test("direct: a real approval dialog (numbered list) counts; the same text further up, in the history, no longer does", () => {
  const dialog = `
● Bash(rm old-itinerary.txt)

 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for rm commands
   3. No, and tell Claude what to do differently (esc)
`;
  assert.equal(readScreen(REAL + dialog, "x").approval, true);
  assert.equal(hasApproval(dialog), true);
  const old = dialog + "\n".repeat(1) + "● Done.\n".repeat(20);
  assert.equal(hasApproval(old), false, "no longer in the last lines");
  assert.equal(hasApproval("Do you want to continue (y/n)?"), true);
  assert.equal(hasApproval("● Do you want to add a dessert to the order?\n❯ \n"), false);
  // real work shows an ellipsis and «esc to interrupt»
  assert.equal(readScreen("❯ plan it\n\n✻ Thinking… (12s · esc to interrupt)\n", "plan it").working, true);
  assert.equal(readScreen("❯ plan it\n\n✶ Churning… (3s)\n", "plan it").working, true);
});
