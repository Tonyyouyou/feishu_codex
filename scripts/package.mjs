#!/usr/bin/env node

import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST = join(ROOT, "plugins", "feishu-local", ".codex-plugin", "plugin.json");
const PACKAGE_DIR_NAME = "feishu-local-marketplace";

if (process.platform !== "darwin") {
  console.error("错误: package.command 目前只支持 macOS。");
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
const version = String(manifest.version).split("+")[0];
const outputDir = resolve(process.argv[2] || join(ROOT, "dist"));
const archivePath = join(outputDir, `${PACKAGE_DIR_NAME}-${version}.zip`);
const checksumPath = `${archivePath}.sha256`;
const stagingRoot = mkdtempSync(join(tmpdir(), "feishu-local-package-"));
const stagingDir = join(stagingRoot, PACKAGE_DIR_NAME);

// Local working directories that never belong in a distributed package.
const EXCLUDED_TOP_LEVEL = new Set([".git", "dist", ".humanize"]);

function includeSource(sourcePath) {
  const pathFromRoot = relative(ROOT, sourcePath);
  if (!pathFromRoot) return true;
  const firstPart = pathFromRoot.split("/")[0];
  if (EXCLUDED_TOP_LEVEL.has(firstPart)) return false;
  return basename(sourcePath) !== ".DS_Store";
}

try {
  cpSync(ROOT, stagingDir, { recursive: true, force: true, filter: includeSource });
  mkdirSync(outputDir, { recursive: true });
  rmSync(archivePath, { force: true });
  rmSync(checksumPath, { force: true });

  const ditto = spawnSync(
    "/usr/bin/ditto",
    ["-c", "-k", "--norsrc", "--keepParent", stagingDir, archivePath],
    {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
      stdio: "inherit",
    },
  );
  if (ditto.error) throw ditto.error;
  if (ditto.status !== 0) throw new Error(`ditto exited with status ${ditto.status}`);
  if (!existsSync(archivePath)) throw new Error("ZIP was not created");

  const digest = createHash("sha256").update(readFileSync(archivePath)).digest("hex");
  writeFileSync(checksumPath, `${digest}  ${basename(archivePath)}\n`, { mode: 0o644 });
  console.log(`安装包: ${archivePath}`);
  console.log(`校验文件: ${checksumPath}`);
} finally {
  rmSync(stagingRoot, { recursive: true, force: true });
}
