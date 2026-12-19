#!/usr/bin/env python3
"""QR code and barcode tool. Uses qrcode, python-barcode and Pillow."""
import argparse
import os
import sys


def ensure_dir(path):
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)


def make_qr(text, out, box=10, border=4, level="M", fill="black", back="white"):
    import qrcode
    from qrcode.constants import ERROR_CORRECT_H, ERROR_CORRECT_L, ERROR_CORRECT_M, ERROR_CORRECT_Q

    levels = {"L": ERROR_CORRECT_L, "M": ERROR_CORRECT_M, "Q": ERROR_CORRECT_Q, "H": ERROR_CORRECT_H}
    qr = qrcode.QRCode(error_correction=levels[level], box_size=box, border=border)
    qr.add_data(text)
    try:
        qr.make(fit=True)
    except Exception:
        sys.exit("That is too much data for one QR code. Shorten the text or use a link.")
    img = qr.make_image(fill_color=fill, back_color=back)
    ensure_dir(out)
    img.save(out)
    print(f"Wrote {out} ({img.size[0]}x{img.size[1]}, {len(text)} characters)")


def esc(s):
    return "".join("\\" + c if c in '\\;,:"' else c for c in s)


def cmd_qr(a):
    make_qr(a.text, a.output, a.box, a.border, a.level, a.fill, a.back)


def cmd_wifi(a):
    if a.security != "nopass" and not a.password:
        sys.exit("A password is needed unless --security is nopass.")
    text = f"WIFI:T:{a.security if a.security != 'nopass' else 'nopass'};S:{esc(a.ssid)};P:{esc(a.password or '')};H:{'true' if a.hidden else 'false'};;"
    make_qr(text, a.output, a.box, a.border, a.level, a.fill, a.back)


def cmd_barcode(a):
    import barcode
    from barcode.writer import ImageWriter

    try:
        cls = barcode.get_barcode_class(a.type)
        code = cls(a.data, writer=ImageWriter())
    except barcode.errors.BarcodeError as e:
        sys.exit(f"Cannot make that barcode ({a.type}): {e}")
    except Exception as e:
        sys.exit(f"Error: {e}")
    ensure_dir(a.output)
    base = os.path.splitext(a.output)[0]
    written = code.save(base, options={"write_text": True})  # adds .png
    if written != a.output:
        os.replace(written, a.output)
    print(f"Wrote {a.output} ({a.type}: {a.data})")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)

    def style(s):
        s.add_argument("--box", type=int, default=10)
        s.add_argument("--border", type=int, default=4)
        s.add_argument("--level", choices=list("LMQH"), default="M")
        s.add_argument("--fill", default="black")
        s.add_argument("--back", default="white")

    s = sub.add_parser("qr"); s.add_argument("text"); s.add_argument("output"); style(s); s.set_defaults(fn=cmd_qr)
    s = sub.add_parser("wifi"); s.add_argument("output"); s.add_argument("--ssid", required=True); s.add_argument("--password", default="")
    s.add_argument("--security", choices=["WPA", "WEP", "nopass"], default="WPA"); s.add_argument("--hidden", action="store_true"); style(s); s.set_defaults(fn=cmd_wifi)
    s = sub.add_parser("barcode"); s.add_argument("type", choices=["code128", "code39", "ean13", "ean8", "upca"]); s.add_argument("data"); s.add_argument("output"); s.set_defaults(fn=cmd_barcode)
    a = p.parse_args()
    try:
        a.fn(a)
    except SystemExit:
        raise
    except Exception as e:
        sys.exit(f"Error: {e}")


if __name__ == "__main__":
    main()
