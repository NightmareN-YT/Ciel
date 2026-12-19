---
name: docx
description: Read, create and edit Word documents (.docx). Use when the user wants to write a Word document, change text in one, or see what is in one. Keeps the existing formatting when editing.
license: MIT
---

# Word documents

Run the bundled script with `run_python`: `script` = `skills/docx/scripts/docx_tool.py`, `args` = the list below.
Input files are in `uploads/`. Write results to `outputs/` and then call `present_file`.
To only read a document, `read_file` on it is simpler.

## Commands (each one is `args`)

| What | args |
|---|---|
| Show the text with style names and tables | `["read", "uploads/a.docx"]` |
| Replace text everywhere (keeps formatting) | `["replace", "uploads/a.docx", "outputs/a-edited.docx", "--find", "old text", "--replace", "new text"]` |
| Make a document from a text file | `["from-text", "work/draft.txt", "outputs/report.docx", "--title", "Report"]` |

## Writing a new document

1. Write the content with `write_file` to `work/draft.txt` using simple marks:
   `# Heading`, `## Smaller heading`, `- bullet`, `1. numbered`, and a blank line between paragraphs.
   `**bold**` and `*italic*` work inside a line.
2. Run `from-text` to build the .docx, then `present_file`.

## Notes

- `replace` works on text inside paragraphs and tables. If the phrase is split across different formatting, it may be missed; the script reports how many places it changed. If it reports 0, check the spelling with `read` first.
- For anything the script cannot do (headers, images, page layout), write your own code with the `python-docx` library using `run_python` with `code`.
- Old `.doc` files are not supported; ask the user to save as .docx.
