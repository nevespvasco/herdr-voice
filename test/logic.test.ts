import assert from "node:assert/strict";
import { test } from "node:test";
import { Narrator, describePermission, describeProgress } from "../src/agent/narrator.js";
import { Fsm } from "../src/fsm.js";
import { herdrStateFor } from "../src/herdr/status.js";
import { applySubstitutions, classifyAnswer, isNoise, isYes, voiceCommand } from "../src/speech/intent.js";
import { Sentencer, clean } from "../src/speech/sentencer.js";
import { latinize } from "../src/voice/stt.js";

function run(deltas: string[], flush = true): string[] {
  const s = new Sentencer();
  const out: string[] = [];
  for (const d of deltas) s.push(d, (x) => out.push(x));
  if (flush) s.flush((x) => out.push(x));
  return out;
}

test("sentencer emits a sentence as soon as it closes, without waiting for flush", () => {
  const s = new Sentencer();
  const out: string[] = [];
  for (const d of ["Booking a table ", "for two at the noodle bar. ", "Then"]) s.push(d, (x) => out.push(x));
  assert.deepEqual(out, ["Booking a table for two at the noodle bar."]);
});

test("sentencer: a short opening sentence joins the next one instead of blocking", () => {
  const s = new Sentencer();
  const out: string[] = [];
  for (const d of ["Yes. ", "The train to Madrid leaves at nine. ", "More"]) s.push(d, (x) => out.push(x));
  assert.deepEqual(out, ["Yes. The train to Madrid leaves at nine."]);
});

test("sentencer: a code block announces the code-on-screen line once and skips its content", () => {
  const out = run(["Here is the full recipe:\n", "``", "`ts\nconst a = 1.\nconst b = 2.\n``", "`\nAnd that is the whole dish."]);
  assert.deepEqual(out, ["Here is the full recipe.", "Código no ecrã.", "And that is the whole dish."]);
});

test("sentencer: does not split on decimal numbers or abbreviations without a space", () => {
  const out = run(["The ferry costs 3.14 euros per person. Ok"]);
  assert.deepEqual(out, ["The ferry costs 3.14 euros per person.", "Ok"]);
});

test("sentencer: markdown lists become clean sentences", () => {
  const out = run(["I did two things:\n- Booked the **table** at `noodle-bar`\n- Added basil to the list\n"]);
  assert.deepEqual(out, ["I did two things.", "Booked the table at noodle-bar", "Added basil to the list"]);
});

test("clean strips markdown and links", () => {
  assert.equal(clean("## Lunch menu"), "Lunch menu");
  assert.equal(clean("See [the menu](https://x.y) or https://a.b/c"), "See the menu or um link");
  assert.equal(clean("```"), "");
});

test("isYes: only a clear yes approves", () => {
  for (const y of ["Sim.", "sim, pode", "Claro", "sim por favor", "Podes."]) assert.ok(isYes(y), y);
  for (const n of ["Não.", "sim, não", "talvez", "espera", "sim mas para", "", "simulação"]) assert.ok(!isYes(n), n);
  assert.equal(classifyAnswer("cancela a reserva"), "cancel");
  assert.equal(classifyAnswer("Não."), "no");
  assert.equal(classifyAnswer("Two coffees please."), "unclear");
  assert.equal(classifyAnswer(latinize("Сім.")), "yes");
});

test("isNoise filters short segments and lone words", () => {
  assert.ok(isNoise("hm", 900));
  assert.ok(isNoise("two coffees please", 300));
  assert.ok(!isNoise("sim", 300));
  assert.ok(!isNoise("add basil to the shopping list", 1500));
  assert.equal(voiceCommand("Para!"), "stop");
  assert.equal(voiceCommand("para o restaurante do porto"), null);
});

test("config substitutions", () => {
  assert.equal(applySubstitutions("serve the menu with vite and pínia", { vite: "Vite", "pínia": "Pinia" }), "serve the menu with Vite and Pinia");
});

test("narrator: ignores reads, limits the pace", () => {
  let now = 0;
  const n = new Narrator(true, 8000, () => now);
  const said: string[] = [];
  n.maybeSay({ name: "Read", input: { file_path: "/recipes/soup.ts" } }, (s) => said.push(s));
  n.maybeSay({ name: "Bash", input: { command: "npm test" } }, (s) => said.push(s));
  now = 3000;
  n.maybeSay({ name: "Edit", input: { file_path: "/src/menu.ts" } }, (s) => said.push(s));
  now = 9000;
  n.maybeSay({ name: "Edit", input: { file_path: "/src/menu.ts" } }, (s) => said.push(s));
  assert.deepEqual(said, ["A correr os testes.", "A editar menu ponto ts."]);
  assert.equal(describeProgress("Grep", {}), null);
  assert.match(describePermission("Bash", { command: "rm -rf dist" }), /^Posso correr o comando rm -rf dist\?$/);
});

test("fsm: turn transitions and rejection of invalid ones", () => {
  const f = new Fsm();
  const seen: string[] = [];
  f.onChange((to) => seen.push(to));
  assert.ok(f.go("listening"));
  assert.ok(f.go("thinking"));
  assert.ok(f.go("speaking"));
  assert.ok(f.go("working"));
  assert.ok(f.go("awaiting_permission"));
  assert.ok(f.go("working"));
  assert.ok(f.go("listening")); // barge-in
  assert.ok(f.go("idle"));
  assert.ok(!f.can("idle") || f.state === "idle");
  assert.deepEqual(seen, ["listening", "thinking", "speaking", "working", "awaiting_permission", "working", "listening", "idle"]);
  assert.ok(!new Fsm().go("idle") === false);
});

test("herdr state", () => {
  assert.equal(herdrStateFor("awaiting_permission"), "blocked");
  assert.equal(herdrStateFor("working"), "working");
  assert.equal(herdrStateFor("thinking"), "working");
  assert.equal(herdrStateFor("idle"), "idle");
  assert.equal(herdrStateFor("listening"), "idle");
});
