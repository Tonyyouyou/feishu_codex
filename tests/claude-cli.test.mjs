#!/usr/bin/env node

// Exercises the installer's Claude Code registration against the real
// `claude` CLI, fully isolated in a temporary HOME and CLAUDE_CONFIG_DIR.
// Skipped when no `claude` executable is available.

import assert from "node:assert/strict";
import { accessSync, appendFileSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, copyRepository, isolatedEnv, realConfigSnapshot, writeFakeCodex, writeFakeLarkCli, writeFakeNpm } from "./lib/fakes.mjs";

const ID = "feishu-local@feishu-local";
const SKILLS = ["feishu-office", "lark-doc", "lark-drive", "lark-shared", "lark-sheets", "lark-wiki"];
const ROUTING = join("plugins", "feishu-local", "skills", "feishu-office", "references", "routing.md");

function claudeVersionAt(pluginDir) {
  return JSON.parse(readFileSync(join(pluginDir, ".claude-plugin", "plugin.json"), "utf8")).version;
}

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
  // Sessions load the cache copy, which carries the installed copy's content stamp.
  const firstStamp = claudeVersionAt(installedCopy);
  assert.match(firstStamp, /^0\.1\.0\+claude\.[0-9a-f]{12}$/);
  assert.equal(entry.version, firstStamp);
  assert.equal(claudeVersionAt(entry.installPath), firstStamp);

  const again = manager(cloneManager, "install");
  assert.equal(again.status, 0, again.output);
  assert.equal(listJson("plugin", "list").filter((item) => item.id === ID).length, 1);
  assert.equal(listJson("plugin", "marketplace", "list").filter((item) => item.name === "feishu-local").length, 1);

  // A content change without a version bump still reaches the copy Claude loads.
  appendFileSync(join(clone, ROUTING), "\nCache refresh probe for the Claude CLI test.\n");
  const contentOnly = manager(cloneManager, "install");
  assert.equal(contentOnly.status, 0, contentOnly.output);
  entry = listJson("plugin", "list").find((item) => item.id === ID && item.scope === "user");
  assert.notEqual(entry.version, firstStamp);
  assert.equal(entry.version, claudeVersionAt(installedCopy));
  assert.match(readFileSync(join(entry.installPath, "skills", "feishu-office", "references", "routing.md"), "utf8"), /Cache refresh probe for the Claude CLI test\./);

  // A version bump in the clone reaches Claude's recorded version on update.
  for (const [file, next] of [[".claude-plugin", "0.1.1"], [".codex-plugin", "0.1.1"]]) {
    const path = join(clone, "plugins", "feishu-local", file, "plugin.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.version = next;
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  const update = manager(cloneManager, "update");
  assert.equal(update.status, 0, update.output);
  entry = listJson("plugin", "list").find((item) => item.id === ID);
  assert.match(entry.version, /^0\.1\.1\+claude\.[0-9a-f]{12}$/);
  assert.equal(claudeVersionAt(entry.installPath), entry.version);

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
  assert.equal(existsSync(installedCopy), false, "a clean uninstall removes the installed copy");

  // The scenarios below must keep what another consumer still loads.
  let clones = 0;
  const reinstall = () => {
    clones += 1;
    const fresh = copyRepository(join(sandbox, `feishu codex clone ${clones}`));
    const result = manager(join(fresh, "plugins", "feishu-local", "scripts", "manager.mjs"), "install");
    assert.equal(result.status, 0, result.output);
  };
  const claudeIn = (cwd, ...args) => {
    const result = spawnSync(realClaude, args, { cwd, env, encoding: "utf8" });
    return { ...result, output: `${result.stdout ?? ""}\n${result.stderr ?? ""}` };
  };
  const assertStillServes = (entry) => {
    assert.equal(existsSync(join(installedCopy, ".claude-plugin", "plugin.json")), true, "installed copy must be kept");
    assert.ok(entry, "the remaining installation must still be listed");
    assert.equal(entry.enabled, true);
    assert.deepEqual(entry.errors ?? [], [], JSON.stringify(entry));
    const kept = listJson("plugin", "marketplace", "list").find((item) => item.name === "feishu-local");
    assert.equal(canonical(kept.installLocation ?? kept.path), canonical(installedCopy));
  };

  // Without the CLI the installer prints manual steps; running them exactly as
  // printed, once the CLI is back, must leave Claude loading the installed copy.
  const noCli = { ...env, PATH: `${binDir}:/usr/bin:/bin` };
  const managerNoCli = (script, command) => {
    const result = spawnSync(process.execPath, [script, command], { env: noCli, encoding: "utf8" });
    return { ...result, output: `${result.stdout ?? ""}\n${result.stderr ?? ""}` };
  };
  const followHint = (result) => {
    assert.equal(result.status, 0, result.output);
    const lines = result.output.split("\n");
    const start = lines.indexOf("在终端依次运行：");
    assert.notEqual(start, -1, result.output);
    const steps = [];
    for (const line of lines.slice(start + 1)) {
      if (!line.startsWith("  claude plugin ")) break;
      steps.push(line.trim());
    }
    for (const step of steps) {
      const run = spawnSync("/bin/sh", ["-c", step], { env, encoding: "utf8" });
      assert.equal(run.status, 0, `${step}\n${run.stdout}\n${run.stderr}`);
    }
    return steps.map((step) => (step.includes("marketplace add") ? "add" : step.split(" ")[2]));
  };
  const assertLoads = (probe, enabled) => {
    const current = listJson("plugin", "list").find((item) => item.id === ID && item.scope === "user");
    assert.ok(current, "the user install must exist");
    assert.equal(current.enabled, enabled);
    assert.deepEqual(current.errors ?? [], [], JSON.stringify(current));
    assert.equal(current.version, claudeVersionAt(installedCopy));
    assert.equal(claudeVersionAt(current.installPath), current.version);
    assert.ok(readFileSync(join(current.installPath, "skills", "feishu-office", "references", "routing.md"), "utf8").includes(probe), `cache copy lacks ${probe}`);
  };
  clones += 1;
  const manual = copyRepository(join(sandbox, `feishu codex clone ${clones}`));
  const manualManager = join(manual, "plugins", "feishu-local", "scripts", "manager.mjs");
  let probes = 0;
  const changeContent = () => {
    probes += 1;
    appendFileSync(join(manual, ROUTING), `\nManual hint probe ${probes}.\n`);
    return `Manual hint probe ${probes}.`;
  };
  // First install, after the clean uninstall above.
  let probe = changeContent();
  assert.deepEqual(followHint(managerNoCli(manualManager, "install")), ["add", "install", "update"]);
  assertLoads(probe, true);
  // New content for an existing, enabled install.
  probe = changeContent();
  assert.deepEqual(followHint(managerNoCli(manualManager, "install")), ["add", "install", "update"]);
  assertLoads(probe, true);
  // install enables a disabled entry, as the automatic path does.
  assert.equal(claude("plugin", "disable", ID, "--scope", "user").status, 0);
  probe = changeContent();
  assert.deepEqual(followHint(managerNoCli(manualManager, "install")), ["add", "install", "update"]);
  assertLoads(probe, true);
  // update keeps a disabled entry disabled.
  assert.equal(claude("plugin", "disable", ID, "--scope", "user").status, 0);
  probe = changeContent();
  assert.deepEqual(followHint(managerNoCli(manualManager, "update")), ["add", "update"]);
  assertLoads(probe, false);
  assert.equal(claude("plugin", "enable", ID, "--scope", "user").status, 0);
  const afterManual = manager(installedManager, "uninstall");
  assert.equal(afterManual.status, 0, afterManual.output);
  assert.equal(existsSync(installedCopy), false);

  // A project-scope install of Feishu Local keeps the marketplace and the copy.
  reinstall();
  const project = join(sandbox, "demo project");
  mkdirSync(project, { recursive: true });
  const projectInstall = claudeIn(project, "plugin", "install", ID, "--scope", "project");
  assert.equal(projectInstall.status, 0, projectInstall.output);
  // New content reaches the user scope; the project install keeps its cached
  // version, and install prints the command that updates it.
  clones += 1;
  const changed = copyRepository(join(sandbox, `feishu codex clone ${clones}`));
  appendFileSync(join(changed, ROUTING), "\nProject scope probe.\n");
  const changedInstall = manager(join(changed, "plugins", "feishu-local", "scripts", "manager.mjs"), "install");
  assert.equal(changedInstall.status, 0, changedInstall.output);
  assert.match(
    changedInstall.output,
    /（project: [^）]*demo project）仍使用版本 0\.1\.0\+claude\.[0-9a-f]{12}。在 [^\n]*demo project 中运行: claude plugin update feishu-local@feishu-local --scope project/,
  );
  assert.equal(claudeIn(project, "plugin", "update", ID, "--scope", "project").status, 0);
  const projectEntry = JSON.parse(claudeIn(project, "plugin", "list", "--json").stdout).find((item) => item.id === ID && item.scope === "project");
  assert.equal(projectEntry.version, claudeVersionAt(installedCopy));
  assert.match(readFileSync(join(projectEntry.installPath, "skills", "feishu-office", "references", "routing.md"), "utf8"), /Project scope probe\./);
  // Without the CLI everything stays, and the output only asks to rerun
  // uninstall once the CLI is available, so the checks below decide.
  const keptWithoutCli = managerNoCli(installedManager, "uninstall");
  assert.equal(keptWithoutCli.status, 0, keptWithoutCli.output);
  assert.match(keptWithoutCli.output, /未找到 claude CLI，Claude Code 仍记录着指向 .+ 的 marketplace feishu-local/);
  assert.match(keptWithoutCli.output, /重新运行 uninstall\.command/);
  assert.doesNotMatch(keptWithoutCli.output, /marketplace remove/);
  assert.equal(existsSync(join(installedCopy, ".claude-plugin", "plugin.json")), true);
  assert.equal(listJson("plugin", "list").some((item) => item.id === ID && item.scope === "user"), true);
  const keptForProject = manager(installedManager, "uninstall");
  assert.equal(keptForProject.status, 0, keptForProject.output);
  assert.match(keptForProject.output, /仍被 feishu-local@feishu-local（project: /);
  assert.doesNotMatch(keptForProject.output, /marketplace remove/);
  assert.equal(listJson("plugin", "list").some((item) => item.id === ID && item.scope === "user"), false);
  // `enabled` is reported for the project of the current directory.
  const inProject = claudeIn(project, "plugin", "list", "--json");
  assert.equal(inProject.status, 0, inProject.output);
  assertStillServes(JSON.parse(inProject.stdout).find((item) => item.id === ID && item.scope === "project"));
  const details = claudeIn(project, "plugin", "details", ID);
  assert.equal(details.status, 0, details.output);
  assert.match(details.output, new RegExp(`Skills \\(6\\)\\s+${SKILLS.join(", ")}`));
  // Once the project installation is gone, running uninstall again finishes the job.
  assert.equal(claudeIn(project, "plugin", "uninstall", ID, "--scope", "project").status, 0);
  const finished = manager(installedManager, "uninstall");
  assert.equal(finished.status, 0, finished.output);
  assert.equal(listJson("plugin", "marketplace", "list").some((item) => item.name === "feishu-local"), false);
  assert.equal(existsSync(installedCopy), false);

  // A marketplace of another name whose catalog loads a plugin from the
  // installed copy keeps the copy; only the installer's own registration goes.
  reinstall();
  const sharedRoot = join(home, "plugins");
  mkdirSync(join(sharedRoot, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(sharedRoot, ".claude-plugin", "marketplace.json"),
    JSON.stringify({ name: "shared-root", owner: { name: "test" }, plugins: [{ name: "feishu-local", source: "./feishu-local", description: "shared installed copy" }] }),
  );
  assert.equal(claude("plugin", "marketplace", "add", sharedRoot, "--scope", "user").status, 0);
  assert.equal(claude("plugin", "install", "feishu-local@shared-root", "--scope", "user").status, 0);
  const keptForForeign = manager(installedManager, "uninstall");
  assert.equal(keptForForeign.status, 0, keptForForeign.output);
  assert.match(keptForForeign.output, /feishu-local@shared-root 仍以 .+ 中的目录为插件源/);
  assert.doesNotMatch(keptForForeign.output, /marketplace remove/);
  plugins = listJson("plugin", "list");
  assert.equal(plugins.some((item) => item.id === ID), false);
  const foreign = plugins.find((item) => item.id === "feishu-local@shared-root");
  assert.ok(foreign, JSON.stringify(plugins));
  assert.equal(foreign.enabled, true);
  assert.deepEqual(foreign.errors ?? [], [], JSON.stringify(foreign));
  assert.equal(listJson("plugin", "marketplace", "list").some((item) => item.name === "feishu-local"), false);
  assert.equal(existsSync(join(installedCopy, ".claude-plugin", "plugin.json")), true);
  // Once that marketplace is gone, running uninstall again removes the copy.
  assert.equal(claude("plugin", "uninstall", "feishu-local@shared-root", "--scope", "user").status, 0);
  assert.equal(claude("plugin", "marketplace", "remove", "shared-root").status, 0);
  rmSync(join(sharedRoot, ".claude-plugin"), { recursive: true, force: true });
  const afterForeign = manager(installedManager, "uninstall");
  assert.equal(afterForeign.status, 0, afterForeign.output);
  assert.equal(existsSync(installedCopy), false);

  // Another plugin served by the same marketplace keeps it, and stays enabled.
  reinstall();
  const extra = join(installedCopy, "extra-demo");
  mkdirSync(join(extra, ".claude-plugin"), { recursive: true });
  mkdirSync(join(extra, "skills", "extra-hello"), { recursive: true });
  writeFileSync(join(extra, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "extra-demo", version: "1.0.0", description: "unrelated", author: { name: "test" } }));
  writeFileSync(join(extra, "skills", "extra-hello", "SKILL.md"), "---\nname: extra-hello\ndescription: unrelated test skill\n---\nhello\n");
  const catalogPath = join(installedCopy, ".claude-plugin", "marketplace.json");
  const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
  catalog.plugins.push({ name: "extra-demo", source: "./extra-demo", description: "unrelated" });
  writeFileSync(catalogPath, JSON.stringify(catalog));
  assert.equal(claude("plugin", "install", "extra-demo@feishu-local", "--scope", "user").status, 0);
  const keptForExtra = manager(installedManager, "uninstall");
  assert.equal(keptForExtra.status, 0, keptForExtra.output);
  assert.match(keptForExtra.output, /仍被 extra-demo@feishu-local（user）使用/);
  plugins = listJson("plugin", "list");
  assert.equal(plugins.some((item) => item.id === ID), false);
  assertStillServes(plugins.find((item) => item.id === "extra-demo@feishu-local"));
  assert.equal(existsSync(join(extra, "skills", "extra-hello", "SKILL.md")), true);
  assert.equal(plugins.some((item) => item.id === "other-demo@other-mkt"), true);

  assert.deepEqual(realConfigSnapshot(), realBefore, "the real user's configuration must be untouched");
  console.log("claude CLI integration test passed");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
