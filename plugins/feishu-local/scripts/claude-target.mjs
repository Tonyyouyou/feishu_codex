// Registers the installed plugin copy with Claude Code through the `claude` CLI.
//
// Claude loads a plugin from a directory marketplace in place, so the
// marketplace must point at the installed copy (~/plugins/feishu-local), which
// Codex uses too. Refreshing that copy is enough for new Claude sessions to see
// updated skills. Every failure here is reported as a warning with manual
// commands; it never undoes or blocks the Codex side.

import { constants as fsConstants } from "node:fs";
import { accessSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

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

function duplicateInstalls(plugins) {
  return plugins.filter(
    (item) => typeof item?.id === "string" && item.id.startsWith(`${CLAUDE_PLUGIN_NAME}@`) && item.id !== CLAUDE_PLUGIN_ID && item.enabled !== false,
  );
}

// mode "install" enables a disabled registration; mode "update" keeps it as the
// user left it. Returns true when the plugin is registered from `pluginPath`.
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
  if (!current) {
    const installed = runClaude(claude, ["plugin", "install", CLAUDE_PLUGIN_ID, "--scope", "user"]);
    if (!installed.ok) {
      log(`[WARN] claude plugin install 未成功。\n${manualInstallHint(pluginPath)}`);
      return false;
    }
  } else {
    if (current.enabled === false) {
      if (mode === "install") {
        const enabled = runClaude(claude, ["plugin", "enable", CLAUDE_PLUGIN_ID, "--scope", "user"]);
        if (!enabled.ok) log(`[WARN] 无法启用 ${CLAUDE_PLUGIN_ID}，请运行: claude plugin enable ${CLAUDE_PLUGIN_ID} --scope user`);
      } else {
        log(`[WARN] Claude Code 插件 ${CLAUDE_PLUGIN_ID} 当前为禁用状态，已保持不变。`);
      }
    }
    const version = readManifestVersion(pluginPath);
    if (version && current.version !== version) {
      const updated = runClaude(claude, ["plugin", "update", CLAUDE_PLUGIN_ID, "--scope", "user"]);
      if (!updated.ok) log(`[WARN] 未能刷新 Claude Code 记录的插件版本，请运行: claude plugin update ${CLAUDE_PLUGIN_ID} --scope user`);
    }
  }

  const after = listClaude(claude, ["plugin", "list", "--json"]);
  const registered = after?.find((item) => item?.id === CLAUDE_PLUGIN_ID && item?.scope === "user");
  if (!registered) {
    log(`[WARN] 未能确认 Claude Code 插件注册结果。\n${manualInstallHint(pluginPath)}`);
    return false;
  }
  for (const duplicate of duplicateInstalls(after)) {
    log(`[WARN] Claude Code 中还启用了 ${duplicate.id}，会与 ${CLAUDE_PLUGIN_ID} 提供重复的 Skills。可运行: claude plugin disable ${duplicate.id}`);
  }
  log(`[OK] Claude Code 插件 ${CLAUDE_PLUGIN_ID} 已注册（${registered.enabled === false ? "已禁用" : "已启用"}），从 ${pluginPath} 加载；新会话或 /reload-plugins 后生效。`);
  return true;
}

// Removes only what the installer owns: the user-scope plugin and the
// marketplace whose source is the installed copy.
export function unregisterFromClaude({ claude, pluginPath, log = console.log }) {
  if (!claude) {
    log(`未找到 claude CLI，跳过 Claude Code 清理。若曾在 Claude Code 中安装本插件：\n${manualUninstallHint()}`);
    return false;
  }
  const marketplaces = listClaude(claude, ["plugin", "marketplace", "list", "--json"]);
  const plugins = listClaude(claude, ["plugin", "list", "--json"]);
  if (!marketplaces || !plugins) {
    log(`[WARN] 无法读取 Claude Code 插件状态，未修改 Claude 配置。\n${manualUninstallHint()}`);
    return false;
  }
  const marketplace = marketplaces.find((item) => item?.name === CLAUDE_MARKETPLACE_NAME);
  const location = marketplaceLocation(marketplace);
  if (!marketplace) return true;
  if (!location || canonical(location) !== canonical(pluginPath)) {
    log(`Claude Code marketplace ${CLAUDE_MARKETPLACE_NAME} 指向 ${location ?? "未知位置"}，不是本安装副本，保持不变。`);
    return true;
  }

  let clean = true;
  if (plugins.some((item) => item?.id === CLAUDE_PLUGIN_ID && item?.scope === "user")) {
    const removed = runClaude(claude, ["plugin", "uninstall", CLAUDE_PLUGIN_ID, "--scope", "user"]);
    if (!removed.ok) clean = false;
  }
  const otherScopes = plugins.filter((item) => item?.id === CLAUDE_PLUGIN_ID && item?.scope !== "user");
  if (otherScopes.length) {
    log(`[WARN] ${CLAUDE_PLUGIN_ID} 还安装在 ${otherScopes.map((item) => item.scope).join("、")} 范围，保留 marketplace ${CLAUDE_MARKETPLACE_NAME}。`);
    return false;
  }
  if (clean) {
    const removedMarketplace = runClaude(claude, ["plugin", "marketplace", "remove", CLAUDE_MARKETPLACE_NAME, "--scope", "user"]);
    if (!removedMarketplace.ok) clean = false;
  }
  if (!clean) {
    log(`[WARN] Claude Code 清理未完成。\n${manualUninstallHint()}`);
    return false;
  }
  log(`已从 Claude Code 移除 ${CLAUDE_PLUGIN_ID} 及其 marketplace。`);
  return true;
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

  const entry = plugins.find((item) => item?.id === CLAUDE_PLUGIN_ID);
  if (!entry) log(`[WARN] Claude Code 插件 ${CLAUDE_PLUGIN_ID} 未安装`);
  else if (entry.enabled === false) log(`[WARN] Claude Code 插件 ${CLAUDE_PLUGIN_ID} 已禁用`);
  else log(`[OK] Claude Code 插件: ${CLAUDE_PLUGIN_ID} (${entry.scope ?? "unknown"})`);
  for (const duplicate of duplicateInstalls(plugins)) {
    log(`[WARN] 发现重复启用的插件 ${duplicate.id}`);
  }
  if (existsSync(pluginPath) && !existsSync(join(pluginPath, ".claude-plugin", "plugin.json"))) {
    log("[WARN] 安装副本缺少 .claude-plugin/plugin.json");
  }
}
