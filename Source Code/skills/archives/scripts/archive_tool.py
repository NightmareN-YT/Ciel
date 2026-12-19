#!/usr/bin/env python3
"""Archive tool: list, extract, create. Standard library only."""
import argparse
import os
import sys
import tarfile
import zipfile

LIMIT = 2 * 1024 ** 3


def kind(path):
    p = path.lower()
    if p.endswith(".zip"):
        return "zip"
    if p.endswith((".tar", ".tar.gz", ".tgz", ".tar.bz2", ".tbz2", ".tar.xz", ".txz")):
        return "tar"
    sys.exit("Unsupported archive type. Use .zip, .tar, .tar.gz, .tgz, .tar.bz2 or .tar.xz.")


def safe(outdir, name):
    target = os.path.abspath(os.path.join(outdir, name))
    if not (target == os.path.abspath(outdir) or target.startswith(os.path.abspath(outdir) + os.sep)):
        sys.exit(f"Refusing unsafe path in the archive: {name}")
    return target


def human(n):
    return f"{n} B" if n < 1024 else f"{n / 1024:.0f} KB" if n < 1024 ** 2 else f"{n / 1024 ** 2:.1f} MB"


def cmd_list(a):
    if kind(a.archive) == "zip":
        with zipfile.ZipFile(a.archive) as z:
            infos = [i for i in z.infolist()]
            for i in infos[:300]:
                print(f"{i.filename}  ({human(i.file_size)})")
            total = sum(i.file_size for i in infos)
            n = len(infos)
    else:
        with tarfile.open(a.archive) as t:
            members = t.getmembers()
            for m in members[:300]:
                print(f"{m.name}{'/' if m.isdir() else ''}  ({human(m.size)})")
            total = sum(m.size for m in members)
            n = len(members)
    print(f"\n{n} entries, {human(total)} unpacked" + (" (first 300 shown)" if n > 300 else ""))


def cmd_extract(a):
    os.makedirs(a.outdir, exist_ok=True)
    count = 0
    if kind(a.archive) == "zip":
        with zipfile.ZipFile(a.archive) as z:
            if any(i.flag_bits & 0x1 for i in z.infolist()):
                sys.exit("This archive is password protected, which is not supported.")
            if sum(i.file_size for i in z.infolist()) > LIMIT:
                sys.exit("The archive would unpack to more than 2 GB. Refusing.")
            for i in z.infolist():
                target = safe(a.outdir, i.filename)
                if i.is_dir():
                    os.makedirs(target, exist_ok=True)
                    continue
                os.makedirs(os.path.dirname(target), exist_ok=True)
                with z.open(i) as src, open(target, "wb") as dst:
                    dst.write(src.read())
                count += 1
    else:
        with tarfile.open(a.archive) as t:
            members = t.getmembers()
            if sum(m.size for m in members) > LIMIT:
                sys.exit("The archive would unpack to more than 2 GB. Refusing.")
            for m in members:
                target = safe(a.outdir, m.name)
                if m.isdir():
                    os.makedirs(target, exist_ok=True)
                elif m.isfile():
                    os.makedirs(os.path.dirname(target), exist_ok=True)
                    with t.extractfile(m) as src, open(target, "wb") as dst:
                        dst.write(src.read())
                    count += 1
                # links, devices and the like are skipped on purpose
    print(f"Unpacked {count} file(s) into {a.outdir}")


def cmd_create(a):
    k = kind(a.output)
    os.makedirs(os.path.dirname(os.path.abspath(a.output)) or ".", exist_ok=True)
    files = []
    for p in a.inputs:
        if os.path.isdir(p):
            for root, _, names in os.walk(p):
                files += [os.path.join(root, n) for n in names]
        elif os.path.exists(p):
            files.append(p)
        else:
            sys.exit(f"File not found: {p}")
    if k == "zip":
        with zipfile.ZipFile(a.output, "w", zipfile.ZIP_DEFLATED) as z:
            for f in files:
                z.write(f, os.path.relpath(f, os.path.commonpath([os.path.dirname(os.path.abspath(x)) for x in files])))
    else:
        mode = "w:gz" if a.output.lower().endswith((".gz", ".tgz")) else "w:bz2" if a.output.lower().endswith(("bz2", ".tbz2")) else "w:xz" if a.output.lower().endswith(("xz", ".txz")) else "w"
        with tarfile.open(a.output, mode) as t:
            base = os.path.commonpath([os.path.dirname(os.path.abspath(x)) for x in files])
            for f in files:
                t.add(f, arcname=os.path.relpath(os.path.abspath(f), base))
    print(f"Wrote {a.output} ({len(files)} files, {human(os.path.getsize(a.output))})")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("list"); s.add_argument("archive"); s.set_defaults(fn=cmd_list)
    s = sub.add_parser("extract"); s.add_argument("archive"); s.add_argument("--outdir", required=True); s.set_defaults(fn=cmd_extract)
    s = sub.add_parser("create"); s.add_argument("output"); s.add_argument("inputs", nargs="+"); s.set_defaults(fn=cmd_create)
    a = p.parse_args()
    try:
        a.fn(a)
    except FileNotFoundError as e:
        sys.exit(f"File not found: {e.filename}")
    except (zipfile.BadZipFile, tarfile.TarError):
        sys.exit("This does not look like a valid archive, or it is damaged.")
    except SystemExit:
        raise
    except Exception as e:
        sys.exit(f"Error: {e}")


if __name__ == "__main__":
    main()
