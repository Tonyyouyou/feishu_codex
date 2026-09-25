#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { PLUGIN_SOURCE } from "./lib/fakes.mjs";
import { OVERLAYS, applyOverlay, checkOverlay, checkPolicy, revertOverlay } from "../plugins/feishu-local/scripts/overlay.mjs";
import { checkClaudeManifest, checkSkills } from "../plugins/feishu-local/scripts/checks.mjs";
import { runUpdate, syncUpstream } from "../plugins/feishu-local/scripts/sync.mjs";

const LOCK = JSON.parse(readFileSync(join(PLUGIN_SOURCE, "upstream.lock.json"), "utf8"));
const SKILLS = LOCK.larkCli.skills;
const NEXT_VERSION = "1.0.70";
const NEXT_COMMIT = "0123456789abcdef0123456789abcdef01234567";

function treeHash(dir) {
  const hash = createHash("sha256");
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(current, entry.name);
      hash.update(relative(dir, path));
      if (entry.isDirectory()) walk(path);
      else hash.update(readFileSync(path));
    }
  };
  walk(dir);
  return hash.digest("hex");
}

function copyPlugin(destination) {
  cpSync(PLUGIN_SOURCE, destination, { recursive: true });
  return destination;
}

// Rebuilds what the official tag contains: skills without the local overlay
// and with the `version:` frontmatter lines that normalization removes.
function makeUpstreamFixture(root, pluginPath) {
  mkdirSync(join(root, "skills"), { recursive: true });
  for (const skill of SKILLS) cpSync(join(pluginPath, "skills", skill), join(root, "skills", skill), { recursive: true });
  revertOverlay(join(root, "skills"));
  for (const skill of SKILLS) {
    const path = join(root, "skills", skill, "SKILL.md");
    const lines = readFileSync(path, "utf8").split("\n");
    lines.splice(1, 0, `version: ${NEXT_VERSION}`);
    writeFileSync(path, lines.join("\n"));
  }
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@larksuite/cli", version: NEXT_VERSION }));
  cpSync(join(pluginPath, "THIRD_PARTY_NOTICES", "larksuite-cli-LICENSE.txt"), join(root, "LICENSE"));
  return root;
}

function fetchFrom(root) {
  return async (version) => {
    assert.equal(version, NEXT_VERSION);
    return { root, commit: NEXT_COMMIT };
  };
}

async function updateWithCounters({ pluginPath, upstreamRoot, onCommitProgress, confirm = true }) {
  const calls = { installCli: 0, refreshInstall: 0 };
  let error = null;
  try {
    await runUpdate({
      pluginPath,
      lock: JSON.parse(readFileSync(join(pluginPath, "upstream.lock.json"), "utf8")),
      latestVersion: NEXT_VERSION,
      confirmUpgrade: async () => confirm,
      fetchUpstream: fetchFrom(upstreamRoot),
      installCli: () => {
        calls.installCli += 1;
      },
      refreshInstall: async () => {
        calls.refreshInstall += 1;
      },
      onCommitProgress,
    });
  } catch (caught) {
    error = caught;
  }
  return { calls, error };
}

const sandbox = mkdtempSync(join(tmpdir(), "feishu local overlay "));
try {
  // The committed skills already carry the overlay, and it is idempotent.
  const skillsCopy = join(copyPlugin(join(sandbox, "idempotent plugin")), "skills");
  const committed = treeHash(skillsCopy);
  assert.deepEqual(checkOverlay(skillsCopy), []);
  assert.deepEqual(checkPolicy(skillsCopy), []);
  assert.deepEqual(applyOverlay(skillsCopy), []);
  revertOverlay(skillsCopy);
  assert.equal(checkOverlay(skillsCopy).length > 0, true);
  applyOverlay(skillsCopy);
  const once = treeHash(skillsCopy);
  applyOverlay(skillsCopy);
  assert.equal(treeHash(skillsCopy), once, "applying the overlay twice must be byte-identical");
  assert.equal(once, committed, "overlay must reproduce the committed skills from upstream text");
  const lines = readFileSync(join(skillsCopy, "lark-shared", "SKILL.md"), "utf8").split("\n");
  assert.equal(lines.filter((line) => line === "<!-- feishu-local:overlay:local-policy:start -->").length, 1);

  // Every replacement is checked by content, not by marker count.
  for (const entry of OVERLAYS) {
    const copy = join(copyPlugin(join(sandbox, `negative ${entry.id}`)), "skills");
    const path = join(copy, entry.file);
    const text = readFileSync(path, "utf8");
    if (entry.kind === "replace") {
      writeFileSync(path, text.replaceAll(entry.replace, "rewritten by hand"));
      assert.match(checkOverlay(copy).join("\n"), new RegExp(`${entry.id}: 缺少替换后的文本`));
      writeFileSync(path, text.replaceAll(entry.replace, entry.find));
      assert.match(checkOverlay(copy).join("\n"), new RegExp(`${entry.id}: 仍包含未替换的上游原文`));
      writeFileSync(path, text.replaceAll(entry.replace, "upstream wording changed"));
      assert.throws(() => applyOverlay(copy), new RegExp(`${entry.id}: 找不到上游原文`));
    } else {
      const start = `<!-- feishu-local:overlay:${entry.id}:start -->`;
      const end = `<!-- feishu-local:overlay:${entry.id}:end -->`;
      const block = text.slice(text.indexOf(start), text.indexOf(end) + end.length);
      writeFileSync(path, text.replace(block, ""));
      assert.match(checkOverlay(copy).join("\n"), new RegExp(`${entry.id}: 应恰好有一个区块`));
      writeFileSync(path, `${text}\n${block}\n`);
      assert.match(checkOverlay(copy).join("\n"), new RegExp(`${entry.id}: 应恰好有一个区块`));
      writeFileSync(path, text.replace(block, block.replace(entry.content, "edited by hand")));
      assert.match(checkOverlay(copy).join("\n"), new RegExp(`${entry.id}: 区块内容与定义不一致`));
      writeFileSync(path, text.replace(block, "").replace(entry.after, "anchor removed\n"));
      assert.throws(() => applyOverlay(copy), new RegExp(`${entry.id}: 锚点应恰好出现一次`));
    }
  }

  // Policy checks and `validate` fail on a missing policy, section, or block.
  const policyCopy = copyPlugin(join(sandbox, "policy plugin"));
  const policyPath = join(policyCopy, "skills", "feishu-office", "references", "local-policy.md");
  const policyText = readFileSync(policyPath, "utf8");
  writeFileSync(policyPath, policyText.replace("## Identity\n", "## Identity Notes\n"));
  assert.deepEqual(checkPolicy(join(policyCopy, "skills")), ["共同策略缺少小节: Identity"]);
  const validateBroken = spawnSync(process.execPath, [join(policyCopy, "scripts", "manager.mjs"), "validate"], { encoding: "utf8" });
  assert.notEqual(validateBroken.status, 0);
  assert.match(validateBroken.stderr, /共同策略缺少小节: Identity/);
  rmSync(policyPath);
  assert.match(checkPolicy(join(policyCopy, "skills")).join("\n"), /缺少共同策略文件/);

  const blocklessCopy = copyPlugin(join(sandbox, "blockless plugin"));
  revertOverlay(join(blocklessCopy, "skills"), OVERLAYS.filter((entry) => entry.id === "local-policy"));
  const validateBlockless = spawnSync(process.execPath, [join(blocklessCopy, "scripts", "manager.mjs"), "validate"], { encoding: "utf8" });
  assert.notEqual(validateBlockless.status, 0);
  assert.match(validateBlockless.stderr, /overlay local-policy: 应恰好有一个区块/);

  // Successful sync from an upstream fixture reproduces the committed plugin.
  const syncPlugin = copyPlugin(join(sandbox, "sync plugin"));
  const upstream = makeUpstreamFixture(join(sandbox, "upstream fixture"), syncPlugin);
  const codexManifest = JSON.parse(readFileSync(join(syncPlugin, ".codex-plugin", "plugin.json"), "utf8"));
  const skillsBefore = treeHash(join(syncPlugin, "skills"));
  const nextLock = await syncUpstream({ pluginPath: syncPlugin, lock: LOCK, version: NEXT_VERSION, fetchUpstream: fetchFrom(upstream) });
  assert.equal(treeHash(join(syncPlugin, "skills")), skillsBefore, "synced skills must equal committed skills");
  const writtenLock = JSON.parse(readFileSync(join(syncPlugin, "upstream.lock.json"), "utf8"));
  assert.deepEqual(writtenLock, nextLock);
  assert.equal(writtenLock.larkCli.version, NEXT_VERSION);
  assert.equal(writtenLock.larkCli.skillsVersion, NEXT_VERSION);
  assert.equal(writtenLock.larkCli.commit, NEXT_COMMIT);
  assert.deepEqual(checkOverlay(join(syncPlugin, "skills")), []);
  assert.deepEqual(checkSkills(join(syncPlugin, "skills"), SKILLS), []);
  assert.deepEqual(checkClaudeManifest(syncPlugin, codexManifest), []);
  for (const skill of SKILLS) {
    assert.doesNotMatch(readFileSync(join(syncPlugin, "skills", skill, "SKILL.md"), "utf8"), /^version:/m);
  }
  const afterFirstSync = treeHash(syncPlugin);
  await syncUpstream({ pluginPath: syncPlugin, lock: writtenLock, version: NEXT_VERSION, fetchUpstream: fetchFrom(upstream) });
  assert.equal(treeHash(syncPlugin), afterFirstSync, "repeating the sync must not change anything");

  const success = await updateWithCounters({ pluginPath: copyPlugin(join(sandbox, "update success")), upstreamRoot: upstream });
  assert.equal(success.error, null);
  assert.deepEqual(success.calls, { installCli: 1, refreshInstall: 1 });
  const declined = await updateWithCounters({ pluginPath: copyPlugin(join(sandbox, "update declined")), upstreamRoot: upstream, confirm: false });
  assert.equal(declined.error, null);
  assert.deepEqual(declined.calls, { installCli: 1, refreshInstall: 1 });

  // Staging failure: upstream wording changed under an overlay anchor.
  const driftUpstream = makeUpstreamFixture(join(sandbox, "drift fixture"), syncPlugin);
  const driftFile = join(driftUpstream, "skills", "lark-drive", "references", "lark-drive-delete.md");
  const deleteEntry = OVERLAYS.find((entry) => entry.id === "drive-delete-confirm-first");
  writeFileSync(driftFile, readFileSync(driftFile, "utf8").replace(deleteEntry.find, "上游改写后的句子。"));
  const driftPlugin = copyPlugin(join(sandbox, "drift plugin"));
  const driftBefore = treeHash(driftPlugin);
  const drift = await updateWithCounters({ pluginPath: driftPlugin, upstreamRoot: driftUpstream });
  assert.match(String(drift.error?.message), /drive-delete-confirm-first: 找不到上游原文/);
  assert.equal(treeHash(driftPlugin), driftBefore);
  assert.deepEqual(drift.calls, { installCli: 0, refreshInstall: 0 });

  // Commit failures: after one lark-* directory was replaced, and while the
  // lock file is being written. Both restore the previous content.
  for (const [event, item] of [["replaced", join("skills", "lark-shared")], ["removed", "upstream.lock.json"]]) {
    const faultPlugin = copyPlugin(join(sandbox, `fault ${event}`));
    const faultBefore = treeHash(faultPlugin);
    const fault = await updateWithCounters({
      pluginPath: faultPlugin,
      upstreamRoot: upstream,
      onCommitProgress: (progressEvent, progressItem) => {
        if (progressEvent === event && progressItem === item) throw new Error(`injected failure at ${event} ${item}`);
      },
    });
    assert.match(String(fault.error?.message), /injected failure/);
    assert.equal(treeHash(faultPlugin), faultBefore, `${event} ${item} must be rolled back`);
    assert.deepEqual(fault.calls, { installCli: 0, refreshInstall: 0 });
    assert.equal(existsSync(join(faultPlugin, "upstream.lock.json")), true);
  }

  console.log("overlay and sync tests passed");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
