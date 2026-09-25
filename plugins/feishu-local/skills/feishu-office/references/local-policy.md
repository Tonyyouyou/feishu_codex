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

- Deleting a document, sheet, row, column, block, comment, file, folder, or Drive version.
- `docs +update` in overwrite mode, document history revert, or Drive version revert.
- Permission, sharing, or membership changes, including adding or removing Wiki space members and creating Wiki spaces.
- Clearing a large or unspecified spreadsheet range, or replacing many matches when the affected count was not stated.
- `drive +push --delete-remote` and `drive +pull --delete-local`.
- Any command that exits with code 10 and `error.type == "confirmation_required"`.

This applies even when the CLI does not gate the command (for example `wiki +member-add`) and even when an upstream example already includes `--yes`. Show the action, the resource title or URL, the affected block, range, member, or version, and whether recovery is possible. If the user declines or does not answer, stop.

## Command Construction

- When a process API is available, pass arguments as an argv array.
- When using a shell, quote every argument. Pass complex content through stdin or a quoted heredoc (`<<'EOF'`).
- Never concatenate user content into `sh -c`, `bash -c`, `zsh -c`, or `eval`. Never reconstruct the command through a shell string.
- After the user confirms, add `--yes` to the actual `lark-cli` arguments, before any heredoc start marker or pipe, and only for commands that accept `--yes`. This replaces the upstream instruction to put `--yes` at the end of the original argv or to use `exec.Command(argv...)`.
- Judge success by exit code 0 and `ok == true`, not by a top-level `code`.

## Credentials

- Never print the App Secret, access tokens, refresh tokens, device codes, raw authorization JSON, or credential files.
- Do not store or reuse a device code or verification URL. Start a new login when authorization is needed again.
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

- Base/Bitable: only Drive import, export, and copy, and comments through Drive, are supported. Record and table operations are not supported. Do not drill into Base embedded in a document, even where `lark-doc` says to; report it as an unsupported embedded resource with its token.
- Whiteboards: creating a new whiteboard through document XML is supported. Editing an existing whiteboard, and mind maps that depend on a whiteboard, are not supported.
- `lark-markdown`, IM and messages, OKR, slides, contacts, and notes are not supported.
- If a task needs a skill that is not bundled, stop and say so. Do not read missing skill files and do not improvise raw OpenAPI calls.
- To add Wiki space members by person, group, or department name, ask the user for the matching ID (open_id, chat_id, or department ID). Do not look it up.

## Helper Scripts

- Address bundled helper scripts from their skill directory, never from the current working directory. The skill directory is the folder that contains the skill's `SKILL.md`; Claude Code reports it as the skill's base directory.
- `lark-doc` word counts: set `LARK_DOC_SKILL_DIR` to the `lark-doc` skill directory and run `python3 "$LARK_DOC_SKILL_DIR/scripts/doc_word_stat.py"`, keeping the quotes so paths with spaces work.
- `lark-sheets` DataFrame helpers: add the `lark-sheets` skill's `scripts` directory to `sys.path` (or `PYTHONPATH`) before `from sheets_df import ...`. The helper needs pandas, which is optional. Without pandas, use the plain JSON form of `+table-put` and `+table-get`.
