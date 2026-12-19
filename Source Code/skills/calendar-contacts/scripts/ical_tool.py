#!/usr/bin/env python3
"""Calendar and contacts: event, read, vcard, csv-to-vcf, vcf-to-csv. Uses icalendar (and tzdata for time zones)."""
import argparse
import csv
import os
import re
import sys
import uuid
from datetime import datetime, timedelta, timezone


def ensure_dir(path):
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)


def parse_dt(text):
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            return datetime.strptime(text.strip(), fmt)
        except ValueError:
            pass
    sys.exit(f'Could not read the date "{text}". Use YYYY-MM-DD HH:MM, for example 2026-12-21 15:30.')


def cmd_event(a):
    from icalendar import Alarm, Calendar, Event, vCalAddress, vText

    start = parse_dt(a.start)
    tz = None
    if a.tz:
        try:
            from zoneinfo import ZoneInfo

            tz = ZoneInfo(a.tz)
        except Exception:
            sys.exit(f'Unknown time zone "{a.tz}". Use a name like Europe/London or Asia/Kolkata.')
    ev = Event()
    ev.add("uid", f"{uuid.uuid4()}@ciel")
    ev.add("dtstamp", datetime.now(timezone.utc))
    ev.add("summary", a.title)
    if a.all_day:
        d = start.date()
        end = parse_dt(a.end).date() + timedelta(days=1) if a.end else d + timedelta(days=1)
        ev.add("dtstart", d)
        ev.add("dtend", end)
    else:
        if tz:
            start = start.replace(tzinfo=tz)
        if a.end:
            end = parse_dt(a.end)
            end = end.replace(tzinfo=tz) if tz else end
        else:
            end = start + timedelta(minutes=a.duration)
        if end <= start:
            sys.exit("The end must be after the start.")
        ev.add("dtstart", start)
        ev.add("dtend", end)
    if a.location:
        ev.add("location", a.location)
    if a.description:
        ev.add("description", a.description)
    for who in a.attendee or []:
        at = vCalAddress(f"mailto:{who}")
        at.params["ROLE"] = vText("REQ-PARTICIPANT")
        ev.add("attendee", at)
    if a.repeat:
        rule = {"freq": a.repeat}
        if a.count:
            rule["count"] = a.count
        ev.add("rrule", rule)
    if a.reminder is not None:
        al = Alarm()
        al.add("action", "DISPLAY")
        al.add("description", a.title)
        al.add("trigger", timedelta(minutes=-a.reminder))
        ev.add_component(al)
    cal = Calendar()
    cal.add("prodid", "-//Ciel//EN")
    cal.add("version", "2.0")
    cal.add_component(ev)
    ensure_dir(a.out)
    with open(a.out, "wb") as f:
        f.write(cal.to_ical())
    if a.all_day:
        print(f"Wrote {a.out}: {a.title}, {a.start.strip()[:10]} (all day)")
    else:
        zone = f" ({a.tz})" if a.tz else " (floating time, no zone)"
        print(f"Wrote {a.out}: {a.title}, {start:%Y-%m-%d %H:%M} to {end:%H:%M}{zone}")


def cmd_read(a):
    from icalendar import Calendar

    with open(a.input, "rb") as f:
        cal = Calendar.from_ical(f.read())
    n = 0
    for ev in cal.walk("VEVENT"):
        n += 1
        s = ev.decoded("dtstart")
        e = ev.decoded("dtend") if ev.get("dtend") else None
        print(f"- {ev.get('summary', '(no title)')}")
        print(f"  starts: {s}")
        if e:
            print(f"  ends:   {e}")
        for k in ("location", "description"):
            if ev.get(k):
                print(f"  {k}: {ev.get(k)}")
        if ev.get("rrule"):
            print(f"  repeats: {ev.get('rrule').to_ical().decode()}")
    print(f"{n} event(s).")


def vesc(v):
    return v.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,")


def vunesc(v):
    return v.replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\")


def vcard(name, email="", phone="", org=""):
    parts = name.strip().rsplit(" ", 1)
    family, given = (parts[1], parts[0]) if len(parts) == 2 else (parts[0], "")
    lines = ["BEGIN:VCARD", "VERSION:3.0", f"FN:{vesc(name.strip())}", f"N:{vesc(family)};{vesc(given)};;;"]
    if org:
        lines.append(f"ORG:{vesc(org)}")
    if phone:
        lines.append(f"TEL;TYPE=CELL:{phone}")
    if email:
        lines.append(f"EMAIL;TYPE=INTERNET:{email}")
    lines.append("END:VCARD")
    return "\r\n".join(lines) + "\r\n"


def cmd_vcard(a):
    ensure_dir(a.out)
    with open(a.out, "w", encoding="utf-8", newline="") as f:
        f.write(vcard(a.name, a.email or "", a.phone or "", a.org or ""))
    print(f"Wrote {a.out}")


def cmd_csv_to_vcf(a):
    with open(a.input, newline="", encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    if not rows or "name" not in {k.lower() for k in rows[0]}:
        sys.exit('The CSV needs a header row with a "name" column (and optionally email, phone, org).')
    ensure_dir(a.output)
    n = 0
    with open(a.output, "w", encoding="utf-8", newline="") as out:
        for r in rows:
            r = {k.lower().strip(): (v or "").strip() for k, v in r.items() if k}
            if r.get("name"):
                out.write(vcard(r["name"], r.get("email", ""), r.get("phone", ""), r.get("org", "")))
                n += 1
    print(f"Wrote {a.output} ({n} contacts)")


def cmd_vcf_to_csv(a):
    with open(a.input, encoding="utf-8-sig") as f:
        text = f.read().replace("\r\n ", "").replace("\n ", "")
    rows = []
    for block in text.split("BEGIN:VCARD")[1:]:
        r = {"name": "", "email": "", "phone": "", "org": ""}
        for line in block.splitlines():
            key, _, val = line.partition(":")
            k = key.split(";")[0].upper()
            if k == "FN":
                r["name"] = vunesc(val.strip())
            elif k == "EMAIL" and not r["email"]:
                r["email"] = val.strip()
            elif k == "TEL" and not r["phone"]:
                r["phone"] = val.strip()
            elif k == "ORG":
                r["org"] = " ".join(vunesc(x) for x in re.split(r"(?<!\\);", val.strip()) if x)
        rows.append(r)
    ensure_dir(a.output)
    with open(a.output, "w", newline="", encoding="utf-8") as out:
        w = csv.DictWriter(out, fieldnames=["name", "email", "phone", "org"])
        w.writeheader()
        w.writerows(rows)
    print(f"Wrote {a.output} ({len(rows)} contacts)")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("event")
    s.add_argument("out")
    s.add_argument("--title", required=True); s.add_argument("--start", required=True); s.add_argument("--end")
    s.add_argument("--duration", type=int, default=60); s.add_argument("--tz"); s.add_argument("--all-day", action="store_true")
    s.add_argument("--location"); s.add_argument("--description"); s.add_argument("--attendee", action="append")
    s.add_argument("--reminder", type=int); s.add_argument("--repeat", type=str.upper, choices=["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]); s.add_argument("--count", type=int)
    s.set_defaults(fn=cmd_event)
    s = sub.add_parser("read"); s.add_argument("input"); s.set_defaults(fn=cmd_read)
    s = sub.add_parser("vcard")
    s.add_argument("out"); s.add_argument("--name", required=True); s.add_argument("--email"); s.add_argument("--phone"); s.add_argument("--org"); s.set_defaults(fn=cmd_vcard)
    s = sub.add_parser("csv-to-vcf"); s.add_argument("input"); s.add_argument("output"); s.set_defaults(fn=cmd_csv_to_vcf)
    s = sub.add_parser("vcf-to-csv"); s.add_argument("input"); s.add_argument("output"); s.set_defaults(fn=cmd_vcf_to_csv)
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
