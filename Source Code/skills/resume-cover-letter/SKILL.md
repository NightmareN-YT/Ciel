---
name: resume-cover-letter
description: Write or improve a résumé (CV) and a matching cover letter from the user's details and a job description. Use when the user wants a CV, resume, cover letter, or help tailoring one to a job.
license: MIT
---

# Résumé and cover letter

1. **Collect facts, never invent them.** Read what the user attached (an old CV, a job post) with `read_file`. If key facts are missing (roles with dates, achievements, skills, education, contact details, the target job), ask for them, a few at a time. Never make up employers, dates, degrees or numbers. Leave a clearly marked gap (`[add your phone number]`) instead.
2. **Résumé.**
   - Top: name and contact line. Then a 2 to 3 line profile aimed at the target job.
   - Experience, newest first: role, employer, dates, then 3 to 5 bullets. Start bullets with strong verbs and give results with numbers the user actually provided.
   - Skills, education, and anything relevant (languages, projects). One page for under 10 years of experience.
   - Use words from the job description where they are true for the user, so automatic screening finds them.
3. **Cover letter.** Under 300 words: who you are and the role, two short paragraphs linking the user's best matching experience to what the company needs (use the company's name and one real detail from the post), and a short close asking for a conversation. Plain, warm, no clichés.
4. **Make the files.** Write plain text with `write_file` to `work/resume.txt` and `work/cover-letter.txt` using the marks the `docx` skill understands (`# Name`, `## Section`, `- bullet`), then load the `docx` skill and run its `from-text` command to make `outputs/resume.docx` and `outputs/cover-letter.docx`. Call `present_file` for both.
5. **Say what to check:** list any gaps you left, and point out claims the user should confirm.
