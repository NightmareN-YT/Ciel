---
name: meeting-notes
description: Turn rough meeting notes, a transcript or a voice-to-text dump into a clean summary with decisions, action items (who, what, by when) and open questions. Use when the user pastes or attaches meeting notes or asks for minutes.
license: MIT
---

# Meeting notes

1. **Get the text.** If it is attached, `read_file` it (read long ones in parts with `offset`). Do not start before you have read all of it.
2. **Write the notes** in this shape, in the language of the notes:

   **Summary**: two or three sentences: what the meeting was about and what came out of it.
   **Decisions**: a bullet list. Only things that were actually decided.
   **Action items**: a table with Owner, Task, Due. Write `unassigned` or `no date` when the notes do not say. Never invent an owner or a date.
   **Open questions**: things raised but not settled.
   **Attendees / date**: only if the notes mention them.

3. **Be faithful.** Do not add information that is not in the notes. If something is unclear, put it under Open questions instead of guessing. Keep names exactly as written.
4. **Deliver.** Short notes go in the reply. If the user wants a file, write it with `write_file` to `outputs/meeting-notes.md` and `present_file` it (for Word, load the `docx` skill and use its `from-text` command).
5. Offer one follow-up at the end: for example turning the action items into calendar events (the `calendar-contacts` skill).
