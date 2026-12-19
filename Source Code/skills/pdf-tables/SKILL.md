---
name: pdf-tables
description: Pull tables out of PDF files into CSV or Excel files. Use when the user has a PDF with tables (invoices, reports, statements, schedules) and wants the data as a spreadsheet.
license: MIT
---

# PDF tables

Run the bundled script with `run_python`: `script` = `skills/pdf-tables/scripts/pdf_tables.py`, `args` = the list below.
Input files are in `uploads/`. Write results to `outputs/` and call `present_file` for each result.

## Commands (each one is `args`)

| What | args |
|---|---|
| Find tables and show the first rows of each | `["preview", "uploads/report.pdf", "--pages", "1-3"]` |
| Save every table as its own CSV | `["tables", "uploads/report.pdf", "--outdir", "outputs/tables"]` |
| Save all tables in one Excel file (a sheet per table) | `["tables", "uploads/report.pdf", "--outdir", "outputs/tables", "--format", "xlsx"]` |

## Steps

1. Run `preview` first. Tell the user how many tables were found and on which pages, and show what the first rows look like.
2. Check that the columns line up (a table split across pages repeats its header). If a table looks wrong, say so; do not fix numbers by guessing.
3. Run `tables`, then `present_file` for the files.

## Notes

- This works on PDFs with real text. A scanned PDF has no text to read, so no tables are found.
- Tables without ruling lines are found by the text positions and can be less accurate; `--text` switches to that mode.
- Merged cells come out empty in the cells they cover.
