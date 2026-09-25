#!/usr/bin/env node

import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

function runManager(env, command, manager = MANAGER) {
  const result = spawnSync(process.execPath, [manager, command], { cwd: ROOT, env, encoding: "utf8" });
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

const realBefore = realConfigSnapshot();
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

  // A second install is idempotent on both hosts.
  const reinstall = runManager(env, "install");
  assert.equal(reinstall.status, 0, reinstall.output);
  calls = claudeCalls(env);
  assert.equal(callsMatching(calls, ["plugin", "marketplace", "add"]).length, 1);
  assert.equal(callsMatching(calls, ["plugin", "install"]).length, 1);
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
  const update = runManager(cloneEnv, "update", cloneManager);
  assert.equal(update.status, 0, update.output);
  assert.match(
    readFileSync(join(cloneInstalledCopy, "skills", "feishu-office", "references", "routing.md"), "utf8"),
    /Updated routing note for the refresh test\./,
  );
  assert.match(update.output, /当前为禁用状态，已保持不变/);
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
  console.log("manager smoke test passed");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
