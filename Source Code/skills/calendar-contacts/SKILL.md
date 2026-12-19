---
name: calendar-contacts
description: Make and read calendar files (.ics events with reminders and guests) and contact files (.vcf vCards), and convert contact lists between CSV and vCard. Use when the user wants to add something to a calendar, read an .ics file, or move contacts between apps.
license: MIT
---

# Calendar and contacts

Run the bundled script with `run_python`: `script` = `skills/calendar-contacts/scripts/ical_tool.py`, `args` = the list below.
Input files are in `uploads/`. Write results to `outputs/` and call `present_file`: the user opens the file to add it to their calendar or address book.

## Commands (each one is `args`)

| What | args |
|---|---|
| Make an event | `["event", "outputs/dentist.ics", "--title", "Dentist", "--start", "2026-12-21 15:30", "--duration", "45", "--tz", "Asia/Kolkata", "--location", "12 Main St", "--reminder", "30"]` |
| All-day event | `["event", "outputs/holiday.ics", "--title", "Holiday", "--start", "2026-12-25", "--all-day"]` |
| Event with guests | add `"--attendee", "ana@example.com", "--attendee", "raj@example.com"` |
| Weekly repeat | add `"--repeat", "WEEKLY", "--count", "10"` (`DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY`) |
| Read an .ics file | `["read", "uploads/calendar.ics"]` |
| One contact | `["vcard", "outputs/ana.vcf", "--name", "Ana Silva", "--email", "ana@example.com", "--phone", "+91 98765 43210", "--org", "Acme"]` |
| CSV to contacts | `["csv-to-vcf", "uploads/contacts.csv", "outputs/contacts.vcf"]` (columns: name, email, phone, org; extra columns are ignored) |
| Contacts to CSV | `["vcf-to-csv", "uploads/contacts.vcf", "outputs/contacts.csv"]` |

## Steps

1. Dates must be exact. If the user says "next Friday" or leaves out the time or time zone, ask once instead of guessing. The current date is not known to you: ask for it if needed.
2. Times are local to `--tz` (an IANA name such as `Europe/London`). Without `--tz` the time is "floating" (the same clock time wherever the calendar is opened).
3. Run the command, then `present_file`, and say the title, date, time and zone back to the user so mistakes are caught.

## Notes

- Several events in one file: run `event` for each and give each its own file.
- `.ics` and `.vcf` open in every common calendar and contacts app.
