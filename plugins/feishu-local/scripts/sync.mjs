// Upstream skill sync, split into a staging step and a recoverable commit.
//
// Staging copies the official skills into a temporary directory, normalizes
// them, re-applies the local overlay, and validates the result. Only a fully
// staged tree is committed: the five lark-* directories, the upstream license
// notice, and upstream.lock.json are swapped in as one unit, and any failure
// while swapping restores the previous content before the error propagates.

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { applyOverlay, checkOverlay, checkPolicy } from "./overlay.mjs";
import { checkSkills } from "./checks.mjs";

export const NOTICE_FILE = join("THIRD_PARTY_NOTICES", "larksuite-cli-LICENSE.txt");
export const LOCK_FILE = "upstream.lock.json";

export function normalizeBundledSkill(skillPath) {
  const contents = readFileSync(skillPath, "utf8");
  const lines = contents.split("\n");
  if (lines[0] !== "---") throw new Error(`Skill frontmatter 缺少起始标记: ${skillPath}`);
  const frontmatterEnd = lines.indexOf("---", 1);
  if (frontmatterEnd < 0) throw new Error(`Skill frontmatter 缺少结束标记: ${skillPath}`);
  const normalized = lines.filter((line, index) => index > frontmatterEnd || !/^version:\s*/.test(line));
  writeFileSync(skillPath, normalized.join("\n"), { mode: 0o644 });
}

export function syncItems(skillNames) {
  return [...skillNames.map((name) => join("skills", name)), NOTICE_FILE, LOCK_FILE];
}

// Builds the next plugin content for `version` from an extracted upstream tree
// (`upstreamRoot` contains package.json, LICENSE and skills/). Returns the
// staging directory; the caller owns its removal.
export function stageUpstream({ upstreamRoot, pluginPath, lock, version, commit, resolvedAt }) {
  const skillNames = lock.larkCli.skills;
  const upstreamPackage = JSON.parse(readFileSync(join(upstreamRoot, "package.json"), "utf8"));
  if (upstreamPackage.version !== version) {
    throw new Error(`官方 tag 版本不匹配：期望 ${version}，实际 ${upstreamPackage.version}`);
  }

  const stagingDir = mkdtempSync(join(tmpdir(), "feishu-local-stage-"));
  try {
    const skillsDir = join(stagingDir, "skills");
    for (const skillName of skillNames) {
      const sourceSkill = join(upstreamRoot, "skills", skillName);
      if (!existsSync(join(sourceSkill, "SKILL.md"))) throw new Error(`官方 tag 缺少 Skill: ${skillName}`);
      cpSync(sourceSkill, join(skillsDir, skillName), { recursive: true });
      normalizeBundledSkill(join(skillsDir, skillName, "SKILL.md"));
    }
    // Overlay blocks link to the local policy in feishu-office, which a sync never
    // replaces; stage a copy so the policy checks see the complete skill tree.
    cpSync(join(pluginPath, "skills", "feishu-office"), join(skillsDir, "feishu-office"), { recursive: true });
    applyOverlay(skillsDir);
    const errors = [...checkOverlay(skillsDir), ...checkPolicy(skillsDir), ...checkSkills(skillsDir, skillNames)];
    if (errors.length) throw new Error(`上游 Skills 暂存校验失败:\n- ${errors.join("\n- ")}`);

    const license = join(upstreamRoot, "LICENSE");
    if (!existsSync(license)) throw new Error("官方 tag 缺少 LICENSE");
    mkdirSync(dirname(join(stagingDir, NOTICE_FILE)), { recursive: true });
    cpSync(license, join(stagingDir, NOTICE_FILE));

    const nextLock = structuredClone(lock);
    nextLock.larkCli.version = version;
    nextLock.larkCli.skillsVersion = version;
    nextLock.larkCli.release = `https://github.com/larksuite/cli/releases/tag/v${version}`;
    nextLock.larkCli.commit = commit;
    nextLock.larkCli.resolvedAt = resolvedAt;
    writeFileSync(join(stagingDir, LOCK_FILE), `${JSON.stringify(nextLock, null, 2)}\n`, { mode: 0o644 });
    return { stagingDir, lock: nextLock };
  } catch (error) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

// Swaps the staged items into `pluginPath`. `onCommitProgress(event, item)` is
// called with "removed" after an old item is deleted and "replaced" after the
// new one is in place; it lets tests inject failures at precise points.
export function commitStaged({ stagingDir, pluginPath, skillNames, onCommitProgress = () => {} }) {
  const backupRoot = mkdtempSync(join(tmpdir(), "feishu-local-backup-"));
  const touched = [];
  try {
    for (const item of syncItems(skillNames)) {
      const target = join(pluginPath, item);
      const staged = join(stagingDir, item);
      if (!existsSync(staged)) throw new Error(`暂存区缺少 ${item}`);
      const existed = existsSync(target);
      if (existed) cpSync(target, join(backupRoot, item), { recursive: true });
      touched.push({ item, existed });
      rmSync(target, { recursive: true, force: true });
      onCommitProgress("removed", item);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(staged, target, { recursive: true });
      onCommitProgress("replaced", item);
    }
  } catch (error) {
    try {
      for (const { item, existed } of touched.reverse()) {
        const target = join(pluginPath, item);
        rmSync(target, { recursive: true, force: true });
        if (existed) cpSync(join(backupRoot, item), target, { recursive: true });
      }
    } catch (restoreError) {
      throw new Error(`同步失败且恢复未完成，旧内容备份保留在 ${backupRoot}: ${restoreError.message}（原始错误: ${error.message}）`);
    }
    rmSync(backupRoot, { recursive: true, force: true });
    throw error;
  }
  rmSync(backupRoot, { recursive: true, force: true });
}

// `fetchUpstream(version)` resolves to `{ root, commit, cleanup? }`.
export async function syncUpstream({ pluginPath, lock, version, fetchUpstream, onCommitProgress, now = new Date() }) {
  const upstream = await fetchUpstream(version);
  try {
    const { stagingDir, lock: nextLock } = stageUpstream({
      upstreamRoot: upstream.root,
      pluginPath,
      lock,
      version,
      commit: upstream.commit,
      resolvedAt: now.toISOString().slice(0, 10),
    });
    try {
      commitStaged({ stagingDir, pluginPath, skillNames: lock.larkCli.skills, onCommitProgress });
    } finally {
      rmSync(stagingDir, { recursive: true, force: true });
    }
    return nextLock;
  } finally {
    upstream.cleanup?.();
  }
}

// The update flow. Installation side effects (`installCli`, `refreshInstall`)
// run only after an optional upstream sync has been fully committed.
export async function runUpdate({ pluginPath, lock, latestVersion, confirmUpgrade, fetchUpstream, installCli, refreshInstall, onCommitProgress }) {
  let current = lock;
  if (latestVersion && latestVersion !== lock.larkCli.version && (await confirmUpgrade(latestVersion))) {
    current = await syncUpstream({ pluginPath, lock, version: latestVersion, fetchUpstream, onCommitProgress });
  }
  installCli(current);
  await refreshInstall(current);
  return current;
}
