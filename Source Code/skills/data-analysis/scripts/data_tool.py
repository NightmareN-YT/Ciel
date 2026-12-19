#!/usr/bin/env python3
"""Data tool: profile, summary, filter, clean, chart. Uses pandas and matplotlib."""
import argparse
import os
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import pandas as pd  # noqa: E402


def load(path, sheet=None):
    ext = os.path.splitext(path)[1].lower()
    if ext in (".xlsx", ".xlsm"):
        df = pd.read_excel(path, sheet_name=sheet or 0)
    elif ext == ".json":
        df = pd.read_json(path)
    else:
        df = pd.read_csv(path, sep=None, engine="python", encoding="utf-8-sig")
    for c in df.columns:  # text columns that are really dates
        if df[c].dtype == object and any(k in str(c).lower() for k in ("date", "time", "day")):
            try:
                df[c] = pd.to_datetime(df[c])
            except Exception:
                pass
    return df


def ensure_dir(path):
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)


def save_table(df, out):
    ensure_dir(out)
    if out.lower().endswith(".xlsx"):
        df.to_excel(out, index=False)
    else:
        df.to_csv(out, index=False)
    print(f"Wrote {out} ({len(df)} rows, {len(df.columns)} columns)")


def cmd_profile(a):
    df = load(a.input, a.sheet)
    print(f"{a.input}: {len(df)} rows x {len(df.columns)} columns\n")
    for c in df.columns:
        s = df[c]
        line = f"- {c} [{s.dtype}] non-empty {int(s.notna().sum())}, missing {int(s.isna().sum())}, distinct {int(s.nunique())}"
        if pd.api.types.is_numeric_dtype(s) and s.notna().any():
            line += f", min {s.min():g}, max {s.max():g}, mean {s.mean():.4g}, median {s.median():.4g}"
        elif s.notna().any():
            top = s.value_counts().head(3)
            line += ", most common: " + "; ".join(f"{k} ({v})" for k, v in top.items())
        print(line)
    print("\nFirst rows:")
    print(df.head(a.rows).to_string(index=False))
    dup = int(df.duplicated().sum())
    if dup:
        print(f"\n{dup} duplicate row(s).")


def parse_agg(spec):
    out = {}
    for part in spec.split(","):
        fn, _, col = part.partition(":")
        if not col or fn not in ("sum", "mean", "min", "max", "count", "median"):
            sys.exit(f'Bad --agg "{part}". Use function:column with sum, mean, min, max, count or median.')
        out.setdefault(col, []).append(fn)
    return out


def cmd_summary(a):
    df = load(a.input, a.sheet)
    if a.by not in df.columns:
        sys.exit(f'There is no column "{a.by}". Columns: {", ".join(map(str, df.columns))}')
    if a.agg:
        agg = parse_agg(a.agg)
        missing = [c for c in agg if c not in df.columns]
        if missing:
            sys.exit(f'There is no column "{missing[0]}". Columns: {", ".join(map(str, df.columns))}')
        res = df.groupby(a.by).agg(agg)
        res.columns = [f"{c}_{f}" for c, f in res.columns]
        res = res.reset_index()
    else:
        res = df.groupby(a.by).size().reset_index(name="count")
    print(res.to_string(index=False))
    if a.out:
        save_table(res, a.out)


def cmd_filter(a):
    df = load(a.input, a.sheet)
    try:
        res = df.query(a.where, engine="python")
    except Exception as e:
        sys.exit(f"Could not use that condition ({e}). Columns: {', '.join(map(str, df.columns))}")
    print(f"{len(res)} of {len(df)} rows match.")
    print(res.head(10).to_string(index=False))
    save_table(res, a.out)


def cmd_clean(a):
    df = load(a.input, a.sheet)
    before = len(df)
    for c in df.columns:
        if df[c].dtype == object:
            df[c] = df[c].map(lambda v: v.strip() if isinstance(v, str) else v)
    df = df.dropna(how="all")
    if a.dedupe:
        df = df.drop_duplicates()
    if a.dropna:
        df = df.dropna()
    print(f"{before} rows -> {len(df)} rows.")
    save_table(df, a.out)


def cmd_chart(a):
    df = load(a.input, a.sheet)
    for col in (a.x, a.y):
        if col and col not in df.columns:
            sys.exit(f'There is no column "{col}". Columns: {", ".join(map(str, df.columns))}')
    fig, ax = plt.subplots(figsize=(8, 5), dpi=120)
    if a.kind == "hist":
        df[a.x].dropna().plot.hist(ax=ax, bins=a.bins, edgecolor="white")
        ax.set_xlabel(a.x)
    elif a.kind == "scatter":
        if not a.y:
            sys.exit("A scatter chart needs --x and --y.")
        ax.scatter(df[a.x], df[a.y], s=18, alpha=0.7)
        ax.set_xlabel(a.x)
        ax.set_ylabel(a.y)
    else:
        if not a.y:
            data = df[a.x].value_counts().sort_index() if a.kind != "line" else df.groupby(a.x).size()
            ylabel = "count"
        elif df[a.x].dtype == object or a.kind in ("bar", "pie"):
            data = df.groupby(a.x)[a.y].agg(a.agg)
            ylabel = f"{a.agg} of {a.y}"
        else:
            data = df.sort_values(a.x).set_index(a.x)[a.y]
            ylabel = a.y
        if a.kind == "bar":
            data.plot.bar(ax=ax, rot=45)
        elif a.kind == "line":
            data.plot.line(ax=ax, marker="o")
        else:
            data.plot.pie(ax=ax, autopct="%1.0f%%")
            ylabel = ""
        ax.set_xlabel(a.x)
        ax.set_ylabel(ylabel)
    if a.title:
        ax.set_title(a.title)
    fig.tight_layout()
    ensure_dir(a.out)
    fig.savefig(a.out)
    print(f"Wrote {a.out}")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)

    def add(name, fn):
        s = sub.add_parser(name)
        s.add_argument("input")
        s.add_argument("--sheet")
        s.set_defaults(fn=fn)
        return s

    s = add("profile", cmd_profile); s.add_argument("--rows", type=int, default=5)
    s = add("summary", cmd_summary); s.add_argument("--by", required=True); s.add_argument("--agg"); s.add_argument("--out")
    s = add("filter", cmd_filter); s.add_argument("--where", required=True); s.add_argument("--out", required=True)
    s = add("clean", cmd_clean); s.add_argument("--out", required=True); s.add_argument("--dedupe", action="store_true"); s.add_argument("--dropna", action="store_true")
    s = add("chart", cmd_chart)
    s.add_argument("--kind", choices=["bar", "line", "hist", "scatter", "pie"], required=True)
    s.add_argument("--x", required=True); s.add_argument("--y"); s.add_argument("--out", required=True)
    s.add_argument("--title"); s.add_argument("--agg", default="sum", choices=["sum", "mean", "min", "max", "count", "median"]); s.add_argument("--bins", type=int, default=20)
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
