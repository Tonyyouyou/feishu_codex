# Feishu Local Policy

This policy applies to every skill bundled in the `feishu-local` plugin: `feishu-office` and the official `lark-shared`, `lark-doc`, `lark-sheets`, `lark-drive`, and `lark-wiki` skills. It applies in Codex and in Claude Code, whether the user starts from `feishu-office` or invokes a `lark-*` skill directly.

## Precedence

When an official `lark-*` skill or reference conflicts with this policy, follow this policy. Upstream examples that already contain `--yes`, prefer `--as bot`, recommend `lark-cli update`, or drill into unsupported resources show upstream defaults. They do not permit skipping the rules below.

## Identity

- Use `--as user` for the user's documents, spreadsheets, Drive files, and Wiki spaces.
- Do not switch to `--as bot` silently. This overrides upstream advice to prefer bot identity for automation and to continue as bot after user authorization fails. Use `--as bot` only when the user explicitly asks for the app's own view.
- If user authorization is missing or expired, follow the split login flow in `lark-shared` instead of changing identity.

## Confirmation

An explicit user request authorizes a narrow routine write (see [safety.md](safety.md)). Before any of the following, show the exact action and target and wait for the user's explicit answer:

- Deleting any existing resource, object, or content, including but not limited to documents, sheets, rows, columns, blocks, comments, files, folders, Drive versions, filters, conditional formats, charts, pivot tables, floating images, and cover images. This includes cleanup, repair, and delete-and-recreate steps.
- `docs +update` in overwrite mode, document history revert, or Drive version revert.
- Permission, sharing, or membership changes, including adding or removing Wiki space members and creating Wiki spaces.
- Clearing a large or unspecified spreadsheet range, bulk replacement, or any replacement whose range and count the user's request did not state.
- `drive +push --delete-remote` and `drive +pull --delete-local`.
- Any command that exits with code 10 and `error.type == "confirmation_required"`.

This applies to every child operation of a batch command, even when the CLI does not gate the command (for example `wiki +member-add`), and even when an upstream example already includes `--yes`. A dry-run, a preview, parameter validation, a unique match, or a count you inferred is evidence to show the user, not consent. Show the action, the resource title or URL, the affected block, range, member, or version, and whether recovery is possible. If the user declines or does not answer, stop.

## Command Construction

- When a process API is available, pass arguments as an argv array.
- When using a shell, quote every argument. Pass complex content through stdin or a quoted heredoc (`<<'EOF'`).
- Never concatenate user content into `sh -c`, `bash -c`, `zsh -c`, or `eval`. Never reconstruct the command through a shell string.
- After the user confirms, add `--yes` to the actual `lark-cli` arguments, before any heredoc start marker or pipe, and only for commands that accept `--yes`. This replaces the upstream instruction to put `--yes` at the end of the original argv or to use `exec.Command(argv...)`.
- Judge success by exit code 0 and `ok == true`, not by a top-level `code`.

## Credentials

- Never print the App Secret, access tokens, refresh tokens, device codes, raw authorization JSON, or credential files.
- Use a device code only to finish the login attempt that is in progress, after the user says authorization is done. Never show it to the user, write it to a file, or reuse it for a later login; start a new login instead.
- Keep credentials in the CLI's macOS Keychain-backed store and authorize each Mac separately.

## Authorization QR Codes

- `lark-cli auth qrcode --output` accepts only a relative path. Run it from a temporary working directory and pass a relative file name.
- On macOS, open the PNG with `open` and also show the verification URL exactly as returned.
- Delete the temporary image after the authorization flow.

## CLI Version

Do not run `lark-cli update`, even when `_notice.update` appears or upstream text says to always use it. This plugin pins the CLI and bundled skill versions. When an update is relevant, tell the user to run `update.command` from the plugin repository.

## Authorization Scope

Request only the scope or business domain the task needs, such as `--domain docs` or a single `--scope`. Do not use `--domain all` unless the user explicitly asks for all permissions.

## Supported Scope

This plugin bundles only `lark-shared`, `lark-doc`, `lark-sheets`, `lark-drive`, and `lark-wiki`, and runs on the user's Mac with the local `lark-cli`.

- Base/Bitable: only Drive import, export, and copy, and comments through Drive using IDs the user provides, are supported. Record and table operations are not supported. Do not drill into Base embedded in a document, even where `lark-doc` says to; report it as an unsupported embedded resource with its token.
- Whiteboards: creating a new whiteboard with its complete content (mermaid, PlantUML, or SVG) through document XML is supported. Inserting a blank whiteboard to fill in later, editing an existing whiteboard, and mind maps that depend on a whiteboard are not supported.
- `lark-markdown`, IM and messages, OKR, slides (including importing files as slides), contacts, notes (`note`), and mind notes (`mindnotes`) are not supported. These limits apply even when a bundled command accepts that resource type.
- Contact, IM, and department lookups, including raw OpenAPI calls, are not available. Whenever a task needs a user, group, or department ID, ask the user for it.
- If a task needs a skill that is not bundled, stop and say so. Do not read missing skill files and do not improvise raw OpenAPI calls.
- To add Wiki space members by person, group, or department name, ask the user for the matching ID (open_id, chat_id, or department ID). Do not look it up.

## Helper Scripts

- Address bundled helper scripts from their skill directory, never from the current working directory. The skill directory is the folder that contains the skill's `SKILL.md`; Claude Code reports it as the skill's base directory.
- `lark-doc` word counts: set `LARK_DOC_SKILL_DIR` to the `lark-doc` skill directory and run `python3 "$LARK_DOC_SKILL_DIR/scripts/doc_word_stat.py"`, keeping the quotes so paths with spaces work.
- `lark-sheets` DataFrame helpers: add the `lark-sheets` skill's `scripts` directory to `sys.path` (or `PYTHONPATH`) before `from sheets_df import ...`. The helper needs pandas, which is optional. Without pandas, use the plain JSON form of `+table-put` and `+table-get`.
