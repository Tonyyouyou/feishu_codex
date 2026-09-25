// Test doubles for the command-line tools the manager drives. Every fake
// records its argv so tests can assert exactly what the manager ran.

import { chmodSync, cpSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const PLUGIN_SOURCE = join(ROOT, "plugins", "feishu-local");
export const MANAGER = join(PLUGIN_SOURCE, "scripts", "manager.mjs");

export function writeExecutable(path, contents) {
  writeFileSync(path, contents, { mode: 0o755 });
  chmodSync(path, 0o755);
}

export function writeFakeNpm(binDir) {
  writeExecutable(
    join(binDir, "npm"),
    `#!/bin/zsh
if [[ "$1" == "prefix" ]]; then
  print -r -- "$HOME/.npm-global"
elif [[ "$1" == "view" ]]; then
  print -r -- '"1.0.69"'
fi
exit 0
`,
  );
}

export function writeFakeLarkCli(binDir) {
  writeExecutable(
    join(binDir, "lark-cli"),
    `#!/bin/zsh
if [[ "$1" == "version" || "$1" == "--version" ]]; then
  print -r -- "lark-cli version 1.0.69"
elif [[ "$1" == "auth" && "$2" == "status" ]]; then
  print -r -- '{"identity":"user","verified":true,"accessToken":"super-secret-token","device_code":"super-secret-device-code","identities":{"user":{"userName":"Test User","tokenStatus":"valid","scope":["docs:read"]}}}'
fi
exit 0
`,
  );
}

export function writeFakeCodex(binDir) {
  writeExecutable(
    join(binDir, "codex"),
    `#!/bin/zsh
print -r -- "$*" >> "$FAKE_CODEX_LOG"
exit 0
`,
  );
}

// A stateful stand-in for the `claude plugin` subcommands the installer uses.
// State lives in FAKE_CLAUDE_STATE. FAKE_CLAUDE_FAIL=1 makes every call fail.
// FAKE_CLAUDE_FAIL_ON and FAKE_CLAUDE_NOOP take comma-separated subcommand
// keys (install, uninstall, enable, update, list, marketplace-add,
// marketplace-remove, marketplace-list): the first makes those calls exit 1,
// the second makes them exit 0 without changing any state. Like the real CLI,
// install and update copy the plugin into CLAUDE_CONFIG_DIR/plugins/cache, one
// directory per version, and update does nothing when the version is
// unchanged. FAKE_CLAUDE_KEEP_CACHE=1 makes update record the new version
// without refreshing that copy.
export function writeFakeClaude(binDir) {
  writeExecutable(
    join(binDir, "claude"),
    `#!${process.execPath}
const { appendFileSync, cpSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify(args) + "\\n");
if (process.env.FAKE_CLAUDE_FAIL === "1") {
  console.error("simulated claude failure");
  process.exit(1);
}
const keyOf = (list) => new Set((list ?? "").split(",").filter(Boolean));
const key = args[1] === "marketplace" ? "marketplace-" + args[2] : args[1];
if (keyOf(process.env.FAKE_CLAUDE_FAIL_ON).has(key)) {
  console.error("simulated " + key + " failure");
  process.exit(1);
}
if (keyOf(process.env.FAKE_CLAUDE_NOOP).has(key)) process.exit(0);
const scopeIndex = args.indexOf("--scope");
const scope = scopeIndex >= 0 ? args[scopeIndex + 1] : "user";
const statePath = process.env.FAKE_CLAUDE_STATE;
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { marketplaces: [], plugins: [] };
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2));
const done = (code, out) => { if (out !== undefined) console.log(out); process.exit(code); };
function pluginSource(id) {
  const [name, marketplaceName] = id.split("@");
  const marketplace = state.marketplaces.find((item) => item.name === marketplaceName);
  if (!marketplace) return null;
  const manifest = JSON.parse(readFileSync(join(marketplace.path, ".claude-plugin", "marketplace.json"), "utf8"));
  const entry = manifest.plugins.find((item) => item.name === name);
  if (!entry) return null;
  // As the real CLI: "." and "./…" from the marketplace root, a bare name
  // under metadata.pluginRoot, anything else is refused.
  const source = entry.source;
  const pluginRoot = manifest.metadata?.pluginRoot;
  let dir = null;
  if (source === "." || (typeof source === "string" && source.startsWith("./"))) dir = join(marketplace.path, source);
  else if (typeof source === "string" && !source.includes("/") && typeof pluginRoot === "string") dir = join(marketplace.path, pluginRoot, source);
  if (!dir) return null;
  const version = JSON.parse(readFileSync(join(dir, ".claude-plugin", "plugin.json"), "utf8")).version;
  return { dir, version, name, marketplaceName };
}
function cacheCopy(source) {
  const installPath = join(process.env.CLAUDE_CONFIG_DIR, "plugins", "cache", source.marketplaceName, source.name, source.version.split("+").join("-"));
  cpSync(source.dir, installPath, { recursive: true, force: true });
  return installPath;
}
const [group, action, ...rest] = args;
if (group !== "plugin") done(2);
if (action === "marketplace") {
  const [sub, target] = rest;
  if (sub === "list") done(0, JSON.stringify(state.marketplaces));
  if (sub === "add") {
    const dir = resolve(target);
    const manifest = JSON.parse(readFileSync(join(dir, ".claude-plugin", "marketplace.json"), "utf8"));
    state.marketplaces = state.marketplaces.filter((item) => item.name !== manifest.name);
    state.marketplaces.push({ name: manifest.name, source: "directory", path: dir, installLocation: dir });
    save();
    done(0);
  }
  if (sub === "remove") {
    const before = state.marketplaces.length;
    state.marketplaces = state.marketplaces.filter((item) => item.name !== target);
    state.plugins = state.plugins.filter((item) => !item.id.endsWith("@" + target));
    save();
    done(before === state.marketplaces.length ? 1 : 0);
  }
  done(2);
}
if (action === "list") done(0, JSON.stringify(state.plugins));
const id = rest[0];
const current = state.plugins.find((item) => item.id === id && item.scope === scope);
if (action === "install") {
  const source = pluginSource(id);
  if (!source) done(1);
  if (!current) state.plugins.push({ id, version: source.version, scope, enabled: true, installPath: cacheCopy(source) });
  save();
  done(0);
}
if (!current) done(1);
if (action === "uninstall") state.plugins = state.plugins.filter((item) => item !== current);
else if (action === "enable") current.enabled = true;
else if (action === "update") {
  const source = pluginSource(id);
  if (!source) done(1);
  if (source.version !== current.version) {
    current.version = source.version;
    if (process.env.FAKE_CLAUDE_KEEP_CACHE !== "1") current.installPath = cacheCopy(source);
  }
} else done(2);
save();
done(0);
`,
  );
}

export function readLines(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean);
}

export function readClaudeCalls(path) {
  return readLines(path).map((line) => JSON.parse(line));
}

// Environment for a manager run that cannot reach the real user's tools or
// configuration: HOME and the CLI config directories point into the sandbox,
// PATH holds only the fake bin directory and system directories.
export function isolatedEnv({ home, binDir, sandbox, extra = {} }) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(?:CLAUDE|CODEX|FAKE_)/.test(key)) continue;
    env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    PATH: `${binDir}:/usr/bin:/bin`,
    CLAUDE_CONFIG_DIR: join(sandbox, "claude-config"),
    CODEX_HOME: join(sandbox, "codex-home"),
    FAKE_CLAUDE_LOG: join(sandbox, "claude.log"),
    FAKE_CLAUDE_STATE: join(sandbox, "claude-state.json"),
    FAKE_CODEX_LOG: join(sandbox, "codex.log"),
    ...extra,
  };
}

// Copies the repository (without git metadata or local work files) so a test
// can run the manager from a clone it is free to modify or delete.
export function copyRepository(destination) {
  cpSync(ROOT, destination, {
    recursive: true,
    filter: (source) => ![".git", ".humanize", "dist"].includes(basename(source)) || dirname(source) !== ROOT,
  });
  return destination;
}

// Modification times of the real user's CLI configuration, used to prove that
// tests never write outside their sandbox.
export function realConfigSnapshot() {
  const home = homedir();
  const paths = [
    join(home, ".claude", "settings.json"),
    join(home, ".claude", "plugins", "installed_plugins.json"),
    join(home, ".claude", "plugins", "known_marketplaces.json"),
    join(home, ".agents", "plugins", "marketplace.json"),
    join(home, ".codex", "config.toml"),
    join(home, "plugins", "feishu-local"),
  ];
  return Object.fromEntries(paths.map((path) => [path, existsSync(path) ? statSync(path).mtimeMs : null]));
}
