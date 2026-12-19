---
name: spreadsheets
description: Look inside Excel (.xlsx) and CSV files, and convert between CSV and Excel. Use when the user wants to see what a spreadsheet contains, turn a CSV into an Excel file, or export a sheet to CSV.
license: MIT
---

# Spreadsheets

Run the bundled script with `run_python`: `script` = `skills/spreadsheets/scripts/sheet_tool.py`, `args` = the list below.
Input files are in `uploads/`. Write results to `outputs/` and then call `present_file`.

## Commands (each one is `args`)

| What | args |
|---|---|
| Sheets, sizes and the first rows | `["info", "uploads/data.xlsx", "--rows", "8"]` |
| CSV to Excel (bold header, sized columns) | `["csv-to-xlsx", "uploads/data.csv", "outputs/data.xlsx"]` |
| Excel sheet to CSV | `["xlsx-to-csv", "uploads/data.xlsx", "outputs/data.csv", "--sheet", "Sheet1"]` |

## Notes

- Without `--sheet`, the first sheet is used.
- Formulas are exported as their last saved values.
- For calculations, filtering or charts, write your own code with `openpyxl` using `run_python` with `code`, reading from `uploads/` and writing to `outputs/`.
- Old `.xls` files are not supported.
