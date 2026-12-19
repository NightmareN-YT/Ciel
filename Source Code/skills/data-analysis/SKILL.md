---
name: data-analysis
description: Look into CSV, Excel and JSON data. Profile columns, summarise by group, filter rows, clean messy data and draw charts (bar, line, histogram, scatter, pie). Use when the user wants to understand, summarise, clean or plot a dataset.
license: MIT
---

# Data analysis

Run the bundled script with `run_python`: `script` = `skills/data-analysis/scripts/data_tool.py`, `args` = the list below.
Input files are in `uploads/`. Write results to `outputs/` and then call `present_file` for each one (charts are PNG files).

## Commands (each one is `args`)

| What | args |
|---|---|
| Columns, types, missing values, statistics, first rows | `["profile", "uploads/data.csv"]` (Excel: add `"--sheet", "Sheet1"`) |
| Totals by group | `["summary", "uploads/data.csv", "--by", "region", "--agg", "sum:sales,mean:price", "--out", "outputs/by-region.csv"]` |
| Keep matching rows | `["filter", "uploads/data.csv", "--where", "sales > 100 and region == 'EU'", "--out", "outputs/big-eu.csv"]` |
| Tidy up (trim spaces, drop duplicates and empty rows) | `["clean", "uploads/data.csv", "--out", "outputs/clean.csv", "--dedupe", "--dropna"]` |
| Chart | `["chart", "uploads/data.csv", "--kind", "bar", "--x", "region", "--y", "sales", "--out", "outputs/sales.png", "--title", "Sales by region"]` |

`--kind` is `bar`, `line`, `hist` (one column, `--x`), `scatter` (needs `--x` and `--y`) or `pie`.
For `bar`, `line` and `pie` with a text column on `--x`, values in `--y` are added up per group (`--agg mean` for averages).

## Steps

1. Run `profile` first and read it before doing anything else. Use the real column names exactly.
2. Say what you found in plain words (rows, columns, odd values, missing data) before making files.
3. Do what the user asked; then `present_file` each result and describe what it shows. Never invent numbers: quote the script's output.

## Notes

- Dates stay as text unless the column name or values clearly look like dates; the script converts those it can.
- For anything else (pivot tables, joins, models), write your own code with `pandas` using `run_python` with `code`. Remember to call `matplotlib.use("Agg")` before plotting.
- `.xls` and very large files (over about 200 MB) are not supported.
