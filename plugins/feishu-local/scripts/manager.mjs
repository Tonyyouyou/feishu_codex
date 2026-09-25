#!/usr/bin/env node

import { constants as fsConstants } from "node:fs";
import {
  accessSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { fileURLToPath } from "node:url";
import { applyOverlay, checkOverlay, checkPolicy } from "./overlay.mjs";
import { checkClaudeManifest, checkMarketplace, checkSkills, checkWrapperText } from "./checks.mjs";
import { runUpdate } from "./sync.mjs";
import { registerWithClaude, reportClaudeStatus, resolveClaude, stampClaudeVersion, unregisterFromClaude } from "./claude-target.mjs";

const PLUGIN_NAME = "feishu-local";
const PERSONAL_MARKETPLACE_PATH = join(homedir(), ".agents", "plugins", "marketplace.json");
const TARGET_PLUGIN_PATH = join(homedir(), "plugins", PLUGIN_NAME);
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const SOURCE_PLUGIN_PATH = resolve(SCRIPT_DIR, "..");
const MANIFEST_PATH = join(SOURCE_PLUGIN_PATH, ".codex-plugin", "plugin.json");
const LOCK_PATH = join(SOURCE_PLUGIN_PATH, "upstream.lock.json");
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const MIN_NODE_MAJOR = 18;

function fail(message, code = 1) {
  console.error(`错误: ${message}`);
  process.exit(code);
}

function requireSupportedNode() {
  const major = Number.parseInt(process.versions.node.split(".")[0], 10);
  if (!Number.isInteger(major) || major < MIN_NODE_MAJOR) {
    fail(`需要 Node.js ${MIN_NODE_MAJOR} 或更高版本，当前为 ${process.versions.node}`);
  }
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJsonAtomic(path, value, mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true });
  const tempPath = `${path}.tmp-${process.pid}`;
  writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, { mode });
  renameSync(tempPath, path);
}

function resolveCommand(name) {
  if (name.includes("/")) {
    try {
      accessSync(name, fsConstants.X_OK);
      return name;
    } catch {
      return null;
    }
  }

  for (const entry of (process.env.PATH ?? "").split(":")) {
    if (!entry) continue;
    const candidate = join(entry, name);
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Continue searching PATH.
    }
  }
  return null;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: {
      ...process.env,
      LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
      LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1",
    },
    encoding: options.capture ? "utf8" : undefined,
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    maxBuffer: 16 * 1024 * 1024,
  });

  if (result.error && !options.allowFailure) {
    throw result.error;
  }
  if ((result.status ?? 1) !== 0 && !options.allowFailure) {
    throw new Error(`${basename(command)} exited with status ${result.status ?? "unknown"}`);
  }
  return result;
}

function parseJsonLoose(text) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      try {
        return JSON.parse(line);
      } catch {
        // Try the next candidate.
      }
    }
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function findKey(value, names) {
  if (!value || typeof value !== "object") return undefined;
  for (const name of names) {
    if (typeof value[name] === "string" && value[name]) return value[name];
  }
  for (const child of Object.values(value)) {
    const found = findKey(child, names);
    if (found) return found;
  }
  return undefined;
}

function authSummary(status) {
  if (!status || typeof status !== "object") return null;
  const identity = status.identity ?? findKey(status, ["identity"]);
  const verified = status.verified ?? status.data?.verified ?? findKey(status, ["verified"]);
  const userName = findKey(status, ["userName", "user_name", "name"]);
  const tokenStatus = findKey(status, ["tokenStatus", "token_status", "status"]);
  const scopes = status.data?.scope ?? status.scope ?? status.identities?.user?.scope;
  return {
    identity: typeof identity === "string" ? identity : "unknown",
    verified: typeof verified === "boolean" ? verified : Boolean(verified),
    userName: typeof userName === "string" ? userName : null,
    tokenStatus: typeof tokenStatus === "string" ? tokenStatus : null,
    scopeCount: Array.isArray(scopes) ? scopes.length : typeof scopes === "string" && scopes ? scopes.split(/[ ,]+/).length : null,
  };
}

function checkSourceFiles() {
  const lock = existsSync(LOCK_PATH) ? readJson(LOCK_PATH) : null;
  const required = [
    MANIFEST_PATH,
    LOCK_PATH,
    join(SOURCE_PLUGIN_PATH, "skills", "feishu-office", "SKILL.md"),
    join(SOURCE_PLUGIN_PATH, "skills", "feishu-office", "references", "routing.md"),
    join(SOURCE_PLUGIN_PATH, "skills", "feishu-office", "references", "safety.md"),
    join(SOURCE_PLUGIN_PATH, ".claude-plugin", "plugin.json"),
    join(SOURCE_PLUGIN_PATH, ".claude-plugin", "marketplace.json"),
    join(SOURCE_PLUGIN_PATH, "skills", "feishu-office", "references", "local-policy.md"),
    join(SOURCE_PLUGIN_PATH, "scripts", "manager.mjs"),
    join(SOURCE_PLUGIN_PATH, "scripts", "overlay.mjs"),
    join(SOURCE_PLUGIN_PATH, "scripts", "checks.mjs"),
    join(SOURCE_PLUGIN_PATH, "scripts", "sync.mjs"),
    join(SOURCE_PLUGIN_PATH, "scripts", "claude-target.mjs"),
    join(SOURCE_PLUGIN_PATH, "scripts", "install.command"),
    join(SOURCE_PLUGIN_PATH, "scripts", "setup.command"),
    join(SOURCE_PLUGIN_PATH, "scripts", "doctor.command"),
    join(SOURCE_PLUGIN_PATH, "scripts", "update.command"),
    join(SOURCE_PLUGIN_PATH, "scripts", "uninstall.command"),
    join(SOURCE_PLUGIN_PATH, "scripts", "validate.command"),
    join(SOURCE_PLUGIN_PATH, "THIRD_PARTY_NOTICES", "larksuite-cli-LICENSE.txt"),
  ];
  for (const skillName of lock?.larkCli?.skills ?? []) {
    required.push(join(SOURCE_PLUGIN_PATH, "skills", skillName, "SKILL.md"));
  }
  for (const path of required) {
    if (!existsSync(path)) fail(`缺少插件文件 ${path}`);
  }
}

function validateSource() {
  checkSourceFiles();
  const manifest = readJson(MANIFEST_PATH);
  const lock = readJson(LOCK_PATH);
  const skillRoot = join(SOURCE_PLUGIN_PATH, "skills");

  if (manifest.name !== PLUGIN_NAME) fail("plugin.json 的 name 不匹配");
  if (!SEMVER_RE.test(manifest.version ?? "")) fail("plugin.json 的 version 不是有效 semver");
  if (!manifest.description || !manifest.author?.name || !manifest.interface?.displayName) {
    fail("plugin.json 缺少必要元数据");
  }
  if (manifest.skills !== "./skills/") fail("plugin.json 的 skills 路径不正确");
  if (!SEMVER_RE.test(lock.larkCli?.version ?? "")) fail("upstream.lock.json 的 CLI 版本无效");
  if (lock.larkCli?.skillsVersion !== lock.larkCli?.version) fail("CLI 与内置官方 Skills 的锁定版本不一致");
  if (!/^[0-9a-f]{40}$/.test(lock.larkCli?.commit ?? "")) fail("upstream.lock.json 的上游 commit 无效");

  const marketplace = checkMarketplace(SOURCE_PLUGIN_PATH);
  const errors = [
    ...checkClaudeManifest(SOURCE_PLUGIN_PATH, manifest, { allowStamp: runsFromInstalledCopy() }),
    ...marketplace.errors,
    ...checkSkills(skillRoot, ["feishu-office", ...lock.larkCli.skills]),
    ...checkOverlay(skillRoot),
    ...checkPolicy(skillRoot),
    ...checkWrapperText(skillRoot),
  ];
  if (marketplace.pluginDir && resolve(marketplace.pluginDir) !== resolve(SOURCE_PLUGIN_PATH)) {
    errors.push("插件目录内的 .claude-plugin/marketplace.json 应以 ./ 指向插件自身");
  }
  if (errors.length) fail(`插件结构验证失败:\n- ${errors.join("\n- ")}`);
  return { manifest, lock };
}

function personalMarketplaceEntry() {
  return {
    name: PLUGIN_NAME,
    source: { source: "local", path: `./plugins/${PLUGIN_NAME}` },
    policy: { installation: "INSTALLED_BY_DEFAULT", authentication: "ON_INSTALL" },
    category: "Productivity",
  };
}

// Compared by real path: Node reports this script under /private/var while
// HOME may say /var. A symlinked installed copy never counts.
function runsFromInstalledCopy() {
  try {
    return !lstatSync(TARGET_PLUGIN_PATH).isSymbolicLink() && realpathSync(TARGET_PLUGIN_PATH) === realpathSync(SOURCE_PLUGIN_PATH);
  } catch {
    return false;
  }
}

// Codex and Claude's marketplace both read the installed copy, so build the new
// copy (with its Claude version stamp) next to it and swap directories instead
// of deleting the live copy before copying.
function replaceInstalledCopy() {
  const incoming = `${TARGET_PLUGIN_PATH}.incoming-${process.pid}`;
  const outgoing = `${TARGET_PLUGIN_PATH}.outgoing-${process.pid}`;
  mkdirSync(dirname(TARGET_PLUGIN_PATH), { recursive: true });
  rmSync(incoming, { recursive: true, force: true });
  rmSync(outgoing, { recursive: true, force: true });
  cpSync(SOURCE_PLUGIN_PATH, incoming, { recursive: true, force: true });
  stampClaudeVersion(incoming);
  const hadPrevious = existsSync(TARGET_PLUGIN_PATH);
  if (hadPrevious) renameSync(TARGET_PLUGIN_PATH, outgoing);
  try {
    renameSync(incoming, TARGET_PLUGIN_PATH);
  } catch (error) {
    if (hadPrevious) renameSync(outgoing, TARGET_PLUGIN_PATH);
    rmSync(incoming, { recursive: true, force: true });
    throw error;
  }
  rmSync(outgoing, { recursive: true, force: true });
}

function installIntoPersonalMarketplace() {
  if (existsSync(TARGET_PLUGIN_PATH) && lstatSync(TARGET_PLUGIN_PATH).isSymbolicLink()) {
    fail(`拒绝覆盖符号链接 ${TARGET_PLUGIN_PATH}`);
  }

  if (runsFromInstalledCopy()) stampClaudeVersion(TARGET_PLUGIN_PATH);
  else replaceInstalledCopy();

  for (const name of ["manager.mjs", "install.command", "setup.command", "doctor.command", "update.command", "uninstall.command", "validate.command"]) {
    const scriptPath = join(TARGET_PLUGIN_PATH, "scripts", name);
    if (existsSync(scriptPath)) chmodSync(scriptPath, 0o755);
  }

  const sourceMarketplaceRoot = resolve(SOURCE_PLUGIN_PATH, "..", "..");
  for (const name of ["install.command", "setup.command", "doctor.command", "update.command", "uninstall.command", "validate.command", "test.command", "package.command"]) {
    const scriptPath = join(sourceMarketplaceRoot, name);
    if (existsSync(scriptPath)) chmodSync(scriptPath, 0o755);
  }

  let marketplace = {
    name: "personal",
    interface: { displayName: "Personal" },
    plugins: [],
  };
  if (existsSync(PERSONAL_MARKETPLACE_PATH)) {
    marketplace = readJson(PERSONAL_MARKETPLACE_PATH);
    if (!Array.isArray(marketplace.plugins)) marketplace.plugins = [];
    if (!marketplace.name) marketplace.name = "personal";
  }

  const entry = personalMarketplaceEntry();
  const index = marketplace.plugins.findIndex((item) => item?.name === PLUGIN_NAME);
  if (index >= 0) marketplace.plugins[index] = entry;
  else marketplace.plugins.push(entry);
  writeJsonAtomic(PERSONAL_MARKETPLACE_PATH, marketplace);
  return marketplace.name;
}

function tryCodexInstall(marketplaceName) {
  const codex = resolveCommand("codex");
  if (!codex) {
    console.log("未在 PATH 中找到 codex CLI。插件已加入个人 marketplace，重启 ChatGPT 后会按默认策略安装。");
    return false;
  }

  const result = run(codex, ["plugin", "add", `${PLUGIN_NAME}@${marketplaceName}`], { allowFailure: true });
  if ((result.status ?? 1) !== 0) {
    console.log("codex plugin add 未成功；个人 marketplace 已更新，请重启 ChatGPT 并在 Plugins 中确认 Feishu Local。");
    return false;
  }
  return true;
}

function resolveLarkCommand() {
  const direct = resolveCommand("lark-cli");
  if (direct) return direct;

  const npm = resolveCommand("npm");
  if (!npm) return null;
  const prefix = run(npm, ["prefix", "--global"], { capture: true, allowFailure: true });
  if ((prefix.status ?? 1) !== 0) return null;
  const candidate = join((prefix.stdout ?? "").trim(), "bin", "lark-cli");
  return resolveCommand(candidate);
}

function installLarkCli(lock) {
  const npm = resolveCommand("npm");
  if (!npm) fail("未找到 npm。请先安装 Node.js 18 或更高版本，再重新运行 install.command。");
  const spec = `${lock.larkCli.package}@${lock.larkCli.version}`;
  console.log(`正在精确安装官方飞书 CLI ${spec}...`);
  run(npm, ["install", "--global", "--omit=dev", spec]);

  const lark = resolveLarkCommand();
  if (!lark) fail("npm 已完成，但无法定位 lark-cli。请检查 npm global bin 是否在 PATH 中。");
  const installedVersion = larkVersion(lark);
  if (!installedVersion.includes(lock.larkCli.version)) {
    fail(`lark-cli 版本校验失败：期望 ${lock.larkCli.version}，实际 ${installedVersion}`);
  }
}

async function resolveTagCommit(version) {
  const refUrl = `https://api.github.com/repos/larksuite/cli/git/ref/tags/v${version}`;
  const refResponse = await fetch(refUrl, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "feishu-local-updater" },
  });
  if (!refResponse.ok) throw new Error(`读取官方 tag 信息失败: HTTP ${refResponse.status}`);
  let target = (await refResponse.json()).object;
  if (target?.type === "tag") {
    const tagUrl = new URL(target.url);
    if (tagUrl.hostname !== "api.github.com") throw new Error(`官方 tag 跳转到了未允许的主机: ${tagUrl.hostname}`);
    const tagResponse = await fetch(tagUrl, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "feishu-local-updater" },
    });
    if (!tagResponse.ok) throw new Error(`读取官方 annotated tag 失败: HTTP ${tagResponse.status}`);
    target = (await tagResponse.json()).object;
  }
  if (target?.type !== "commit" || !/^[0-9a-f]{40}$/.test(target.sha ?? "")) {
    throw new Error("官方 tag 未解析到有效 commit");
  }
  return target.sha;
}

// Downloads and extracts the official tag. The caller stages and commits the
// skills; this function never writes into the plugin directory.
async function downloadUpstream(version) {
  const commit = await resolveTagCommit(version);
  const archiveUrl = `https://github.com/larksuite/cli/archive/refs/tags/v${version}.tar.gz`;
  console.log(`正在从官方 tag v${version} 下载内置 Skills...`);
  const response = await fetch(archiveUrl, { redirect: "follow" });
  if (!response.ok) throw new Error(`下载官方 Skills 失败: HTTP ${response.status}`);
  const finalHost = new URL(response.url).hostname;
  if (!new Set(["github.com", "codeload.github.com"]).has(finalHost)) {
    throw new Error(`官方 Skills 下载跳转到了未允许的主机: ${finalHost}`);
  }

  const tempRoot = mkdtempSync(join(tmpdir(), "feishu-local-update-"));
  const cleanup = () => rmSync(tempRoot, { recursive: true, force: true });
  try {
    const archivePath = join(tempRoot, "larksuite-cli.tar.gz");
    writeFileSync(archivePath, Buffer.from(await response.arrayBuffer()), { mode: 0o600 });
    const tar = resolveCommand("tar");
    if (!tar) throw new Error("未找到 macOS tar，无法解压官方 Skills");
    run(tar, ["-xzf", archivePath, "-C", tempRoot]);

    const sourceDirName = readdirSync(tempRoot, { withFileTypes: true })
      .find((entry) => entry.isDirectory() && entry.name.startsWith("cli-"))?.name;
    if (!sourceDirName) throw new Error("官方 Skills 压缩包结构无效");
    return { root: join(tempRoot, sourceDirName), commit, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

function larkVersion(lark) {
  let result = run(lark, ["version"], { capture: true, allowFailure: true });
  if ((result.status ?? 1) !== 0) result = run(lark, ["--version"], { capture: true, allowFailure: true });
  return (result.stdout ?? result.stderr ?? "unknown").trim().split(/\r?\n/).slice(-1)[0] || "unknown";
}

function getAuthStatus(lark) {
  const result = run(lark, ["auth", "status", "--json", "--verify"], { capture: true, allowFailure: true });
  const parsed = parseJsonLoose(`${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  return { result, parsed, summary: authSummary(parsed) };
}

function doctor({ allowUnauthenticated = false } = {}) {
  let healthy = true;
  try {
    validateSource();
    console.log("[OK] 插件清单与 Skill 结构有效");
  } catch (error) {
    console.error(`[FAIL] ${error.message}`);
    healthy = false;
  }

  const installed = existsSync(join(TARGET_PLUGIN_PATH, ".codex-plugin", "plugin.json"));
  console.log(`${installed ? "[OK]" : "[WARN]"} 个人插件目录: ${TARGET_PLUGIN_PATH}`);

  let marketplaceInstalled = false;
  if (existsSync(PERSONAL_MARKETPLACE_PATH)) {
    try {
      const marketplace = readJson(PERSONAL_MARKETPLACE_PATH);
      marketplaceInstalled = Array.isArray(marketplace.plugins) && marketplace.plugins.some((item) => item?.name === PLUGIN_NAME);
    } catch {
      marketplaceInstalled = false;
    }
  }
  console.log(`${marketplaceInstalled ? "[OK]" : "[WARN]"} 个人 marketplace 注册`);
  reportClaudeStatus({ claude: resolveClaude(resolveCommand), pluginPath: TARGET_PLUGIN_PATH });

  const lark = resolveLarkCommand();
  if (!lark) {
    console.error("[FAIL] 未在 PATH 中找到 lark-cli");
    return allowUnauthenticated ? false : fail("请先运行 install.command");
  }
  console.log(`[OK] lark-cli: ${larkVersion(lark)}`);

  const auth = getAuthStatus(lark);
  if ((auth.result.status ?? 1) === 0 && auth.summary?.identity === "user" && auth.summary.verified) {
    const who = auth.summary.userName ? ` (${auth.summary.userName})` : "";
    const count = auth.summary.scopeCount == null ? "" : `, ${auth.summary.scopeCount} scopes`;
    console.log(`[OK] 飞书用户授权有效: ${auth.summary.identity}${who}${count}`);
  } else {
    console.log("[WARN] 飞书用户授权尚未完成或已失效。运行 setup.command 完成授权。");
    if (!allowUnauthenticated) healthy = false;
  }

  const skillRoot = join(SOURCE_PLUGIN_PATH, "skills");
  for (const skillName of readJson(LOCK_PATH).larkCli.skills) {
    const present = existsSync(join(skillRoot, skillName, "SKILL.md"));
    console.log(`${present ? "[OK]" : "[WARN]"} 官方 Skill: ${skillName}`);
  }

  if (!healthy && !allowUnauthenticated) process.exitCode = 1;
  return healthy;
}

async function prompt(question, defaultAnswer = "") {
  const rl = createInterface({ input, output });
  try {
    return (await rl.question(question)).trim() || defaultAnswer;
  } finally {
    rl.close();
  }
}

async function setup() {
  const lark = resolveLarkCommand();
  if (!lark) fail("未找到 lark-cli。请先运行 install.command。");

  const current = getAuthStatus(lark);
  if ((current.result.status ?? 1) === 0 && current.summary?.identity === "user" && current.summary.verified) {
    console.log("当前 Mac 已有有效的飞书用户授权。");
    const answer = await prompt("是否重新创建应用并授权？[y/N] ", "n");
    if (!/^y(es)?$/i.test(answer)) {
      doctor();
      return;
    }
  }

  console.log("开始为当前 Mac 初始化独立的飞书应用配置。请按终端提示完成浏览器步骤。");
  run(lark, ["config", "init", "--new"]);

  console.log("正在申请 Docs 与 Drive 的最小业务域权限...");
  const authStart = run(
    lark,
    ["auth", "login", "--domain", "docs", "--domain", "drive", "--no-wait", "--json"],
    { capture: true, allowFailure: true },
  );
  const authJson = parseJsonLoose(`${authStart.stdout ?? ""}\n${authStart.stderr ?? ""}`);
  const verificationUrl = findKey(authJson, ["verification_url", "verification_uri_complete", "verification_uri"]);
  const deviceCode = findKey(authJson, ["device_code", "deviceCode"]);
  if ((authStart.status ?? 1) !== 0 || !verificationUrl || !deviceCode) {
    fail("无法启动飞书授权。请运行 doctor.command 检查配置；原始授权响应未输出，以避免泄露 device code。");
  }

  const qrDir = mkdtempSync(join(tmpdir(), "feishu-local-auth-"));
  try {
    const qrFile = "feishu-auth.png";
    const qr = run(lark, ["auth", "qrcode", verificationUrl, "--output", qrFile], {
      cwd: qrDir,
      allowFailure: true,
    });
    console.log(`请打开并完成授权：${verificationUrl}`);
    if ((qr.status ?? 1) === 0) {
      const open = resolveCommand("open");
      if (open) run(open, [join(qrDir, qrFile)], { allowFailure: true });
    }
    await prompt("完成网页授权后按回车继续... ");
    run(lark, ["auth", "login", "--device-code", deviceCode]);
  } finally {
    rmSync(qrDir, { recursive: true, force: true });
  }

  doctor();
  console.log("授权完成。请在新的 ChatGPT/Codex 任务或新的 Claude Code 会话中使用 Feishu Local。");
}

function cachebuster() {
  const now = new Date();
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const manifest = readJson(MANIFEST_PATH);
  const base = String(manifest.version).split("+")[0];
  manifest.version = `${base}+codex.local-${stamp}`;
  writeJsonAtomic(MANIFEST_PATH, manifest, 0o644);
}

function registerClaude(mode) {
  return registerWithClaude({ claude: resolveClaude(resolveCommand), pluginPath: TARGET_PLUGIN_PATH, mode });
}

function hostSummary(codexOk, claudeOk) {
  return `Codex: ${codexOk ? "已注册" : "需按上方提示完成"}；Claude Code: ${claudeOk ? "已注册" : "需按上方提示完成"}。`;
}

async function install() {
  if (process.platform !== "darwin") fail("此安装包只支持 macOS。");
  const { lock } = validateSource();
  installLarkCli(lock);
  const marketplaceName = installIntoPersonalMarketplace();
  const codexOk = tryCodexInstall(marketplaceName);
  const claudeOk = registerClaude("install");
  doctor({ allowUnauthenticated: true });
  console.log(`\n安装完成。${hostSummary(codexOk, claudeOk)}`);
  console.log("下一步运行 setup.command 完成飞书授权（Codex 与 Claude Code 共用），然后重启 ChatGPT，或在 Claude Code 中开启新会话。");
}

async function latestPublishedVersion(lock) {
  const npm = resolveCommand("npm");
  if (!npm) fail("未找到 npm，无法检查更新。");
  const latestResult = run(npm, ["view", lock.larkCli.package, "version", "--json"], {
    capture: true,
    allowFailure: true,
  });
  if ((latestResult.status ?? 1) !== 0) return null;
  const latestValue = parseJsonLoose(latestResult.stdout ?? "");
  const latest = typeof latestValue === "string" ? latestValue : null;
  return latest && SEMVER_RE.test(latest) ? latest : null;
}

async function update() {
  const { lock } = validateSource();
  const latestVersion = await latestPublishedVersion(lock);
  let hosts = "";
  const current = await runUpdate({
    pluginPath: SOURCE_PLUGIN_PATH,
    lock,
    latestVersion,
    confirmUpgrade: async (latest) => {
      const answer = await prompt(`发现 ${lock.larkCli.package} ${latest}，当前锁定 ${lock.larkCli.version}。更新？[y/N] `, "n");
      return /^y(es)?$/i.test(answer);
    },
    fetchUpstream: downloadUpstream,
    installCli: installLarkCli,
    refreshInstall: async () => {
      cachebuster();
      const marketplaceName = installIntoPersonalMarketplace();
      const codexOk = tryCodexInstall(marketplaceName);
      const claudeOk = registerClaude("update");
      hosts = hostSummary(codexOk, claudeOk);
    },
  });
  console.log(`更新完成，当前锁定 ${current.larkCli.package}@${current.larkCli.version}。${hosts}`);
  console.log("请重启 ChatGPT 并开启新任务；Claude Code 中开启新会话（Code 标签页里已开着的会话不会切换到新版本）。");
}

function uninstall() {
  let marketplaceName = "personal";
  if (existsSync(PERSONAL_MARKETPLACE_PATH)) {
    const marketplace = readJson(PERSONAL_MARKETPLACE_PATH);
    marketplaceName = marketplace.name || marketplaceName;
    if (Array.isArray(marketplace.plugins)) {
      marketplace.plugins = marketplace.plugins.filter((item) => item?.name !== PLUGIN_NAME);
      writeJsonAtomic(PERSONAL_MARKETPLACE_PATH, marketplace);
    }
  }

  const codex = resolveCommand("codex");
  if (codex) {
    run(codex, ["plugin", "remove", `${PLUGIN_NAME}@${marketplaceName}`], { allowFailure: true });
  }
  // Claude's marketplace record points at the installed copy, and installs in
  // other scopes still install and update from it, so the copy is deleted only
  // when Claude is known to have no remaining use for it.
  const claudeCleanup = unregisterFromClaude({ claude: resolveClaude(resolveCommand), pluginPath: TARGET_PLUGIN_PATH });
  if (claudeCleanup.keepSource) {
    console.log(`[WARN] 已保留安装副本 ${TARGET_PLUGIN_PATH}。处理完上述 Claude Code 注册后重新运行 uninstall.command 即可删除。`);
  } else {
    rmSync(TARGET_PLUGIN_PATH, { recursive: true, force: true });
  }
  console.log("Feishu Local 插件已从个人 marketplace 移除。");
  console.log("为避免影响其他飞书 Skills，lark-cli 和飞书授权未删除。需要退出本机授权时运行: lark-cli auth logout --json");
  console.log("如需撤销服务端授权，请在飞书授权管理页操作。重启 ChatGPT 或开启新的 Claude Code 会话后生效。");
}

requireSupportedNode();
const command = process.argv[2] ?? "doctor";
try {
  if (command === "install") await install();
  else if (command === "setup") await setup();
  else if (command === "doctor") doctor();
  else if (command === "update") await update();
  else if (command === "uninstall") uninstall();
  else if (command === "validate") {
    validateSource();
    console.log("插件结构验证通过。");
  } else if (command === "overlay") {
    const changed = applyOverlay(join(SOURCE_PLUGIN_PATH, "skills"));
    console.log(changed.length ? `已重新应用本地兼容补丁: ${changed.join(", ")}` : "本地兼容补丁已是最新。");
  } else {
    fail(`未知命令 ${command}`);
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
