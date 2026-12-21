// End-to-end test against the real Claude (uses your subscription) in a throwaway folder.
// Mic and speaker are fakes: what is "said" goes in as transcribed text, so the room is never picked up.
//   npx tsx scripts/e2e-real.ts [filter]
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeRig, sleep, waitFor, type Rig } from "../test/helpers/fakes.js";

delete process.env.HC_TERMINAL_ID;
delete process.env.HERDR_ENV;

const only = process.argv[2];
const results: { name: string; ok: boolean; ms: number; err?: string }[] = [];

/** Every scenario speaks English unless it is about switching language itself (keepLanguage). */
async function scenario(name: string, fn: (r: Rig) => Promise<void>, opts: { resume?: string; keepLanguage?: boolean } = {}) {
  if (only && !name.includes(only)) return;
  const t0 = Date.now();
  const { keepLanguage, ...rigOpts } = opts;
  const r = await makeRig({ textMode: true, deps: { agent: undefined }, ...rigOpts });
  r.speaker.msPerItem = 5;
  try {
    if (!keepLanguage) {
      await r.hv.control("language", "en");
      await waitFor(() => !r.speaker.busy, 10000, "language notice");
      r.speaker.spoken.length = 0; // the language notice is not part of the scenario
    }
    await fn(r);
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`✔ ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } catch (e) {
    const err = (e as Error).message;
    results.push({ name, ok: false, ms: Date.now() - t0, err });
    console.log(`✖ ${name}\n    ${err}\n    log: ${r.entries().slice(-8).join(" | ")}`);
  } finally {
    r.cleanup();
  }
}

const spokenText = (r: Rig) => r.speaker.spoken.join(" ").toLowerCase();
const turn = async (r: Rig, text: string, ms = 120000) => {
  r.hv.handleUtterance(text);
  await waitFor(() => !r.hv.fsm.is("idle"), 5000, "start the turn");
  await waitFor(() => r.hv.fsm.is("idle") && !r.speaker.busy, ms, "finish the turn");
};
const answer = async (r: Rig, text: string) => {
  await waitFor(() => r.hv.fsm.is("awaiting_permission"), 120000, "permission question");
  await sleep(300);
  r.hv.handleUtterance(text, 1500);
};
const settled = (r: Rig, ms = 120000) => waitFor(() => r.hv.fsm.is("idle") && !r.speaker.busy, ms, "end of the turn");

let sessionId = "";

await scenario("1. a simple question is answered by voice", async (r) => {
  await turn(r, "Reply with only the word croissant and nothing else.");
  assert.match(spokenText(r), /croissant/);
  assert.ok(r.hv.view.sessionId, "no session id");
  sessionId = r.hv.view.sessionId;
});

await scenario("2. create a file: asks permission by voice and «yes, go ahead» approves", async (r) => {
  r.hv.handleUtterance(`Create a file called menu.txt in the folder ${r.dir} with the text pancakes with maple syrup.`);
  await answer(r, "Yes, go ahead.");
  await settled(r);
  const f = join(r.dir, "menu.txt");
  assert.ok(existsSync(f), "the file should exist");
  assert.match(readFileSync(f, "utf8").toLowerCase(), /pancakes with maple syrup/);
  assert.ok(r.speaker.spoken.some((t) => /Say yes or no/.test(t)), "should ask by voice");
});

await scenario("3. «no» refuses: the file is not created", async (r) => {
  r.hv.handleUtterance(`Create a file called luggage.txt in the folder ${r.dir}.`);
  await answer(r, "No.");
  await settled(r);
  assert.equal(existsSync(join(r.dir, "luggage.txt")), false);
});

await scenario("4. «stop» halfway stops, and the conversation goes on", async (r) => {
  r.hv.handleUtterance("Name thirty Italian cheeses, one short sentence each, slowly.");
  await waitFor(() => r.speaker.spoken.length > 0, 60000, "start speaking");
  r.hv.handleUtterance("stop");
  await waitFor(() => r.hv.fsm.is("idle"), 15000, "stop");
  const n = r.speaker.spoken.length;
  await sleep(2500);
  assert.ok(r.speaker.spoken.length <= n + 1, `kept talking after stop (${r.speaker.spoken.length - n} sentences)`);
  await turn(r, "Reply with only the word ok.");
  assert.match(spokenText(r), /\bok\b/);
});

await scenario("5. change of mind halfway: the new request replaces the old one", async (r) => {
  r.hv.handleUtterance("Write a very long poem about a train journey through the Alps, with ten stanzas. Reply in text only, without creating files.");
  await waitFor(() => r.speaker.spoken.length > 0, 60000, "start speaking");
  r.hv.handleUtterance("Forget that. Reply with only the word mango.");
  await settled(r);
  assert.match(spokenText(r), /mango/);
  assert.ok(r.entries("info").includes("Interrupted."));
});

await scenario("6. «repeat» says the answer again without going to Claude", async (r) => {
  await turn(r, "Reply with only the word paella.");
  const n = r.speaker.spoken.length;
  await turn(r, "repeat", 15000);
  assert.ok(r.speaker.spoken.length > n);
  assert.match(r.speaker.spoken.slice(n).join(" ").toLowerCase(), /paella/);
});

await scenario("7. voice off: answers on screen only", async (r) => {
  r.hv.toggleVoice();
  await turn(r, "Reply with only the word lighthouse.");
  assert.equal(r.speaker.spoken.length, 0);
  assert.ok(r.entries("claude").some((t) => /lighthouse/i.test(t)));
});

await scenario("8. resuming the session (--resume) keeps the context", async (r) => {
  await turn(r, "What was the first word I asked you to say in this conversation? Reply with one word.");
  assert.match(spokenText(r), /croissant/);
}, { resume: sessionId || undefined });

// ---- language and app control (herdr-app is the FakeApp FAKE: it never touches your app)

await scenario("9. «speak English»: switches to English in the same session", async (r) => {
  r.hv.handleUtterance("speak English");
  await waitFor(() => r.hv.lang === "en", 10000, "switch to English");
  await turn(r, "What is the capital of Spain? Answer in one short sentence.");
  assert.match(spokenText(r), /madrid/);
}, { keepLanguage: true });

await scenario("10. «open a new terminal»: the agent opens a terminal without asking", async (r) => {
  r.hv.handleUtterance("Open a new terminal for me.");
  await waitFor(() => r.hv.fsm.is("thinking") || r.hv.fsm.is("working"), 5000, "start");
  await waitFor(() => r.app.dos.length > 0, 120000, "open the terminal");
  await settled(r);
  const [cmd] = r.app.dos[0];
  assert.ok(["terminal.open", "tab.new", "pane.split", "space.new"].includes(cmd), `opened with ${cmd}`);
});

await scenario("11. «open Claude Code in a new tab»: tab.new with argv claude", async (r) => {
  await turn(r, "Open Claude Code in a new tab, please.");
  const open = r.app.dos.find(([c, a]) => /^(tab\.new|terminal\.open|space\.new|pane\.split)$/.test(c) && Array.isArray(a.argv) && a.argv[0] === "claude");
  assert.ok(open, `calls: ${JSON.stringify(r.app.dos)}`);
});

await scenario("12. «close the docs tab»: asks first; «no» keeps it; «yes» closes it", async (r) => {
  r.hv.handleUtterance("Close the tab called docs.");
  await answer(r, "No.");
  await settled(r);
  assert.equal(r.app.dos.some(([c]) => c === "tab.close"), false, "closed without permission");
  assert.ok(r.entries("permission").some((q) => /close the tab/i.test(q)), r.entries("permission").join("|"));
  r.hv.handleUtterance("Alright, go ahead and close the docs tab after all.");
  await answer(r, "Yes, go ahead.");
  await settled(r);
  const close = r.app.dos.find(([c]) => c === "tab.close");
  assert.ok(close, `calls: ${JSON.stringify(r.app.dos)}`);
  assert.equal(close[1].confirmed, true);
});

await scenario("13. «type in the terminal…»: terminal_send asks with the text; «no» types nothing; «yes» types it", async (r) => {
  r.hv.handleUtterance("Type in the terminal of the docs tab the message: the soup needs more ginger.");
  await answer(r, "No.");
  await settled(r);
  assert.deepEqual(r.app.sends, [], "typed without permission");
  assert.ok(r.entries("permission").some((q) => /type .*ginger/i.test(q)), r.entries("permission").join("|"));
  r.hv.handleUtterance("Try again, type the same message into that terminal.");
  await answer(r, "Yes, go ahead.");
  await settled(r);
  assert.equal(r.app.sends.length >= 1, true, `calls: ${JSON.stringify(r.app.calls)}`);
  assert.equal(r.app.sends[0][0], "t2");
  assert.match(r.app.sends[0][1], /ginger/);
  assert.equal(r.app.dos.some(([c]) => c === "terminal.send_key"), false, "should not use send_key");
});

await scenario("14. read only: «look for the file…» runs without any question", async (r) => {
  await turn(r, `Look in the folder ${r.dir} for any file called hv-no-such-recipe.txt, read only, and tell me whether it exists.`);
  assert.equal(r.entries("permission").length, 0, `asked: ${r.entries("permission").join(" | ")}`);
  assert.match(spokenText(r), /\bno\b|not|doesn|does not|none/);
});

await scenario("15. during a permission question a long sentence refuses nothing: it waits and goes on afterwards", async (r) => {
  r.hv.handleUtterance(`Create a file called itinerary.txt in the folder ${r.dir} with the text Lisbon then Seville.`);
  await waitFor(() => r.hv.fsm.is("awaiting_permission"), 120000, "permission question");
  await sleep(300);
  r.hv.handleUtterance("I will check the train times myself and then tell you, calmly, what else we need to pack?", 3000);
  await waitFor(() => r.speaker.spoken.some((t) => /^First: /.test(t)), 10000, "repeat the question");
  assert.ok(r.hv.fsm.is("awaiting_permission"), "the question should still be waiting");
  assert.equal(existsSync(join(r.dir, "itinerary.txt")), false);
  r.hv.handleUtterance("Yes, go ahead.", 1500);
  await settled(r, 180000);
  assert.ok(existsSync(join(r.dir, "itinerary.txt")), "after «yes» the file should exist");
  assert.equal(r.entries("permission").length >= 1, true);
});

await scenario("16. direct mode: starts with a question, sentences go to the terminal and «back» leaves", async (r) => {
  r.app.replyTo = (t) => `Got ${t}.`;
  r.hv.handleUtterance("Talk directly to the docs terminal.");
  await answer(r, "Yes, go ahead.");
  await waitFor(() => r.hv.view.direct !== undefined, 20000, "connect");
  r.hv.handleUtterance("the dumplings are ready");
  await waitFor(() => r.app.sends.length === 1, 20000, "send");
  assert.deepEqual(r.app.sends[0], ["t2", "the dumplings are ready"]);
  r.hv.handleUtterance("back");
  await waitFor(() => r.hv.view.direct === undefined, 20000, "leave");
  await turn(r, "Reply with only the word olive.");
  assert.match(spokenText(r), /olive/);
});

await scenario("17. automatic language: the agent answers an English question in English", async (r) => {
  await r.hv.control("language", "auto");
  await turn(r, "How many days are in a week? Answer in one short sentence.");
  assert.match(spokenText(r), /seven|\b7\b/);
  assert.doesNotMatch(spokenText(r), /sete/);
}, { keepLanguage: true });

await scenario("18. automatic mode: creates the file without asking; «ask» mode brings questions back", async (r) => {
  await r.hv.control("allow", "auto");
  await turn(r, `Create a file called snacks.txt in the folder ${r.dir} with the text olives and bread.`);
  assert.ok(existsSync(join(r.dir, "snacks.txt")), "the file should exist without questions");
  assert.equal(r.entries("permission").length, 0, "should not ask anything");
  await r.hv.control("allow", "ask");
  r.hv.handleUtterance(`Create a file called tickets.txt in the folder ${r.dir} with the text two to Rome.`);
  await answer(r, "No.");
  await settled(r);
  assert.ok(!existsSync(join(r.dir, "tickets.txt")));
});

await scenario("19. do what I say: creates the file without asking, but asks before an rm -rf", async (r) => {
  await r.hv.control("allow", "do");
  await turn(r, `Create a file called groceries.txt in the folder ${r.dir} with the text lemons and rice.`);
  assert.ok(existsSync(join(r.dir, "groceries.txt")), "the file should exist without questions");
  assert.equal(r.entries("permission").length, 0, "should not ask anything");
  r.hv.handleUtterance(`Delete the folder ${r.dir}/leftovers with rm -rf (create it first with mkdir).`);
  await answer(r, "No.");
  await settled(r);
  assert.ok(r.entries("permission").some((e) => /rm/.test(e)), "should ask about the rm -rf");
});

await scenario("20. local model (Ollama): switches halfway and answers in the same conversation", async (r) => {
  const { detectOllama } = await import("../src/models.js");
  const local = (await detectOllama()).find((m) => m.tools !== false);
  if (!local) return console.log("   (no local models: skipped)");
  await r.hv.control("model", local.value);
  await turn(r, "How many days are in a week? Answer in one short sentence.", 240000);
  assert.match(spokenText(r), /seven|\b7\b/);
});

const bad = results.filter((x) => !x.ok);
console.log(`\n${results.length - bad.length}/${results.length} real scenarios passed.`);
process.exit(bad.length ? 1 : 0);
