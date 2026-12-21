import assert from "node:assert/strict";
import test from "node:test";
import { isReadOnly, isReadOnlyBash, isSensitivePath, parseSimple } from "../../src/agent/readonly.js";

test("read-only: simple read commands run without asking", () => {
  for (const c of [
    "ls",
    "ls -la ~",
    "find ~ -maxdepth 3 -iname 'recipe*' -not -path '*/.*' 2>/dev/null | head".replace(" 2>/dev/null", ""),
    "find ~ -maxdepth 3 -iname 'recipe*' | head -50",
    "cat README.md",
    "head -n 20 src/main.ts; tail -n 5 src/main.ts",
    "grep -rn \"café\" src | wc -l",
    "grep -rn foo src",
    "git status",
    "git log --oneline -5",
    "git diff HEAD~1",
    "pwd",
    "stat menu.txt",
    "du -sh .",
    "ls \"/tmp/a b\"",
    "ls -d recipes Recipes */ | head -50",
  ])
    assert.equal(isReadOnlyBash(c), true, c);
});

test("read-only: writing, deleting, redirecting, substituting and executing ask", () => {
  for (const c of [
    "rm -rf ~",
    "touch menu",
    "mkdir x",
    "mv a b",
    "cp a b",
    "echo hi > x",
    "ls > x",
    "ls >> x",
    "cat a < b",
    "ls $(id)",
    "ls `id`",
    "ls \"$HOME\"",
    "ls && rm x",
    "ls & rm x",
    "ls || rm x",
    "ls;;",
    "ls\nrm x",
    "find . -delete",
    "find . -exec rm {} ;",
    "find . -execdir sh ;",
    "find . -ok rm {} ;",
    "find . -fprint /tmp/x",
    "rg --pre sh foo",
    "grep --pre=sh x y",
    "tail -f log",
    "tail -F log",
    "tail --follow log",
    "git push",
    "git commit -m x",
    "git checkout .",
    "git -C /tmp status",
    "git diff --output=x",
    "git diff --ext-diff",
    "git log --textconv",
    "curl http://x",
    "python3 -c 'print(1)'",
    "sh -c ls",
    "sudo ls",
    "ls ${HOME}",
    "ls (a)",
    "ls 'unterminated",
    "",
    "   ",
    "x".repeat(700),
    "nautilus .",
    "cat ~/.ssh/id_rsa",
    "cat .env",
    "cat ~/.aws/credentials",
    "ls ~/.gnupg",
    "grep -r x ~/.config/gh",
    "cat server.pem",
  ])
    assert.equal(isReadOnlyBash(c), false, JSON.stringify(c));
});

test("read-only: globs that hide secrets and searches over the whole home folder ask", () => {
  const ctx = { home: "/home/u", cwd: "/home/u/proj" };
  for (const c of [
    "cat ~/.ss?/id_*",
    "cat ~/.ssh/id_*",
    "ls ~/.s*/",
    "cat ~/.*/id_rsa",
    "ls .*",
    "ls */.ssh",
    "cat ~/[.]ssh/id_rsa",
    'grep -rA60 "PRIVATE KEY" ~',
    "grep -r secret ~/",
    "grep -rn BEGIN /home/u",
    "grep -rn BEGIN /home/u/",
    "grep -R x /",
    "grep -r x /etc",
    "grep --recursive x ~",
    "rg foo ~",
    "rg --hidden foo src",
    "rg -uu foo src",
    "rg -u foo src",
    "rg --no-ignore foo src",
    "rg -e foo ~",
  ])
    assert.equal(isReadOnlyBash(c, ctx), false, c);
  // inside a project, or with normal names, it still reads without asking
  for (const c of ["grep -rn café src", "grep -r foo .", "rg foo", "rg foo src tests", "ls *.md", "ls src/*/", "cat src/*.ts | head", "grep -rA3 foo src | head"])
    assert.equal(isReadOnlyBash(c, ctx), true, c);
  // but if hv runs in the home folder, searching "here" means sweeping the home folder
  const atHome = { home: "/home/u", cwd: "/home/u" };
  for (const c of ["grep -r foo .", "rg foo", "grep -rn foo", "rg foo ./"]) assert.equal(isReadOnlyBash(c, atHome), false, c);
  assert.equal(isReadOnlyBash("grep -rn foo recipes", atHome), true);
  assert.equal(isReadOnlyBash("rg foo", {}), false, "without knowing where we are, it asks");
});

test("read-only: parseSimple splits on | and ; respecting quotes", () => {
  assert.deepEqual(parseSimple("ls -la | head -5; pwd"), [["ls", "-la"], ["head", "-5"], ["pwd"]]);
  assert.deepEqual(parseSimple("grep 'a | b; c' x"), [["grep", "a | b; c", "x"]]);
  assert.deepEqual(parseSimple('grep "a b" x'), [["grep", "a b", "x"]]);
  assert.equal(parseSimple("ls |"), null);
  assert.equal(parseSimple("| ls"), null);
});

test("read-only: Read/Glob/Grep/LS tools pass; writing and the rest do not; secrets ask", () => {
  assert.equal(isReadOnly("Read", { file_path: "/home/x/menu.txt" }), true);
  assert.equal(isReadOnly("Glob", { pattern: "**/*.ts" }), true);
  assert.equal(isReadOnly("Grep", { pattern: "foo", path: "src" }), true);
  assert.equal(isReadOnly("Grep", { pattern: "token", path: "src" }), true, "the pattern does not count, only the path");
  assert.equal(isReadOnly("Read", { file_path: "/home/x/.ssh/id_rsa" }), false);
  assert.equal(isReadOnly("Read", { file_path: "/home/x/.env" }), false);
  assert.equal(isReadOnly("Read", { file_path: "/home/x/app/.env.production" }), false);
  assert.equal(isReadOnly("Glob", { pattern: "/home/x/.aws/*" }), false);
  assert.equal(isReadOnly("Write", { file_path: "/tmp/x", content: "x" }), false);
  assert.equal(isReadOnly("Edit", { file_path: "/tmp/x" }), false);
  assert.equal(isReadOnly("WebFetch", { url: "http://x" }), false);
  assert.equal(isReadOnly("Bash", { command: "ls" }), true);
  assert.equal(isReadOnly("Bash", { command: "rg foo" }, { home: "/home/u", cwd: "/home/u" }), false);
  assert.equal(isReadOnly("Bash", { command: "rg foo" }, { home: "/home/u", cwd: "/home/u/proj" }), true);
  assert.equal(isReadOnly("Bash", { command: "ls", run_in_background: true }), false);
  assert.equal(isReadOnly("Bash", { command: "rm x" }), false);
  assert.equal(isReadOnly("mcp__herdr__app_run", { command: "tab.close" }), false);
});

test("read-only: isSensitivePath catches secrets but not normal names", () => {
  for (const p of ["~/.ssh/id_rsa", ".env", "app/.env.local", "~/.aws/credentials", "/x/server.key", "my-secret.txt", "tokens.json", "~/.config/gh/hosts.yml", "~/.npmrc"])
    assert.equal(isSensitivePath(p), true, p);
  for (const p of ["README.md", "src/main.ts", "menu", "~/recipes", "environment.md", "keyboard.ts", "/home/x/monkey"])
    assert.equal(isSensitivePath(p), false, p);
});
