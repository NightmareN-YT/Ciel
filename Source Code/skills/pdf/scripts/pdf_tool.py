#!/usr/bin/env python3
"""PDF tool: info, text, merge, extract, split, rotate, images-to-pdf, to-images. Uses pypdf, Pillow, pypdfium2."""
import argparse
import os
import sys

from pypdf import PdfReader, PdfWriter


def parse_pages(spec, count):
    """'1-3,7' -> [0, 1, 2, 6] (zero-based). None -> every page."""
    if not spec:
        return list(range(count))
    out = []
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            a, b = int(a or 1), int(b or count)
        else:
            a = b = int(part)
        if a < 1 or b > count or a > b:
            sys.exit(f"Pages {part} are outside this document (it has {count} pages).")
        out.extend(range(a - 1, b))
    return out


def reader(path):
    r = PdfReader(path)
    if r.is_encrypted:
        sys.exit("This PDF is password protected, which is not supported.")
    return r


def ensure_dir(path):
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)


def write(w, out):
    ensure_dir(out)
    with open(out, "wb") as f:
        w.write(f)
    print(f"Wrote {out} ({len(w.pages)} pages, {os.path.getsize(out) // 1024} KB)")


def cmd_info(a):
    r = reader(a.input)
    box = r.pages[0].mediabox
    print(f"{a.input}: {len(r.pages)} pages, first page {float(box.width):.0f}x{float(box.height):.0f} pt, {os.path.getsize(a.input) // 1024} KB")
    if r.metadata and r.metadata.title:
        print(f"Title: {r.metadata.title}")


def cmd_text(a):
    r = reader(a.input)
    any_text = False
    for i in parse_pages(a.pages, len(r.pages)):
        t = (r.pages[i].extract_text() or "").strip()
        any_text = any_text or bool(t)
        print(f"--- page {i + 1} ---\n{t}\n")
    if not any_text:
        print("No text found. This PDF may be scanned images; a vision model is needed to read it.")


def cmd_merge(a):
    w = PdfWriter()
    for p in a.inputs:
        for page in reader(p).pages:
            w.add_page(page)
    write(w, a.output)


def cmd_extract(a):
    r = reader(a.input)
    w = PdfWriter()
    for i in parse_pages(a.pages, len(r.pages)):
        w.add_page(r.pages[i])
    write(w, a.output)


def cmd_split(a):
    r = reader(a.input)
    os.makedirs(a.outdir, exist_ok=True)
    base = os.path.splitext(os.path.basename(a.input))[0]
    for i, page in enumerate(r.pages, 1):
        w = PdfWriter()
        w.add_page(page)
        write(w, os.path.join(a.outdir, f"{base}-page-{i}.pdf"))


def cmd_rotate(a):
    if a.degrees % 90:
        sys.exit("Degrees must be 90, 180 or 270.")
    r = reader(a.input)
    which = set(parse_pages(a.pages, len(r.pages)))
    w = PdfWriter()
    for i, page in enumerate(r.pages):
        if i in which:
            page.rotate(int(a.degrees))
        w.add_page(page)
    write(w, a.output)


def cmd_images_to_pdf(a):
    from PIL import Image, ImageOps

    pages = []
    for p in a.inputs:
        img = ImageOps.exif_transpose(Image.open(p))
        if img.mode in ("RGBA", "LA", "P"):
            img = img.convert("RGBA")
            bg = Image.new("RGB", img.size, (255, 255, 255))
            bg.paste(img, mask=img.getchannel("A"))
            img = bg
        else:
            img = img.convert("RGB")
        pages.append(img)
    ensure_dir(a.output)
    pages[0].save(a.output, save_all=True, append_images=pages[1:], resolution=150.0)
    print(f"Wrote {a.output} ({len(pages)} pages, {os.path.getsize(a.output) // 1024} KB)")


def cmd_to_images(a):
    import pypdfium2 as pdfium

    doc = pdfium.PdfDocument(a.input)
    os.makedirs(a.outdir, exist_ok=True)
    base = os.path.splitext(os.path.basename(a.input))[0]
    ext = "jpg" if a.format in ("jpg", "jpeg") else a.format
    for i in parse_pages(a.pages, len(doc)):
        img = doc[i].render(scale=a.dpi / 72).to_pil().convert("RGB")
        out = os.path.join(a.outdir, f"{base}-page-{i + 1}.{ext}")
        img.save(out)
        print(f"Wrote {out} ({img.width}x{img.height})")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("info"); s.add_argument("input"); s.set_defaults(fn=cmd_info)
    s = sub.add_parser("text"); s.add_argument("input"); s.add_argument("--pages"); s.set_defaults(fn=cmd_text)
    s = sub.add_parser("merge"); s.add_argument("output"); s.add_argument("inputs", nargs="+"); s.set_defaults(fn=cmd_merge)
    s = sub.add_parser("extract"); s.add_argument("input"); s.add_argument("output"); s.add_argument("--pages", required=True); s.set_defaults(fn=cmd_extract)
    s = sub.add_parser("split"); s.add_argument("input"); s.add_argument("--outdir", required=True); s.set_defaults(fn=cmd_split)
    s = sub.add_parser("rotate"); s.add_argument("input"); s.add_argument("output"); s.add_argument("--degrees", type=int, required=True); s.add_argument("--pages"); s.set_defaults(fn=cmd_rotate)
    s = sub.add_parser("images-to-pdf"); s.add_argument("output"); s.add_argument("inputs", nargs="+"); s.set_defaults(fn=cmd_images_to_pdf)
    s = sub.add_parser("to-images"); s.add_argument("input"); s.add_argument("--outdir", required=True); s.add_argument("--dpi", type=int, default=150); s.add_argument("--format", default="png", choices=["png", "jpg", "jpeg", "webp"]); s.add_argument("--pages"); s.set_defaults(fn=cmd_to_images)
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
