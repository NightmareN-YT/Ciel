---
name: archives
description: Look inside, unpack and create archives (.zip, .tar, .tar.gz, .tgz, .tar.bz2, .tar.xz). Use when the user sends a compressed file to open, or wants files or folders packed into a zip or tar.
license: MIT
---

# Archives

Run the bundled script with `run_python`: `script` = `skills/archives/scripts/archive_tool.py`, `args` = the list below.
Nothing extra needs installing. Input files are in `uploads/`; write results to `outputs/` and call `present_file`.

## Commands (each one is `args`)

| What | args |
|---|---|
| List what is inside | `["list", "uploads/files.zip"]` |
| Unpack everything | `["extract", "uploads/files.zip", "--outdir", "work/unpacked"]` |
| Pack files and folders into a zip | `["create", "outputs/pack.zip", "uploads/a.txt", "uploads/photos"]` |
| Pack into tar.gz (or .tar, .tar.bz2, .tar.xz) | `["create", "outputs/pack.tar.gz", "uploads/photos"]` |

## Notes

- Unpack into `work/` unless the user wants the files as a result; then use `outputs/` and offer to zip them.
- After unpacking, use `list_files` on the folder to see what came out, and read what the user is interested in.
- Files with unsafe paths (leading `/` or `..`) are refused. Password-protected archives are not supported.
- The script refuses to unpack more than 2 GB in total (protection against zip bombs).
