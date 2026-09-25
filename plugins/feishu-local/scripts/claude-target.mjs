// Registers the installed plugin copy with Claude Code through the `claude` CLI.
//
// The marketplace points at the installed copy (~/plugins/feishu-local), which
// Codex uses too. Claude Code does not load skills from there: install and
// update copy the plugin into Claude's cache, one directory per manifest
// version, and sessions load that copy. `claude plugin update` refreshes the
// cache only when the version changes, so the installed copy's Claude manifest
// carries a content hash as build metadata (stampClaudeVersion). Every failure
// here is reported as a warning with manual commands; it never undoes or
// blocks the Codex side.

import { constants as fsConstants } from "node:fs";
import { accessSync, existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { baseVersion, CLAUDE_STAMP_PREFIX } from "./checks.mjs";

export const CLAUDE_PLUGIN_NAME = "feishu-local";
export const CLAUDE_MARKETPLACE_NAME = "feishu-local";
export const CLAUDE_PLUGIN_ID = `${CLAUDE_PLUGIN_NAME}@${CLAUDE_MARKETPLACE_NAME}`;
const CLAUDE_TIMEOUT_MS = 120_000;

// `claude` from PATH first; the native installer puts it in ~/.local/bin, which
// the .command wrappers do not add to PATH.
export function resolveClaude(resolveCommand) {
  const onPath = resolveCommand("claude");
  if (onPath) return onPath;
  const nativeInstall = join(homedir(), ".local", "bin", "claude");
  try {
    accessSync(nativeInstall, fsConstants.X_OK);
    return nativeInstall;
  } catch {
    return null;
  }
}

function runClaude(claude, args) {
  const result = spawnSync(claude, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: CLAUDE_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { ok: !result.error && result.status === 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

// Inventory commands must return a JSON array on stdout; anything else means
// the state is unknown, not empty.
function listClaude(claude, args) {
  const result = runClaude(claude, args);
  if (!result.ok) return null;
  try {
    const value = JSON.parse(result.stdout.trim());
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function canonical(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function marketplaceLocation(entry) {
  return entry?.installLocation ?? entry?.path ?? null;
}

// True when `dir` is a marketplace that ships this plugin, e.g. a clone of the
// repository added by hand before the installer managed Claude registration.
function shipsThisPlugin(dir) {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, ".claude-plugin", "marketplace.json"), "utf8"));
    const entry = manifest.plugins?.find((item) => item?.name === CLAUDE_PLUGIN_NAME);
    if (typeof entry?.source !== "string") return false;
    const plugin = JSON.parse(readFileSync(join(dir, entry.source, ".claude-plugin", "plugin.json"), "utf8"));
    return plugin.name === CLAUDE_PLUGIN_NAME;
  } catch {
    return false;
  }
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function manualInstallHint(pluginPath) {
  return [
    "在终端运行：",
    `  claude plugin marketplace add ${shellQuote(pluginPath)} --scope user`,
    `  claude plugin install ${CLAUDE_PLUGIN_ID} --scope user`,
    "或在 Claude Code 会话中运行：",
    `  /plugin marketplace add ${pluginPath}`,
    `  /plugin install ${CLAUDE_PLUGIN_ID}`,
  ].join("\n");
}

function manualUninstallHint() {
  return [
    "如需手动移除，在终端运行：",
    `  claude plugin uninstall ${CLAUDE_PLUGIN_ID} --scope user`,
    `  claude plugin marketplace remove ${CLAUDE_MARKETPLACE_NAME} --scope user`,
  ].join("\n");
}

function readManifestVersion(pluginPath) {
  try {
    return JSON.parse(readFileSync(join(pluginPath, ".claude-plugin", "plugin.json"), "utf8")).version ?? null;
  } catch {
    return null;
  }
}

const HOST_MANIFESTS = new Set([".claude-plugin/plugin.json", ".codex-plugin/plugin.json"]);

// Hash of everything Claude would copy into its cache, apart from the version
// fields that carry build metadata: identical content gives the same hash
// whatever the Codex cachebuster or an earlier stamp wrote.
function contentHash(pluginPath) {
  const hash = createHash("sha256");
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === ".DS_Store") continue;
      const path = join(dir, name);
      const relativePath = prefix ? `${prefix}/${name}` : name;
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        walk(path, relativePath);
        continue;
      }
      let body;
      if (stat.isSymbolicLink()) {
        body = Buffer.from(`symlink:${readlinkSync(path)}`);
      } else if (HOST_MANIFESTS.has(relativePath)) {
        const manifest = JSON.parse(readFileSync(path, "utf8"));
        body = Buffer.from(JSON.stringify({ ...manifest, version: baseVersion(manifest.version) }));
      } else {
        body = readFileSync(path);
      }
      hash.update(`${relativePath}\0${body.length}\0`);
      hash.update(body);
    }
  };
  walk(pluginPath, "");
  return hash.digest("hex").slice(0, 12);
}

// Writes `<base>+claude.<content hash>` into the Claude manifest at
// `pluginPath` and returns it. Claude caches plugins per version, so this is
// what makes changed content reach new Claude sessions.
export function stampClaudeVersion(pluginPath) {
  const manifestPath = join(pluginPath, ".claude-plugin", "plugin.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const version = `${baseVersion(manifest.version)}+${CLAUDE_STAMP_PREFIX}${contentHash(pluginPath)}`;
  if (manifest.version !== version) {
    const temporary = `${manifestPath}.tmp-${process.pid}`;
    writeFileSync(temporary, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`, { mode: 0o644 });
    renameSync(temporary, manifestPath);
  }
  return version;
}

// The copy Claude sessions actually load. Null when Claude reports no cache
// path; otherwise a problem when that copy is missing or older than `version`.
function cacheProblem(entry, version) {
  if (typeof entry?.installPath !== "string" || !version) return null;
  const cached = readManifestVersion(entry.installPath);
  if (cached === version) return null;
  return {
    text: `Claude 缓存副本 ${entry.installPath} 的版本为 ${cached ?? "未知"}，应为 ${version}`,
    command: `claude plugin update ${CLAUDE_PLUGIN_ID} --scope ${entry.scope ?? "user"}`,
  };
}

function duplicateInstalls(plugins) {
  return plugins.filter(
    (item) => typeof item?.id === "string" && item.id.startsWith(`${CLAUDE_PLUGIN_NAME}@`) && item.id !== CLAUDE_PLUGIN_ID && item.enabled !== false,
  );
}

function pointsAt(entry, pluginPath) {
  const location = marketplaceLocation(entry);
  return Boolean(location) && canonical(location) === canonical(pluginPath);
}

function loadErrors(entry) {
  const errors = Array.isArray(entry?.errors) ? entry.errors : [];
  const details = Array.isArray(entry?.errorDetails) ? entry.errorDetails : [];
  return errors.length ? errors.map(String) : details.map((detail) => JSON.stringify(detail));
}

function describeInstall(item) {
  return `${item.id}（${item.scope ?? "unknown"}${item.projectPath ? `: ${item.projectPath}` : ""}）`;
}

// Re-reads Claude's state after registration and lists every way it differs
// from what this run was meant to leave behind.
function verifyRegistration({ claude, pluginPath, expectEnabled, version }) {
  const marketplaces = listClaude(claude, ["plugin", "marketplace", "list", "--json"]);
  const plugins = listClaude(claude, ["plugin", "list", "--json"]);
  if (!marketplaces || !plugins) return { entry: null, plugins: [], problems: [{ text: "无法重新读取 Claude Code 插件状态" }] };
  const problems = [];
  const marketplace = marketplaces.find((item) => item?.name === CLAUDE_MARKETPLACE_NAME);
  if (!marketplace || !pointsAt(marketplace, pluginPath)) {
    problems.push({ text: `marketplace ${CLAUDE_MARKETPLACE_NAME} 未指向安装副本 ${pluginPath}` });
  }
  const entry = plugins.find((item) => item?.id === CLAUDE_PLUGIN_ID && item?.scope === "user");
  if (!entry) {
    problems.push({ text: `user 范围没有 ${CLAUDE_PLUGIN_ID}` });
    return { entry, plugins, problems };
  }
  if (entry.enabled !== expectEnabled) {
    problems.push(
      expectEnabled
        ? { text: "插件未启用", command: `claude plugin enable ${CLAUDE_PLUGIN_ID} --scope user` }
        : { text: "插件的禁用状态被改变", command: `claude plugin disable ${CLAUDE_PLUGIN_ID} --scope user` },
    );
  }
  if (version && entry.version !== version) {
    problems.push({ text: `记录的版本为 ${entry.version ?? "未知"}，应为 ${version}`, command: `claude plugin update ${CLAUDE_PLUGIN_ID} --scope user` });
  } else {
    const stale = cacheProblem(entry, version);
    if (stale) problems.push(stale);
  }
  const errors = loadErrors(entry);
  if (errors.length) problems.push({ text: `加载错误: ${errors.join("; ")}` });
  return { entry, plugins, problems };
}

// mode "install" must leave the plugin enabled; mode "update" keeps the enabled
// state the user chose. Returns true only when Claude's re-read state matches
// that target: marketplace at `pluginPath`, the exact user-scope ID, the
// manifest version in both the record and Claude's cache copy, the expected
// enabled state and no load errors.
export function registerWithClaude({ claude, pluginPath, mode = "install", log = console.log }) {
  if (!claude) {
    log(`[WARN] 未找到 claude CLI，未注册 Claude Code 插件。\n${manualInstallHint(pluginPath)}`);
    return false;
  }

  const marketplaces = listClaude(claude, ["plugin", "marketplace", "list", "--json"]);
  if (!marketplaces) {
    log(`[WARN] 无法读取 Claude Code marketplace 列表，未修改 Claude 配置。\n${manualInstallHint(pluginPath)}`);
    return false;
  }
  const existing = marketplaces.find((item) => item?.name === CLAUDE_MARKETPLACE_NAME);
  const location = marketplaceLocation(existing);
  const pointsHere = Boolean(location) && canonical(location) === canonical(pluginPath);
  if (existing && !pointsHere) {
    if (!location || !shipsThisPlugin(location)) {
      log(`[WARN] Claude Code 已有同名 marketplace ${CLAUDE_MARKETPLACE_NAME}，指向 ${location ?? "未知位置"}，与本插件无关，未做修改。请先处理该 marketplace 后重新运行 install.command。`);
      return false;
    }
    log(`Claude Code marketplace ${CLAUDE_MARKETPLACE_NAME} 原指向 ${location}，改为安装副本 ${pluginPath}。`);
  }
  if (!pointsHere) {
    const added = runClaude(claude, ["plugin", "marketplace", "add", pluginPath, "--scope", "user"]);
    if (!added.ok) {
      log(`[WARN] claude plugin marketplace add 未成功。\n${manualInstallHint(pluginPath)}`);
      return false;
    }
  }

  const plugins = listClaude(claude, ["plugin", "list", "--json"]);
  if (!plugins) {
    log(`[WARN] 无法读取 Claude Code 插件列表。\n${manualInstallHint(pluginPath)}`);
    return false;
  }
  const current = plugins.find((item) => item?.id === CLAUDE_PLUGIN_ID && item?.scope === "user");
  const version = readManifestVersion(pluginPath);
  const expectEnabled = mode === "install" || !current || current.enabled !== false;
  if (!current) {
    const installed = runClaude(claude, ["plugin", "install", CLAUDE_PLUGIN_ID, "--scope", "user"]);
    if (!installed.ok) log("[WARN] claude plugin install 未成功。");
  } else {
    if (current.enabled === false) {
      if (mode === "install") {
        const enabled = runClaude(claude, ["plugin", "enable", CLAUDE_PLUGIN_ID, "--scope", "user"]);
        if (!enabled.ok) log(`[WARN] claude plugin enable ${CLAUDE_PLUGIN_ID} 未成功。`);
      } else {
        log(`[WARN] Claude Code 插件 ${CLAUDE_PLUGIN_ID} 当前为禁用状态，已保持不变。`);
      }
    }
    if (version && current.version !== version) {
      const updated = runClaude(claude, ["plugin", "update", CLAUDE_PLUGIN_ID, "--scope", "user"]);
      if (!updated.ok) log(`[WARN] claude plugin update ${CLAUDE_PLUGIN_ID} 未成功。`);
    }
  }

  const { entry, plugins: after, problems } = verifyRegistration({ claude, pluginPath, expectEnabled, version });
  if (problems.length) {
    const commands = problems.filter((problem) => problem.command).map((problem) => `  ${problem.command}`);
    const hint = entry && commands.length === problems.length ? `手动处理：\n${commands.join("\n")}` : manualInstallHint(pluginPath);
    log(`[WARN] Claude Code 插件 ${CLAUDE_PLUGIN_ID} 未达到预期状态：${problems.map((problem) => problem.text).join("；")}。\n${hint}`);
    return false;
  }
  for (const duplicate of duplicateInstalls(after)) {
    log(`[WARN] Claude Code 中还启用了 ${duplicate.id}，会与 ${CLAUDE_PLUGIN_ID} 提供重复的 Skills。可运行: claude plugin disable ${duplicate.id}`);
  }
  // Installs in other scopes keep their own cached version until updated from
  // their project directory.
  for (const stale of after.filter((item) => item?.id === CLAUDE_PLUGIN_ID && item?.scope !== "user" && item.version !== version)) {
    const where = stale.projectPath ? `在 ${stale.projectPath} 中` : "在对应项目目录中";
    log(`[WARN] ${describeInstall(stale)}仍使用版本 ${stale.version ?? "未知"}。${where}运行: claude plugin update ${CLAUDE_PLUGIN_ID} --scope ${stale.scope}`);
  }
  log(`[OK] Claude Code 插件 ${CLAUDE_PLUGIN_ID} 已注册（${entry.enabled ? "已启用" : "已禁用"}），版本 ${entry.version}；新开的会话生效（已开着的 Code 标签页会话需新开，/reload-plugins 不会切换）。`);
  return true;
}

// Without the CLI, Claude's own marketplace record is the only evidence of
// whether Claude still loads from `pluginPath`. A missing file means Claude
// never registered a marketplace; an unreadable one means the state is unknown.
function claudeRecordsPath(pluginPath) {
  const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const record = join(configDir, "plugins", "known_marketplaces.json");
  if (!existsSync(record)) return false;
  try {
    const known = JSON.parse(readFileSync(record, "utf8"));
    return Object.values(known ?? {}).some((entry) =>
      [entry?.installLocation, entry?.source?.path].some((location) => typeof location === "string" && canonical(location) === canonical(pluginPath)),
    );
  } catch {
    return null;
  }
}

// Other plugins listed in the marketplace catalog inside `pluginPath`. Null
// when the catalog exists but cannot be read.
function otherCatalogPlugins(pluginPath) {
  const catalog = join(pluginPath, ".claude-plugin", "marketplace.json");
  if (!existsSync(catalog)) return [];
  try {
    const manifest = JSON.parse(readFileSync(catalog, "utf8"));
    return (manifest.plugins ?? []).map((item) => item?.name).filter((name) => name !== CLAUDE_PLUGIN_NAME);
  } catch {
    return null;
  }
}

// Removes only what the installer owns: the user-scope plugin, then the
// marketplace whose source is the installed copy once nothing else uses it.
// Returns { keepSource, reason }: keepSource is false only when Claude is known
// to load nothing from `pluginPath`, so the caller may delete the directory.
export function unregisterFromClaude({ claude, pluginPath, log = console.log }) {
  const keep = (reason, hint = manualUninstallHint()) => {
    log(`[WARN] ${reason}。\n${hint}`);
    return { keepSource: true, reason };
  };
  if (!claude) {
    const recorded = claudeRecordsPath(pluginPath);
    if (recorded === false) return { keepSource: false, reason: null };
    return keep(recorded ? `未找到 claude CLI，Claude Code 仍记录着指向 ${pluginPath} 的 marketplace` : "未找到 claude CLI，且无法读取 Claude Code 的 marketplace 记录");
  }
  const marketplaces = listClaude(claude, ["plugin", "marketplace", "list", "--json"]);
  const plugins = listClaude(claude, ["plugin", "list", "--json"]);
  if (!marketplaces || !plugins) return keep("无法读取 Claude Code 插件状态，未修改 Claude 配置");

  const foreign = marketplaces.filter((item) => item?.name !== CLAUDE_MARKETPLACE_NAME && pointsAt(item, pluginPath));
  if (foreign.length) return keep(`Claude Code marketplace ${foreign.map((item) => item.name).join("、")} 也以 ${pluginPath} 为源`);
  const marketplace = marketplaces.find((item) => item?.name === CLAUDE_MARKETPLACE_NAME);
  if (!marketplace) return { keepSource: false, reason: null };
  if (!pointsAt(marketplace, pluginPath)) {
    log(`Claude Code marketplace ${CLAUDE_MARKETPLACE_NAME} 指向 ${marketplaceLocation(marketplace) ?? "未知位置"}，不是本安装副本，保持不变。`);
    return { keepSource: false, reason: null };
  }

  if (plugins.some((item) => item?.id === CLAUDE_PLUGIN_ID && item?.scope === "user")) {
    const removed = runClaude(claude, ["plugin", "uninstall", CLAUDE_PLUGIN_ID, "--scope", "user"]);
    if (!removed.ok) return keep(`claude plugin uninstall ${CLAUDE_PLUGIN_ID} --scope user 未成功`);
    log(`已从 Claude Code 移除 user 范围的 ${CLAUDE_PLUGIN_ID}。`);
  }

  // `marketplace remove` uninstalls every plugin of the marketplace in every
  // scope, so it runs only when nothing else still depends on it.
  const remaining = listClaude(claude, ["plugin", "list", "--json"]);
  if (!remaining) return keep("移除后无法重新读取 Claude Code 插件列表");
  const consumers = remaining.filter((item) => typeof item?.id === "string" && item.id.endsWith(`@${CLAUDE_MARKETPLACE_NAME}`));
  if (consumers.length) {
    return keep(
      `marketplace ${CLAUDE_MARKETPLACE_NAME} 仍被 ${consumers.map(describeInstall).join("、")}使用，保留该 marketplace 与 ${pluginPath}`,
      `如不再需要，先在对应项目中卸载这些插件（例如 claude plugin uninstall <插件> --scope project），再重新运行 uninstall.command。`,
    );
  }
  const catalogOthers = otherCatalogPlugins(pluginPath);
  if (catalogOthers === null) return keep(`无法读取 ${pluginPath} 中的 marketplace 清单，保留该 marketplace 与目录`);
  if (catalogOthers.length) {
    return keep(
      `marketplace ${CLAUDE_MARKETPLACE_NAME} 的清单中还列出了 ${catalogOthers.join("、")}，保留该 marketplace 与 ${pluginPath}`,
      "如不再需要，先移走这些插件条目，再重新运行 uninstall.command。",
    );
  }

  const removedMarketplace = runClaude(claude, ["plugin", "marketplace", "remove", CLAUDE_MARKETPLACE_NAME, "--scope", "user"]);
  const afterRemoval = listClaude(claude, ["plugin", "marketplace", "list", "--json"]);
  if (!removedMarketplace.ok || !afterRemoval || afterRemoval.some((item) => pointsAt(item, pluginPath))) {
    return keep(`未能确认 marketplace ${CLAUDE_MARKETPLACE_NAME} 已移除`);
  }
  log(`已从 Claude Code 移除 ${CLAUDE_PLUGIN_ID} 及其 marketplace。`);
  return { keepSource: false, reason: null };
}

// Read-only status for `doctor`. Never fails the diagnosis.
export function reportClaudeStatus({ claude, pluginPath, log = console.log }) {
  if (!claude) {
    log("[WARN] 未找到 claude CLI，跳过 Claude Code 注册检查");
    return;
  }
  const marketplaces = listClaude(claude, ["plugin", "marketplace", "list", "--json"]);
  const plugins = listClaude(claude, ["plugin", "list", "--json"]);
  if (!marketplaces || !plugins) {
    log("[WARN] 无法读取 Claude Code 插件状态");
    return;
  }
  const marketplace = marketplaces.find((item) => item?.name === CLAUDE_MARKETPLACE_NAME);
  const location = marketplaceLocation(marketplace);
  if (!marketplace) log("[WARN] Claude Code marketplace 未注册，运行 install.command 完成注册");
  else if (location && canonical(location) === canonical(pluginPath)) log(`[OK] Claude Code marketplace: ${location}`);
  else log(`[WARN] Claude Code marketplace 指向 ${location ?? "未知位置"}，不是安装副本 ${pluginPath}`);

  const entry =
    plugins.find((item) => item?.id === CLAUDE_PLUGIN_ID && item?.scope === "user") ?? plugins.find((item) => item?.id === CLAUDE_PLUGIN_ID);
  const errors = loadErrors(entry);
  const version = readManifestVersion(pluginPath);
  const stale = entry && version && entry.version !== version
    ? { text: `Claude 记录的版本为 ${entry.version ?? "未知"}，安装副本为 ${version}`, command: `claude plugin update ${CLAUDE_PLUGIN_ID} --scope ${entry.scope ?? "user"}` }
    : cacheProblem(entry, version);
  if (!entry) log(`[WARN] Claude Code 插件 ${CLAUDE_PLUGIN_ID} 未安装`);
  else if (errors.length) log(`[WARN] Claude Code 插件 ${CLAUDE_PLUGIN_ID} 加载错误: ${errors.join("; ")}`);
  else if (entry.enabled === false) log(`[WARN] Claude Code 插件 ${CLAUDE_PLUGIN_ID} 已禁用`);
  else if (stale) log(`[WARN] Claude Code 会话仍在使用旧内容：${stale.text}。运行 install.command，或: ${stale.command}`);
  else log(`[OK] Claude Code 插件: ${CLAUDE_PLUGIN_ID} (${entry.scope ?? "unknown"})`);
  for (const duplicate of duplicateInstalls(plugins)) {
    log(`[WARN] 发现重复启用的插件 ${duplicate.id}`);
  }
  if (existsSync(pluginPath) && !existsSync(join(pluginPath, ".claude-plugin", "plugin.json"))) {
    log("[WARN] 安装副本缺少 .claude-plugin/plugin.json");
  }
}
