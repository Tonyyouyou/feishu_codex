#!/usr/bin/env node

// Bundled helper scripts must work when called the way the skill documents
// say, from an unrelated working directory and with spaces in every path.

import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { PLUGIN_SOURCE, writeExecutable } from "./lib/fakes.mjs";

const ENVELOPE = JSON.stringify({ ok: true, data: { document: { content: "<title>标题</title><p>一个苹果是 an apple。</p>" } } });

function documentedCommands(referencePath) {
  const text = readFileSync(referencePath, "utf8");
  return [...text.matchAll(/```bash\n([\s\S]*?)```/g)].map((match) => match[1].trim()).filter((block) => block.includes("doc_word_stat.py"));
}

const sandbox = mkdtempSync(join(tmpdir(), "feishu local helpers "));
try {
  const plugin = join(sandbox, "installed plugins", "feishu-local");
  cpSync(PLUGIN_SOURCE, plugin, { recursive: true });
  const skillDir = join(plugin, "skills", "lark-doc");
  const unrelatedCwd = join(sandbox, "some other project");
  const binDir = join(sandbox, "fake bin");
  mkdirSync(unrelatedCwd, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeExecutable(join(binDir, "lark-cli"), `#!/bin/zsh\nprint -r -- ${JSON.stringify(ENVELOPE).replaceAll("$", "\\$")}\n`);

  const commands = documentedCommands(join(skillDir, "references", "lark-doc-word-stat.md"));
  assert.equal(commands.length, 2, "both documented word-stat commands are checked");
  for (const command of commands) {
    assert.doesNotMatch(command, /python3 skills\/lark-doc\/scripts\/doc_word_stat\.py/);
    const script = `LARK_DOC_SKILL_DIR=${"'"}${skillDir.replaceAll("'", "'\\''")}'\nURL='https://example.feishu.cn/docx/doxcnFixture'\n${command}\n`;
    const result = spawnSync("/bin/zsh", ["-f", "-c", script], {
      cwd: unrelatedCwd,
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `${command}\n${result.stderr}`);
    const stats = JSON.parse(result.stdout);
    assert.equal(stats.word_count, 10);
    assert.equal(stats.char_count, 15);
  }

  // The previous cwd-relative form fails outside the repository, which is why
  // the overlay rewrites it.
  const legacy = spawnSync("/bin/zsh", ["-f", "-c", "python3 skills/lark-doc/scripts/doc_word_stat.py --protocol xml --lark-json"], {
    cwd: unrelatedCwd,
    input: ENVELOPE,
    encoding: "utf8",
  });
  assert.notEqual(legacy.status, 0);

  const pandas = spawnSync("python3", ["-c", "import pandas"], { encoding: "utf8" });
  if (pandas.status !== 0) {
    console.log("sheets_df round trip skipped: pandas is not installed (optional dependency)");
  } else {
    const sheetsScripts = join(plugin, "skills", "lark-sheets", "scripts");
    const roundTrip = spawnSync(
      "python3",
      [
        "-c",
        [
          "import sys",
          "sys.path.insert(0, sys.argv[1])",
          "import pandas as pd",
          "from sheets_df import df_to_sheet, sheet_to_df",
          "df = pd.DataFrame({'a': [1, 2], 'b': ['x', 'y']})",
          "restored = sheet_to_df(df_to_sheet(df, 'S'))",
          "assert restored.equals(df), restored",
        ].join("\n"),
        sheetsScripts,
      ],
      { cwd: unrelatedCwd, encoding: "utf8" },
    );
    assert.equal(roundTrip.status, 0, roundTrip.stderr);
  }

  console.log("helper script tests passed");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
