// Local compatibility patches for the bundled official lark-* skills.
//
// The upstream skill text is vendored verbatim from larksuite/cli tags. A few
// upstream statements conflict with how this plugin runs (user identity,
// confirmations, pinned CLI version, cwd-relative helper scripts), so every
// sync re-applies the small, content-checked patches below. `block` entries
// insert a marked section after an anchor line; `replace` entries rewrite one
// exact upstream sentence. Applying the table twice yields identical bytes.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const POLICY_FILE = "feishu-office/references/local-policy.md";

export const POLICY_SECTIONS = [
  "Precedence",
  "Identity",
  "Confirmation",
  "Command Construction",
  "Credentials",
  "Authorization QR Codes",
  "CLI Version",
  "Authorization Scope",
  "Supported Scope",
  "Helper Scripts",
];

const POLICY_LINK_FROM_SKILL = "[`../feishu-office/references/local-policy.md`](../feishu-office/references/local-policy.md)";

export const OVERLAYS = [
  {
    id: "local-policy",
    file: "lark-shared/SKILL.md",
    kind: "block",
    after: "# lark-cli 共享规则\n",
    content: [
      `> **feishu-local 本地策略**：本插件以 ${POLICY_LINK_FROM_SKILL} 为准，它优先于本文件以及其他 \`lark-*\` skill 与 reference 中的冲突内容。执行任何 \`lark-cli\` 命令前，先用 Read 工具完整读取它。要点：`,
      ">",
      "> - 个人资源使用 `--as user`，不要静默改用 `--as bot`。",
      "> - 删除、覆盖、历史或版本回滚、权限与成员变更（含 Wiki 成员增删）、大范围清除，以及退出码 10 的 `confirmation_required`：先向用户展示具体动作与目标，并等待明确答复。即使 CLI 不设门禁、上游示例已带 `--yes`，也要先确认。",
      "> - 不要运行 `lark-cli update`；只申请任务所需的最小授权范围，不默认使用 `--domain all`。",
      "> - Base 记录与表级操作、文档内嵌 Base 的下钻、`lark-markdown`、IM、OKR、slides、通讯录与笔记不在支持范围内；需要未打包的 skill 时停止并说明。",
    ].join("\n"),
  },
  {
    id: "confirmed-yes-placement",
    file: "lark-shared/SKILL.md",
    kind: "replace",
    find: "3. **用户同意** → 在你**原始 argv 的末尾追加 `--yes`** 后重试",
    replace: "3. **用户同意** → 按 feishu-local 本地策略把 `--yes` 加入实际 CLI 参数（位于 heredoc 起始符与管道之前，且仅用于支持该参数的命令）后重试",
  },
  {
    id: "no-shell-string-retry",
    file: "lark-shared/SKILL.md",
    kind: "replace",
    find: "- 用 `sh -c` 等 shell 方式拼接命令重试——用 `exec.Command(argv...)` 参数数组形式，避免 shell 解析把用户参数当作语法",
    replace: "- 用 `sh -c`、`bash -c`、`zsh -c`、`eval` 等 shell 方式拼接命令重试——有进程 API 时用参数数组；使用 shell 时正确引用每个参数，复杂内容经 stdin 或带引号的 heredoc 传入",
  },
  {
    id: "update-notice-pinned-cli",
    file: "lark-shared/SKILL.md",
    kind: "replace",
    find: "如仍相关，再简短告知可运行：\n\n```bash\nlark-cli update\n```",
    replace: "如仍相关，再简短告知用户在 feishu-local 仓库中运行 `update.command`。",
  },
  {
    id: "pinned-cli-version",
    file: "lark-shared/SKILL.md",
    kind: "replace",
    find: "**重要**：始终使用 `lark-cli update` 更新，它会同时更新 CLI 和 AI Skills。",
    replace: "**重要（feishu-local）**：不要运行 `lark-cli update`。本插件锁定 CLI 与内置 Skills 的版本，更新统一通过 `update.command` 完成。",
  },
  {
    id: "drive-version-identity",
    file: "lark-drive/SKILL.md",
    kind: "replace",
    find: "这组命令同时支持 `--as user` 和 `--as bot`，自动化场景优先 `--as bot`。",
    replace: "这组命令同时支持 `--as user` 和 `--as bot`；feishu-local 中个人资源使用 `--as user`，回滚与删除前先向用户确认。",
  },
  {
    id: "drive-copy-confirmed-yes",
    file: "lark-drive/SKILL.md",
    kind: "replace",
    find: "按 `lark-shared` 高风险审批协议向用户确认后，在原命令末尾追加 `--yes` 重试。",
    replace: "按 `lark-shared` 高风险审批协议向用户确认后，把 `--yes` 加入实际 CLI 参数后重试。",
  },
  {
    id: "drive-delete-confirm-first",
    file: "lark-drive/references/lark-drive-delete.md",
    kind: "replace",
    find: "如果用户已经明确要求删除且目标明确，直接执行并带上 `--yes`。",
    replace: "feishu-local 要求：即使用户已经要求删除，也要先展示删除目标并等待明确确认，确认后才带上 `--yes` 执行。",
  },
  {
    id: "drive-version-revert-identity",
    file: "lark-drive/references/lark-drive-version-revert.md",
    kind: "replace",
    find: "该 shortcut 同时支持 `--as user` 和 `--as bot`；自动化场景推荐使用 `--as bot`。",
    replace: "该 shortcut 同时支持 `--as user` 和 `--as bot`；feishu-local 中个人资源使用 `--as user`，执行前先向用户确认。",
  },
  {
    id: "drive-version-delete-identity",
    file: "lark-drive/references/lark-drive-version-delete.md",
    kind: "replace",
    find: "该 shortcut 同时支持 `--as user` 和 `--as bot`；自动化场景推荐使用 `--as bot`。",
    replace: "该 shortcut 同时支持 `--as user` 和 `--as bot`；feishu-local 中个人资源使用 `--as user`，执行前先向用户确认。",
  },
  {
    id: "doc-embedded-base-unsupported",
    file: "lark-doc/SKILL.md",
    kind: "replace",
    find: "- 文档内容中出现嵌入的 `<sheet>`、`<bitable>` 或 `<cite file-type=\"sheets|bitable\">` 标签时 → **必须主动提取 token 并切到对应技能下钻读取内部数据**，不能只呈现标签本身",
    replace: "- 文档内容中出现嵌入的 `<sheet>` 或 `<cite file-type=\"sheets\">` 标签时 → **必须主动提取 token 并切到 lark-sheets 下钻读取内部数据**，不能只呈现标签本身；`<bitable>` 与 `<cite file-type=\"bitable\">` 在 feishu-local 中不下钻，作为未支持的嵌入资源报告（附 token）",
  },
  {
    id: "doc-word-stat-skill-dir",
    file: "lark-doc/references/lark-doc-word-stat.md",
    kind: "block",
    after: "## 调用方式\n",
    content: "> **feishu-local**：脚本位于 [`../scripts/doc_word_stat.py`](../scripts/doc_word_stat.py)。`$LARK_DOC_SKILL_DIR` 指 `lark-doc` skill 目录的绝对路径，即本文件所在 `references/` 的上一级目录（Claude Code 加载 skill 时会给出该目录）。在同一次 shell 调用中先执行 `LARK_DOC_SKILL_DIR='<lark-doc skill 目录>'`，再用分号或换行接下列命令；保留引号以支持含空格的路径，不要依赖当前工作目录。",
  },
  {
    id: "doc-word-stat-path",
    file: "lark-doc/references/lark-doc-word-stat.md",
    kind: "replace",
    find: "python3 skills/lark-doc/scripts/doc_word_stat.py",
    replace: "python3 \"$LARK_DOC_SKILL_DIR/scripts/doc_word_stat.py\"",
  },
  {
    id: "sheets-df-import-path",
    file: "lark-sheets/SKILL.md",
    kind: "block",
    after: "**CRITICAL — 开始前 MUST 先用 Read 工具读取 [`../lark-shared/SKILL.md`](../lark-shared/SKILL.md)，其中包含认证、权限处理。**\n",
    content: `> **feishu-local**：使用 [\`scripts/sheets_df.py\`](scripts/sheets_df.py) 时，先把本 skill 的 \`scripts\` 目录加入 \`sys.path\`（\`sys.path.insert(0, "<lark-sheets skill 目录>/scripts")\`）或 \`PYTHONPATH\`，再 \`from sheets_df import ...\`，不要依赖当前工作目录。该 helper 依赖 pandas（可选）；未安装 pandas 时改用 \`+table-put\` / \`+table-get\` 的纯 JSON 方式。执行规则以 ${POLICY_LINK_FROM_SKILL} 为准。`,
  },
  ...[
    ["read-data", "# Lark Sheet Read Data\n"],
    ["write-cells", "# Lark Sheet Write Cells\n"],
    ["workbook", "# Lark Sheet Workbook\n"],
  ].map(([name, heading]) => ({
    id: `sheets-df-import-path-${name}`,
    file: `lark-sheets/references/lark-sheets-${name}.md`,
    kind: "block",
    after: heading,
    content: "> **feishu-local**：下文的 `from sheets_df import ...` 需要先把 `lark-sheets` skill 的 `scripts` 目录加入 `sys.path` 或 `PYTHONPATH`（见 [`../SKILL.md`](../SKILL.md) 开头的 feishu-local 说明），不要依赖当前工作目录；该 helper 依赖可选的 pandas。",
  })),
  {
    id: "wiki-member-ids-from-user",
    file: "lark-wiki/SKILL.md",
    kind: "block",
    after: "## 成员添加流程\n",
    content: `> **feishu-local**：本插件不执行下列通讯录搜索、群搜索与部门搜索（未打包对应 skill，也不扩大授权范围）。按姓名、群名或部门名添加成员时，请用户直接提供对应的 \`open_id\`、\`chat_id\` 或部门 ID。添加或移除成员前，先向用户展示空间、成员与角色并等待明确答复，即使 \`wiki +member-add\` 不设 CLI 门禁（见 ${POLICY_LINK_FROM_SKILL}）。`,
  },
  {
    id: "wiki-member-add-no-lookup",
    file: "lark-wiki/references/lark-wiki-member-add.md",
    kind: "replace",
    find: "- Resolve `--member-id` **before** calling: `lark-cli contact +search-user` for users, `lark-cli im +chat-search` for groups, `lark-cli api POST /open-apis/contact/v3/departments/search` for departments.",
    replace: "- Resolve `--member-id` **before** calling. feishu-local does not run contact, IM, or department searches (including raw OpenAPI calls): ask the user for the open_id, chat_id, or department ID and wait for it.",
  },
  ...["history", "get"].map((name) => ({
    id: `drive-version-${name}-identity`,
    file: `lark-drive/references/lark-drive-version-${name}.md`,
    kind: "replace",
    find: "该 shortcut 同时支持 `--as user` 和 `--as bot`；自动化场景推荐使用 `--as bot`。",
    replace: "该 shortcut 同时支持 `--as user` 和 `--as bot`；feishu-local 中个人资源使用 `--as user`，仅在用户明确要求应用视角时使用 `--as bot`（下例中的 `--as bot` 仅适用于该情况）。",
  })),
  {
    id: "doc-history-revert-confirm",
    file: "lark-doc/references/lark-doc-history.md",
    kind: "block",
    after: "## 安全流程\n",
    content: "> **feishu-local**：回滚前必须向用户展示文档、目标版本（`history_version_id` 与编辑时间）以及恢复方式，并等待新的明确答复。即使只有一个候选，或用户最初就要求回滚，也不能直接执行。",
  },
  {
    id: "doc-update-overwrite-confirm",
    file: "lark-doc/references/lark-doc-update.md",
    kind: "block",
    after: "### overwrite — 全文覆盖\n",
    content: "> **feishu-local**：全文覆盖前必须向用户展示文档与将被替换的内容范围，说明旧 block ID 会失效、可通过文档历史恢复，并等待新的明确答复后再执行。",
  },
  {
    id: "doc-update-block-delete-confirm",
    file: "lark-doc/references/lark-doc-update.md",
    kind: "block",
    after: "### block_delete — 删除指定 block\n",
    content: "> **feishu-local**：删除 block 前必须向用户展示要删除的 block 及其内容摘要，并等待明确答复后再执行。",
  },
  {
    id: "doc-update-whiteboard-unsupported",
    file: "lark-doc/references/lark-doc-update.md",
    kind: "block",
    after: "## 画板处理\n",
    content: "> **feishu-local**：编辑已有画板不在支持范围内，不要按下文启动 SubAgent 或调用 `lark-whiteboard`；新增画板只能通过文档 XML 一次写入完整内容（mermaid、plantuml 或 SVG）。",
  },
  {
    id: "doc-xml-no-blank-whiteboard",
    file: "lark-doc/references/lark-doc-xml.md",
    kind: "replace",
    find: "复杂图使用 `<whiteboard type=\"blank\"></whiteboard>` 先创建空白画板，再按 [`lark-doc-whiteboard.md`](lark-doc-whiteboard.md) 启动 SubAgent 调用 `lark-whiteboard` 写入；",
    replace: "复杂图也要用 mermaid、plantuml 或 SVG 一次写入完整内容；feishu-local 不支持先创建空白画板再调用 `lark-whiteboard` 编辑（见 [`lark-doc-whiteboard.md`](lark-doc-whiteboard.md) 开头的说明）；",
  },
  {
    id: "doc-xml-no-contact-lookup",
    file: "lark-doc/references/lark-doc-xml.md",
    kind: "replace",
    find: "先通过 `lark-cli contact +search-user --query \"名字\" --as user` 反查 `open_id`，再写入 cite 标签。",
    replace: "feishu-local 不执行通讯录查询：请用户提供对应的 `open_id` 后再写入 cite 标签；拿不到时保留纯文本名字。",
  },
  {
    id: "doc-whiteboard-scope",
    file: "lark-doc/references/lark-doc-whiteboard.md",
    kind: "block",
    after: "## 两个 Skill 的职责边界\n",
    content: "> **feishu-local**：只支持通过文档 XML 一次性新建内容完整的画板（mermaid、plantuml 或 SVG）。不要先插入空白画板再编辑，不要编辑已有画板，也不要调用 `whiteboard` 命令或启动 lark-whiteboard SubAgent；需要这些能力时停止并说明。查看画板效果可用 `docs +media-download --type whiteboard` 下载缩略图。",
  },
  {
    id: "doc-mindnote-unsupported",
    file: "lark-doc/references/lark-doc-mindnote.md",
    kind: "block",
    after: "# 飞书思维笔记（Mindnote）\n",
    content: "> **feishu-local**：思维笔记（mindnotes）与笔记（note）不在本插件的支持范围内，不要调用下文命令；用户需要时停止并说明。",
  },
  {
    id: "doc-fetch-embedded-base",
    file: "lark-doc/references/lark-doc-fetch.md",
    kind: "replace",
    find: "内部数据无法通过 `docs +fetch` 获取，提取 `token` 等属性后切到 [`lark-sheets`](../../lark-sheets/SKILL.md) / [`lark-base`](../../lark-base/SKILL.md) 下钻，详见 [SKILL.md 快速决策](../SKILL.md) 路由表。",
    replace: "内部数据无法通过 `docs +fetch` 获取。电子表格提取 `token` 等属性后切到 [`lark-sheets`](../../lark-sheets/SKILL.md) 下钻；多维表格在 feishu-local 中不下钻，作为未支持的嵌入资源报告（附 token）。",
  },
  {
    id: "drive-comment-base-no-drilldown",
    file: "lark-drive/references/lark-drive-comment-location.md",
    kind: "block",
    after: "### Bitable / Base 内部评论\n",
    content: "> **feishu-local**：不读取 Base 的表、字段或记录，下文的 `lark-base` 下钻不适用。只使用评论接口已返回的定位信息或用户提供的 ID；信息不足时说明无法定位，并报告为未支持的资源。",
  },
  {
    id: "drive-add-comment-base-ids",
    file: "lark-drive/references/lark-drive-add-comment.md",
    kind: "replace",
    find: "ID 获取参考 [`lark-base`](../../lark-base/SKILL.md)。",
    replace: "feishu-local 不读取 Base 数据来获取这些 ID：请用户提供 table、record 与 view ID。",
  },
  {
    id: "drive-organize-no-base-read",
    file: "lark-drive/references/lark-drive-workflow-knowledge-organize-analysis.md",
    kind: "replace",
    find: "4. Switch to `lark-sheets` / `lark-base` only when sheet / bitable title and path are insufficient.",
    replace: "4. Switch to `lark-sheets` only when a sheet's title and path are insufficient. feishu-local does not read Base data: classify a bitable from its title and path, or mark it for review.",
  },
  {
    id: "drive-search-no-im-lookup",
    file: "lark-drive/references/lark-drive-search.md",
    kind: "replace",
    find: "  - 用户说\"某个群里\"，先用 `lark-im` 查 `chat_id`",
    replace: "  - 用户说\"某个群里\"：feishu-local 不执行 IM 查询，请用户提供 `chat_id`",
  },
  {
    id: "drive-search-no-contact-lookup",
    file: "lark-drive/references/lark-drive-search.md",
    kind: "replace",
    find: "先用 `lark-contact` 查 open_id，再按语义填",
    replace: "请用户提供对应的 open_id（feishu-local 不执行通讯录查询），再按语义填",
  },
  ...[
    ["push", "`--delete-remote` 会删除云端文件", "将被删除的远端文件"],
    ["pull", "`--delete-local` 会删除本地文件", "将被删除的本地文件"],
  ].map(([name, effect, targets]) => ({
    id: `drive-${name}-delete-confirm`,
    file: `lark-drive/references/lark-drive-${name}.md`,
    kind: "block",
    after: "## 命令\n",
    content: `> **feishu-local**：${effect}。执行前先向用户列出${targets}并等待明确答复；参数校验与预览不构成同意，确认后才加 \`--yes\`。`,
  })),
  {
    id: "sheets-clear-confirm",
    file: "lark-sheets/references/lark-sheets-range-operations.md",
    kind: "block",
    after: "## 结构性操作影响面预检（清除 / 合并 / 排序 / 移动前必做）\n",
    content: "> **feishu-local**：dry-run 与影响面预检不构成用户同意。清除大范围或未明确的区域（含任何 `--scope all`）、删除行列或嵌入对象前，先向用户展示实际范围和影响，等待明确答复后才执行带 `--yes` 的命令。",
  },
  {
    id: "sheets-batch-confirm",
    file: "lark-sheets/references/lark-sheets-batch-update.md",
    kind: "block",
    after: "## 写入边界 + 回读校验\n",
    content: "> **feishu-local**：`+batch-update` 与 `+cells-batch-clear` 含清除、删除或大范围替换时，dry-run 不构成用户同意；先向用户展示全部子操作合并后的影响范围，等待明确答复后才执行带 `--yes` 的命令。",
  },
  {
    id: "sheets-replace-confirm",
    file: "lark-sheets/references/lark-sheets-search-replace.md",
    kind: "replace",
    find: "把数量和**期望命中数**（用户明示的或基于业务理解推断的）对照——一致才进入 `+cells-replace`，不一致先排查（关键词太宽？范围太大？）。",
    replace: "把数量和**期望命中数**（用户明示的或基于业务理解推断的）对照，不一致先排查（关键词太宽？范围太大？）。feishu-local：推断的期望数量只是参考，不构成用户同意；批量替换，或原始请求没有明确范围与数量时，先向用户展示实际范围、匹配选项和命中数量，等待明确答复后才进入 `+cells-replace`。",
  },
  {
    id: "sheets-replace-literal-backrefs",
    file: "lark-sheets/references/lark-sheets-search-replace.md",
    kind: "replace",
    find: "--replacement \"$2/$1\"",
    replace: "--replacement '$2/$1'",
  },
];

function markers(id) {
  return {
    start: `<!-- feishu-local:overlay:${id}:start -->`,
    end: `<!-- feishu-local:overlay:${id}:end -->`,
  };
}

function countOccurrences(text, needle) {
  if (!needle) return 0;
  let count = 0;
  let index = text.indexOf(needle);
  while (index >= 0) {
    count += 1;
    index = text.indexOf(needle, index + needle.length);
  }
  return count;
}

function blockText(entry) {
  const { start, end } = markers(entry.id);
  return `${start}\n${entry.content}\n${end}`;
}

function applyEntry(text, entry) {
  if (entry.kind === "block") {
    const { start, end } = markers(entry.id);
    const starts = countOccurrences(text, start);
    const ends = countOccurrences(text, end);
    if (starts > 1 || ends > 1 || starts !== ends) {
      throw new Error(`overlay ${entry.id}: 区块标记损坏 (${entry.file})`);
    }
    if (starts === 1) {
      const from = text.indexOf(start);
      const to = text.indexOf(end) + end.length;
      if (to < from) throw new Error(`overlay ${entry.id}: 区块标记顺序错误 (${entry.file})`);
      return `${text.slice(0, from)}${blockText(entry)}${text.slice(to)}`;
    }
    const anchors = countOccurrences(text, entry.after);
    if (anchors !== 1) {
      throw new Error(`overlay ${entry.id}: 锚点应恰好出现一次，实际 ${anchors} 次 (${entry.file})`);
    }
    const at = text.indexOf(entry.after) + entry.after.length;
    return `${text.slice(0, at)}\n${blockText(entry)}\n${text.slice(at)}`;
  }

  if (entry.kind === "replace") {
    if (text.includes(entry.find)) return text.split(entry.find).join(entry.replace);
    if (text.includes(entry.replace)) return text;
    throw new Error(`overlay ${entry.id}: 找不到上游原文，上游措辞可能已变化 (${entry.file})`);
  }

  throw new Error(`overlay ${entry.id}: 未知类型 ${entry.kind}`);
}

function revertEntry(text, entry) {
  if (entry.kind === "block") {
    const inserted = `\n${blockText(entry)}\n`;
    if (!text.includes(inserted)) throw new Error(`overlay ${entry.id}: 区块不存在，无法还原 (${entry.file})`);
    return text.replace(inserted, "");
  }
  return text.split(entry.replace).join(entry.find);
}

function checkEntry(text, entry) {
  if (entry.kind === "block") {
    const { start, end } = markers(entry.id);
    const starts = countOccurrences(text, start);
    const ends = countOccurrences(text, end);
    if (starts !== 1 || ends !== 1) return `overlay ${entry.id}: 应恰好有一个区块，实际起始标记 ${starts} 个、结束标记 ${ends} 个 (${entry.file})`;
    if (!text.includes(blockText(entry))) return `overlay ${entry.id}: 区块内容与定义不一致 (${entry.file})`;
    return null;
  }
  if (text.includes(entry.find)) return `overlay ${entry.id}: 仍包含未替换的上游原文 (${entry.file})`;
  if (!text.includes(entry.replace)) return `overlay ${entry.id}: 缺少替换后的文本 (${entry.file})`;
  return null;
}

function entriesByFile(entries) {
  const grouped = new Map();
  for (const entry of entries) {
    if (!grouped.has(entry.file)) grouped.set(entry.file, []);
    grouped.get(entry.file).push(entry);
  }
  return grouped;
}

export function applyOverlay(skillsRoot, entries = OVERLAYS) {
  const changed = [];
  for (const [file, fileEntries] of entriesByFile(entries)) {
    const path = join(skillsRoot, file);
    if (!existsSync(path)) throw new Error(`overlay: 缺少文件 ${file}`);
    const before = readFileSync(path, "utf8");
    let text = before;
    for (const entry of fileEntries) text = applyEntry(text, entry);
    if (text !== before) {
      writeFileSync(path, text);
      changed.push(file);
    }
  }
  return changed;
}

export function revertOverlay(skillsRoot, entries = OVERLAYS) {
  for (const [file, fileEntries] of entriesByFile(entries)) {
    const path = join(skillsRoot, file);
    let text = readFileSync(path, "utf8");
    for (const entry of [...fileEntries].reverse()) text = revertEntry(text, entry);
    writeFileSync(path, text);
  }
}

export function checkOverlay(skillsRoot, entries = OVERLAYS) {
  const errors = [];
  for (const entry of entries) {
    if (entry.kind === "replace" && entry.replace.includes(entry.find)) {
      errors.push(`overlay ${entry.id}: 替换文本包含原文，无法保证幂等`);
    }
  }
  for (const [file, fileEntries] of entriesByFile(entries)) {
    const path = join(skillsRoot, file);
    if (!existsSync(path)) {
      errors.push(`overlay: 缺少文件 ${file}`);
      continue;
    }
    const text = readFileSync(path, "utf8");
    for (const entry of fileEntries) {
      const error = checkEntry(text, entry);
      if (error) errors.push(error);
    }
  }
  return errors;
}

export function checkPolicy(skillsRoot) {
  const path = join(skillsRoot, POLICY_FILE);
  if (!existsSync(path)) return [`缺少共同策略文件 ${POLICY_FILE}`];
  const text = readFileSync(path, "utf8");
  const headings = new Set(text.split("\n").filter((line) => line.startsWith("## ")).map((line) => line.slice(3).trim()));
  const errors = POLICY_SECTIONS.filter((section) => !headings.has(section)).map((section) => `共同策略缺少小节: ${section}`);
  if (!/conflicts with this policy, follow this policy/.test(text)) errors.push("共同策略缺少优先级声明");
  return errors;
}
