#!/usr/bin/env node

// Exercises the installer's Claude Code registration against the real
// `claude` CLI, fully isolated in a temporary HOME and CLAUDE_CONFIG_DIR.
// Skipped when no `claude` executable is available.

import assert from "node:assert/strict";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, copyRepository, isolatedEnv, realConfigSnapshot, writeFakeCodex, writeFakeLarkCli, writeFakeNpm } from "./lib/fakes.mjs";

const ID = "feishu-local@feishu-local";
const SKILLS = ["feishu-office", "lark-doc", "lark-drive", "lark-shared", "lark-sheets", "lark-wiki"];

function findClaude() {
  const candidates = [...(process.env.PATH ?? "").split(":").filter(Boolean).map((dir) => join(dir, "claude")), join(homedir(), ".local", "bin", "claude")];
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return realpathSync(candidate);
    } catch {
      // Try the next location.
    }
  }
  return null;
}

const realClaude = findClaude();
if (!realClaude) {
  console.log("claude CLI integration test skipped: no claude executable found");
  process.exit(0);
}

const canonical = (path) => realpathSync(path);
const realBefore = realConfigSnapshot();
const sandbox = mkdtempSync(join(tmpdir(), "feishu local claude cli "));
try {
  const home = join(sandbox, "home dir");
  const binDir = join(sandbox, "fake bin");
  const claudeDir = join(sandbox, "claude bin");
  mkdirSync(join(home, ".agents", "plugins"), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  mkdirSync(claudeDir, { recursive: true });
  writeFakeNpm(binDir);
  writeFakeLarkCli(binDir);
  writeFakeCodex(binDir);
  symlinkSync(realClaude, join(claudeDir, "claude"));
  const env = isolatedEnv({ home, binDir, sandbox });
  env.PATH = `${binDir}:${claudeDir}:/usr/bin:/bin`;

  const claude = (...args) => {
    const result = spawnSync(realClaude, args, { env, encoding: "utf8" });
    return { ...result, output: `${result.stdout ?? ""}\n${result.stderr ?? ""}` };
  };
  const listJson = (...args) => {
    const result = claude(...args, "--json");
    assert.equal(result.status, 0, result.output);
    return JSON.parse(result.stdout);
  };
  const manager = (script, command) => {
    const result = spawnSync(process.execPath, [script, command], { env, encoding: "utf8" });
    return { ...result, output: `${result.stdout ?? ""}\n${result.stderr ?? ""}` };
  };

  const version = claude("--version");
  console.log(`claude CLI: ${version.stdout.trim()}`);
  for (const target of [ROOT, join(ROOT, "plugins", "feishu-local"), join(ROOT, "plugins", "feishu-local", ".claude-plugin", "plugin.json"), join(ROOT, "plugins", "feishu-local", "skills")]) {
    const validation = claude("plugin", "validate", "--strict", target);
    assert.equal(validation.status, 0, `claude plugin validate --strict ${target}\n${validation.output}`);
  }

  // An unrelated plugin that uninstall must leave alone.
  const other = join(sandbox, "other marketplace");
  mkdirSync(join(other, ".claude-plugin"), { recursive: true });
  mkdirSync(join(other, "skills", "other-hello"), { recursive: true });
  writeFileSync(join(other, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "other-demo", version: "1.0.0", description: "unrelated", author: { name: "test" } }));
  writeFileSync(join(other, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "other-mkt", description: "unrelated", owner: { name: "test" }, plugins: [{ name: "other-demo", source: "./", description: "unrelated" }] }));
  writeFileSync(join(other, "skills", "other-hello", "SKILL.md"), "---\nname: other-hello\ndescription: unrelated test skill\n---\nhello\n");
  assert.equal(claude("plugin", "marketplace", "add", other, "--scope", "user").status, 0);
  assert.equal(claude("plugin", "install", "other-demo@other-mkt", "--scope", "user").status, 0);

  const clone = copyRepository(join(sandbox, "feishu codex clone"));
  const cloneManager = join(clone, "plugins", "feishu-local", "scripts", "manager.mjs");
  const installedCopy = join(home, "plugins", "feishu-local");

  const install = manager(cloneManager, "install");
  assert.equal(install.status, 0, install.output);
  assert.match(install.output, /\[OK\] Claude Code 插件 feishu-local@feishu-local 已注册（已启用）/);
  let plugins = listJson("plugin", "list");
  let entry = plugins.find((item) => item.id === ID);
  assert.ok(entry, JSON.stringify(plugins));
  assert.equal(entry.scope, "user");
  assert.equal(entry.enabled, true);
  let marketplaces = listJson("plugin", "marketplace", "list");
  const registered = marketplaces.find((item) => item.name === "feishu-local");
  assert.equal(canonical(registered.installLocation ?? registered.path), canonical(installedCopy));
  for (const skill of SKILLS) {
    assert.equal(existsSync(join(installedCopy, "skills", skill, "SKILL.md")), true, `installed copy lacks ${skill}`);
    assert.equal(existsSync(join(entry.installPath, "skills", skill, "SKILL.md")), true, `Claude cache lacks ${skill}`);
  }

  const again = manager(cloneManager, "install");
  assert.equal(again.status, 0, again.output);
  assert.equal(listJson("plugin", "list").filter((item) => item.id === ID).length, 1);
  assert.equal(listJson("plugin", "marketplace", "list").filter((item) => item.name === "feishu-local").length, 1);

  // A version bump in the clone reaches Claude's recorded version on update.
  for (const [file, next] of [[".claude-plugin", "0.1.1"], [".codex-plugin", "0.1.1"]]) {
    const path = join(clone, "plugins", "feishu-local", file, "plugin.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.version = next;
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  const update = manager(cloneManager, "update");
  assert.equal(update.status, 0, update.output);
  assert.equal(listJson("plugin", "list").find((item) => item.id === ID).version, "0.1.1");

  // The clone can go away; Claude keeps loading the installed copy.
  rmSync(clone, { recursive: true, force: true });
  plugins = listJson("plugin", "list");
  assert.equal(plugins.find((item) => item.id === ID)?.enabled, true);
  const installedManager = join(installedCopy, "scripts", "manager.mjs");
  const doctor = manager(installedManager, "doctor");
  assert.equal(doctor.status, 0, doctor.output);
  assert.match(doctor.output, /\[OK\] Claude Code marketplace: /);
  assert.match(doctor.output, /\[OK\] Claude Code 插件: feishu-local@feishu-local \(user\)/);

  const uninstall = manager(installedManager, "uninstall");
  assert.equal(uninstall.status, 0, uninstall.output);
  plugins = listJson("plugin", "list");
  marketplaces = listJson("plugin", "marketplace", "list");
  assert.equal(plugins.some((item) => item.id === ID), false);
  assert.equal(marketplaces.some((item) => item.name === "feishu-local"), false);
  assert.equal(plugins.some((item) => item.id === "other-demo@other-mkt"), true);
  assert.equal(marketplaces.some((item) => item.name === "other-mkt"), true);

  assert.deepEqual(realConfigSnapshot(), realBefore, "the real user's configuration must be untouched");
  console.log("claude CLI integration test passed");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
