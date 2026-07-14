# Feishu Write Safety

Apply these rules to every write operation.

## Routine Writes

An explicit user request authorizes a narrow append, exact text replacement, bounded cell write, formula change, or formatting change. Fetch the target first and verify it afterward.

## Confirm Again

Require explicit confirmation immediately before:

- Full document overwrite or history revert.
- Document, sheet, row, column, block, comment, or file deletion.
- Permission or sharing changes.
- Clearing a large or unspecified spreadsheet range.
- Replacing many matches when the affected count was not stated.
- Any command that exits with code 10 and `error.type == "confirmation_required"`.

Show the action, resource title or URL, affected block/range, and whether recovery is available. After approval, retry the original argv with `--yes` appended. Never reconstruct the command through a shell string.

## Credentials

- Keep App Secret and tokens in the CLI's macOS Keychain-backed store.
- Never print credential files or raw authorization JSON.
- Display the verification URL because the user must open it, but do not persist the device code.
- Delete temporary QR images after the authorization flow.
- Do not copy credentials between Macs. Authorize each Mac independently.

## Retry Discipline

- Parse the JSON success envelope using `ok == true`.
- On timeout or unclear output, re-fetch before retrying a write.
- Do not repeat create, append, copy, or insert merely because a response was not rendered.
- Respect rate-limit hints and bounded retries from the official CLI.
