#!/usr/bin/env node

import assert from "node:assert/strict";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  MANAGER,
  PLUGIN_SOURCE,
  ROOT,
  copyRepository,
  isolatedEnv,
  readClaudeCalls,
  readLines,
  realConfigSnapshot,
  writeFakeClaude,
  writeFakeCodex,
  writeFakeLarkCli,
  writeFakeNpm,
} from "./lib/fakes.mjs";

const SECRET_MARKERS = ["super-secret-token", "super-secret-device-code"];
const CLAUDE_ID = "feishu-local@feishu-local";

function runManager(env, command, manager = MANAGER, cwd = ROOT) {
  const result = spawnSync(process.execPath, [manager, command], { cwd, env, encoding: "utf8" });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  for (const marker of SECRET_MARKERS) assert.equal(output.includes(marker), false, `${command} leaked ${marker}`);
  return { ...result, output };
}

function makeBin(dir, { claude = true, codex = true } = {}) {
  mkdirSync(dir, { recursive: true });
  writeFakeNpm(dir);
  writeFakeLarkCli(dir);
  if (codex) writeFakeCodex(dir);
  if (claude) writeFakeClaude(dir);
  return dir;
}

function makeHome(dir) {
  mkdirSync(join(dir, ".agents", "plugins"), { recursive: true });
  return dir;
}

function claudeCalls(env) {
  return readClaudeCalls(env.FAKE_CLAUDE_LOG);
}

function claudeState(env) {
  return JSON.parse(readFileSync(env.FAKE_CLAUDE_STATE, "utf8"));
}

function callsMatching(calls, prefix) {
  return calls.filter((args) => prefix.every((part, index) => args[index] === part));
}

const STAMP_RE = /^0\.1\.0\+claude\.[0-9a-f]{12}$/;

// The terminal steps of a manual registration hint, as "add", "install" or "update".
function hintSteps(output) {
  const lines = output.split("\n");
  const start = lines.indexOf("在终端依次运行：");
  assert.notEqual(start, -1, output);
  const steps = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("  claude plugin ")) break;
    steps.push(line.includes("marketplace add") ? "add" : line.trim().split(" ")[2]);
  }
  return steps;
}

function claudeVersionAt(pluginDir) {
  return JSON.parse(readFileSync(join(pluginDir, ".claude-plugin", "plugin.json"), "utf8")).version;
}

const realBefore = realConfigSnapshot();
const repoManifests = [".claude-plugin", ".codex-plugin"].map((dir) => join(PLUGIN_SOURCE, dir, "plugin.json"));
const repoManifestsBefore = repoManifests.map((path) => readFileSync(path, "utf8"));
const sandbox = mkdtempSync(join(tmpdir(), "feishu-local-manager-test-"));
try {
  const binDir = makeBin(join(sandbox, "bin"));

  // Install with both hosts available.
  const home = makeHome(join(sandbox, "home"));
  const env = isolatedEnv({ home, binDir, sandbox: join(sandbox, "main") });
  mkdirSync(join(sandbox, "main"), { recursive: true });
  const marketplacePath = join(home, ".agents", "plugins", "marketplace.json");
  writeFileSync(
    marketplacePath,
    `${JSON.stringify({
      name: "personal",
      interface: { displayName: "My Plugins" },
      plugins: [
        {
          name: "existing-plugin",
          source: { source: "local", path: "./plugins/existing-plugin" },
          policy: { installation: "AVAILABLE", authentication: "ON_USE" },
          category: "Productivity",
        },
      ],
    }, null, 2)}\n`,
  );
  writeFileSync(
    env.FAKE_CLAUDE_STATE,
    JSON.stringify({
      marketplaces: [{ name: "other-mkt", source: "directory", path: "/nonexistent/other", installLocation: "/nonexistent/other" }],
      plugins: [{ id: "other@other-mkt", version: "1.0.0", scope: "user", enabled: true }],
    }),
  );

  const install = runManager(env, "install");
  assert.equal(install.status, 0, install.output);
  const installedCopy = join(home, "plugins", "feishu-local");
  assert.equal(existsSync(join(installedCopy, ".codex-plugin", "plugin.json")), true);
  assert.equal(existsSync(join(installedCopy, ".claude-plugin", "plugin.json")), true);
  assert.equal(existsSync(join(installedCopy, ".claude-plugin", "marketplace.json")), true);
  assert.equal(existsSync(join(installedCopy, "skills", "lark-sheets", "SKILL.md")), true);

  const marketplace = JSON.parse(readFileSync(marketplacePath, "utf8"));
  assert.equal(marketplace.interface.displayName, "My Plugins");
  assert.deepEqual(marketplace.plugins.map((item) => item.name), ["existing-plugin", "feishu-local"]);
  assert.deepEqual(readLines(env.FAKE_CODEX_LOG), ["plugin add feishu-local@personal"]);

  let calls = claudeCalls(env);
  assert.deepEqual(callsMatching(calls, ["plugin", "marketplace", "add"]), [["plugin", "marketplace", "add", installedCopy, "--scope", "user"]]);
  assert.deepEqual(callsMatching(calls, ["plugin", "install"]), [["plugin", "install", CLAUDE_ID, "--scope", "user"]]);
  assert.equal(JSON.stringify(calls).includes(ROOT), false, "Claude must never be pointed at the clone");
  assert.match(install.output, /\[OK\] Claude Code 插件 feishu-local@feishu-local 已注册/);
  assert.match(install.output, /Codex: 已注册；Claude Code: 已注册/);
  let state = claudeState(env);
  assert.deepEqual(state.marketplaces.map((item) => item.name), ["other-mkt", "feishu-local"]);

  // Claude sessions load a per-version cache copy, so the installed copy's
  // Claude manifest carries a content stamp; the source stays unstamped.
  const stamp = claudeVersionAt(installedCopy);
  assert.match(stamp, STAMP_RE);
  assert.equal(claudeVersionAt(PLUGIN_SOURCE), "0.1.0");
  const installedEntry = state.plugins.find((item) => item.id === CLAUDE_ID);
  assert.equal(installedEntry.version, stamp);
  assert.equal(claudeVersionAt(installedEntry.installPath), stamp);

  // A second install is idempotent on both hosts: same content, same stamp, no refresh.
  const reinstall = runManager(env, "install");
  assert.equal(reinstall.status, 0, reinstall.output);
  calls = claudeCalls(env);
  assert.equal(callsMatching(calls, ["plugin", "marketplace", "add"]).length, 1);
  assert.equal(callsMatching(calls, ["plugin", "install"]).length, 1);
  assert.equal(callsMatching(calls, ["plugin", "update"]).length, 0);
  assert.equal(claudeVersionAt(installedCopy), stamp);
  state = claudeState(env);
  assert.equal(state.marketplaces.filter((item) => item.name === "feishu-local").length, 1);
  assert.equal(state.plugins.filter((item) => item.id === CLAUDE_ID).length, 1);

  // install re-enables a disabled registration.
  state.plugins.find((item) => item.id === CLAUDE_ID).enabled = false;
  writeFileSync(env.FAKE_CLAUDE_STATE, JSON.stringify(state));
  const reenable = runManager(env, "install");
  assert.equal(reenable.status, 0, reenable.output);
  assert.deepEqual(callsMatching(claudeCalls(env), ["plugin", "enable"]), [["plugin", "enable", CLAUDE_ID, "--scope", "user"]]);

  const doctor = runManager(env, "doctor");
  assert.equal(doctor.status, 0, doctor.output);
  assert.match(doctor.output, /飞书用户授权有效: user/);
  assert.match(doctor.output, /\[OK\] Claude Code marketplace: /);
  assert.match(doctor.output, /\[OK\] Claude Code 插件: feishu-local@feishu-local \(user\)/);

  const validate = runManager(env, "validate");
  assert.equal(validate.status, 0, validate.output);

  const installedValidate = runManager(env, "validate", join(installedCopy, "scripts", "manager.mjs"));
  assert.equal(installedValidate.status, 0, installedValidate.output);
  const installedInstall = runManager(env, "install", join(installedCopy, "scripts", "manager.mjs"));
  assert.equal(installedInstall.status, 0, installedInstall.output);
  assert.equal(claudeVersionAt(installedCopy), stamp, "re-stamping in place must not change the version");
  assert.equal(callsMatching(claudeCalls(env), ["plugin", "update"]).length, 0);

  // uninstall removes only the installer-owned Claude registration.
  const uninstall = runManager(env, "uninstall");
  assert.equal(uninstall.status, 0, uninstall.output);
  assert.equal(existsSync(installedCopy), false);
  const afterUninstall = JSON.parse(readFileSync(marketplacePath, "utf8"));
  assert.deepEqual(afterUninstall.plugins.map((item) => item.name), ["existing-plugin"]);
  calls = claudeCalls(env);
  assert.deepEqual(callsMatching(calls, ["plugin", "uninstall"]), [["plugin", "uninstall", CLAUDE_ID, "--scope", "user"]]);
  assert.deepEqual(callsMatching(calls, ["plugin", "marketplace", "remove"]), [["plugin", "marketplace", "remove", "feishu-local", "--scope", "user"]]);
  state = claudeState(env);
  assert.deepEqual(state.marketplaces.map((item) => item.name), ["other-mkt"]);
  assert.deepEqual(state.plugins.map((item) => item.id), ["other@other-mkt"]);

  // Without claude on PATH the Codex side still completes and manual steps are printed.
  const noClaudeSandbox = join(sandbox, "no-claude");
  mkdirSync(noClaudeSandbox, { recursive: true });
  const noClaudeEnv = isolatedEnv({
    home: makeHome(join(noClaudeSandbox, "home")),
    binDir: makeBin(join(noClaudeSandbox, "bin"), { claude: false }),
    sandbox: noClaudeSandbox,
  });
  const noClaude = runManager(noClaudeEnv, "install");
  assert.equal(noClaude.status, 0, noClaude.output);
  assert.deepEqual(readLines(noClaudeEnv.FAKE_CODEX_LOG), ["plugin add feishu-local@personal"]);
  assert.match(noClaude.output, /未找到 claude CLI/);
  assert.match(noClaude.output, /claude plugin install feishu-local@feishu-local --scope user/);
  // install mode: install (also re-enables a disabled entry), then update to refresh the cache.
  assert.deepEqual(hintSteps(noClaude.output), ["add", "install", "update"]);
  assert.match(noClaude.output, /\/plugin marketplace add /);
  assert.match(noClaude.output, /\[WARN\] 未找到 claude CLI，跳过 Claude Code 注册检查/);

  // A failing claude CLI is a warning, not an install failure.
  const failingSandbox = join(sandbox, "claude-fails");
  mkdirSync(failingSandbox, { recursive: true });
  const failingEnv = isolatedEnv({
    home: makeHome(join(failingSandbox, "home")),
    binDir,
    sandbox: failingSandbox,
    extra: { FAKE_CLAUDE_FAIL: "1" },
  });
  const failing = runManager(failingEnv, "install");
  assert.equal(failing.status, 0, failing.output);
  assert.deepEqual(readLines(failingEnv.FAKE_CODEX_LOG), ["plugin add feishu-local@personal"]);
  assert.match(failing.output, /无法读取 Claude Code marketplace 列表/);
  assert.match(failing.output, /claude plugin marketplace add /);

  // Without codex on PATH the Claude side still registers.
  const noCodexSandbox = join(sandbox, "no-codex");
  mkdirSync(noCodexSandbox, { recursive: true });
  const noCodexHome = makeHome(join(noCodexSandbox, "home"));
  const noCodexEnv = isolatedEnv({
    home: noCodexHome,
    binDir: makeBin(join(noCodexSandbox, "bin"), { codex: false }),
    sandbox: noCodexSandbox,
  });
  const noCodex = runManager(noCodexEnv, "install");
  assert.equal(noCodex.status, 0, noCodex.output);
  assert.match(noCodex.output, /未在 PATH 中找到 codex CLI/);
  assert.deepEqual(claudeState(noCodexEnv).plugins.map((item) => item.id), [CLAUDE_ID]);

  // An unrelated marketplace that already uses the name is left alone.
  const collisionSandbox = join(sandbox, "collision");
  mkdirSync(join(collisionSandbox, "unrelated"), { recursive: true });
  const collisionEnv = isolatedEnv({ home: makeHome(join(collisionSandbox, "home")), binDir, sandbox: collisionSandbox });
  const unrelated = join(collisionSandbox, "unrelated");
  writeFileSync(
    collisionEnv.FAKE_CLAUDE_STATE,
    JSON.stringify({ marketplaces: [{ name: "feishu-local", source: "directory", path: unrelated, installLocation: unrelated }], plugins: [] }),
  );
  const collision = runManager(collisionEnv, "install");
  assert.equal(collision.status, 0, collision.output);
  assert.match(collision.output, /已有同名 marketplace feishu-local/);
  assert.equal(callsMatching(claudeCalls(collisionEnv), ["plugin", "marketplace", "add"]).length, 0);
  assert.deepEqual(readLines(collisionEnv.FAKE_CODEX_LOG), ["plugin add feishu-local@personal"]);

  // A marketplace of the same name that ships this plugin (a hand-added clone)
  // is re-pointed at the installed copy.
  const repointSandbox = join(sandbox, "repoint");
  mkdirSync(repointSandbox, { recursive: true });
  const repointHome = makeHome(join(repointSandbox, "home"));
  const repointEnv = isolatedEnv({ home: repointHome, binDir, sandbox: repointSandbox });
  writeFileSync(
    repointEnv.FAKE_CLAUDE_STATE,
    JSON.stringify({
      marketplaces: [{ name: "feishu-local", source: "directory", path: ROOT, installLocation: ROOT }],
      plugins: [{ id: CLAUDE_ID, version: "0.1.0", scope: "user", enabled: true }],
    }),
  );
  const repoint = runManager(repointEnv, "install");
  assert.equal(repoint.status, 0, repoint.output);
  assert.match(repoint.output, /改为安装副本/);
  assert.deepEqual(claudeState(repointEnv).marketplaces.map((item) => item.path), [join(repointHome, "plugins", "feishu-local")]);
  // Unless the old marketplace also serves another plugin, listed or installed:
  // re-pointing it would leave that plugin without its marketplace.
  for (const [label, extraInstalled] of [["repoint-consumer", true], ["repoint-catalog", false]]) {
    const dir = join(sandbox, label);
    const old = join(dir, "old marketplace");
    mkdirSync(join(old, ".claude-plugin"), { recursive: true });
    mkdirSync(join(old, "fl", ".claude-plugin"), { recursive: true });
    writeFileSync(join(old, "fl", ".claude-plugin", "plugin.json"), JSON.stringify({ name: "feishu-local", version: "0.1.0" }));
    writeFileSync(
      join(old, ".claude-plugin", "marketplace.json"),
      JSON.stringify({ name: "feishu-local", plugins: [{ name: "feishu-local", source: "./fl" }, { name: "extra", source: "./extra" }] }),
    );
    const env = isolatedEnv({ home: makeHome(join(dir, "home")), binDir, sandbox: dir });
    const plugins = [{ id: CLAUDE_ID, version: "0.1.0", scope: "user", enabled: true }];
    if (extraInstalled) plugins.push({ id: "extra@feishu-local", version: "1.0.0", scope: "user", enabled: true });
    writeFileSync(env.FAKE_CLAUDE_STATE, JSON.stringify({ marketplaces: [{ name: "feishu-local", source: "directory", path: old, installLocation: old }], plugins }));
    const result = runManager(env, "install");
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /其中还有 extra/, label);
    assert.match(result.output, /Claude Code: 需按上方提示完成/);
    assert.equal(callsMatching(claudeCalls(env), ["plugin", "marketplace", "add"]).length, 0, label);
    assert.deepEqual(claudeState(env).marketplaces.map((item) => item.path), [old]);
  }

  // Install from a clone, update from it, then delete the clone: both hosts keep
  // working from the installed copy.
  const cloneSandbox = join(sandbox, "clone flow");
  mkdirSync(cloneSandbox, { recursive: true });
  const clone = copyRepository(join(cloneSandbox, "feishu codex clone"));
  const cloneManager = join(clone, "plugins", "feishu-local", "scripts", "manager.mjs");
  const cloneHome = makeHome(join(cloneSandbox, "home"));
  const cloneEnv = isolatedEnv({ home: cloneHome, binDir, sandbox: cloneSandbox });
  const cloneInstall = runManager(cloneEnv, "install", cloneManager);
  assert.equal(cloneInstall.status, 0, cloneInstall.output);
  const cloneInstalledCopy = join(cloneHome, "plugins", "feishu-local");

  const routing = join(clone, "plugins", "feishu-local", "skills", "feishu-office", "references", "routing.md");
  appendFileSync(routing, "\nUpdated routing note for the refresh test.\n");
  const disabledState = claudeState(cloneEnv);
  disabledState.plugins.find((item) => item.id === CLAUDE_ID).enabled = false;
  writeFileSync(cloneEnv.FAKE_CLAUDE_STATE, JSON.stringify(disabledState));
  const stampBeforeEdit = claudeVersionAt(cloneInstalledCopy);
  const update = runManager(cloneEnv, "update", cloneManager);
  assert.equal(update.status, 0, update.output);
  assert.match(
    readFileSync(join(cloneInstalledCopy, "skills", "feishu-office", "references", "routing.md"), "utf8"),
    /Updated routing note for the refresh test\./,
  );
  // Changed content gets a new stamp, and Claude's cache copy is refreshed.
  const stampAfterEdit = claudeVersionAt(cloneInstalledCopy);
  assert.match(stampAfterEdit, STAMP_RE);
  assert.notEqual(stampAfterEdit, stampBeforeEdit);
  assert.deepEqual(callsMatching(claudeCalls(cloneEnv), ["plugin", "update"]), [["plugin", "update", CLAUDE_ID, "--scope", "user"]]);
  const refreshed = claudeState(cloneEnv).plugins.find((item) => item.id === CLAUDE_ID);
  assert.equal(refreshed.version, stampAfterEdit);
  assert.match(
    readFileSync(join(refreshed.installPath, "skills", "feishu-office", "references", "routing.md"), "utf8"),
    /Updated routing note for the refresh test\./,
  );
  assert.match(update.output, /当前为禁用状态，已保持不变/);
  assert.match(update.output, /已注册（已禁用）/);
  assert.match(update.output, /Claude Code: 已注册/);
  assert.equal(callsMatching(claudeCalls(cloneEnv), ["plugin", "enable"]).length, 0);
  const bustedManifest = JSON.parse(readFileSync(join(clone, "plugins", "feishu-local", ".codex-plugin", "plugin.json"), "utf8"));
  assert.match(bustedManifest.version, /^0\.1\.0\+codex\.local-/);
  assert.equal(runManager(cloneEnv, "validate", cloneManager).status, 0, "validate must pass after cachebuster");
  assert.equal(JSON.stringify(claudeCalls(cloneEnv)).includes(clone), false, "Claude must never be pointed at the clone");

  rmSync(clone, { recursive: true, force: true });
  const afterCloneRemoved = runManager(cloneEnv, "doctor", join(cloneInstalledCopy, "scripts", "manager.mjs"));
  assert.equal(afterCloneRemoved.status, 0, afterCloneRemoved.output);
  assert.match(afterCloneRemoved.output, /\[OK\] 个人 marketplace 注册/);
  assert.match(afterCloneRemoved.output, new RegExp(`\\[OK\\] Claude Code marketplace: ${cloneInstalledCopy.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));

  // Registration is judged by Claude's re-read state, not by the exit codes of
  // the commands that were meant to change it.
  const scenario = (name, { claude = true, extra = {} } = {}) => {
    const dir = join(sandbox, name);
    mkdirSync(dir, { recursive: true });
    const scenarioHome = makeHome(join(dir, "home"));
    const scenarioBin = claude ? binDir : makeBin(join(dir, "bin"), { claude: false });
    const scenarioEnv = isolatedEnv({ home: scenarioHome, binDir: scenarioBin, sandbox: dir, extra });
    return { env: scenarioEnv, installedCopy: join(scenarioHome, "plugins", "feishu-local") };
  };
  const editState = (stateEnv, edit) => {
    const next = claudeState(stateEnv);
    edit(next);
    writeFileSync(stateEnv.FAKE_CLAUDE_STATE, JSON.stringify(next));
  };
  const userEntry = (value) => value.plugins.find((item) => item.id === CLAUDE_ID && item.scope === "user");
  const assertClaudeNeedsAttention = (result, pattern) => {
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, pattern);
    assert.match(result.output, /Codex: 已注册；Claude Code: 需按上方提示完成/);
    assert.doesNotMatch(result.output, /\[OK\] Claude Code 插件 feishu-local@feishu-local 已注册/);
  };

  // `update` rewrites the Codex manifest of the copy it runs from, so this
  // scenario runs from a clone, never from the repository.
  const registration = scenario("registration");
  const registrationManager = join(copyRepository(join(sandbox, "registration", "clone")), "plugins", "feishu-local", "scripts", "manager.mjs");
  assert.equal(runManager(registration.env, "install", registrationManager).status, 0);
  for (const [mode, key] of [["FAKE_CLAUDE_FAIL_ON", "enable"], ["FAKE_CLAUDE_NOOP", "enable"]]) {
    editState(registration.env, (value) => {
      userEntry(value).enabled = false;
    });
    const result = runManager({ ...registration.env, [mode]: key }, "install", registrationManager);
    assertClaudeNeedsAttention(result, /未达到预期状态：插件未启用。\n手动处理：\n {2}claude plugin enable feishu-local@feishu-local --scope user/);
    assert.equal(userEntry(claudeState(registration.env)).enabled, false);
  }
  editState(registration.env, (value) => {
    userEntry(value).enabled = true;
  });
  const registrationStamp = claudeVersionAt(registration.installedCopy);
  for (const [command, mode] of [["install", "FAKE_CLAUDE_FAIL_ON"], ["install", "FAKE_CLAUDE_NOOP"], ["update", "FAKE_CLAUDE_FAIL_ON"]]) {
    editState(registration.env, (value) => {
      userEntry(value).version = "0.0.9";
    });
    const result = runManager({ ...registration.env, [mode]: "update" }, command, registrationManager);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /记录的版本为 0\.0\.9，应为 0\.1\.0\+claude\.[0-9a-f]{12}。\n手动处理：\n {2}claude plugin update feishu-local@feishu-local --scope user/);
    assert.match(result.output, /Claude Code: 需按上方提示完成/);
  }
  // A record from before content stamps (plain 0.1.0) is reported by doctor.
  editState(registration.env, (value) => {
    userEntry(value).version = "0.1.0";
  });
  assert.match(
    runManager(registration.env, "doctor", registrationManager).output,
    /\[WARN\] Claude Code 会话仍在使用旧内容：Claude 记录的版本为 0\.1\.0，安装副本为 0\.1\.0\+claude\.[0-9a-f]{12}。运行 install\.command，或: claude plugin update feishu-local@feishu-local --scope user/,
  );
  editState(registration.env, (value) => {
    userEntry(value).version = registrationStamp;
    userEntry(value).errors = ["Marketplace feishu-local failed to load: cache-miss"];
  });
  assertClaudeNeedsAttention(runManager(registration.env, "install", registrationManager), /加载错误: Marketplace feishu-local failed to load: cache-miss/);
  assert.match(runManager(registration.env, "doctor", registrationManager).output, /\[WARN\] Claude Code 插件 feishu-local@feishu-local 加载错误/);

  const silentInstall = scenario("silent-install", { extra: { FAKE_CLAUDE_NOOP: "install" } });
  assertClaudeNeedsAttention(runManager(silentInstall.env, "install"), /user 范围没有 feishu-local@feishu-local。\n在终端依次运行：/);

  // The record can name the new version while the copy Claude loads is older.
  const staleCache = scenario("stale-cache");
  const staleClone = copyRepository(join(sandbox, "stale-cache", "clone"));
  const staleManager = join(staleClone, "plugins", "feishu-local", "scripts", "manager.mjs");
  assert.equal(runManager(staleCache.env, "install", staleManager).status, 0);
  appendFileSync(join(staleClone, "plugins", "feishu-local", "skills", "feishu-office", "references", "routing.md"), "\nStale cache probe.\n");
  const staleResult = runManager({ ...staleCache.env, FAKE_CLAUDE_KEEP_CACHE: "1" }, "install", staleManager);
  assertClaudeNeedsAttention(
    staleResult,
    /Claude 缓存副本 .+ 的版本为 0\.1\.0\+claude\.[0-9a-f]{12}，应为 0\.1\.0\+claude\.[0-9a-f]{12}。\n手动处理：\n {2}claude plugin update feishu-local@feishu-local --scope user/,
  );
  assert.match(runManager(staleCache.env, "doctor", staleManager).output, /\[WARN\] Claude Code 会话仍在使用旧内容：Claude 缓存副本 /);

  // Installs in other scopes keep their cached version; install says how to update them.
  const otherScope = scenario("other-scope");
  assert.equal(runManager(otherScope.env, "install").status, 0);
  editState(otherScope.env, (value) => {
    value.plugins.push({ id: CLAUDE_ID, version: "0.1.0", scope: "project", enabled: true, projectPath: "/work/demo" });
  });
  const otherScopeResult = runManager(otherScope.env, "install");
  assert.equal(otherScopeResult.status, 0, otherScopeResult.output);
  assert.match(otherScopeResult.output, /\[WARN\] feishu-local@feishu-local（project: \/work\/demo）仍使用版本 0\.1\.0。在 \/work\/demo 中运行: claude plugin update feishu-local@feishu-local --scope project/);
  assert.match(otherScopeResult.output, /Codex: 已注册；Claude Code: 已注册/);

  // Uninstall deletes the installed copy only when Claude has no remaining use
  // for it; the Codex cleanup always completes.
  const assertKept = (result, uninstallEnv, installedCopy, pattern) => {
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, pattern);
    assert.match(result.output, /\[WARN\] 已保留安装副本 /);
    assert.equal(existsSync(join(installedCopy, ".claude-plugin", "plugin.json")), true, "installed copy must be kept");
    assert.match(result.output, /Feishu Local 插件已从个人 marketplace 移除/);
    assert.match(result.output, /重新运行 uninstall\.command/);
    assert.doesNotMatch(result.output, /marketplace remove/, "a kept resource must not be followed by marketplace remove advice");
    const codexMarketplace = JSON.parse(readFileSync(join(uninstallEnv.HOME, ".agents", "plugins", "marketplace.json"), "utf8"));
    assert.equal(codexMarketplace.plugins.some((item) => item.name === "feishu-local"), false);
  };
  const installedScenario = (name, options) => {
    const created = scenario(name, options);
    const installed = runManager(created.env, "install");
    assert.equal(installed.status, 0, installed.output);
    return created;
  };

  const projectScope = installedScenario("uninstall-project-scope");
  editState(projectScope.env, (value) => {
    value.plugins.push({ id: CLAUDE_ID, version: "0.1.0", scope: "project", enabled: true, projectPath: "/work/demo" });
  });
  let kept = runManager(projectScope.env, "uninstall");
  assertKept(kept, projectScope.env, projectScope.installedCopy, /仍被 feishu-local@feishu-local（project: \/work\/demo）使用/);
  state = claudeState(projectScope.env);
  assert.deepEqual(state.plugins.map((item) => `${item.id}:${item.scope}`), [`${CLAUDE_ID}:project`]);
  assert.deepEqual(state.marketplaces.map((item) => item.name), ["feishu-local"]);
  assert.equal(callsMatching(claudeCalls(projectScope.env), ["plugin", "marketplace", "remove"]).length, 0);
  editState(projectScope.env, (value) => {
    value.plugins = [];
  });
  const rerun = runManager(projectScope.env, "uninstall");
  assert.equal(rerun.status, 0, rerun.output);
  assert.equal(existsSync(projectScope.installedCopy), false);
  assert.deepEqual(claudeState(projectScope.env).marketplaces, []);

  const sharedMarketplace = installedScenario("uninstall-shared-marketplace");
  editState(sharedMarketplace.env, (value) => {
    value.plugins.push({ id: "other-demo@feishu-local", version: "1.0.0", scope: "user", enabled: true });
  });
  kept = runManager(sharedMarketplace.env, "uninstall");
  assertKept(kept, sharedMarketplace.env, sharedMarketplace.installedCopy, /仍被 other-demo@feishu-local（user）使用/);
  assert.deepEqual(claudeState(sharedMarketplace.env).plugins.map((item) => item.id), ["other-demo@feishu-local"]);

  const catalogEntry = installedScenario("uninstall-catalog-entry");
  const catalogPath = join(catalogEntry.installedCopy, ".claude-plugin", "marketplace.json");
  const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
  catalog.plugins.push({ name: "extra-demo", source: "./extra-demo", description: "extra" });
  writeFileSync(catalogPath, JSON.stringify(catalog));
  assertKept(runManager(catalogEntry.env, "uninstall"), catalogEntry.env, catalogEntry.installedCopy, /清单中还列出了 extra-demo/);

  for (const [name, extra, pattern] of [
    ["uninstall-fails", { FAKE_CLAUDE_FAIL_ON: "uninstall" }, /claude plugin uninstall feishu-local@feishu-local --scope user 未成功/],
    ["uninstall-state-unknown", { FAKE_CLAUDE_FAIL: "1" }, /无法读取 Claude Code 插件状态/],
    ["uninstall-marketplace-kept", { FAKE_CLAUDE_NOOP: "marketplace-remove" }, /未能确认 marketplace feishu-local 已移除/],
  ]) {
    const failing = installedScenario(name);
    assertKept(runManager({ ...failing.env, ...extra }, "uninstall"), failing.env, failing.installedCopy, pattern);
  }

  // Without the CLI, Claude's marketplace record decides; with no record at all
  // (a Codex-only Mac) uninstall still removes the copy, as before.
  const codexOnly = installedScenario("uninstall-codex-only", { claude: false });
  const codexOnlyUninstall = runManager(codexOnly.env, "uninstall");
  assert.equal(codexOnlyUninstall.status, 0, codexOnlyUninstall.output);
  assert.equal(existsSync(codexOnly.installedCopy), false);
  for (const [name, record, pattern] of [
    ["uninstall-no-cli-recorded", (copy) => JSON.stringify({ "feishu-local": { source: { source: "directory", path: copy }, installLocation: copy } }), /Claude Code 仍记录着指向 /],
    ["uninstall-no-cli-unreadable", () => "not-json", /无法读取 Claude Code 的 marketplace 记录/],
  ]) {
    const noCli = installedScenario(name, { claude: false });
    mkdirSync(join(noCli.env.CLAUDE_CONFIG_DIR, "plugins"), { recursive: true });
    writeFileSync(join(noCli.env.CLAUDE_CONFIG_DIR, "plugins", "known_marketplaces.json"), record(noCli.installedCopy));
    assertKept(runManager(noCli.env, "uninstall"), noCli.env, noCli.installedCopy, pattern);
  }

  // Another marketplace can load a plugin from inside the installed copy
  // through its catalog; the catalog sources decide, not the marketplace root.
  const fakeClaude = (claudeEnv, ...args) => {
    const result = spawnSync(join(binDir, "claude"), args, { env: claudeEnv, encoding: "utf8" });
    assert.equal(result.status, 0, `${args.join(" ")}\n${result.stderr}`);
  };
  const writeCatalog = (root, value) => {
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(join(root, ".claude-plugin", "marketplace.json"), JSON.stringify({ owner: { name: "test" }, ...value }));
  };

  const foreignSource = installedScenario("uninstall-foreign-source");
  const sharedRoot = dirname(foreignSource.installedCopy);
  writeCatalog(sharedRoot, { name: "shared-root", plugins: [{ name: "feishu-local", source: "./feishu-local", description: "shared" }] });
  fakeClaude(foreignSource.env, "plugin", "marketplace", "add", sharedRoot, "--scope", "user");
  fakeClaude(foreignSource.env, "plugin", "install", "feishu-local@shared-root", "--scope", "user");
  kept = runManager(foreignSource.env, "uninstall");
  assertKept(kept, foreignSource.env, foreignSource.installedCopy, /feishu-local@shared-root 仍以 .+ 中的目录为插件源/);
  state = claudeState(foreignSource.env);
  assert.deepEqual(state.plugins.map((item) => item.id), ["feishu-local@shared-root"], "only the installer's own registration is removed");
  assert.deepEqual(state.marketplaces.map((item) => item.name), ["shared-root"]);

  // metadata.pluginRoot and a symlink both count when resolving a source.
  const linkedSource = installedScenario("uninstall-linked-source");
  const aliasRoot = join(linkedSource.env.HOME, "alias-root");
  writeCatalog(aliasRoot, { name: "alias-mkt", metadata: { pluginRoot: "./lib" }, plugins: [{ name: "linked", source: "fl", description: "via symlink" }] });
  mkdirSync(join(aliasRoot, "lib"), { recursive: true });
  symlinkSync(linkedSource.installedCopy, join(aliasRoot, "lib", "fl"));
  fakeClaude(linkedSource.env, "plugin", "marketplace", "add", aliasRoot, "--scope", "user");
  assertKept(runManager(linkedSource.env, "uninstall"), linkedSource.env, linkedSource.installedCopy, /linked@alias-mkt 仍以 /);

  const unreadableForeign = installedScenario("uninstall-foreign-unreadable");
  const brokenRoot = join(unreadableForeign.env.HOME, "broken-root");
  writeCatalog(brokenRoot, { name: "broken-mkt", plugins: [] });
  fakeClaude(unreadableForeign.env, "plugin", "marketplace", "add", brokenRoot, "--scope", "user");
  writeFileSync(join(brokenRoot, ".claude-plugin", "marketplace.json"), "not-json");
  assertKept(runManager(unreadableForeign.env, "uninstall"), unreadableForeign.env, unreadableForeign.installedCopy, /无法确认 marketplace broken-mkt（清单无法读取）是否使用/);

  // A local marketplace that loads nothing from the copy does not keep it.
  const unrelatedLocal = installedScenario("uninstall-unrelated-local");
  const unrelatedRoot = join(unrelatedLocal.env.HOME, "unrelated-root");
  writeCatalog(unrelatedRoot, { name: "unrelated-mkt", plugins: [{ name: "other", source: "./other", description: "other" }] });
  fakeClaude(unrelatedLocal.env, "plugin", "marketplace", "add", unrelatedRoot, "--scope", "user");
  const unrelatedUninstall = runManager(unrelatedLocal.env, "uninstall");
  assert.equal(unrelatedUninstall.status, 0, unrelatedUninstall.output);
  assert.equal(existsSync(unrelatedLocal.installedCopy), false);
  assert.deepEqual(claudeState(unrelatedLocal.env).marketplaces.map((item) => item.name), ["unrelated-mkt"]);

  // Each source form, registered in a marketplace of its own. `build` returns
  // the marketplace root and catalog; `expected` is the kept reason, or null
  // when the copy must be deleted.
  const writePlugin = (dir) => {
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "external", version: "1.0.0" }));
  };
  const catalogCase = (label, build, expected, { claude = true } = {}) => {
    const run = installedScenario(`uninstall-${claude ? "" : "no-cli-"}${label}`, { claude });
    const { root, catalog } = build(run);
    writeCatalog(root, { name: `${label}-mkt`, ...catalog });
    if (claude) {
      fakeClaude(run.env, "plugin", "marketplace", "add", root, "--scope", "user");
    } else {
      mkdirSync(join(run.env.CLAUDE_CONFIG_DIR, "plugins"), { recursive: true });
      writeFileSync(
        join(run.env.CLAUDE_CONFIG_DIR, "plugins", "known_marketplaces.json"),
        JSON.stringify({ [`${label}-mkt`]: { source: { source: "directory", path: root }, installLocation: root } }),
      );
    }
    const result = runManager(run.env, "uninstall");
    if (expected) assertKept(result, run.env, run.installedCopy, expected);
    else {
      assert.equal(result.status, 0, result.output);
      assert.equal(existsSync(run.installedCopy), false, `${label}: the copy must be deleted`);
    }
  };
  const besideCopy = (catalog) => (run) => ({ root: dirname(run.installedCopy), catalog });
  const entry = (source) => ({ plugins: [{ name: "consumer", source, description: "consumer" }] });

  // pluginRoot applies to bare names only; "./" paths resolve from the root.
  const dotUnderRoot = besideCopy({ metadata: { pluginRoot: "./lib" }, ...entry("./feishu-local") });
  catalogCase("dot-under-root", dotUnderRoot, /consumer@dot-under-root-mkt 仍以 /);
  catalogCase("dot-under-root", dotUnderRoot, /Claude Code 仍记录着指向 .+ 的 consumer@dot-under-root-mkt/, { claude: false });
  // A bare name under a pluginRoot written without "./".
  catalogCase(
    "bare-root",
    (run) => {
      const root = join(run.env.HOME, "bare-root");
      mkdirSync(join(root, "lib"), { recursive: true });
      symlinkSync(run.installedCopy, join(root, "lib", "fl"));
      return { root, catalog: { metadata: { pluginRoot: "lib" }, ...entry("fl") } };
    },
    /consumer@bare-root-mkt 仍以 /,
  );
  // A link inside the copy that points elsewhere is still deleted with it.
  catalogCase(
    "outbound-link",
    (run) => {
      const external = join(run.env.HOME, "external-plugin");
      writePlugin(external);
      symlinkSync(external, join(run.installedCopy, "alias"));
      return { root: dirname(run.installedCopy), catalog: entry("./feishu-local/alias") };
    },
    /consumer@outbound-link-mkt 仍以 /,
  );
  // An outside alias that enters the copy and leaves it again.
  catalogCase(
    "link-chain",
    (run) => {
      const external = join(run.env.HOME, "external-plugin");
      writePlugin(external);
      symlinkSync(external, join(run.installedCopy, "inner"));
      const root = join(run.env.HOME, "chain-root");
      mkdirSync(root, { recursive: true });
      symlinkSync(join(run.installedCopy, "inner"), join(root, "entry"));
      return { root, catalog: entry("./entry") };
    },
    /consumer@link-chain-mkt 仍以 /,
  );
  // Unresolvable links are unknown.
  catalogCase(
    "link-loop",
    (run) => {
      const root = join(run.env.HOME, "loop-root");
      mkdirSync(root, { recursive: true });
      symlinkSync(join(root, "b"), join(root, "a"));
      symlinkSync(join(root, "a"), join(root, "b"));
      return { root, catalog: entry("./a") };
    },
    /无法确认 consumer@link-loop-mkt（路径无法解析）是否使用/,
  );
  // A command source cannot be decided without running it.
  const commandSource = besideCopy(entry({ source: "command", command: "echo /elsewhere", mode: "link" }));
  catalogCase("command", commandSource, /无法确认 consumer@command-mkt（command 来源，需运行命令才能知道目录）是否使用/);
  catalogCase("command", commandSource, /无法确认 consumer@command-mkt（command 来源，需运行命令才能知道目录）是否使用/, { claude: false });
  // Forms Claude rejects today are unknown too; an older version may have installed them.
  for (const [label, source] of [["bare-no-root", "feishu-local"], ["no-prefix", "plugins/feishu-local"], ["climbing", "./x/../feishu-local"]]) {
    catalogCase(label, besideCopy(entry(source)), new RegExp(`无法确认 consumer@${label}-mkt（无法解析的 source “${source.replaceAll(".", "\\.")}”）是否使用`));
  }
  catalogCase("unknown-object", besideCopy(entry({ source: "directory", path: "./feishu-local" })), /无法确认 consumer@unknown-object-mkt（无法识别的 source）是否使用/);
  // Fetched sources load from Claude's cache and do not keep the copy.
  catalogCase("fetched", besideCopy(entry({ source: "github", repo: "example/consumer" })), null);

  // A local plugin whose own tree links into the copy: the whole tree counts,
  // not only the path to its root.
  const consumerIn = (root, links) => {
    const dir = join(root, "consumer");
    writePlugin(dir);
    for (const [path, target] of links) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      symlinkSync(target, join(dir, path));
    }
    return { root, catalog: entry("./consumer") };
  };
  const internalLink = (run) => consumerIn(dirname(run.installedCopy), [["skills", "../feishu-local/skills"]]);
  catalogCase("internal-link", internalLink, /consumer@internal-link-mkt 仍以 /);
  catalogCase("internal-link", internalLink, /Claude Code 仍记录着指向 .+ 的 consumer@internal-link-mkt/, { claude: false });
  catalogCase(
    "file-link",
    (run) => consumerIn(join(run.env.HOME, "file-root"), [["skills/doc/SKILL.md", join(run.installedCopy, "skills", "lark-doc", "SKILL.md")]]),
    /consumer@file-link-mkt 仍以 /,
  );
  catalogCase(
    "nested-dir-link",
    (run) => consumerIn(join(run.env.HOME, "nested-root"), [["skills/deep/inner", join(run.installedCopy, "skills")]]),
    /consumer@nested-dir-link-mkt 仍以 /,
  );
  // A link to an outside directory whose own tree links into the copy.
  catalogCase(
    "linked-tree",
    (run) => {
      const outside = join(run.env.HOME, "outside-tree");
      mkdirSync(outside, { recursive: true });
      symlinkSync(join(run.installedCopy, "skills"), join(outside, "skills"));
      return consumerIn(join(run.env.HOME, "linked-root"), [["vendor", outside]]);
    },
    /consumer@linked-tree-mkt 仍以 /,
  );
  // A source that contains the copy.
  catalogCase("ancestor-source", besideCopy(entry(".")), /consumer@ancestor-source-mkt 仍以 /);
  // Trees without any path through the copy do not keep it, including a link
  // back to a directory already visited.
  catalogCase(
    "unrelated-tree",
    (run) => {
      const outside = join(run.env.HOME, "unrelated-outside");
      writePlugin(outside);
      return consumerIn(join(run.env.HOME, "unrelated-tree-root"), [["vendor", outside], ["again", "."]]);
    },
    null,
  );
  // Parts of a tree that cannot be read are unknown.
  catalogCase(
    "self-link",
    (run) => consumerIn(join(run.env.HOME, "self-root"), [["self", "self"]]),
    /无法确认 consumer@self-link-mkt（插件目录内容无法完整检查）是否使用/,
  );
  const lockedRoot = { dir: null };
  catalogCase(
    "locked-dir",
    (run) => {
      const built = consumerIn(join(run.env.HOME, "locked-root"), []);
      lockedRoot.dir = join(built.root, "consumer", "locked");
      mkdirSync(lockedRoot.dir, { mode: 0o000 });
      return built;
    },
    /无法确认 consumer@locked-dir-mkt（插件目录内容无法完整检查）是否使用/,
  );
  chmodSync(lockedRoot.dir, 0o755);

  // Without the CLI, Claude's records live under CLAUDE_CODE_PLUGIN_CACHE_DIR
  // when it is set. `value` is the variable, `where` the directory the records
  // are written to (null for none), `alsoDefault` a record in the default
  // location that must be ignored.
  const recordCase = (label, value, where, contents, expected, { alsoDefault = false, lock = false } = {}) => {
    const run = installedScenario(`uninstall-plugins-root-${label}`, { claude: false });
    const knownFor = (copy) => JSON.stringify({ "feishu-local": { source: { source: "directory", path: copy }, installLocation: copy } });
    const target = where?.(run);
    if (target) {
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, "known_marketplaces.json"), contents ?? knownFor(run.installedCopy));
    }
    if (alsoDefault) {
      mkdirSync(join(run.env.CLAUDE_CONFIG_DIR, "plugins"), { recursive: true });
      writeFileSync(join(run.env.CLAUDE_CONFIG_DIR, "plugins", "known_marketplaces.json"), knownFor(run.installedCopy));
    }
    const env = { ...run.env };
    const root = typeof value === "function" ? value(run) : value;
    if (root !== undefined) env.CLAUDE_CODE_PLUGIN_CACHE_DIR = root;
    // `lock` makes the directory holding the record unsearchable (EACCES).
    const locked = lock ? target : null;
    if (locked) chmodSync(locked, 0o000);
    let result;
    try {
      result = runManager(env, "uninstall");
    } finally {
      if (locked) chmodSync(locked, 0o755);
    }
    if (expected) assertKept(result, env, run.installedCopy, expected);
    else {
      assert.equal(result.status, 0, result.output);
      assert.equal(existsSync(run.installedCopy), false, `${label}: the copy must be deleted`);
    }
  };
  const customRoot = (run) => join(dirname(run.env.CLAUDE_CONFIG_DIR), "custom plugins");
  recordCase("custom", customRoot, customRoot, null, /未找到 claude CLI，Claude Code 仍记录着指向 .+ 的 marketplace feishu-local/);
  recordCase("custom-unreadable", customRoot, customRoot, "not-json", /无法读取 Claude Code 的 marketplace 记录 .+custom plugins\/known_marketplaces\.json/);
  // A record that exists but cannot be reached is unreadable, not missing, in
  // the default root and in a custom one.
  recordCase(
    "default-locked",
    undefined,
    (run) => join(run.env.CLAUDE_CONFIG_DIR, "plugins"),
    null,
    /无法读取 Claude Code 的 marketplace 记录 .+claude-config\/plugins\/known_marketplaces\.json/,
    { lock: true },
  );
  recordCase("custom-locked", customRoot, customRoot, null, /无法读取 Claude Code 的 marketplace 记录 .+custom plugins\/known_marketplaces\.json/, { lock: true });
  // The custom root decides even when the default location has a record.
  recordCase("custom-missing", customRoot, null, null, null, { alsoDefault: true });
  recordCase("tilde", "~/claude plugins", (run) => join(run.env.HOME, "claude plugins"), null, /未找到 claude CLI，Claude Code 仍记录着指向 .+ 的 marketplace feishu-local/);
  // A relative value depends on each Claude process's directory, so a missing
  // record there proves nothing.
  recordCase("relative", "feishu-local-test-missing-plugins-root", null, null, /无法读取 Claude Code 的 marketplace 记录 /);
  // Manual hints read the install record from the same root.
  const hintRoot = scenario("manual-hints-plugins-root", { claude: false });
  const hintRootManager = join(copyRepository(join(sandbox, "manual-hints-plugins-root", "clone")), "plugins", "feishu-local", "scripts", "manager.mjs");
  const hintRecordDir = join(sandbox, "manual-hints-plugins-root", "custom plugins");
  mkdirSync(hintRecordDir, { recursive: true });
  writeFileSync(join(hintRecordDir, "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { [CLAUDE_ID]: [{ scope: "user", installPath: "/x", version: "0.1.0" }] } }));
  const hintRootResult = runManager({ ...hintRoot.env, CLAUDE_CODE_PLUGIN_CACHE_DIR: hintRecordDir }, "update", hintRootManager);
  assert.equal(hintRootResult.status, 0, hintRootResult.output);
  assert.deepEqual(hintSteps(hintRootResult.output), ["add", "update"]);
  // An install record that cannot be reached is unknown, not "not installed":
  // a project-only record gives add, install when readable.
  writeFileSync(join(hintRecordDir, "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { [CLAUDE_ID]: [{ scope: "project", projectPath: "/work/demo" }] } }));
  const hintReadable = runManager({ ...hintRoot.env, CLAUDE_CODE_PLUGIN_CACHE_DIR: hintRecordDir }, "update", hintRootManager);
  assert.deepEqual(hintSteps(hintReadable.output), ["add", "install"]);
  chmodSync(hintRecordDir, 0o000);
  let hintLocked;
  try {
    hintLocked = runManager({ ...hintRoot.env, CLAUDE_CODE_PLUGIN_CACHE_DIR: hintRecordDir }, "update", hintRootManager);
  } finally {
    chmodSync(hintRecordDir, 0o755);
  }
  assert.equal(hintLocked.status, 0, hintLocked.output);
  assert.deepEqual(hintSteps(hintLocked.output), ["add", "update"]);
  assert.match(hintLocked.output, /如果提示插件尚未安装，再运行：\n {2}claude plugin install feishu-local@feishu-local --scope user/);

  // A relative CLAUDE_CONFIG_DIR, taken literally (no "~" expansion) from each
  // process's cwd, cannot show that no Claude started elsewhere uses the copy.
  for (const [label, config] of [["relative-config", "relative-config"], ["tilde-config", "~/custom-config"]]) {
    const run = installedScenario(`uninstall-${label}`, { claude: false });
    const otherCwd = join(sandbox, `uninstall-${label}`, "other cwd");
    mkdirSync(otherCwd, { recursive: true });
    const env = { ...run.env, CLAUDE_CONFIG_DIR: config };
    const result = runManager(env, "uninstall", MANAGER, otherCwd);
    assertKept(result, env, run.installedCopy, new RegExp(`无法读取 Claude Code 的 marketplace 记录 .+other cwd/${config.replace(".", "\\.")}/plugins/known_marketplaces\\.json`));
    assert.match(result.output, new RegExp(`把 CLAUDE_CONFIG_DIR 设为原配置位置的绝对路径`));
  }
  // With the CLI too: at another cwd it reports nothing, which proves nothing.
  const relativeWithCli = installedScenario("uninstall-relative-config-cli");
  editState(relativeWithCli.env, (value) => {
    value.marketplaces = [];
    value.plugins = [];
  });
  const relativeCliCwd = join(sandbox, "uninstall-relative-config-cli", "other cwd");
  mkdirSync(relativeCliCwd, { recursive: true });
  const relativeCliEnv = { ...relativeWithCli.env, CLAUDE_CONFIG_DIR: "relative-config" };
  assertKept(
    runManager(relativeCliEnv, "uninstall", MANAGER, relativeCliCwd),
    relativeCliEnv,
    relativeWithCli.installedCopy,
    /Claude Code 的插件记录位置由相对路径 CLAUDE_CONFIG_DIR=relative-config 决定/,
  );
  // The update hint under a relative config treats a missing record as unknown.
  const relativeHint = scenario("manual-hints-relative-config", { claude: false });
  const relativeHintManager = join(copyRepository(join(sandbox, "manual-hints-relative-config", "clone")), "plugins", "feishu-local", "scripts", "manager.mjs");
  const relativeHintCwd = join(sandbox, "manual-hints-relative-config", "other cwd");
  mkdirSync(relativeHintCwd, { recursive: true });
  const relativeHintResult = runManager({ ...relativeHint.env, CLAUDE_CONFIG_DIR: "relative-config" }, "update", relativeHintManager, relativeHintCwd);
  assert.equal(relativeHintResult.status, 0, relativeHintResult.output);
  assert.deepEqual(hintSteps(relativeHintResult.output), ["add", "update"]);
  assert.match(relativeHintResult.output, /如果提示插件尚未安装，再运行：\n {2}claude plugin install feishu-local@feishu-local --scope user/);

  // Without the CLI the same catalog check runs over known_marketplaces.json.
  const noCliForeign = installedScenario("uninstall-no-cli-foreign", { claude: false });
  const noCliRoot = dirname(noCliForeign.installedCopy);
  writeCatalog(noCliRoot, { name: "shared-root", plugins: [{ name: "feishu-local", source: "./feishu-local", description: "shared" }] });
  mkdirSync(join(noCliForeign.env.CLAUDE_CONFIG_DIR, "plugins"), { recursive: true });
  writeFileSync(
    join(noCliForeign.env.CLAUDE_CONFIG_DIR, "plugins", "known_marketplaces.json"),
    JSON.stringify({ "shared-root": { source: { source: "directory", path: noCliRoot }, installLocation: noCliRoot } }),
  );
  assertKept(runManager(noCliForeign.env, "uninstall"), noCliForeign.env, noCliForeign.installedCopy, /Claude Code 仍记录着指向 .+ 的 feishu-local@shared-root/);

  // Manual hints in update mode keep a disabled install disabled: install only
  // when Claude records no user install, and say so when the record is unreadable.
  const hintScenario = scenario("manual-hints", { claude: false });
  const hintManager = join(copyRepository(join(sandbox, "manual-hints", "clone")), "plugins", "feishu-local", "scripts", "manager.mjs");
  const installedRecord = join(hintScenario.env.CLAUDE_CONFIG_DIR, "plugins", "installed_plugins.json");
  mkdirSync(dirname(installedRecord), { recursive: true });
  for (const [record, expected, conditional] of [
    [null, ["add", "install"], false],
    [JSON.stringify({ version: 2, plugins: { [CLAUDE_ID]: [{ scope: "user", installPath: "/x", version: "0.1.0" }] } }), ["add", "update"], false],
    [JSON.stringify({ version: 2, plugins: { [CLAUDE_ID]: [{ scope: "project", projectPath: "/work/demo" }] } }), ["add", "install"], false],
    ["not-json", ["add", "update"], true],
  ]) {
    if (record === null) rmSync(installedRecord, { force: true });
    else writeFileSync(installedRecord, record);
    const result = runManager(hintScenario.env, "update", hintManager);
    assert.equal(result.status, 0, result.output);
    assert.deepEqual(hintSteps(result.output), expected, `update hint for record ${record}`);
    assert.equal(/如果提示插件尚未安装，再运行：\n {2}claude plugin install feishu-local@feishu-local --scope user/.test(result.output), conditional);
  }

  // Wrapper wording lives in the local policy and safety reference.
  const references = join(PLUGIN_SOURCE, "skills", "feishu-office", "references");
  const safety = readFileSync(join(references, "safety.md"), "utf8");
  const policy = readFileSync(join(references, "local-policy.md"), "utf8");
  assert.match(safety, /confirmation_required/);
  assert.match(safety, /local-policy\.md/);
  assert.match(policy, /Never reconstruct the command through a shell string/);
  assert.match(policy, /confirmation_required/);

  const brokenHome = join(sandbox, "broken-home");
  const brokenMarketplace = join(brokenHome, ".agents", "plugins", "marketplace.json");
  mkdirSync(dirname(brokenMarketplace), { recursive: true });
  writeFileSync(brokenMarketplace, "not-json\n");
  const brokenInstall = runManager(isolatedEnv({ home: brokenHome, binDir, sandbox: join(sandbox, "main") }), "install");
  assert.notEqual(brokenInstall.status, 0);
  assert.equal(readFileSync(brokenMarketplace, "utf8"), "not-json\n");

  assert.deepEqual(realConfigSnapshot(), realBefore, "tests must not touch the real user's Claude, Codex or plugin directories");
  assert.deepEqual(repoManifests.map((path) => readFileSync(path, "utf8")), repoManifestsBefore, "tests must not stamp the repository's manifests");
  console.log("manager smoke test passed");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
