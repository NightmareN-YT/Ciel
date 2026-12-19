#!/usr/bin/env python3
"""PDF table extraction: preview, tables. Uses pdfplumber and openpyxl."""
import argparse
import csv
import os
import sys

import pdfplumber


def parse_pages(spec, count):
    if not spec:
        return list(range(count))
    out = []
    for part in spec.split(","):
        part = part.strip()
        if "-" in part:
            a, b = part.split("-", 1)
            a, b = int(a or 1), int(b or count)
        else:
            a = b = int(part)
        if a < 1 or b > count or a > b:
            sys.exit(f"Pages {part} are outside this document (it has {count} pages).")
        out.extend(range(a - 1, b))
    return out


def settings(a):
    if a.text:
        return {"vertical_strategy": "text", "horizontal_strategy": "text"}
    return {}


def find(a):
    found = []
    with pdfplumber.open(a.input) as pdf:
        for i in parse_pages(a.pages, len(pdf.pages)):
            for n, t in enumerate(pdf.pages[i].extract_tables(settings(a)), 1):
                rows = [[("" if c is None else str(c).replace("\n", " ").strip()) for c in r] for r in t]
                rows = [r for r in rows if any(r)]
                if len(rows) >= 2:
                    found.append((i + 1, n, rows))
    return found


def cmd_preview(a):
    found = find(a)
    if not found:
        print("No tables found. If this PDF is a scan there is no text to read; otherwise try --text.")
        return
    print(f"{len(found)} table(s) found.")
    for page, n, rows in found:
        print(f"\nPage {page}, table {n}: {len(rows)} rows x {max(len(r) for r in rows)} columns")
        for r in rows[: a.rows]:
            print("| " + " | ".join(r) + " |")


def cmd_tables(a):
    found = find(a)
    if not found:
        sys.exit("No tables found. If this PDF is a scan there is no text to read; otherwise try --text.")
    os.makedirs(a.outdir, exist_ok=True)
    base = os.path.splitext(os.path.basename(a.input))[0]
    if a.format == "xlsx":
        from openpyxl import Workbook

        wb = Workbook()
        wb.remove(wb.active)
        for page, n, rows in found:
            ws = wb.create_sheet(f"p{page}-t{n}")
            for r in rows:
                ws.append(r)
        out = os.path.join(a.outdir, f"{base}-tables.xlsx")
        wb.save(out)
        print(f"Wrote {out} ({len(found)} sheets)")
    else:
        for page, n, rows in found:
            out = os.path.join(a.outdir, f"{base}-p{page}-t{n}.csv")
            with open(out, "w", newline="", encoding="utf-8") as f:
                csv.writer(f).writerows(rows)
            print(f"Wrote {out} ({len(rows)} rows)")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    for name, fn in (("preview", cmd_preview), ("tables", cmd_tables)):
        s = sub.add_parser(name)
        s.add_argument("input")
        s.add_argument("--pages")
        s.add_argument("--text", action="store_true")
        if name == "preview":
            s.add_argument("--rows", type=int, default=5)
        else:
            s.add_argument("--outdir", required=True)
            s.add_argument("--format", choices=["csv", "xlsx"], default="csv")
        s.set_defaults(fn=fn)
    a = p.parse_args()
    try:
        a.fn(a)
    except FileNotFoundError as e:
        sys.exit(f"File not found: {e.filename}")
    except SystemExit:
        raise
    except Exception as e:
        sys.exit(f"Error: {e}")


if __name__ == "__main__":
    main()
