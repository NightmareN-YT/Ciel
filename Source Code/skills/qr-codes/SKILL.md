---
name: qr-codes
description: Make QR codes (for text, links, Wi-Fi sign-in) and barcodes (Code 128, EAN-13, EAN-8, UPC-A, Code 39) as PNG images. Use when the user wants a QR code or barcode.
license: MIT
---

# QR codes and barcodes

Run the bundled script with `run_python`: `script` = `skills/qr-codes/scripts/qr_tool.py`, `args` = the list below.
Write results to `outputs/` and call `present_file` for each image.

## Commands (each one is `args`)

| What | args |
|---|---|
| QR code for text or a link | `["qr", "https://example.com", "outputs/link.png"]` |
| Bigger or with a colour | `["qr", "hello", "outputs/hi.png", "--box", "14", "--fill", "#1a3d8f", "--back", "white"]` |
| Wi-Fi sign-in QR | `["wifi", "--ssid", "HomeNetwork", "--password", "secret123", "--security", "WPA", "outputs/wifi.png"]` |
| Barcode | `["barcode", "code128", "ABC-12345", "outputs/code.png"]` |

Barcode types: `code128` (any text), `code39`, `ean13` (12 digits, the check digit is added), `ean8` (7 digits), `upca` (11 digits).

## Notes

- `--level` sets error correction for QR codes: `L`, `M` (default), `Q`, `H`. Use `H` if a logo will cover the middle.
- Long text makes a dense code that is hard to scan; keep it short, or use a link.
- For a Wi-Fi network without a password use `--security nopass` and leave `--password` out.
- Do not put secrets into a QR code the user will share.
