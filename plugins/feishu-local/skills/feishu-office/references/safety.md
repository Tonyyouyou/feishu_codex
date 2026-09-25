# Feishu Write Safety

Apply these rules to every write operation, together with [local-policy.md](local-policy.md).

## Routine Writes

An explicit user request authorizes a narrow append, exact text replacement, bounded cell write, formula change, or formatting change. Fetch the target first and verify it afterward.

## Confirm Again

The Confirmation section of the local policy lists the operations that need a second, explicit answer, including every command that exits with code 10 and `confirmation_required`. When asking, show the action, resource title or URL, affected block/range/member/version, and whether recovery is available. Add `--yes` only after that answer, as described in the Command Construction section; never reconstruct the command through a shell string.

## Credentials

Follow the Credentials and Authorization QR Codes sections of the local policy. Do not copy credentials between Macs; authorize each Mac independently.

## Retry Discipline

- Parse the JSON success envelope using `ok == true`.
- On timeout or unclear output, re-fetch before retrying a write.
- Do not repeat create, append, copy, or insert merely because a response was not rendered.
- Respect rate-limit hints and bounded retries from the official CLI.
