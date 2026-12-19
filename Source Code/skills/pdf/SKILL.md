---
name: pdf
description: Work with PDF files. Read their text, merge, split, extract or rotate pages, turn images into a PDF, and turn PDF pages into images. Use when the user wants to combine, split, convert or inspect PDFs, or make a PDF from pictures.
license: MIT
---

# PDF

Run the bundled script with `run_python`: `script` = `skills/pdf/scripts/pdf_tool.py`, `args` = the list below.
Input files are in `uploads/`. Write results to `outputs/` and then call `present_file` for each result.
To only read a PDF, `read_file` on it is simpler than running a script.

## Commands (each one is `args`)

| What | args |
|---|---|
| Page count and size | `["info", "uploads/a.pdf"]` |
| Text of some pages (1-based, ranges ok) | `["text", "uploads/a.pdf", "--pages", "1-3,7"]` |
| Merge PDFs in this order | `["merge", "outputs/all.pdf", "uploads/a.pdf", "uploads/b.pdf"]` |
| Keep only some pages | `["extract", "uploads/a.pdf", "outputs/part.pdf", "--pages", "2-4"]` |
| Split into one file per page | `["split", "uploads/a.pdf", "--outdir", "outputs/pages"]` |
| Rotate pages (90, 180, 270 clockwise) | `["rotate", "uploads/a.pdf", "outputs/r.pdf", "--degrees", "90", "--pages", "1-2"]` |
| Images to one PDF (one image per page, in order) | `["images-to-pdf", "outputs/photos.pdf", "uploads/1.jpg", "uploads/2.png"]` |
| PDF pages to images | `["to-images", "uploads/a.pdf", "--outdir", "outputs/pages", "--dpi", "150", "--format", "png", "--pages", "1-3"]` |

## Notes

- Leave out `--pages` to use every page. Page numbers start at 1.
- A PDF made from scans has no text; `text` will say so. Reading such a file needs a vision model.
- Password-protected PDFs are not supported.
- 150 dpi is good for viewing; use 300 for print quality (bigger files).
