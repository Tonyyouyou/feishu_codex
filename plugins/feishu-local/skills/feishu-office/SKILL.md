---
name: feishu-office
description: Operate a user's personal Feishu/Lark Docs, Sheets, Drive files, and Wiki resources through the locally installed official lark-cli. Use when the user provides a Feishu/Lark/Doubao document, wiki, or spreadsheet URL/token; asks to search cloud files; or wants to read, create, copy, edit, format, comment on, import, or export Feishu documents and spreadsheets.
---

# Feishu Office

Use the official `lark-cli` installed on the user's Mac. This plugin runs only locally on macOS, in Codex or Claude Code. Do not use a custom MCP server, browser automation, or bot identity for personal resources.

## Prepare

1. Read [local-policy.md](references/local-policy.md) completely. It governs every bundled skill and overrides conflicting guidance in the official skills.
2. Read the bundled official [lark-shared](../lark-shared/SKILL.md) skill completely before any authentication or Feishu operation.
3. Read the matching bundled official skill completely before acting:
   - Documents and document blocks: [lark-doc](../lark-doc/SKILL.md).
   - Spreadsheets and cells: [lark-sheets](../lark-sheets/SKILL.md).
   - Cloud search, copies, comments, and permissions: [lark-drive](../lark-drive/SKILL.md).
   - Wiki spaces and nodes: [lark-wiki](../lark-wiki/SKILL.md).
4. Read every task-specific reference required by the selected official skill before invoking a command.
5. If a required skill or `lark-cli` seems missing, check `lark-cli --version` against `larkCli.version` in this plugin's `upstream.lock.json` and run `lark-cli auth status --json`. If the CLI is missing or its version differs, ask the user to run `install.command` or `update.command` from the plugin repository. Optionally, the user can run `doctor.command` from the repository or the Codex install; it also verifies remote authorization and the Codex and Claude Code registrations. Do not improvise an OpenAPI call before the installation is repaired.

## Route

Read [routing.md](references/routing.md) before choosing a service. Route by URL path and resource token, not by hostname. Treat `doubao.com` document and sheet URLs the same as equivalent Feishu URLs.

Follow the Identity and Supported Scope sections of the local policy: personal resources use `--as user`, and unsupported resources are reported instead of improvised.

## Execute

1. Confirm the target resource and requested change from the user's prompt.
2. Fetch the smallest useful scope before editing.
3. Prefer official shortcut commands (`+fetch`, `+update`, `+cells-get`, and similar) over raw OpenAPI calls.
4. Build commands as described in the Command Construction section of the local policy.
5. Judge CLI success by exit code zero and `ok == true`. Do not test for a top-level `code == 0`.
6. Re-fetch the affected scope after writing and report the verified result.

## Protect Data

Read [safety.md](references/safety.md) before every write. It covers routine writes and retries; the Confirmation and Credentials sections of the local policy decide when to ask again and what must never be shown.

## Handle Errors

- Missing user authorization: follow the split login flow in `lark-shared`; show the exact verification URL and QR code, then finish the device-code exchange only after the user confirms authorization.
- Missing user scope: request only the missing scope or the narrow `docs`/`drive` domain.
- Missing bot scope: provide the returned console URL; do not run user login as a bot fix.
- Stale block ID: re-fetch with IDs after structural document edits before issuing another block operation.
- Unknown sheet: run workbook inspection first. Never guess `Sheet1`.
- Ambiguous write result: inspect the command result and re-fetch before retrying to avoid duplicate writes.

## Finish

State which document, sheet, range, or block changed. Mention any skipped unsupported embedded resource. Keep raw CLI envelopes and internal authorization details out of the user-facing response.
