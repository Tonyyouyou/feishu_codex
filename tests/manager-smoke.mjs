#!/usr/bin/env node

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MANAGER = join(ROOT, "plugins", "feishu-local", "scripts", "manager.mjs");
const SECRET_MARKERS = ["super-secret-token", "super-secret-device-code"];

function writeExecutable(path, contents) {
  writeFileSync(path, contents, { mode: 0o755 });
  chmodSync(path, 0o755);
}

function runManager(home, binDir, command) {
  const result = spawnSync(process.execPath, [MANAGER, command], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: home,
      PATH: `${binDir}:/usr/bin:/bin`,
    },
    encoding: "utf8",
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  for (const marker of SECRET_MARKERS) assert.equal(output.includes(marker), false, `${command} leaked ${marker}`);
  return { ...result, output };
}

const sandbox = mkdtempSync(join(tmpdir(), "feishu-local-manager-test-"));
try {
  const home = join(sandbox, "home");
  const binDir = join(sandbox, "bin");
  mkdirSync(join(home, ".agents", "plugins"), { recursive: true });
  mkdirSync(binDir, { recursive: true });

  writeExecutable(
    join(binDir, "npm"),
    `#!/bin/zsh
if [[ "$1" == "prefix" ]]; then
  print -r -- "$HOME/.npm-global"
elif [[ "$1" == "view" ]]; then
  print -r -- '"1.0.69"'
fi
exit 0
`,
  );
  writeExecutable(
    join(binDir, "lark-cli"),
    `#!/bin/zsh
if [[ "$1" == "version" || "$1" == "--version" ]]; then
  print -r -- "lark-cli version 1.0.69"
elif [[ "$1" == "auth" && "$2" == "status" ]]; then
  print -r -- '{"identity":"user","verified":true,"accessToken":"super-secret-token","device_code":"super-secret-device-code","identities":{"user":{"userName":"Test User","tokenStatus":"valid","scope":["docs:read"]}}}'
fi
exit 0
`,
  );
  writeExecutable(join(binDir, "codex"), "#!/bin/zsh\nexit 0\n");

  const marketplacePath = join(home, ".agents", "plugins", "marketplace.json");
  writeFileSync(
    marketplacePath,
    `${JSON.stringify({
      name: "personal",
      interface: { displayName: "My Plugins" },
      plugins: [
        {
          name: "existing-plugin",
          source: { source: "local", path: "./plugins/existing-plugin" },
          policy: { installation: "AVAILABLE", authentication: "ON_USE" },
          category: "Productivity",
        },
      ],
    }, null, 2)}\n`,
  );

  const install = runManager(home, binDir, "install");
  assert.equal(install.status, 0, install.output);
  assert.equal(existsSync(join(home, "plugins", "feishu-local", ".codex-plugin", "plugin.json")), true);
  assert.equal(existsSync(join(home, "plugins", "feishu-local", "skills", "lark-sheets", "SKILL.md")), true);

  const marketplace = JSON.parse(readFileSync(marketplacePath, "utf8"));
  assert.equal(marketplace.interface.displayName, "My Plugins");
  assert.deepEqual(marketplace.plugins.map((item) => item.name), ["existing-plugin", "feishu-local"]);

  const doctor = runManager(home, binDir, "doctor");
  assert.equal(doctor.status, 0, doctor.output);
  assert.match(doctor.output, /飞书用户授权有效: user/);

  const validate = runManager(home, binDir, "validate");
  assert.equal(validate.status, 0, validate.output);

  const uninstall = runManager(home, binDir, "uninstall");
  assert.equal(uninstall.status, 0, uninstall.output);
  assert.equal(existsSync(join(home, "plugins", "feishu-local")), false);
  const afterUninstall = JSON.parse(readFileSync(marketplacePath, "utf8"));
  assert.deepEqual(afterUninstall.plugins.map((item) => item.name), ["existing-plugin"]);

  const safety = readFileSync(join(ROOT, "plugins", "feishu-local", "skills", "feishu-office", "references", "safety.md"), "utf8");
  assert.match(safety, /confirmation_required/);
  assert.match(safety, /Never reconstruct the command through a shell string/);

  const brokenHome = join(sandbox, "broken-home");
  const brokenMarketplace = join(brokenHome, ".agents", "plugins", "marketplace.json");
  mkdirSync(dirname(brokenMarketplace), { recursive: true });
  writeFileSync(brokenMarketplace, "not-json\n");
  const brokenInstall = runManager(brokenHome, binDir, "install");
  assert.notEqual(brokenInstall.status, 0);
  assert.equal(readFileSync(brokenMarketplace, "utf8"), "not-json\n");

  console.log("manager smoke test passed");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
