---
name: images
description: Convert, resize, crop, rotate, flip, compress and inspect images (PNG, JPEG, WebP, GIF, BMP, TIFF). Use when the user wants to change an image's format or size, crop it, rotate it or make it smaller. To turn images into a PDF, use the pdf skill.
license: MIT
---

# Images

Run the bundled script with `run_python`: `script` = `skills/images/scripts/image_tool.py`, `args` = the list below.
Input files are in `uploads/`. Write results to `outputs/` and then call `present_file` for each result so the user can open it.

## Commands (each one is `args`)

| What | args |
|---|---|
| Show size, format, mode | `["info", "uploads/photo.png"]` |
| Convert (format comes from the output name) | `["convert", "uploads/photo.png", "outputs/photo.jpg", "--quality", "90"]` |
| Resize to a width (keeps the shape) | `["resize", "uploads/photo.png", "outputs/small.png", "--width", "800"]` |
| Resize by a factor | `["resize", "in.png", "out.png", "--scale", "0.5"]` |
| Fit inside a box (keeps the shape) | `["resize", "in.png", "out.png", "--fit", "1024x768"]` |
| Exact size (may stretch) | `["resize", "in.png", "out.png", "--width", "800", "--height", "600"]` |
| Crop with a box (left top right bottom, pixels) | `["crop", "in.png", "out.png", "--box", "10", "20", "410", "320"]` |
| Crop the centre to a size | `["crop", "in.png", "out.png", "--center", "500x500"]` |
| Crop the centre to a shape | `["crop", "in.png", "out.png", "--aspect", "16:9"]` |
| Rotate (degrees, counter-clockwise) | `["rotate", "in.png", "out.png", "--degrees", "90"]` |
| Flip | `["flip", "in.png", "out.png", "--horizontal"]` or `--vertical` |

## Notes

- Run `info` first when you need the image size, for example before a crop box.
- JPEG has no transparency: transparent areas turn white when converting to JPEG.
- The script prints what it wrote. If it prints an error, tell the user what went wrong; do not retry blindly.
- HEIC/HEIF and RAW files are not supported.
