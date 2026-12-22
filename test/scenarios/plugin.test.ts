// hv as a plugin of the terminal Herdr: the manifest, where it starts, and where the models live.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "smol-toml";
import { COMMANDS } from "../../src/control/socket.js";
import { PLUGIN_ACTIONS, pluginCwd } from "../../src/herdr/plugin.js";

const ROOT = join(import.meta.dirname, "..", "..");
const manifest = parse(readFileSync(join(ROOT, "herdr-plugin.toml"), "utf8")) as any;

test("manifest: required fields, version in step with package.json, and only actions hv knows", () => {
  assert.match(manifest.id, /^[\w.:-]+$/);
  assert.equal(manifest.version, JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version);
  assert.deepEqual(manifest.platforms, ["linux"]);
  assert.deepEqual(manifest.actions.map((a: any) => a.id), PLUGIN_ACTIONS);
  for (const a of manifest.actions) {
    assert.equal(a.command.at(-1), a.id);
    assert.ok((COMMANDS as readonly string[]).includes(a.id), a.id);
  }
});

test("the pane works in the folder you were in, not in the plugin's", () => {
  const ctx = (c: object, id = "hv") => ({ HERDR_PLUGIN_ENTRYPOINT_ID: id, HERDR_PLUGIN_CONTEXT_JSON: JSON.stringify(c) });
  assert.equal(pluginCwd(ctx({ focused_pane_cwd: tmpdir(), workspace_cwd: "/" })), tmpdir());
  assert.equal(pluginCwd(ctx({ focused_pane_cwd: "/no/such/recipe", workspace_cwd: tmpdir() })), tmpdir());
  assert.equal(pluginCwd(ctx({ focused_pane_cwd: tmpdir() }, "other")), undefined);
  assert.equal(pluginCwd({}), undefined);
  // the folder is gone or unknown: never fall back to the plugin's own folder
  assert.equal(pluginCwd(ctx({ focused_pane_cwd: "/no/such/recipe", workspace_cwd: "/no/such/menu" })), null);
  assert.equal(pluginCwd({ HERDR_PLUGIN_ENTRYPOINT_ID: "hv", HERDR_PLUGIN_CONTEXT_JSON: "{" }), null);
  assert.equal(pluginCwd({ HERDR_PLUGIN_ENTRYPOINT_ID: "hv" }), null);
  const r = spawnSync(join(ROOT, "node_modules/.bin/tsx"), [join(ROOT, "bin/hv.ts"), "--no-ui"], {
    env: { ...process.env, HV_LANG: "en", HV_SOCK: "/tmp/hv-plugin-none.sock", HV_MODELS: "/no/such/models", ...ctx({ focused_pane_cwd: "/no/such/recipe" }) },
    encoding: "utf8",
    timeout: 20000,
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /folder no longer exists/);
});

test("actions: voice opens the pane when hv is off; the others say so", () => {
  const dir = mkdtempSync(join(tmpdir(), "hv-plugin-"));
  try {
    writeFileSync(join(dir, "herdr"), `#!/bin/sh\necho "$@" >> ${dir}/calls\n`, { mode: 0o755 });
    const run = (a: string) =>
      spawnSync(join(ROOT, "node_modules/.bin/tsx"), [join(ROOT, "bin/hv.ts"), "plugin", a], {
        env: { ...process.env, HV_LANG: "en", HV_SOCK: join(dir, "hv.sock"), HERDR_BIN_PATH: join(dir, "herdr"), HERDR_PLUGIN_ID: "nevespvasco.hv" },
        encoding: "utf8",
        timeout: 20000,
      });
    assert.equal(run("voice").status, 0);
    const stop = run("stop");
    assert.equal(stop.status, 1);
    assert.match(stop.stderr, /not running/);
    assert.equal(run("cook").status, 2);
    const calls = readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
    assert.equal(calls[0], "plugin pane open --plugin nevespvasco.hv --entrypoint hv");
    assert.match(calls[1], /^notification show hv --body hv is not running/);
    assert.equal(calls.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("models: downloaded outside the code, only once, and an interrupted download is not taken for a model", () => {
  const dir = mkdtempSync(join(tmpdir(), "hv-models-"));
  try {
    for (const d of ["repo/scripts", "bin", "data"]) mkdirSync(join(dir, d), { recursive: true });
    const script = join(dir, "repo/scripts/download-models.sh");
    writeFileSync(script, readFileSync(join(ROOT, "scripts/download-models.sh")));
    // a pretend curl: archives hold one folder with the model's name; it breaks off when told to
    writeFileSync(join(dir, "bin/curl"), `#!/bin/bash
[ -e "${dir}/break" ] && exit 22
echo x >> "${dir}/downloads"
out=""; url=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift;; http*) url="$1";; esac; shift; done
if [ -n "$out" ]; then echo model > "$out"; else n="$(basename "$url" .tar.bz2)"; t="$(mktemp -d)"; mkdir "$t/$n"; echo m > "$t/$n/tokens.txt"; tar cjf - -C "$t" "$n"; rm -rf "$t"; fi
`, { mode: 0o755 });
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, XDG_DATA_HOME: join(dir, "data") };
    delete env.HV_MODELS;
    const run = () => spawnSync("bash", [script], { env, encoding: "utf8", timeout: 20000 });
    const models = join(dir, "data/hv/models");
    writeFileSync(join(dir, "break"), "");
    assert.notEqual(run().status, 0);
    assert.equal(existsSync(join(models, "silero_vad.onnx")), false);
    rmSync(join(dir, "break"));
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(models, "silero_vad.onnx")) && existsSync(join(models, "vits-piper-en_US-lessac-medium/tokens.txt")));
    assert.equal(existsSync(join(dir, "repo/models")), false);
    run();
    assert.equal(readFileSync(join(dir, "downloads"), "utf8").trim().split("\n").length, 4, "nothing twice");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
