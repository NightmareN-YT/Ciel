#!/usr/bin/env python3
"""Small image tool: info, convert, resize, crop, rotate, flip. Uses Pillow."""
import argparse
import os
import sys

from PIL import Image, ImageOps

JPEG_EXT = {".jpg", ".jpeg"}


def load(path):
    img = Image.open(path)
    img = ImageOps.exif_transpose(img)  # respect the camera's rotation
    return img


def save(img, out, quality=90):
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    ext = os.path.splitext(out)[1].lower()
    if ext in JPEG_EXT or ext == ".bmp":
        if img.mode in ("RGBA", "LA", "P"):
            img = img.convert("RGBA")
            bg = Image.new("RGB", img.size, (255, 255, 255))
            bg.paste(img, mask=img.getchannel("A"))
            img = bg
        elif img.mode != "RGB":
            img = img.convert("RGB")
    kwargs = {}
    if ext in JPEG_EXT:
        kwargs = {"quality": quality, "optimize": True}
    elif ext == ".webp":
        kwargs = {"quality": quality}
    elif ext == ".png":
        kwargs = {"optimize": True}
    img.save(out, **kwargs)
    print(f"Wrote {out} ({img.width}x{img.height}, {os.path.getsize(out) // 1024} KB)")


def cmd_info(a):
    img = Image.open(a.input)
    print(f"{a.input}: {img.format}, {img.width}x{img.height}, mode {img.mode}, {os.path.getsize(a.input) // 1024} KB")


def cmd_convert(a):
    save(load(a.input), a.output, a.quality)


def cmd_resize(a):
    img = load(a.input)
    w, h = img.size
    if a.scale:
        size = (max(1, round(w * a.scale)), max(1, round(h * a.scale)))
    elif a.fit:
        bw, bh = (int(x) for x in a.fit.lower().split("x"))
        f = min(bw / w, bh / h)
        size = (max(1, round(w * f)), max(1, round(h * f)))
    elif a.width and a.height:
        size = (a.width, a.height)
    elif a.width:
        size = (a.width, max(1, round(h * a.width / w)))
    elif a.height:
        size = (max(1, round(w * a.height / h)), a.height)
    else:
        sys.exit("Give --width, --height, --scale or --fit.")
    save(img.resize(size, Image.LANCZOS), a.output, a.quality)


def cmd_crop(a):
    img = load(a.input)
    w, h = img.size
    if a.box:
        l, t, r, b = a.box
    elif a.center:
        cw, ch = (int(x) for x in a.center.lower().split("x"))
        cw, ch = min(cw, w), min(ch, h)
        l, t = (w - cw) // 2, (h - ch) // 2
        r, b = l + cw, t + ch
    elif a.aspect:
        aw, ah = (float(x) for x in a.aspect.split(":"))
        target = aw / ah
        if w / h > target:
            cw, ch = round(h * target), h
        else:
            cw, ch = w, round(w / target)
        l, t = (w - cw) // 2, (h - ch) // 2
        r, b = l + cw, t + ch
    else:
        sys.exit("Give --box, --center or --aspect.")
    if not (0 <= l < r <= w and 0 <= t < b <= h):
        sys.exit(f"The crop box ({l},{t},{r},{b}) is outside the image ({w}x{h}).")
    save(img.crop((l, t, r, b)), a.output, a.quality)


def cmd_rotate(a):
    save(load(a.input).rotate(a.degrees, expand=True, resample=Image.BICUBIC), a.output, a.quality)


def cmd_flip(a):
    img = load(a.input)
    if not (a.horizontal or a.vertical):
        sys.exit("Give --horizontal or --vertical.")
    if a.horizontal:
        img = ImageOps.mirror(img)
    if a.vertical:
        img = ImageOps.flip(img)
    save(img, a.output, a.quality)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)

    def add(name, fn, io=True):
        s = sub.add_parser(name)
        s.add_argument("input")
        if io:
            s.add_argument("output")
        s.add_argument("--quality", type=int, default=90)
        s.set_defaults(fn=fn)
        return s

    add("info", cmd_info, io=False)
    add("convert", cmd_convert)
    r = add("resize", cmd_resize)
    r.add_argument("--width", type=int)
    r.add_argument("--height", type=int)
    r.add_argument("--scale", type=float)
    r.add_argument("--fit")
    c = add("crop", cmd_crop)
    c.add_argument("--box", type=int, nargs=4, metavar=("LEFT", "TOP", "RIGHT", "BOTTOM"))
    c.add_argument("--center")
    c.add_argument("--aspect")
    ro = add("rotate", cmd_rotate)
    ro.add_argument("--degrees", type=float, required=True)
    f = add("flip", cmd_flip)
    f.add_argument("--horizontal", action="store_true")
    f.add_argument("--vertical", action="store_true")

    a = p.parse_args()
    try:
        a.fn(a)
    except FileNotFoundError as e:
        sys.exit(f"File not found: {e.filename}")
    except Exception as e:  # keep the message short for the model
        sys.exit(f"Error: {e}")


if __name__ == "__main__":
    main()
