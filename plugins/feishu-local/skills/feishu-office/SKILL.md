---
name: feishu-office
description: Operate a user's personal Feishu/Lark Docs, Sheets, Drive files, and Wiki resources through the locally installed official lark-cli. Use when the user provides a Feishu/Lark/Doubao document, wiki, or spreadsheet URL/token; asks to search cloud files; or wants to read, create, copy, edit, format, comment on, import, or export Feishu documents and spreadsheets.
---

# Feishu Office

Use the official `lark-cli` installed on the current Mac. Do not use a custom MCP server, browser automation, or bot identity for personal resources.

## Prepare

1. Read the bundled official `../lark-shared/SKILL.md` completely before any authentication or Feishu operation.
2. Read the matching bundled official skill completely before acting:
   - Documents and document blocks: `../lark-doc/SKILL.md`.
   - Spreadsheets and cells: `../lark-sheets/SKILL.md`.
   - Cloud search, copies, comments, and permissions: `../lark-drive/SKILL.md`.
   - Wiki spaces and nodes: `../lark-wiki/SKILL.md`.
3. Read every task-specific reference required by the selected official skill before invoking a command.
4. If a required skill or `lark-cli` is missing, run this plugin's `scripts/doctor.command`. Do not improvise an OpenAPI call before repairing installation.

## Route

Read [routing.md](references/routing.md) before choosing a service. Route by URL path and resource token, not by hostname. Treat `doubao.com` document and sheet URLs the same as equivalent Feishu URLs.

Use `--as user` for personal documents and spreadsheets. Never silently fall back to `--as bot`; bot identity cannot see the user's personal cloud space.

## Execute

1. Confirm the target resource and requested change from the user's prompt.
2. Fetch the smallest useful scope before editing.
3. Prefer official shortcut commands (`+fetch`, `+update`, `+cells-get`, and similar) over raw OpenAPI calls.
4. Pass command arguments as an argv array. Do not concatenate user content into `sh -c`, `bash -c`, or `zsh -c` strings.
5. Judge CLI success by exit code zero and `ok == true`. Do not test for a top-level `code == 0`.
6. Re-fetch the affected scope after writing and report the verified result.

## Protect Data

Read [safety.md](references/safety.md) before every write. Never expose app secrets, access tokens, refresh tokens, device codes, or raw credential files.

Treat an explicit user request to append or make a narrow edit as authorization for that routine write. Ask again before overwrite, delete, history revert, permission changes, large range clear, or any command that returns `confirmation_required`. Never add `--yes` unless the user explicitly approves the displayed action and target.

## Handle Errors

- Missing user authorization: follow the split login flow in `lark-shared`; show the exact verification URL and QR code, then finish the device-code exchange only after the user confirms authorization.
- Missing user scope: request only the missing scope or the narrow `docs`/`drive` domain. Do not request all scopes by default.
- Missing bot scope: provide the returned console URL; do not run user login as a bot fix.
- Stale block ID: re-fetch with IDs after structural document edits before issuing another block operation.
- Unknown sheet: run workbook inspection first. Never guess `Sheet1`.
- Ambiguous write result: inspect the command result and re-fetch before retrying to avoid duplicate writes.

## Finish

State which document, sheet, range, or block changed. Mention any skipped unsupported embedded resource. Keep raw CLI envelopes and internal authorization details out of the user-facing response.
