#!/usr/bin/env node

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { copyRepository } from "./lib/fakes.mjs";

const sandbox = mkdtempSync(join(tmpdir(), "feishu local package "));
try {
  const repo = copyRepository(join(sandbox, "repo"));
  mkdirSync(join(repo, ".humanize", "plans"), { recursive: true });
  writeFileSync(join(repo, ".humanize", "plans", "local-plan.md"), "local working notes\n");

  const output = join(sandbox, "dist out");
  const result = spawnSync(process.execPath, [join(repo, "scripts", "package.mjs"), output], { encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const archive = readdirSync(output).find((name) => name.endsWith(".zip"));
  assert.ok(archive, "package.mjs must produce a ZIP");

  const listing = spawnSync("/usr/bin/zipinfo", ["-1", join(output, archive)], { encoding: "utf8" });
  assert.equal(listing.status, 0, listing.stderr);
  const entries = listing.stdout.split("\n").filter(Boolean);
  for (const expected of [
    "feishu-local-marketplace/.claude-plugin/marketplace.json",
    "feishu-local-marketplace/plugins/feishu-local/.claude-plugin/plugin.json",
    "feishu-local-marketplace/plugins/feishu-local/.claude-plugin/marketplace.json",
    "feishu-local-marketplace/plugins/feishu-local/.codex-plugin/plugin.json",
    "feishu-local-marketplace/plugins/feishu-local/skills/feishu-office/references/local-policy.md",
  ]) {
    assert.ok(entries.includes(expected), `ZIP is missing ${expected}`);
  }
  assert.deepEqual(entries.filter((entry) => entry.split("/").includes(".humanize")), [], "ZIP must not contain .humanize/");

  console.log("package test passed");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
