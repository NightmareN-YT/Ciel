#!/usr/bin/env python3
"""Word tool: read, replace, from-text. Uses python-docx."""
import argparse
import os
import re
import sys

from docx import Document


def ensure_dir(path):
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)


def all_paragraphs(doc):
    for p in doc.paragraphs:
        yield p
    for t in doc.tables:
        for row in t.rows:
            for cell in row.cells:
                for p in cell.paragraphs:
                    yield p


def cmd_read(a):
    doc = Document(a.input)
    for p in doc.paragraphs:
        if p.text.strip():
            style = p.style.name if p.style is not None else ""
            tag = f"[{style}] " if style and style != "Normal" else ""
            print(f"{tag}{p.text}")
    for i, t in enumerate(doc.tables, 1):
        print(f"\n[Table {i}]")
        for row in t.rows:
            print(" | ".join(c.text.strip() for c in row.cells))


def cmd_replace(a):
    doc = Document(a.input)
    count = 0
    for p in all_paragraphs(doc):
        if a.find not in p.text:
            continue
        done = False
        for run in p.runs:  # best case: the text sits inside one run, formatting untouched
            if a.find in run.text:
                count += run.text.count(a.find)
                run.text = run.text.replace(a.find, a.replace)
                done = True
        if not done and p.runs:  # split across runs: rewrite into the first run
            n = p.text.count(a.find)
            count += n
            full = p.text.replace(a.find, a.replace)
            for r in p.runs[1:]:
                r.text = ""
            p.runs[0].text = full
    ensure_dir(a.output)
    doc.save(a.output)
    print(f"Replaced {count} place(s). Wrote {a.output}")


INLINE = re.compile(r"(\*\*[^*]+\*\*|\*[^*]+\*)")


def add_inline(p, text):
    for part in INLINE.split(text):
        if not part:
            continue
        if part.startswith("**") and part.endswith("**"):
            p.add_run(part[2:-2]).bold = True
        elif part.startswith("*") and part.endswith("*") and len(part) > 2:
            p.add_run(part[1:-1]).italic = True
        else:
            p.add_run(part)


def cmd_from_text(a):
    with open(a.input, encoding="utf-8") as f:
        lines = f.read().splitlines()
    doc = Document()
    if a.title:
        doc.add_heading(a.title, 0)
    para = []

    def flush():
        if para:
            add_inline(doc.add_paragraph(), " ".join(s.strip() for s in para))
            para.clear()

    for line in lines:
        m = re.match(r"^(#{1,3})\s+(.*)", line)
        if m:
            flush()
            doc.add_heading(m.group(2).strip(), len(m.group(1)))
        elif re.match(r"^\s*[-*]\s+", line):
            flush()
            add_inline(doc.add_paragraph(style="List Bullet"), re.sub(r"^\s*[-*]\s+", "", line))
        elif re.match(r"^\s*\d+[.)]\s+", line):
            flush()
            add_inline(doc.add_paragraph(style="List Number"), re.sub(r"^\s*\d+[.)]\s+", "", line))
        elif not line.strip():
            flush()
        else:
            para.append(line)
    flush()
    ensure_dir(a.output)
    doc.save(a.output)
    print(f"Wrote {a.output}")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("read"); s.add_argument("input"); s.set_defaults(fn=cmd_read)
    s = sub.add_parser("replace"); s.add_argument("input"); s.add_argument("output"); s.add_argument("--find", required=True); s.add_argument("--replace", required=True); s.set_defaults(fn=cmd_replace)
    s = sub.add_parser("from-text"); s.add_argument("input"); s.add_argument("output"); s.add_argument("--title"); s.set_defaults(fn=cmd_from_text)
    a = p.parse_args()
    try:
        a.fn(a)
    except FileNotFoundError as e:
        sys.exit(f"File not found: {e.filename}")
    except Exception as e:
        sys.exit(f"Error: {e}")


if __name__ == "__main__":
    main()
