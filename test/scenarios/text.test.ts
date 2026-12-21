// Conversation scenarios with a fake agent and no microphone: everything a user can do with text and commands.
// The rig runs in Portuguese mode (see test/helpers/fakes.ts), so permission answers and the product messages asserted
// below are Portuguese product grammar; requests and agent replies are invented English travel/food phrases.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { send } from "../../src/control/socket.js";
import { defaultScript, makeRig, sleep, waitFor, withRig, type Script } from "../helpers/fakes.js";

// tests must never talk to the real herdr
delete process.env.HC_TERMINAL_ID;
delete process.env.HERDR_ENV;

const permScript: Script = async (_m, ctx) => {
  ctx.text("I'll write the packing list. ");
  ctx.tool("Write", { file_path: "/tmp/trip.txt" });
  const ok = await ctx.ask("May I save the packing list to trip dot txt?");
  ctx.text(ok ? "Done, I saved the packing list." : "Alright, I saved nothing.");
};

const slow: Script = async (m, ctx) => {
  ctx.text("Let me think about the menu calmly. ");
  await ctx.sleep(400);
  ctx.text("This part should not be heard if you interrupt.");
  await ctx.sleep(50);
  ctx.text(` (end of ${m})`);
};

const q = (r: { agent: { asked: unknown[] } }) => r.agent.asked;

// ------------------------------------------------------------ startup and simple conversation

test("startup: becomes ready, idle, and says it is ready", async () =>
  withRig({}, async (r) => {
    assert.equal(r.hv.view.ready, true);
    assert.equal(r.hv.fsm.state, "idle");
    assert.ok(r.entries("info").some((t) => /Pronto/.test(t)));
    assert.deepEqual(r.states(), ["idle"]);
  }));

test("what you say before it is ready is not lost", async () => {
  const r = await makeRig({ noStart: true });
  try {
    r.hv.handleUtterance("is the bakery open on Sunday");
    await r.hv.start();
    await waitFor(() => r.agents.some((a) => a.sent.length), 2000, "backlog sent");
    assert.deepEqual(r.agent.sent, ["is the bakery open on Sunday"]);
    await r.idle();
  } finally {
    r.cleanup();
  }
});

test("simple question: answers aloud and goes back to idle", async () =>
  withRig({}, async (r) => {
    await r.say("how long is the train from Porto to Madrid");
    assert.deepEqual(r.agent.sent, ["how long is the train from Porto to Madrid"]);
    assert.deepEqual(r.speaker.spoken, ["Reply to how long is the train from Porto to Madrid.", "All done and working well."]);
    assert.ok(r.entries("you").includes("how long is the train from Porto to Madrid"));
    assert.ok(r.entries("claude").length >= 1);
    // herdr saw it: working, then waiting
    assert.ok(r.states().includes("thinking") || r.states().includes("speaking"));
    assert.equal(r.states().at(-1), "idle");
    assert.equal(r.hv.view.sessionId, "fake-session-1");
  }));

test("markdown, code, links and lists come out clean for speech", async () =>
  withRig(
    {
      script: async (_m, ctx) => {
        ctx.text("## Plan\n\nFirst, open the **menu** and read the [guide](https://example.com/x) now.\n");
        ctx.text("```ts\nconst a = 1;\nconst b = 2;\n```\n");
        ctx.text("- buy the rice\n- soak the beans\n");
        ctx.text("After that dinner is ready.");
      },
    },
    async (r) => {
      await r.say("explain the recipe");
      const said = r.speaker.spoken.join(" | ");
      assert.doesNotMatch(said, /```|\*\*|https?:|const a/);
      assert.match(said, /Código no ecrã\./);
      assert.match(said, /buy the rice/);
      assert.match(said, /guide/);
    },
  ));

test("no voice (--silent): answers on screen only", async () =>
  withRig({ silent: true, deps: { tts: undefined } }, async (r) => {
    // makeRig injects tts by default; here we really want none
    r.hv.handleUtterance("suggest a picnic spot");
    await waitFor(() => r.entries("claude").length > 0, 2000, "answer on screen");
    assert.equal(r.speaker.spoken.length, 0);
  }));

// ------------------------------------------------------------ tools and narration

test("narration: speaks tool progress and respects the switch", async () => {
  const script: Script = async (_m, ctx) => {
    ctx.tool("Edit", { file_path: "menu/desserts.md" });
    await ctx.sleep(20);
    ctx.text("I updated the dessert menu.");
  };
  await withRig({ script }, async (r) => {
    await r.say("add a lemon tart to the dessert menu");
    assert.ok(r.speaker.spoken.some((t) => /editar/i.test(t)), `narration missing: ${r.speaker.spoken}`);
    assert.ok(r.entries("tool").some((t) => /Edit/.test(t)));
  });
  await withRig({ script }, async (r) => {
    assert.equal(await r.hv.control("narrate", ""), "narração desligada");
    await r.say("add a lemon tart to the dessert menu");
    assert.ok(!r.speaker.spoken.some((t) => /editar/i.test(t)), "should not narrate");
    assert.ok(r.speaker.spoken.some((t) => /updated the dessert menu/.test(t)));
  });
});

test("quiet tools (read/search) are not narrated", async () =>
  withRig(
    {
      script: async (_m, ctx) => {
        ctx.tool("Read", { file_path: "recipes.md" });
        ctx.tool("Grep", { pattern: "saffron" });
        ctx.text("I read the recipes and the paella looks fine.");
      },
    },
    async (r) => {
      await r.say("check the paella recipe");
      assert.deepEqual(r.speaker.spoken, ["I read the recipes and the paella looks fine."]);
    },
  ));

// ------------------------------------------------------------ repeat, stop, interrupt

test("«repeat» says the last answer again without going to the agent", async () =>
  withRig({}, async (r) => {
    await r.say("suggest a warm soup");
    const first = [...r.speaker.spoken];
    await r.say("repeat");
    assert.equal(r.agent.sent.length, 1, "repeat must not reach the agent");
    assert.deepEqual(r.speaker.spoken.slice(first.length), first);
  }));

test("«repeat» before any answer does not crash", async () =>
  withRig({}, async (r) => {
    r.hv.handleUtterance("say that again");
    await sleep(100);
    assert.deepEqual(r.speaker.spoken, ["Ainda não disse nada."]);
    assert.equal(r.agents.at(-1)?.sent.length, 0);
  }));

test("«stop» midway: goes quiet, interrupts the agent and the conversation continues", async () =>
  withRig({ script: slow }, async (r) => {
    r.hv.handleUtterance("describe the night market in Taipei");
    await waitFor(() => r.speaker.spoken.length > 0, 2000, "start speaking");
    r.hv.handleUtterance("stop");
    await waitFor(() => r.hv.fsm.is("idle"), 2000, "stop");
    assert.equal(r.agent.interrupts, 1);
    assert.ok(!r.agent.sent.includes("stop"), "«stop» does not go to the agent");
    const before = r.speaker.spoken.length;
    await sleep(500); // leftovers of the interrupted turn
    assert.equal(r.speaker.spoken.length, before, "the stopped turn must not speak again");
    assert.ok(!r.speaker.spoken.some((t) => /should not be heard/.test(t)));
    // and then the new answer is heard
    await r.say("suggest a street food");
    assert.ok(r.speaker.spoken.at(-1)!.includes("suggest a street food"));
    assert.ok(r.speaker.beeps.includes("end"));
  }));

test("«stop» with nothing going on does not leave hv mute (interrupt without an active turn)", async () =>
  withRig({}, async (r) => {
    await r.say("any good pizza near the station");
    r.hv.handleUtterance("stop");
    await sleep(50);
    r.hv.handleUtterance("be quiet");
    await sleep(50);
    await r.say("suggest a dessert instead");
    assert.match(r.speaker.spoken.join(" "), /suggest a dessert instead/);
    assert.equal(r.hv.fsm.state, "idle");
  }));

test("talking over a running turn: the old one is dropped and the new one is heard", async () =>
  withRig({ script: slow }, async (r) => {
    r.hv.handleUtterance("first order of dumplings");
    await waitFor(() => r.speaker.spoken.length > 0, 2000, "start speaking");
    r.hv.handleUtterance("actually, a second order of noodles");
    await r.idle(6000);
    assert.equal(r.agent.interrupts, 1);
    assert.deepEqual(r.agent.sent, ["first order of dumplings", "actually, a second order of noodles"]);
    const said = r.speaker.spoken.join(" ");
    assert.match(said, /second order of noodles/);
    assert.doesNotMatch(said, /end of first order of dumplings/);
    assert.ok(r.entries("info").includes("Interrompido."));
  }));

test("three interruptions in a row do not leave hv stuck", async () =>
  withRig({ script: slow }, async (r) => {
    for (const t of ["one", "two", "three"]) {
      r.hv.handleUtterance(`taco round ${t}`);
      await sleep(80);
    }
    await r.idle(6000);
    assert.match(r.speaker.spoken.join(" "), /end of taco round three/);
    await r.say("and now the churros");
    assert.match(r.speaker.spoken.join(" "), /Reply to and now the churros|end of and now the churros/);
  }));

test("with interruptAgentOnBargeIn=false the second message waits for the first", async () =>
  withRig({ script: slow, cfg: (c) => (c.agent.interruptAgentOnBargeIn = false) }, async (r) => {
    r.hv.handleUtterance("starter course");
    await sleep(60);
    r.hv.handleUtterance("main course");
    await r.idle(8000);
    assert.equal(r.agent.interrupts, 0);
    const said = r.speaker.spoken.join(" ");
    assert.match(said, /end of starter course/);
    assert.match(said, /end of main course/);
    assert.ok(said.indexOf("end of starter course") < said.indexOf("end of main course"));
  }));

test("noise and phrases that are too short do not reach the agent", async () =>
  withRig({}, async (r) => {
    r.hv.handleUtterance("hm", 250);
    r.hv.handleUtterance("uh", 300);
    r.hv.handleUtterance("", 800);
    await sleep(100);
    assert.equal(r.agent.sent.length, 0);
    assert.equal(r.hv.fsm.state, "idle");
  }));

// ------------------------------------------------------------ permissions

async function askAndAnswer(r: Awaited<ReturnType<typeof makeRig>>, ...answers: string[]) {
  r.hv.handleUtterance("write the packing list");
  await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "permission question");
  for (const a of answers) {
    await sleep(20);
    r.hv.handleUtterance(a, 1200);
  }
}

test("permission: «sim, pode» (yes, go ahead) approves", async () =>
  withRig({ script: permScript }, async (r) => {
    await askAndAnswer(r, "sim, pode");
    await r.idle();
    assert.deepEqual(q(r).map((x: any) => x.answer), [true]);
    assert.match(r.speaker.spoken.join(" "), /May I save the packing list to trip dot txt\? Diz sim ou não\./);
    assert.match(r.speaker.spoken.join(" "), /saved the packing list/);
    assert.equal(r.hv.view.pendingQuestion, undefined);
    assert.ok(r.states().includes("awaiting_permission"));
  }));

test("permission: «não» (no) refuses and says it will not do it", async () =>
  withRig({ script: permScript }, async (r) => {
    await askAndAnswer(r, "não");
    await r.idle();
    assert.deepEqual(q(r).map((x: any) => x.answer), [false]);
    assert.ok(r.speaker.spoken.includes("Está bem, não faço."));
    assert.match(r.speaker.spoken.join(" "), /saved nothing/);
  }));

test("permission: an unclear answer asks again and the third one counts as no", async () =>
  withRig({ script: permScript }, async (r) => {
    await askAndAnswer(r, "hmm maybe", "see you", "who knows");
    await r.idle();
    assert.equal(r.speaker.spoken.filter((t) => /Não percebi/.test(t)).length, 2);
    assert.deepEqual(q(r).map((x: any) => x.answer), [false]);
  }));

test("permission: one unclear answer and then yes approves", async () =>
  withRig({ script: permScript }, async (r) => {
    await askAndAnswer(r, "sim talvez", "sim, pode");
    await r.idle();
    assert.deepEqual(q(r).map((x: any) => x.answer), [true]);
  }));

test("permission: «cancela» (cancel) refuses silently and stops everything", async () =>
  withRig({ script: permScript }, async (r) => {
    await askAndAnswer(r, "cancela");
    await waitFor(() => r.hv.fsm.is("idle"), 3000, "idle");
    assert.deepEqual(q(r).map((x: any) => x.answer), [false]);
    assert.ok(!r.speaker.spoken.includes("Está bem, não faço."), "cancel must not say 'não faço'");
  }));

// only the first request asks for permission; the next one answers straight away
const askFirst: Script = async (m, ctx, turn) => {
  if (turn > 1) return void ctx.text(`Ok, handled: ${m.split(" ").pop()} All set.`);
  ctx.text("I'll write the packing list. ");
  ctx.tool("Write", { file_path: "/tmp/trip.txt" });
  const ok = await ctx.ask("May I save the packing list to trip dot txt?");
  ctx.text(ok ? "Done, I saved the packing list." : "Alright, I saved nothing.");
};

test("permission: a long phrase with no yes or no is held, the question is repeated and the phrase goes on after the answer", async () =>
  withRig({ script: askFirst }, async (r) => {
    r.hv.handleUtterance("save the packing list");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "pergunta");
    r.hv.handleUtterance("Check ferry times from Faro tomorrow morning, what else matters?", 2000);
    await waitFor(() => r.speaker.spoken.some((t) => /^Primeiro: May I save/.test(t)), 3000, "repeat the question");
    assert.equal(r.agent.sent.length, 1, "not sent to the agent yet");
    assert.ok(r.hv.fsm.is("awaiting_permission"), "the question is still waiting");
    assert.deepEqual(q(r), [], "no answer yet");
    r.hv.handleUtterance("sim, pode", 1200);
    await waitFor(() => r.agent.sent.length === 2, 3000, "held phrase goes on");
    await r.idle();
    assert.deepEqual(r.agent.sent, ["save the packing list", "Check ferry times from Faro tomorrow morning, what else matters?"]);
    assert.deepEqual(q(r).map((x: any) => x.answer), [true]);
    assert.equal(r.entries("you").filter((t) => /Check ferry times/.test(t)).length, 1, "logged only once");
  }));

test("permission: the held phrase only goes on after the approved action finishes (does not interrupt what you just approved)", async () =>
  withRig({
    script: async (_m, ctx, turn) => {
      if (turn > 1) return void ctx.text("Ok, handled.");
      ctx.text("I'll write the packing list. ");
      ctx.tool("Write", { file_path: "/tmp/trip.txt" });
      const ok = await ctx.ask("May I save the packing list to trip dot txt?");
      await ctx.sleep(1500); // the approved action takes a while
      ctx.text(ok ? "Done, I saved the packing list." : "Alright, I saved nothing.");
    },
  }, async (r) => {
    r.hv.handleUtterance("save the packing list");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "pergunta");
    r.hv.handleUtterance("Check ferry times from Faro tomorrow morning, then tell me what else matters?", 2000);
    await sleep(100);
    r.hv.handleUtterance("sim, pode", 1000);
    await sleep(500);
    assert.equal(r.agent.sent.length, 1, "not yet: the approved turn is still working");
    assert.equal(r.agent.interrupts, 0);
    await waitFor(() => r.agent.sent.length === 2, 8000, "the held phrase goes on");
    assert.equal(r.agent.interrupts, 0, "never interrupted the approved action");
    assert.ok(r.speaker.spoken.some((t) => /Done, I saved/.test(t)), "the approved action finished and was spoken");
    await r.idle();
    assert.deepEqual(q(r).map((x: any) => x.answer), [true]);
  }));

test("permission: whatever was held is dropped if you cancel", async () =>
  withRig({ script: askFirst }, async (r) => {
    r.hv.handleUtterance("save the packing list");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "pergunta");
    r.hv.handleUtterance("Reply with just one word: mango, thanks.", 2000);
    await sleep(100);
    r.hv.handleUtterance("cancela", 1000);
    await waitFor(() => r.hv.fsm.is("idle"), 3000, "parar");
    await sleep(200);
    assert.equal(r.agent.sent.length, 1, "the held phrase was not sent");
  }));

test("permission: a long «cancela…» (cancel…) still stops everything instead of going on as a request", async () =>
  withRig({ script: askFirst }, async (r) => {
    r.hv.handleUtterance("save the packing list");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "pergunta");
    r.hv.handleUtterance("cancela isso tudo, já não quero o jantar obrigado");
    await waitFor(() => r.hv.fsm.is("idle"), 3000, "parar");
    await sleep(150);
    assert.equal(r.agent.sent.length, 1, "did not go to the agent as a request");
    assert.deepEqual(q(r).map((x: any) => x.answer), [false]);
    assert.ok(r.entries("info").includes("Parado."));
    assert.ok(!r.speaker.spoken.includes("Está bem, não faço."), "cancel does not say «não faço»");
  }));

test("permission: short phrases with no yes or no keep asking; a long «não» (no) is still no", async () => {
  await withRig({ script: permScript }, async (r) => {
    await askAndAnswer(r, "maybe after lunch");
    await waitFor(() => r.speaker.spoken.some((t) => /Não percebi/.test(t)), 2000, "ask again");
    assert.equal(r.agent.sent.length, 1, "did not go to the agent");
    r.hv.answerPermission(false);
    await r.idle();
  });
  await withRig({ script: permScript }, async (r) => {
    await askAndAnswer(r, "não, não reserves o hotel agora por favor");
    await r.idle();
    assert.equal(r.agent.sent.length, 1);
    assert.deepEqual(q(r).map((x: any) => x.answer), [false]);
  });
});

test("permission: only a clear «sim» (yes) approves («não, sim» is no)", async () =>
  withRig({ script: permScript }, async (r) => {
    await askAndAnswer(r, "não, sim");
    await r.idle();
    assert.deepEqual(q(r).map((x: any) => x.answer), [false]);
  }));

test("permission: keyboard y/n and ctl yes/no", async () => {
  await withRig({ script: permScript }, async (r) => {
    r.hv.handleUtterance("bake bread");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "pergunta");
    r.hv.answerPermission(true); // y key
    await r.idle();
    assert.deepEqual(q(r).map((x: any) => x.answer), [true]);
  });
  await withRig({ script: permScript }, async (r) => {
    assert.equal(await r.hv.control("yes", ""), "não há pergunta pendente");
    r.hv.handleUtterance("bake bread");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "pergunta");
    assert.equal(await r.hv.control("no", ""), "respondido");
    await r.idle();
    assert.deepEqual(q(r).map((x: any) => x.answer), [false]);
  });
});

test("permission: two questions in a row queue up, one at a time", async () =>
  withRig(
    {
      script: async (_m, ctx) => {
        const [a, b] = await Promise.all([ctx.ask("May I book the night train?"), ctx.ask("May I cancel the hotel in Lyon?")]);
        ctx.text(`Result: ${a ? "train yes" : "train no"}, ${b ? "hotel yes" : "hotel no"}.`);
      },
    },
    async (r) => {
      r.hv.handleUtterance("plan the weekend in Lyon");
      await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "1st question");
      assert.equal(r.hv.view.pendingQuestion, "May I book the night train?");
      r.hv.handleUtterance("sim", 900);
      await waitFor(() => r.hv.view.pendingQuestion === "May I cancel the hotel in Lyon?", 2000, "2nd question");
      assert.equal(r.hv.fsm.state, "awaiting_permission");
      r.hv.handleUtterance("não", 900);
      await r.idle();
      assert.deepEqual(q(r).map((x: any) => x.answer).sort(), [false, true]);
      assert.match(r.speaker.spoken.join(" "), /train yes, hotel no/);
    },
  ));

test("permission: stopping while it asks refuses everything without saying 'não faço'", async () =>
  withRig({ script: permScript }, async (r) => {
    r.hv.handleUtterance("bake bread");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "pergunta");
    await r.hv.stop();
    await waitFor(() => r.hv.fsm.is("idle"), 2000, "idle");
    assert.deepEqual(q(r).map((x: any) => x.answer), [false]);
    assert.ok(!r.speaker.spoken.includes("Está bem, não faço."));
    assert.equal(r.hv.view.pendingQuestion, undefined);
  }));

test("permission: the SDK cancels the question (abort) and hv clears everything", async () =>
  withRig({ script: permScript }, async (r) => {
    r.hv.handleUtterance("bake bread");
    await waitFor(() => r.hv.fsm.is("awaiting_permission"), 3000, "pergunta");
    await r.agent.interrupt(); // aborts the signal passed to canUseTool
    await waitFor(() => r.hv.view.pendingQuestion === undefined, 2000, "question cleared");
    assert.ok(!r.speaker.spoken.includes("Está bem, não faço."));
  }));

test("permission: a spoken «para» (stop) approves nothing", async () =>
  withRig({ script: permScript }, async (r) => {
    await askAndAnswer(r, "para");
    await waitFor(() => r.hv.fsm.is("idle"), 3000, "idle");
    assert.deepEqual(q(r).map((x: any) => x.answer), [false]);
  }));

// ------------------------------------------------------------ errors and recovery

test("the agent dies midway: hv reconnects with the same session and resends the request", async () => {
  let n = 0;
  await withRig(
    {
      script: async (m, ctx) => {
        if (++n === 1) ctx.crash("connection reset");
        await defaultScript(m, ctx, n);
      },
    },
    async (r) => {
      await r.say("find a cheap flight to Lisbon");
      assert.equal(r.agents.length, 2, "should have created a new agent");
      assert.equal(r.agents[0].closed, true);
      assert.equal(r.agents[1].opts.resume, "fake-session-1", "the new agent resumes the same session");
      assert.deepEqual(r.agents[1].sent, ["find a cheap flight to Lisbon"]);
      assert.ok(r.speaker.spoken.includes("Perdi a ligação, voltei a ligar."));
      assert.match(r.speaker.spoken.join(" "), /Reply to find a cheap flight to Lisbon/);
      assert.ok(r.speaker.beeps.includes("error"));
      assert.equal(r.hv.fsm.state, "idle");
    },
  );
});

test("the agent always dies: retries only once and stays usable", async () => {
  let dead = true;
  await withRig(
    {
      script: async (m, ctx) => {
        if (dead) ctx.crash("segfault");
        await defaultScript(m, ctx, 0);
      },
    },
    async (r) => {
      r.hv.handleUtterance("book a table on the moon");
      await waitFor(() => r.hv.fsm.is("idle") && r.agents.length >= 2, 4000, "give up");
      await sleep(100);
      assert.equal(r.agents.length, 2, "must not get stuck in a restart loop");
      assert.equal(r.hv.fsm.state, "idle");
      dead = false;
      await r.say("book a table in Seville");
      assert.match(r.speaker.spoken.join(" "), /Reply to book a table in Seville/);
    },
  );
});

test("not logged in to Claude: explains what to do and does not retry", async () => {
  let loggedIn = false;
  await withRig(
    {
      script: async (m, ctx) => {
        if (!loggedIn) ctx.crash("Not logged in · Please run /login");
        await defaultScript(m, ctx, 0);
      },
    },
    async (r) => {
      r.hv.handleUtterance("plan a picnic by the river");
      await waitFor(() => r.hv.fsm.is("idle") && r.speaker.spoken.some((t) => /sessão iniciada/.test(t)), 4000, "login warning");
      assert.equal(r.agents.length, 1);
      assert.ok(r.entries("error").some((t) => /login/i.test(t)));
      loggedIn = true;
      await r.say("plan a picnic again");
      assert.match(r.speaker.spoken.join(" "), /Reply to plan a picnic again/);
      assert.equal(r.agents.length, 2, "the dead agent is replaced on the next request");
    },
  );
});

test("a turn that ends with an error warns and does not block", async () =>
  withRig(
    {
      script: async (_m, ctx) => {
        ctx.text("I started the risotto but it failed.");
      },
    },
    async (r) => {
      await r.say("try the risotto");
      await r.say("try the risotto again");
      assert.equal(r.hv.fsm.state, "idle");
    },
  ));

// ------------------------------------------------------------ control (socket) and voice on/off

test("socket: status, narrate, say, stop, unknown command", async () =>
  withRig({}, async (r) => {
    const st = JSON.parse((await send("status", "", r.sock)).msg);
    assert.equal(st.state, "idle");
    assert.equal(st.voice, true);
    assert.equal(st.ready, true);
    assert.equal((await send("narrate", "", r.sock)).msg, "narração desligada");
    assert.equal((await send("say", "pancakes for breakfast via the socket", r.sock)).msg, "enviado");
    await waitFor(() => r.agent?.sent.length === 1, 2000, "say sent");
    await r.idle();
    assert.equal((await send("stop", "", r.sock)).msg, "parado");
    const bad = await send("croissant", "", r.sock);
    assert.equal(bad.ok, false);
  }));

test("socket: with no hv running gives a helpful message", async () => {
  await assert.rejects(send("status", "", "/tmp/hv-missing-test.sock"), /não está a correr/);
});

test("voice: toggling closes the microphone, goes quiet and answers stay on screen only", async () =>
  withRig({ textMode: false }, async (r) => {
    assert.equal(r.mic.running, true);
    assert.equal(await r.hv.control("voice", ""), "voz desligada");
    assert.equal(r.mic.running, false);
    assert.equal(r.hv.view.voice, false);
    assert.ok(r.speaker.beeps.includes("end"));
    await r.say("list three tapas");
    assert.equal(r.speaker.spoken.length, 0, "should not speak with voice off");
    assert.ok(r.entries("claude").some((t) => /Reply to list three tapas/.test(t)));
    assert.equal(await r.hv.control("voice", ""), "a ouvir");
    assert.equal(r.mic.running, true);
    assert.ok(r.speaker.beeps.includes("listen"));
    await r.say("list three cheeses");
    assert.match(r.speaker.spoken.join(" "), /list three cheeses/);
  }));

test("voice: turning off midway through an answer silences it and the next one does not speak", async () =>
  withRig({ script: slow, textMode: false }, async (r) => {
    r.hv.handleUtterance("describe the tasting menu");
    await waitFor(() => r.speaker.spoken.length > 0, 2000, "speak");
    const stops = r.speaker.stops;
    await r.hv.control("voice", "");
    assert.ok(r.speaker.stops > stops);
    const n = r.speaker.spoken.length;
    await r.idle(6000);
    assert.equal(r.speaker.spoken.length, n, "nothing new after turning off");
  }));

test("voice: a dying microphone turns voice off with a clear message", async () =>
  withRig({ textMode: false }, async (r) => {
    r.mic.emit("error", new Error("pw-record saiu (código 1)")); // the exact error text src/audio/mic.ts emits
    assert.equal(r.hv.view.voice, false);
    assert.ok(r.entries("error").some((t) => /microfone parou/i.test(t)));
    assert.ok(r.speaker.beeps.includes("error"));
  }));

test("mute: a muted microphone lets no audio through, voice stays on", async () =>
  withRig({ textMode: false }, async (r) => {
    assert.equal(await r.hv.control("mute", ""), "mudo");
    assert.equal(r.hv.view.muted, true);
    assert.equal(r.hv.view.voice, true);
    assert.equal(await r.hv.control("mute", ""), "a ouvir");
  }));

// ------------------------------------------------------------ session

test("--resume passes the session to the agent", async () =>
  withRig({ resume: "abc-123" }, async (r) => {
    await r.say("keep planning the road trip");
    assert.equal(r.agents[0].opts.resume, "abc-123");
    assert.equal(r.hv.view.sessionId, "abc-123");
  }));

test("resume-tui: warns without a session; gives the command with one (outside herdr)", async () => {
  await withRig({}, async (r) => {
    assert.match(await r.hv.control("resume-tui", ""), /ainda não há sessão/);
    await r.say("what is in a gazpacho");
    assert.match(await r.hv.control("resume-tui", ""), /claude --resume fake-session-1/);
  });
});

test("herdr sees the session and the «waiting» state at the end", async () =>
  withRig({}, async (r) => {
    await r.say("where to eat ramen in Kyoto");
    assert.equal(r.herdr.sessionId, "fake-session-1");
    assert.equal(r.states().at(-1), "idle");
  }));

test("quit: releases herdr, closes the agent and removes the socket", async () => {
  const r = await makeRig({ textMode: false });
  await r.say("pack sunscreen for the beach");
  assert.ok(existsSync(r.sock));
  const mic = r.mic;
  r.hv.shutdown();
  assert.equal(r.herdr.released, true);
  assert.equal(r.agent.closed, true);
  assert.equal(mic.running, false);
  await sleep(50);
  assert.equal(existsSync(r.sock), false);
  r.cleanup();
});

test("a second instance on the same socket is refused with a clear message", async () => {
  const a = await makeRig({ textMode: false });
  try {
    const b = await makeRig({ textMode: false, noStart: true, deps: { socketPath: a.sock } });
    await assert.rejects(b.hv.start(), /já há um hv a correr/);
    assert.equal(b.mic.running, false, "the refused one must not keep listening to the microphone");
    b.cleanup();
    // and the first one keeps working
    assert.equal(JSON.parse((await send("status", "", a.sock)).msg).state, "idle");
  } finally {
    a.cleanup();
  }
});

test("a stale, ownerless socket is reused", async () => {
  const { createServer } = await import("node:net");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "hv-sock-"));
  const path = join(dir, "old.sock");
  // create and abandon a socket (dead process)
  const srv = createServer();
  await new Promise<void>((res) => srv.listen(path, res));
  (srv as any)._handle?.close?.();
  srv.unref();
  const r = await makeRig({ deps: { socketPath: path } });
  try {
    assert.equal(JSON.parse((await send("status", "", path)).msg).ready, true);
  } finally {
    r.cleanup();
    (await import("node:fs")).rmSync(dir, { recursive: true, force: true });
  }
});
