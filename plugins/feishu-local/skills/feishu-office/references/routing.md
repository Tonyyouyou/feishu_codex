# Feishu Resource Routing

Route each request to the narrowest official lark-cli skill.

| Signal | Primary skill | Notes |
| --- | --- | --- |
| `/docx/`, document token, block anchor | `lark-doc` | Fetch before editing; preserve block IDs and embedded resources. |
| `/sheets/`, `/spreadsheets/`, spreadsheet token | `lark-sheets` | Inspect workbook and sheet IDs before cell operations. |
| `/wiki/`, Wiki node token | `lark-wiki` | Resolve the node type, then switch to `lark-doc` or `lark-sheets`. |
| Search by file name or keyword | `lark-drive` | Search first, disambiguate results, then switch by resource type. |
| Copy, comments, permissions, import/export | `lark-drive` | Do not rebuild a document by fetch plus create when a copy operation exists. |
| Embedded `<sheet>` or sheet citation | `lark-sheets` | Extract spreadsheet token and sheet ID, then read the underlying data. |
| Embedded Base/Bitable | Unsupported | Do not drill in. Report the token as an unsupported embedded resource (see Supported Scope in [local-policy.md](local-policy.md)). |
| Existing whiteboard edits, IM, OKR, slides, contacts, notes, `lark-markdown` | Unsupported | Stop and explain; do not read missing skills or improvise OpenAPI calls. |

## Document Strategy

- Use a simple fetch for reading or summarization.
- Use `str_replace` when the user supplies exact old and new text.
- Fetch with block IDs only for block insertion, replacement, deletion, movement, or anchored links.
- Prefer XML for precise edits. Use Markdown when the user supplies Markdown or explicitly requests it.
- Avoid full overwrite unless the user explicitly requests replacement of the whole document.
- Re-fetch IDs after replacing, deleting, overwriting, or copying structural blocks.

## Spreadsheet Strategy

- Run workbook info before selecting a sheet unless the sheet ID or title is explicit.
- Use value reads for analysis; include formula, style, comment, or validation only when required.
- Preserve numeric, date, percentage, and currency semantics with typed table writes.
- Use CSV writes only for genuinely textual rectangular data.
- Prefer batch update for related structural and cell changes that should execute together.
- Verify the exact written range after mutation.
