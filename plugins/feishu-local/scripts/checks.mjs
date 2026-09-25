// Plugin-level structure checks shared by `manager.mjs validate`, the upstream
// sync staging step, and the tests. Every function returns a list of error
// messages instead of exiting, so callers decide how to report them.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const PLUGIN_NAME = "feishu-local";
export const SKILL_DESCRIPTION_LIMIT = 1024;
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED_NAME_WORDS = ["anthropic", "claude"];
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
// Build metadata the installer adds to the installed copy's Claude manifest.
export const CLAUDE_STAMP_PREFIX = "claude.";
const CLAUDE_STAMP_RE = /^claude\.[0-9a-f]{12}$/;

export function baseVersion(version) {
  return String(version ?? "").split("+")[0];
}

function readJsonSafe(path, errors, label) {
  if (!existsSync(path)) {
    errors.push(`缺少 ${label}`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    errors.push(`${label} 不是有效 JSON: ${error.message}`);
    return null;
  }
}

function parseScalar(raw, lines, index) {
  const value = raw.trim();
  if (value.startsWith('"')) return { value: JSON.parse(value), next: index + 1 };
  if (value.startsWith("'")) {
    if (!value.endsWith("'") || value.length < 2) throw new Error("单引号字符串未闭合");
    return { value: value.slice(1, -1).replaceAll("''", "'"), next: index + 1 };
  }
  const continuation = [];
  let next = index + 1;
  while (next < lines.length && /^\s+\S/.test(lines[next])) {
    continuation.push(lines[next].trim());
    next += 1;
  }
  if (value === "|" || value === ">" || value.startsWith("|") || value.startsWith(">")) {
    return { value: continuation.join(value.startsWith("|") ? "\n" : " "), next };
  }
  return { value: [value, ...continuation].filter(Boolean).join(" "), next };
}

// Parses the top-level scalar keys of a SKILL.md frontmatter block. Nested
// mappings such as `metadata:` are skipped; they carry no loading semantics.
export function parseFrontmatter(text) {
  const lines = text.split("\n");
  if (lines[0] !== "---") throw new Error("缺少 frontmatter 起始标记");
  const end = lines.indexOf("---", 1);
  if (end < 0) throw new Error("缺少 frontmatter 结束标记");
  const body = lines.slice(1, end);
  const fields = {};
  let index = 0;
  while (index < body.length) {
    const line = body[index];
    const match = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
    if (!match) {
      if (line.trim() && !/^\s/.test(line)) throw new Error(`无法解析 frontmatter 行: ${line}`);
      index += 1;
      continue;
    }
    const [, key, raw] = match;
    if (!raw.trim()) {
      index += 1;
      while (index < body.length && /^\s/.test(body[index])) index += 1;
      continue;
    }
    const { value, next } = parseScalar(raw, body, index);
    fields[key] = value;
    index = next;
  }
  return fields;
}

export function checkSkill(skillsRoot, skillName) {
  const path = join(skillsRoot, skillName, "SKILL.md");
  if (!existsSync(path)) return [`缺少 Skill: ${skillName}/SKILL.md`];
  let fields;
  try {
    fields = parseFrontmatter(readFileSync(path, "utf8"));
  } catch (error) {
    return [`${skillName}/SKILL.md frontmatter 无效: ${error.message}`];
  }
  const errors = [];
  const name = fields.name;
  if (name !== skillName) errors.push(`${skillName}/SKILL.md 的 name 应为目录名 ${skillName}，实际为 ${name ?? "(缺失)"}`);
  if (typeof name === "string") {
    if (name.length > 64 || !SKILL_NAME_RE.test(name)) errors.push(`${skillName}/SKILL.md 的 name 只能包含小写字母、数字和单个连字符，且不超过 64 个字符`);
    for (const word of RESERVED_NAME_WORDS) {
      if (name.includes(word)) errors.push(`${skillName}/SKILL.md 的 name 不能包含保留词 ${word}`);
    }
  }
  const description = typeof fields.description === "string" ? fields.description.trim() : "";
  if (!description) errors.push(`${skillName}/SKILL.md 缺少 description`);
  const length = [...description].length;
  if (length > SKILL_DESCRIPTION_LIMIT) {
    errors.push(`${skillName}/SKILL.md 的 description 为 ${length} 个字符，超过 ${SKILL_DESCRIPTION_LIMIT}`);
  }
  if (description.includes("[TODO:")) errors.push(`${skillName}/SKILL.md 中仍有 TODO 占位符`);
  return errors;
}

export function checkSkills(skillsRoot, skillNames) {
  return skillNames.flatMap((skillName) => checkSkill(skillsRoot, skillName));
}

// The Claude manifest mirrors the Codex manifest's identity; the Codex version
// may carry `+codex.local-*` build metadata that Claude must not see. Only the
// installed copy (`allowStamp`) may carry the installer's `+claude.<hash>`.
export function checkClaudeManifest(pluginPath, codexManifest, { allowStamp = false } = {}) {
  const errors = [];
  const manifest = readJsonSafe(join(pluginPath, ".claude-plugin", "plugin.json"), errors, ".claude-plugin/plugin.json");
  if (!manifest) return errors;
  if (manifest.name !== PLUGIN_NAME) errors.push(`.claude-plugin/plugin.json 的 name 应为 ${PLUGIN_NAME}`);
  if (codexManifest && manifest.name !== codexManifest.name) errors.push("Claude 与 Codex 清单的 name 不一致");
  const build = String(manifest.version ?? "").split("+").slice(1).join("+");
  if (!SEMVER_RE.test(manifest.version ?? "") || (build && !(allowStamp && CLAUDE_STAMP_RE.test(build)))) {
    errors.push(
      allowStamp
        ? ".claude-plugin/plugin.json 的 version 应为 semver，构建元数据只能是 +claude.<12 位内容哈希>"
        : ".claude-plugin/plugin.json 的 version 应为不含构建元数据的 semver",
    );
  }
  if (codexManifest && baseVersion(manifest.version) !== baseVersion(codexManifest.version)) {
    errors.push(`Claude 清单版本 ${baseVersion(manifest.version)} 与 Codex 清单基础版本 ${baseVersion(codexManifest.version)} 不一致`);
  }
  if (!manifest.description) errors.push(".claude-plugin/plugin.json 缺少 description");
  if (!manifest.author?.name) errors.push(".claude-plugin/plugin.json 缺少 author.name");
  if (!Array.isArray(manifest.keywords) || manifest.keywords.length === 0) errors.push(".claude-plugin/plugin.json 缺少 keywords");
  if ("license" in manifest) errors.push(".claude-plugin/plugin.json 不应填写 license");
  return errors;
}

// Checks a Claude marketplace manifest at `marketplaceRoot` and returns the
// resolved plugin directory for the feishu-local entry.
export function checkMarketplace(marketplaceRoot, label = ".claude-plugin/marketplace.json") {
  const errors = [];
  const manifest = readJsonSafe(join(marketplaceRoot, ".claude-plugin", "marketplace.json"), errors, label);
  if (!manifest) return { errors, pluginDir: null };
  if (manifest.name !== PLUGIN_NAME) errors.push(`${label} 的 name 应为 ${PLUGIN_NAME}`);
  if (!manifest.owner?.name) errors.push(`${label} 缺少 owner.name`);
  if (!manifest.description) errors.push(`${label} 缺少 description`);
  if (!Array.isArray(manifest.plugins)) {
    errors.push(`${label} 缺少 plugins 数组`);
    return { errors, pluginDir: null };
  }
  const entry = manifest.plugins.find((item) => item?.name === PLUGIN_NAME);
  if (!entry) {
    errors.push(`${label} 中没有 ${PLUGIN_NAME} 条目`);
    return { errors, pluginDir: null };
  }
  if (typeof entry.source !== "string" || !entry.source.startsWith("./")) {
    errors.push(`${label} 中 ${PLUGIN_NAME} 的 source 应为以 ./ 开头的相对路径`);
    return { errors, pluginDir: null };
  }
  const pluginDir = join(marketplaceRoot, entry.source);
  if (!existsSync(join(pluginDir, ".claude-plugin", "plugin.json"))) {
    errors.push(`${label} 中 ${PLUGIN_NAME} 的 source 指向的目录缺少 .claude-plugin/plugin.json`);
    return { errors, pluginDir: null };
  }
  return { errors, pluginDir };
}

const WRAPPER_TEXT_FILES = [
  "feishu-office/SKILL.md",
  "feishu-office/references/local-policy.md",
  "feishu-office/references/routing.md",
  "feishu-office/references/safety.md",
];
const SHELL_STRING_RE = /\b(?:sh|bash|zsh) -c\b|`eval`/;
const NEGATION_RE = /\b(?:never|do not|don't|not)\b|禁止|不要|不得/i;
const YES_BY_DEFAULT_RE = /(?:默认|by default|automatically|自动)[^。.\n]{0,40}--yes|--yes[^。.\n]{0,40}(?:默认|by default|automatically|自动)/i;
const ADD_YES_RE = /(?:add|append|pass|追加|加上|带上)[^。.\n]{0,12}--yes/i;
const CONFIRMED_RE = /confirm|approv|answer|after|确认|同意/i;

// The wrapper and the local policy must never permit shell-string command
// construction or adding `--yes` without the user's confirmation.
export function checkWrapperText(skillsRoot) {
  const errors = [];
  for (const file of WRAPPER_TEXT_FILES) {
    const path = join(skillsRoot, file);
    if (!existsSync(path)) {
      errors.push(`缺少 ${file}`);
      continue;
    }
    readFileSync(path, "utf8").split("\n").forEach((line, index) => {
      const where = `${file}:${index + 1}`;
      if (SHELL_STRING_RE.test(line) && !NEGATION_RE.test(line)) errors.push(`${where} 允许以 shell 字符串或 eval 构造命令`);
      if (YES_BY_DEFAULT_RE.test(line)) errors.push(`${where} 描述了默认或自动追加 --yes`);
      else if (ADD_YES_RE.test(line) && !CONFIRMED_RE.test(line)) errors.push(`${where} 在没有用户确认的前提下加入 --yes`);
    });
  }
  return errors;
}
