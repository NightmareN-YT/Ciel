#!/usr/bin/env python3
"""Spreadsheet tool: info, csv-to-xlsx, xlsx-to-csv. Uses openpyxl and the csv module."""
import argparse
import csv
import os
import sys

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font
from openpyxl.utils import get_column_letter


def ensure_dir(path):
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)


def cmd_info(a):
    wb = load_workbook(a.input, read_only=True, data_only=True)
    for ws in wb.worksheets:
        print(f"[{ws.title}] {ws.max_row} rows x {ws.max_column} columns")
        for i, row in enumerate(ws.iter_rows(values_only=True)):
            if i >= a.rows:
                break
            print(" | ".join("" if v is None else str(v) for v in row))
        print()


def convert_value(s):
    for cast in (int, float):
        try:
            return cast(s)
        except ValueError:
            pass
    return s


def cmd_csv_to_xlsx(a):
    with open(a.input, newline="", encoding="utf-8-sig") as f:
        sample = f.read(4096)
        f.seek(0)
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
        except csv.Error:
            dialect = csv.excel
        rows = list(csv.reader(f, dialect))
    wb = Workbook()
    ws = wb.active
    for r in rows:
        ws.append([convert_value(c) if c.strip() else None for c in r])
    for c in ws[1]:
        c.font = Font(bold=True)
    for i, col in enumerate(ws.columns, 1):
        width = max((len(str(c.value)) for c in col if c.value is not None), default=8)
        ws.column_dimensions[get_column_letter(i)].width = min(60, width + 2)
    ensure_dir(a.output)
    wb.save(a.output)
    print(f"Wrote {a.output} ({len(rows)} rows)")


def cmd_xlsx_to_csv(a):
    wb = load_workbook(a.input, read_only=True, data_only=True)
    ws = wb[a.sheet] if a.sheet else wb.worksheets[0]
    ensure_dir(a.output)
    n = 0
    with open(a.output, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        for row in ws.iter_rows(values_only=True):
            w.writerow(["" if v is None else v for v in row])
            n += 1
    print(f"Wrote {a.output} ({n} rows from sheet {ws.title})")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("info"); s.add_argument("input"); s.add_argument("--rows", type=int, default=8); s.set_defaults(fn=cmd_info)
    s = sub.add_parser("csv-to-xlsx"); s.add_argument("input"); s.add_argument("output"); s.set_defaults(fn=cmd_csv_to_xlsx)
    s = sub.add_parser("xlsx-to-csv"); s.add_argument("input"); s.add_argument("output"); s.add_argument("--sheet"); s.set_defaults(fn=cmd_xlsx_to_csv)
    a = p.parse_args()
    try:
        a.fn(a)
    except FileNotFoundError as e:
        sys.exit(f"File not found: {e.filename}")
    except KeyError as e:
        sys.exit(f"There is no sheet called {e}.")
    except Exception as e:
        sys.exit(f"Error: {e}")


if __name__ == "__main__":
    main()
