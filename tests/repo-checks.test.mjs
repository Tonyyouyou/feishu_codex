#!/usr/bin/env node

import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, copyRepository } from "./lib/fakes.mjs";
import { checkLinksInBothLayouts, checkReadme, checkRepo, checkRepoManifests } from "../scripts/check-repo.mjs";
import { checkClaudeManifest, checkSkill, checkWrapperText } from "../plugins/feishu-local/scripts/checks.mjs";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function editJson(path, edit) {
  const value = readJson(path);
  edit(value);
  writeJson(path, value);
}

const sandbox = mkdtempSync(join(tmpdir(), "feishu local repo checks "));
let copies = 0;
function freshRepo() {
  copies += 1;
  return copyRepository(join(sandbox, `repo ${copies}`));
}

try {
  assert.deepEqual(checkRepo(ROOT), []);

  // Manifest consistency.
  let repo = freshRepo();
  const claudeManifest = (root) => join(root, "plugins", "feishu-local", ".claude-plugin", "plugin.json");
  const codexManifest = (root) => join(root, "plugins", "feishu-local", ".codex-plugin", "plugin.json");
  editJson(claudeManifest(repo), (manifest) => {
    manifest.name = "feishu-other";
  });
  assert.match(checkRepoManifests(repo).join("\n"), /name 应为 feishu-local/);

  repo = freshRepo();
  editJson(claudeManifest(repo), (manifest) => {
    manifest.version = "0.2.0";
  });
  assert.match(checkRepoManifests(repo).join("\n"), /Claude 清单版本 0\.2\.0 与 Codex 清单基础版本 0\.1\.0 不一致/);

  repo = freshRepo();
  editJson(codexManifest(repo), (manifest) => {
    manifest.version = "0.1.0+codex.local-20990101-000000";
  });
  assert.deepEqual(checkRepoManifests(repo), [], "only build metadata differs");

  // The installer's content stamp is allowed only in the installed copy.
  repo = freshRepo();
  editJson(claudeManifest(repo), (manifest) => {
    manifest.version = "0.1.0+claude.0123456789ab";
  });
  assert.match(checkRepoManifests(repo).join("\n"), /version 应为不含构建元数据的 semver/);
  const stampedPlugin = join(repo, "plugins", "feishu-local");
  const codexValue = readJson(codexManifest(repo));
  assert.deepEqual(checkClaudeManifest(stampedPlugin, codexValue, { allowStamp: true }), []);
  for (const version of ["0.1.0+codex.local-20990101-000000", "0.1.0+claude.XYZ", "0.1.0+claude.0123456789abc"]) {
    editJson(claudeManifest(repo), (manifest) => {
      manifest.version = version;
    });
    assert.match(checkClaudeManifest(stampedPlugin, codexValue, { allowStamp: true }).join("\n"), /构建元数据只能是 \+claude\.<12 位内容哈希>/, version);
  }
  editJson(claudeManifest(repo), (manifest) => {
    manifest.version = "0.2.0+claude.0123456789ab";
  });
  assert.match(checkClaudeManifest(stampedPlugin, codexValue, { allowStamp: true }).join("\n"), /Claude 清单版本 0\.2\.0 与 Codex 清单基础版本 0\.1\.0 不一致/);

  repo = freshRepo();
  editJson(claudeManifest(repo), (manifest) => {
    manifest.license = "MIT";
  });
  assert.match(checkRepoManifests(repo).join("\n"), /不应填写 license/);

  repo = freshRepo();
  editJson(join(repo, ".claude-plugin", "marketplace.json"), (marketplace) => {
    marketplace.plugins[0].source = "./plugins/missing";
  });
  assert.match(checkRepoManifests(repo).join("\n"), /source 指向的目录缺少 \.claude-plugin\/plugin\.json/);

  repo = freshRepo();
  editJson(join(repo, ".claude-plugin", "marketplace.json"), (marketplace) => {
    delete marketplace.owner;
  });
  assert.match(checkRepoManifests(repo).join("\n"), /缺少 owner\.name/);

  repo = freshRepo();
  editJson(join(repo, "plugins", "feishu-local", ".claude-plugin", "marketplace.json"), (marketplace) => {
    marketplace.plugins[0].source = "./skills";
  });
  assert.match(checkRepoManifests(repo).join("\n"), /source 指向的目录缺少|应以 \.\/ 指向插件自身/);

  // Links, in the repository layout and in a plugin-only copy.
  repo = freshRepo();
  const skills = join(repo, "plugins", "feishu-local", "skills");
  appendFileSync(join(skills, "lark-wiki", "references", "lark-wiki-member-add.md"), "\nSee [base](../../lark-base/SKILL.md).\n");
  assert.match(checkLinksInBothLayouts(repo).join("\n"), /断链 lark-wiki\/references\/lark-wiki-member-add\.md -> \.\.\/\.\.\/lark-base\/SKILL\.md/);

  repo = freshRepo();
  appendFileSync(join(repo, "plugins", "feishu-local", "skills", "lark-doc", "SKILL.md"), "\nAlso [base](../lark-base/SKILL.md).\n");
  assert.match(checkLinksInBothLayouts(repo).join("\n"), /lark-doc\/SKILL\.md -> \.\.\/lark-base\/SKILL\.md 出现 4 次，例外清单记录 3 次/);

  repo = freshRepo();
  appendFileSync(join(repo, "plugins", "feishu-local", "skills", "feishu-office", "SKILL.md"), "\nRepository [readme](../../../../README.md).\n");
  const escaping = checkLinksInBothLayouts(repo);
  assert.equal(escaping.some((error) => error.startsWith("仓库布局")), false);
  assert.equal(escaping.some((error) => /^插件单独复制布局: 断链 feishu-office\/SKILL\.md/.test(error)), true);

  repo = freshRepo();
  const exceptions = readJson(join(repo, "scripts", "link-exceptions.json"));
  exceptions.push({ source: "lark-wiki/SKILL.md", target: "../lark-okr/SKILL.md", count: 1, reason: "stale" });
  assert.match(checkLinksInBothLayouts(repo, exceptions).join("\n"), /已不再断开/);
  exceptions.pop();
  delete exceptions[0].reason;
  assert.match(checkLinksInBothLayouts(repo, exceptions).join("\n"), /缺少原因/);

  // Frontmatter: name must match the directory; description is capped at 1024.
  repo = freshRepo();
  const repoSkills = join(repo, "plugins", "feishu-local", "skills");
  const shared = join(repoSkills, "lark-shared", "SKILL.md");
  const sharedText = readFileSync(shared, "utf8");
  writeFileSync(shared, sharedText.replace("name: lark-shared", "name: lark-common"));
  assert.match(checkSkill(repoSkills, "lark-shared").join("\n"), /name 应为目录名 lark-shared/);
  const longDescription = `"${"长".repeat(1025)}"`;
  writeFileSync(shared, sharedText.replace(/^description: .*$/m, `description: ${longDescription}`));
  assert.match(checkSkill(repoSkills, "lark-shared").join("\n"), /description 为 1025 个字符，超过 1024/);
  writeFileSync(shared, sharedText.replace(/^description: .*$/m, `description: "${"长".repeat(1024)}"`));
  assert.deepEqual(checkSkill(repoSkills, "lark-shared"), []);
  writeFileSync(shared, sharedText.replace(/^description: .*$/m, "description: \"\""));
  assert.match(checkSkill(repoSkills, "lark-shared").join("\n"), /缺少 description/);

  // Wrapper and policy text must not allow shell strings or unconfirmed --yes.
  assert.deepEqual(checkWrapperText(join(ROOT, "plugins", "feishu-local", "skills")), []);
  repo = freshRepo();
  const wrapperSkills = join(repo, "plugins", "feishu-local", "skills");
  const safety = join(wrapperSkills, "feishu-office", "references", "safety.md");
  const safetyText = readFileSync(safety, "utf8");
  writeFileSync(safety, `${safetyText}\nRetry with \`--yes\` appended by default.\n`);
  assert.match(checkWrapperText(wrapperSkills).join("\n"), /safety\.md:\d+ 描述了默认或自动追加 --yes/);
  writeFileSync(safety, `${safetyText}\nAdd \`--yes\` to the retry.\n`);
  assert.match(checkWrapperText(wrapperSkills).join("\n"), /safety\.md:\d+ 在没有用户确认的前提下加入 --yes/);
  writeFileSync(safety, `${safetyText}\nRun the command through \`sh -c\` for convenience.\n`);
  assert.match(checkWrapperText(wrapperSkills).join("\n"), /safety\.md:\d+ 允许以 shell 字符串或 eval 构造命令/);

  // README must describe the Claude setup and must not over-promise.
  repo = freshRepo();
  const readme = join(repo, "README.md");
  const readmeText = readFileSync(readme, "utf8");
  writeFileSync(readme, `${readmeText}\n本插件也支持 claude.ai 网页和手机。\n`);
  assert.match(checkReadme(repo).join("\n"), /README 不应声称支持 claude\.ai 网页或手机/);
  writeFileSync(readme, `${readmeText}\n\`update.command\` 只刷新 Claude 插件。\n`);
  assert.match(checkReadme(repo).join("\n"), /README 不应把 update\.command 描述为仅刷新 Claude 插件/);
  writeFileSync(readme, readmeText.replace(/^## Claude Code$/m, "## Other"));
  assert.match(checkReadme(repo).join("\n"), /README 缺少: Claude Code 章节/);
  writeFileSync(readme, `${readmeText}\nClaude Code 直接从 \`~/plugins/feishu-local\` 加载插件。\n`);
  assert.match(checkReadme(repo).join("\n"), /README 不应声称 Claude Code 直接从安装副本加载/);
  writeFileSync(readme, readmeText.replaceAll("+claude.<内容哈希>", "+claude"));
  assert.match(checkReadme(repo).join("\n"), /README 缺少: Claude 缓存与内容哈希版本/);
  writeFileSync(readme, readmeText.replace("运行 `/reload-plugins` 也不会切换", "运行 `/reload-plugins` 即可切换"));
  assert.match(checkReadme(repo).join("\n"), /README 缺少: Code 标签页需新开会话/);
  writeFileSync(readme, readmeText.replaceAll("claude plugin update feishu-local@feishu-local --scope user", ""));
  assert.match(checkReadme(repo).join("\n"), /README 缺少: 手动刷新缓存命令/);
  writeFileSync(readme, readmeText.replace("在 `claude` 可用后重新运行 `uninstall.command`", "手动移除 marketplace"));
  assert.match(checkReadme(repo).join("\n"), /README 缺少: 无 CLI 卸载时重新运行/);
  writeFileSync(readme, readmeText.replace("只有不带 `/` 的名字才解析到 `metadata.pluginRoot` 下", "插件源都解析到 `metadata.pluginRoot` 下"));
  assert.match(checkReadme(repo).join("\n"), /README 缺少: 卸载按 Claude 规则解析插件源/);
  writeFileSync(readme, readmeText.replace("`command` 来源的插件要运行命令才知道目录，卸载不会运行它", "`command` 来源不影响删除"));
  assert.match(checkReadme(repo).join("\n"), /README 缺少: command 来源按无法确认处理/);
  writeFileSync(readme, readmeText.replace("本地插件目录里的内容也要检查", "只检查插件目录的路径"));
  assert.match(checkReadme(repo).join("\n"), /README 缺少: 卸载检查插件目录内容/);
  writeFileSync(readme, readmeText.replace("设置了 `CLAUDE_CODE_PLUGIN_CACHE_DIR` 时是该变量指定的目录", "始终是该目录"));
  assert.match(checkReadme(repo).join("\n"), /README 缺少: 自定义 Claude 插件目录/);
  writeFileSync(readme, readmeText.replace("只有确认记录文件不存在时才视为没有记录", "读不到记录就视为没有记录"));
  assert.match(checkReadme(repo).join("\n"), /README 缺少: 记录读取失败按无法确认处理/);
  writeFileSync(readme, readmeText.replace("这两个变量是相对路径时，每个 Claude 进程按自己的工作目录解析", "相对路径按当前目录解析"));
  assert.match(checkReadme(repo).join("\n"), /README 缺少: 相对配置目录时保留安装副本/);
  writeFileSync(readme, `${readmeText}\n也可以运行 claude plugin marketplace remove feishu-local --scope user。\n`);
  assert.match(checkReadme(repo).join("\n"), /README 不应让用户手动移除 feishu-local marketplace/);

  console.log("repository check tests passed");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
