#!/usr/bin/env node

// Repository-level checks that need more than the plugin directory: the
// repository marketplace, manifest consistency across Codex and Claude,
// Markdown links in both the repository layout and a plugin-only copy, and
// the README's Claude Code documentation.

import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkClaudeManifest, checkMarketplace, PLUGIN_NAME } from "../plugins/feishu-local/scripts/checks.mjs";

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LINK_EXCEPTIONS_FILE = "scripts/link-exceptions.json";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function checkRepoManifests(root) {
  const pluginPath = join(root, "plugins", PLUGIN_NAME);
  const codexManifestPath = join(pluginPath, ".codex-plugin", "plugin.json");
  if (!existsSync(codexManifestPath)) return ["缺少 plugins/feishu-local/.codex-plugin/plugin.json"];
  const codexManifest = readJson(codexManifestPath);
  const errors = [];

  const repoMarketplace = checkMarketplace(root, "仓库根 .claude-plugin/marketplace.json");
  errors.push(...repoMarketplace.errors);
  if (repoMarketplace.pluginDir && resolve(repoMarketplace.pluginDir) !== resolve(pluginPath)) {
    errors.push("仓库根 marketplace 的 feishu-local 条目应指向 ./plugins/feishu-local");
  }

  const pluginMarketplace = checkMarketplace(pluginPath, "插件目录 .claude-plugin/marketplace.json");
  errors.push(...pluginMarketplace.errors);
  if (pluginMarketplace.pluginDir && resolve(pluginMarketplace.pluginDir) !== resolve(pluginPath)) {
    errors.push("插件目录 marketplace 的 feishu-local 条目应以 ./ 指向插件自身");
  }

  errors.push(...checkClaudeManifest(pluginPath, codexManifest));
  if (codexManifest.name !== PLUGIN_NAME) errors.push(`Codex 清单的 name 应为 ${PLUGIN_NAME}`);
  return errors;
}

function markdownFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...markdownFiles(path));
    else if (entry.name.endsWith(".md")) files.push(path);
  }
  return files;
}

// Relative Markdown link targets outside code spans and fenced code blocks.
function relativeLinks(text) {
  const prose = text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "``");
  const targets = [];
  for (const match of prose.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = match[1];
    if (/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(target)) continue;
    const path = target.split("#")[0];
    if (path) targets.push(path);
  }
  return targets;
}

export function findBrokenLinks(skillsRoot) {
  const broken = new Map();
  for (const file of markdownFiles(skillsRoot)) {
    for (const target of relativeLinks(readFileSync(file, "utf8"))) {
      let exists = true;
      try {
        statSync(resolve(dirname(file), decodeURI(target)));
      } catch {
        exists = false;
      }
      if (exists) continue;
      const key = `${relative(skillsRoot, file)}\u0000${target}`;
      broken.set(key, (broken.get(key) ?? 0) + 1);
    }
  }
  return [...broken].map(([key, count]) => {
    const [source, target] = key.split("\u0000");
    return { source, target, count };
  });
}

export function checkLinks(skillsRoot, exceptions, label) {
  const errors = [];
  const expected = new Map(exceptions.map((item) => [`${item.source}\u0000${item.target}`, item]));
  for (const item of exceptions) {
    if (!item.reason) errors.push(`${label}: 链接例外 ${item.source} -> ${item.target} 缺少原因`);
  }
  const seen = new Set();
  for (const link of findBrokenLinks(skillsRoot)) {
    const key = `${link.source}\u0000${link.target}`;
    const exception = expected.get(key);
    seen.add(key);
    if (!exception) errors.push(`${label}: 断链 ${link.source} -> ${link.target}`);
    else if (exception.count !== link.count) {
      errors.push(`${label}: ${link.source} -> ${link.target} 出现 ${link.count} 次，例外清单记录 ${exception.count} 次`);
    }
  }
  for (const [key, item] of expected) {
    if (!seen.has(key)) errors.push(`${label}: 链接例外 ${item.source} -> ${item.target} 已不再断开，请从例外清单删除`);
  }
  return errors;
}

// Links must resolve both inside the repository and in a copy that contains
// only the plugin directory, which is what install.command deploys.
export function checkLinksInBothLayouts(root, exceptions = readJson(join(root, LINK_EXCEPTIONS_FILE))) {
  const pluginPath = join(root, "plugins", PLUGIN_NAME);
  const errors = checkLinks(join(pluginPath, "skills"), exceptions, "仓库布局");
  const copyRoot = mkdtempSync(join(tmpdir(), "feishu local links "));
  try {
    const copy = join(copyRoot, PLUGIN_NAME);
    cpSync(pluginPath, copy, { recursive: true });
    errors.push(...checkLinks(join(copy, "skills"), exceptions, "插件单独复制布局"));
  } finally {
    rmSync(copyRoot, { recursive: true, force: true });
  }
  return errors;
}

const README_REQUIRED = [
  ["Claude Code 章节", /^## Claude Code$/m],
  ["一次安装两侧注册", /install\.command` 一次完成两侧安装/],
  ["共用授权", /两侧共用/],
  ["手动安装命令", /claude plugin install feishu-local@feishu-local --scope user/],
  ["手动刷新缓存命令", /claude plugin update feishu-local@feishu-local --scope user/],
  ["无 CLI 卸载时重新运行", /在 `claude` 可用后重新运行 `uninstall\.command`/],
  ["卸载按 Claude 规则解析插件源", /只有不带 `\/` 的名字才解析到 `metadata\.pluginRoot` 下/],
  ["command 来源按无法确认处理", /`command` 来源的插件要运行命令才知道目录，卸载不会运行它/],
  ["卸载检查插件目录内容", /本地插件目录里的内容也要检查/],
  ["自定义 Claude 插件目录", /设置了 `CLAUDE_CODE_PLUGIN_CACHE_DIR` 时是该变量指定的目录/],
  ["记录读取失败按无法确认处理", /只有确认记录文件不存在时才视为没有记录/],
  ["相对配置目录时保留安装副本", /这两个变量是相对路径时，每个 Claude 进程按自己的工作目录解析/],
  ["会话内手动命令", /\/plugin marketplace add /],
  ["重载方式", /\/reload-plugins/],
  ["Code 标签页需新开会话", /已经开着的 Code 标签页会话[^。\n]*\/reload-plugins`? 也不会切换/],
  ["Claude 缓存与内容哈希版本", /\+claude\.<内容哈希>/],
  ["卸载方式", /uninstall\.command` 会同时移除/],
  ["可选 pandas 依赖", /pandas/],
  ["全局 lark skill 重名提示", /npx skills/],
  ["已验证的 Claude Code 版本", /已验证版本：Claude Code \d+\.\d+\.\d+/],
  ["update.command 的 Codex 副作用", /安装锁定版 CLI、改写 Codex 清单的版本构建元数据、重新复制安装副本、注册 Codex 插件并刷新 Claude 插件注册/],
];
const README_FORBIDDEN = [
  ["声称支持 claude.ai 网页或手机", /支持[^。\n]{0,12}(?:claude\.ai|网页|手机)/],
  ["把 update.command 描述为仅刷新 Claude 插件", /update\.command[^。\n]{0,20}(?:只|仅)[^。\n]{0,12}Claude/],
  ["声称 Claude Code 直接从安装副本加载", /(?<!不)直接从 `~\/plugins\/feishu-local` 加载/],
  ["让用户手动移除 feishu-local marketplace", /claude plugin marketplace remove feishu-local/],
];

export function checkReadme(root) {
  const path = join(root, "README.md");
  if (!existsSync(path)) return ["缺少 README.md"];
  const text = readFileSync(path, "utf8");
  return [
    ...README_REQUIRED.filter(([, pattern]) => !pattern.test(text)).map(([label]) => `README 缺少: ${label}`),
    ...README_FORBIDDEN.filter(([, pattern]) => pattern.test(text)).map(([label]) => `README 不应${label}`),
  ];
}

export function checkRepo(root = DEFAULT_ROOT) {
  return [...checkRepoManifests(root), ...checkLinksInBothLayouts(root), ...checkReadme(root)];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkRepo(process.argv[2] ? resolve(process.argv[2]) : DEFAULT_ROOT);
  if (errors.length) {
    console.error(`仓库检查失败:\n- ${errors.join("\n- ")}`);
    process.exit(1);
  }
  console.log("仓库检查通过。");
}
