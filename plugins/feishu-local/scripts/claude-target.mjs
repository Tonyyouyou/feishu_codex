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
import { accessSync, existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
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

// Real path of `path`, resolving symlinks in its nearest existing ancestor
// when the path itself does not exist.
function canonical(path) {
  const missing = [];
  let current = resolve(path);
  for (;;) {
    try {
      return join(realpathSync(current), ...missing);
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      missing.unshift(basename(current));
      current = parent;
    }
  }
}

function entryId(path) {
  try {
    const stat = lstatSync(path);
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return null;
  }
}

const MAX_LINKS = 40;

// Whether resolving `path` uses the directory entry `targetId`. The path is
// joined lexically, as Claude builds it, then resolved one component at a time
// the way the kernel does, so link nodes on the way and the components of
// their targets count, not only the final directory. Entries are compared by
// lstat identity, which also matches case and firmlink aliases. False when a
// component is missing (nothing below it resolves); null when the links loop
// or a component cannot be read.
function resolvesThrough(path, targetId) {
  const parents = ["/"];
  const pending = resolve(path).split("/").filter(Boolean);
  let links = 0;
  while (pending.length) {
    const name = pending.shift();
    if (name === ".") continue;
    if (name === "..") {
      if (parents.length > 1) parents.pop();
      continue;
    }
    const entry = join(parents.at(-1), name);
    let stat;
    try {
      stat = lstatSync(entry);
    } catch (error) {
      return error?.code === "ENOENT" || error?.code === "ENOTDIR" ? false : null;
    }
    if (`${stat.dev}:${stat.ino}` === targetId) return true;
    if (!stat.isSymbolicLink()) {
      parents.push(entry);
      continue;
    }
    links += 1;
    if (links > MAX_LINKS) return null;
    let target;
    try {
      target = readlinkSync(entry);
    } catch {
      return null;
    }
    if (isAbsolute(target)) parents.splice(1);
    pending.unshift(...target.split("/").filter(Boolean));
  }
  return false;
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

// The root under which Claude keeps its plugin records and files, as the CLI
// resolves it (checked with 2.1.281). CLAUDE_CODE_PLUGIN_CACHE_DIR wins when
// set, with "~" expanded to HOME; otherwise <CLAUDE_CONFIG_DIR>/plugins, where
// CLAUDE_CONFIG_DIR is taken literally (no "~" expansion), or
// HOME/.claude/plugins. A relative value resolves from the current directory
// and is not `exact`: each Claude process resolves it from its own directory.
// `variable` and `raw` name the setting that decided the root.
function pluginsRoot() {
  const cache = process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR;
  if (cache) {
    const variable = "CLAUDE_CODE_PLUGIN_CACHE_DIR";
    if (cache === "~" || cache.startsWith("~/")) return { path: join(homedir(), cache.slice(1)), exact: true, variable, raw: cache };
    return { path: resolve(cache), exact: isAbsolute(cache), variable, raw: cache };
  }
  const config = process.env.CLAUDE_CONFIG_DIR;
  if (!config) return { path: join(homedir(), ".claude", "plugins"), exact: true, variable: null, raw: null };
  return { path: join(resolve(config), "plugins"), exact: isAbsolute(config), variable: "CLAUDE_CONFIG_DIR", raw: config };
}

// One of Claude's plugin record files. Only a confirmed absence (ENOENT) under
// an exact root is "missing"; under a relative root another Claude process may
// keep the file elsewhere. Any other failure, such as an unsearchable
// directory (EACCES), which existsSync would also report as absent, or
// malformed JSON, is "unreadable".
function readPluginRecord(name) {
  const root = pluginsRoot();
  const path = join(root.path, name);
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return { path, state: error?.code === "ENOENT" && root.exact ? "missing" : "unreadable", value: null };
  }
  try {
    return { path, state: "ok", value: JSON.parse(text) };
  } catch {
    return { path, state: "unreadable", value: null };
  }
}

// Whether Claude records a user-scope install of this plugin; null when unknown.
function recordedUserInstall() {
  const installed = readPluginRecord("installed_plugins.json");
  if (installed.state === "missing") return false;
  if (installed.state === "unreadable") return null;
  const entries = installed.value?.plugins?.[CLAUDE_PLUGIN_ID];
  return Array.isArray(entries) && entries.some((item) => item?.scope === "user");
}

// Manual registration steps for when the CLI is missing or failed. `plugin
// install` also enables a disabled user install but never refreshes an
// existing one; `plugin update` refreshes Claude's cache copy. So install mode
// runs both, while update mode (which keeps a disabled install disabled) runs
// install only when Claude records no user install.
function manualInstallHint(pluginPath, { mode = "install", installed = null } = {}) {
  const add = `claude plugin marketplace add ${shellQuote(pluginPath)} --scope user`;
  const install = `claude plugin install ${CLAUDE_PLUGIN_ID} --scope user`;
  const update = `claude plugin update ${CLAUDE_PLUGIN_ID} --scope user`;
  let steps;
  if (mode === "install") steps = [add, install, update];
  else if (installed === false) steps = [add, install];
  else steps = [add, update];
  const lines = ["在终端依次运行：", ...steps.map((step) => `  ${step}`)];
  if (mode !== "install" && installed === null) lines.push(`如果提示插件尚未安装，再运行：\n  ${install}`);
  lines.push("或在 Claude Code 终端会话中：", `  /plugin marketplace add ${pluginPath}`);
  if (steps.includes(install)) lines.push(`  /plugin install ${CLAUDE_PLUGIN_ID}（选择 user 范围）`);
  if (steps.includes(update)) lines.push("  已安装时，在 /plugin 的 Installed 标签页选中 feishu-local，选择 Update now");
  return lines.join("\n");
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
    log(`[WARN] 未找到 claude CLI，未注册 Claude Code 插件。\n${manualInstallHint(pluginPath, { mode, installed: recordedUserInstall() })}`);
    return false;
  }

  const marketplaces = listClaude(claude, ["plugin", "marketplace", "list", "--json"]);
  if (!marketplaces) {
    log(`[WARN] 无法读取 Claude Code marketplace 列表，未修改 Claude 配置。\n${manualInstallHint(pluginPath, { mode, installed: recordedUserInstall() })}`);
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
    // Re-pointing replaces that marketplace's catalog, so every other plugin
    // it lists or has installed would lose its marketplace.
    const others = otherCatalogPlugins(location);
    const inventory = listClaude(claude, ["plugin", "list", "--json"]);
    const consumers = (inventory ?? []).filter(
      (item) => typeof item?.id === "string" && item.id.endsWith(`@${CLAUDE_MARKETPLACE_NAME}`) && item.id !== CLAUDE_PLUGIN_ID,
    );
    const listedOnly = (others ?? []).filter((name) => !consumers.some((item) => item.id === `${name}@${CLAUDE_MARKETPLACE_NAME}`));
    if (others === null || !inventory || others.length || consumers.length) {
      const what = others === null || !inventory ? "无法确认其中是否还有其他插件" : `其中还有 ${[...consumers.map(describeInstall), ...listedOnly].join("、")}`;
      log(`[WARN] Claude Code marketplace ${CLAUDE_MARKETPLACE_NAME} 指向 ${location}，${what}；改指向安装副本会让它们失效，未做修改。如不再需要这些插件，先卸载或移走它们后重新运行 install.command。`);
      return false;
    }
    log(`Claude Code marketplace ${CLAUDE_MARKETPLACE_NAME} 原指向 ${location}，改为安装副本 ${pluginPath}。`);
  }
  if (!pointsHere) {
    const added = runClaude(claude, ["plugin", "marketplace", "add", pluginPath, "--scope", "user"]);
    if (!added.ok) {
      log(`[WARN] claude plugin marketplace add 未成功。\n${manualInstallHint(pluginPath, { mode, installed: recordedUserInstall() })}`);
      return false;
    }
  }

  const plugins = listClaude(claude, ["plugin", "list", "--json"]);
  if (!plugins) {
    log(`[WARN] 无法读取 Claude Code 插件列表。\n${manualInstallHint(pluginPath, { mode, installed: recordedUserInstall() })}`);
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
    const hint =
      entry && commands.length === problems.length
        ? `手动处理：\n${commands.join("\n")}`
        : manualInstallHint(pluginPath, { mode, installed: entry ? true : recordedUserInstall() });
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

// Marketplaces as { name, location, local }, from a CLI inventory entry or a
// known_marketplaces.json record.
function marketplaceRecord(entry) {
  const kind = typeof entry?.source === "string" ? entry.source : entry?.source?.source;
  return {
    name: entry?.name,
    location: marketplaceLocation(entry) ?? entry?.source?.path ?? null,
    local: kind === "directory" || kind === "file",
  };
}

// Without the CLI, Claude's own record is the only inventory. `list` is empty
// when Claude never registered a marketplace and null when the record cannot
// be read.
function recordedMarketplaces() {
  const known = readPluginRecord("known_marketplaces.json");
  if (known.state === "missing") return { path: known.path, list: [] };
  if (known.state === "unreadable" || typeof known.value !== "object" || known.value === null) return { path: known.path, list: null };
  return { path: known.path, list: Object.entries(known.value).map(([name, entry]) => marketplaceRecord({ ...entry, name })) };
}

const MAX_TREE_ENTRIES = 20000;

// Whether anything a local plugin directory contains uses the entry
// `targetId`: the entry itself inside the tree (the directory is its
// ancestor), or a link anywhere in the tree, checked with resolvesThrough
// before the directory it reaches is walked in turn. Directories are visited
// once by physical identity; `.git` is skipped. Null when part of the tree
// cannot be read, a link cannot be resolved, or the tree has more than
// MAX_TREE_ENTRIES entries.
function treeReaches(path, targetId) {
  const visited = new Set();
  const pending = [path];
  let entries = 0;
  while (pending.length) {
    const dir = pending.pop();
    let stat;
    try {
      stat = statSync(dir);
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR") continue;
      return null;
    }
    if (!stat.isDirectory()) continue;
    const key = `${stat.dev}:${stat.ino}`;
    if (visited.has(key)) continue;
    visited.add(key);
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return null;
    }
    for (const name of names) {
      if (name === ".git") continue;
      entries += 1;
      if (entries > MAX_TREE_ENTRIES) return null;
      const child = join(dir, name);
      let childStat;
      try {
        childStat = lstatSync(child);
      } catch {
        return null;
      }
      if (`${childStat.dev}:${childStat.ino}` === targetId) return true;
      if (childStat.isSymbolicLink()) {
        const hit = resolvesThrough(child, targetId);
        if (hit !== false) return hit;
        pending.push(child);
      } else if (childStat.isDirectory()) {
        pending.push(child);
      }
    }
  }
  return false;
}

// Plugin sources Claude fetches into its own cache; nothing is loaded from a
// local path after installation.
const FETCHED_SOURCES = new Set(["github", "url", "git-subdir", "npm", "archive"]);

// The local directory a catalog entry loads, following Claude's rules: "." and
// "./…" resolve from the marketplace root (metadata.pluginRoot does not apply),
// a bare name resolves under a relative metadata.pluginRoot. Returns { path },
// {} for a fetched source, or { unknown } when it cannot be decided statically:
// command sources (Claude reruns the command every session and loads link
// mode output in place; the installer never runs it), and forms Claude 2.1.281
// rejects but an older version may have installed.
function entrySource(source, root, pluginRoot) {
  if (typeof source === "string") {
    const parts = source.split("/");
    if (source === "." || (source.startsWith("./") && !parts.includes("..") && !source.includes("\\"))) {
      return { path: resolve(root, source) };
    }
    const bare = parts.length === 1 && source !== "" && source !== ".." && !source.includes("\\");
    const rootUsable = typeof pluginRoot === "string" && !isAbsolute(pluginRoot) && !pluginRoot.split("/").includes("..");
    if (bare && rootUsable) return { path: resolve(root, pluginRoot, source) };
    return { unknown: `无法解析的 source “${source}”` };
  }
  if (FETCHED_SOURCES.has(source?.source)) return {};
  if (source?.source === "command") return { unknown: "command 来源，需运行命令才能知道目录" };
  return { unknown: "无法识别的 source" };
}

// A marketplace's catalog file and entries, or null when it cannot be read.
function readCatalog(location) {
  let path = join(location, ".claude-plugin", "marketplace.json");
  let root = location;
  if (location.endsWith(".json")) {
    path = location;
    root = dirname(location);
    if (basename(root) === ".claude-plugin") root = dirname(root);
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  const plugins = Array.isArray(manifest?.plugins) ? manifest.plugins : [];
  return {
    path,
    entries: plugins.map((plugin) => ({ name: plugin?.name, ...entrySource(plugin?.source, root, manifest?.metadata?.pluginRoot) })),
  };
}

// What deleting `pluginPath` would break: a marketplace whose location or
// catalog file resolves through it, or a catalog entry whose local plugin
// directory resolves through it or contains anything that does. Entries that
// cannot be decided statically, unreadable catalogs of local marketplaces,
// unresolvable paths and plugin directories that cannot be read completely
// are reported as unknown.
function sourceDependents(marketplaces, pluginPath) {
  const dependents = [];
  const unknown = [];
  const copyId = entryId(pluginPath);
  if (!copyId) return { dependents, unknown };
  const check = (path, label) => {
    const hit = resolvesThrough(path, copyId);
    if (hit === null) unknown.push(`${label}（路径无法解析）`);
    else if (hit) dependents.push(label);
    return hit;
  };
  for (const { name, location, local } of marketplaces) {
    if (!location) {
      if (local) unknown.push(`marketplace ${name}（记录中没有位置）`);
      continue;
    }
    if (check(location, `marketplace ${name}`) !== false) continue;
    // A marketplace whose directory is gone cannot resolve anything.
    if (!existsSync(location)) continue;
    const catalog = readCatalog(location);
    if (!catalog) {
      if (local) unknown.push(`marketplace ${name}（清单无法读取）`);
      continue;
    }
    if (check(catalog.path, `marketplace ${name}`) !== false) continue;
    for (const entry of catalog.entries) {
      const label = `${entry.name}@${name}`;
      if (entry.unknown) unknown.push(`${label}（${entry.unknown}）`);
      else if (entry.path && check(entry.path, label) === false) {
        const inside = treeReaches(entry.path, copyId);
        if (inside === null) unknown.push(`${label}（插件目录内容无法完整检查）`);
        else if (inside) dependents.push(label);
      }
    }
  }
  return { dependents, unknown };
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

// Removes what the installer owns: the user-scope plugin, then the
// marketplace whose source is the installed copy once nothing else uses it.
// Deleting the directory is decided separately, from every marketplace that
// could still load from it. Returns { keepSource, reason }: keepSource is false
// only when Claude is known to load nothing from `pluginPath`. When something
// is kept, the advice is to fix the cause and rerun uninstall.command, so the
// same checks decide again; it never suggests `marketplace remove`, which
// would also uninstall the marketplace's plugins in every scope.
export function unregisterFromClaude({ claude, pluginPath, log = console.log }) {
  const keep = (reason, fix = "") => {
    log(`[WARN] ${reason}。\n${fix}${fix ? "然后" : ""}重新运行 uninstall.command，由安装器再次检查是否还有 Claude Code 注册在使用 ${pluginPath}。`);
    return { keepSource: true, reason };
  };
  // With a relative plugins root, records found or missing here say nothing
  // about Claude started from another directory, so the copy is never deleted.
  const root = pluginsRoot();
  const rootFix = root.exact ? "" : `把 ${root.variable} 设为原配置位置的绝对路径，`;
  const settle = (result) => {
    if (result.keepSource || root.exact) return result;
    return keep(
      `Claude Code 的插件记录位置由相对路径 ${root.variable}=${root.raw} 决定，会随启动 Claude Code 时的工作目录变化，无法确认其他工作目录中的 Claude Code 是否仍在使用 ${pluginPath}`,
      rootFix,
    );
  };
  const decideSource = (marketplaces, offline) => {
    const { dependents, unknown } = sourceDependents(marketplaces, pluginPath);
    const cliFix = offline ? "把 claude 加入 PATH（或安装 Claude Code CLI），" : "";
    if (dependents.length) {
      return keep(
        offline
          ? `未找到 claude CLI，Claude Code 仍记录着指向 ${pluginPath} 的 ${dependents.join("、")}`
          : `${dependents.join("、")} 仍以 ${pluginPath} 中的目录为插件源，保留该目录`,
        cliFix || "如不再需要，先移除这些插件或 marketplace，",
      );
    }
    if (unknown.length) {
      return keep(`无法确认 ${unknown.join("、")}是否使用 ${pluginPath}`, cliFix || "如不再需要，先移除或修正这些插件条目或 marketplace，");
    }
    return { keepSource: false, reason: null };
  };

  if (!claude) {
    const recorded = recordedMarketplaces();
    if (!recorded.list) return keep(`未找到 claude CLI，且无法读取 Claude Code 的 marketplace 记录 ${recorded.path}`, `${rootFix}把 claude 加入 PATH（或安装 Claude Code CLI），`);
    return settle(decideSource(recorded.list, true));
  }

  const readFix = "确认 `claude plugin list --json` 与 `claude plugin marketplace list --json` 能正常运行，";
  const marketplaces = listClaude(claude, ["plugin", "marketplace", "list", "--json"]);
  const plugins = listClaude(claude, ["plugin", "list", "--json"]);
  if (!marketplaces || !plugins) return keep("无法读取 Claude Code 插件状态，未修改 Claude 配置", readFix);

  const own = marketplaces.find((item) => item?.name === CLAUDE_MARKETPLACE_NAME);
  if (own && !pointsAt(own, pluginPath)) {
    log(`Claude Code marketplace ${CLAUDE_MARKETPLACE_NAME} 指向 ${marketplaceLocation(own) ?? "未知位置"}，不是本安装副本，保持不变。`);
    return settle(decideSource(marketplaces.map(marketplaceRecord), false));
  }
  if (!own) return settle(decideSource(marketplaces.map(marketplaceRecord), false));

  if (plugins.some((item) => item?.id === CLAUDE_PLUGIN_ID && item?.scope === "user")) {
    const removed = runClaude(claude, ["plugin", "uninstall", CLAUDE_PLUGIN_ID, "--scope", "user"]);
    if (!removed.ok) {
      return keep(
        `claude plugin uninstall ${CLAUDE_PLUGIN_ID} --scope user 未成功`,
        `可手动运行 claude plugin uninstall ${CLAUDE_PLUGIN_ID} --scope user（只移除 user 范围的安装），`,
      );
    }
    log(`已从 Claude Code 移除 user 范围的 ${CLAUDE_PLUGIN_ID}。`);
  }

  // `marketplace remove` uninstalls every plugin of the marketplace in every
  // scope, so it runs only when nothing else still depends on it.
  const remaining = listClaude(claude, ["plugin", "list", "--json"]);
  if (!remaining) return keep("移除后无法重新读取 Claude Code 插件列表", readFix);
  const consumers = remaining.filter((item) => typeof item?.id === "string" && item.id.endsWith(`@${CLAUDE_MARKETPLACE_NAME}`));
  if (consumers.length) {
    return keep(
      `marketplace ${CLAUDE_MARKETPLACE_NAME} 仍被 ${consumers.map(describeInstall).join("、")}使用，保留该 marketplace 与 ${pluginPath}`,
      "如不再需要，先在对应项目中卸载这些插件（例如 claude plugin uninstall <插件> --scope project），",
    );
  }
  const catalogOthers = otherCatalogPlugins(pluginPath);
  if (catalogOthers === null) return keep(`无法读取 ${pluginPath} 中的 marketplace 清单，保留该 marketplace 与目录`, "修复该清单后，");
  if (catalogOthers.length) {
    return keep(
      `marketplace ${CLAUDE_MARKETPLACE_NAME} 的清单中还列出了 ${catalogOthers.join("、")}，保留该 marketplace 与 ${pluginPath}`,
      "如不再需要，先移走这些插件条目，",
    );
  }

  const removedMarketplace = runClaude(claude, ["plugin", "marketplace", "remove", CLAUDE_MARKETPLACE_NAME, "--scope", "user"]);
  const afterRemoval = listClaude(claude, ["plugin", "marketplace", "list", "--json"]);
  if (!removedMarketplace.ok || !afterRemoval || afterRemoval.some((item) => item?.name === CLAUDE_MARKETPLACE_NAME)) {
    return keep(`未能确认 marketplace ${CLAUDE_MARKETPLACE_NAME} 已移除`);
  }
  log(`已从 Claude Code 移除 ${CLAUDE_PLUGIN_ID} 及其 marketplace。`);
  return settle(decideSource(afterRemoval.map(marketplaceRecord), false));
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
