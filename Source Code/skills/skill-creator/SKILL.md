---
name: skill-creator
description: Help the user create a new skill for Ciel. Use when the user wants to teach the assistant a repeatable task, write a skill, or turn a workflow they described into reusable instructions.
license: MIT
---

# Creating a skill

A skill is a folder with a `SKILL.md` file. It teaches the assistant how to do one kind of task well.

## Steps

1. **Understand the task.** Ask the user (one question at a time) what the task is, what the input and the result look like, and one example. Do not guess.
2. **Pick a name.** Lowercase letters, numbers and single hyphens, at most 64 characters, for example `meeting-notes`.
3. **Write the description.** One or two sentences: what the skill does AND when to use it. This is what the assistant reads to decide whether to load the skill, so include the words a user would say.
4. **Write the instructions** (the body of SKILL.md): numbered steps, rules, and a short example. Keep it under about 100 lines. Say which files to read and where results go (`outputs/`).
5. **Add scripts only if needed.** Put them in `scripts/`. A script should take its input as command-line arguments, print what it did, and print a short error message when it fails. Run them with `run_python` using `script` and `args`. If a script needs libraries, list them in `requirements.txt` next to SKILL.md, one per line with an optional version limit (`pandas>=2`). Nothing else is allowed in that file (no URLs, no options). They are installed into the skill's own folder when the user loads the skill.
6. **Save the files** with `write_file` into `outputs/<skill-name>/` (so `outputs/<skill-name>/SKILL.md`, `outputs/<skill-name>/scripts/...`).
7. **Install it** with `install_skill` using `path` = `outputs/<skill-name>`. The user is asked to confirm. A skill with no libraries is ready at once; one with a `requirements.txt` is loaded (and its libraries installed) the first time it is used, after the user approves.

## SKILL.md format

```
---
name: meeting-notes
description: Turn rough meeting notes into a clean summary with decisions and action items. Use when the user pastes or attaches meeting notes.
---

# Meeting notes

1. Read the notes.
2. Write: a 2-sentence summary, a list of decisions, and a table of action items (owner, task, date).
3. If an owner or date is missing, write "unassigned" or "no date". Never invent one.
```

## Good habits

- Test the skill on one real example before calling it done.
- Never put secrets or personal data in a skill.
- Prefer a few clear rules over a long list.
