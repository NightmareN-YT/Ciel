---
name: study-cards
description: Make flashcards and quizzes from notes, a chapter or any document, as a printable list, a CSV that imports into Anki or Quizlet, or a practice quiz with an answer key. Use when the user wants to study, memorise or test themselves on material.
license: MIT
---

# Study cards and quizzes

1. **Read the material** with `read_file` (in parts for long files). Ask the user, once, only if it is unclear: how many cards or questions, and what level.
2. **Make good cards.**
   - One fact or idea per card. Short, specific questions ("What does ATP stand for?"), not vague ones ("Explain biology").
   - The answer must come from the material. Do not add outside facts.
   - Mix kinds: definitions, causes, comparisons, "why" questions, and a few with numbers.
   - For a quiz: multiple choice with 4 options, one clearly right answer, believable wrong ones, and a one-line explanation for the answer key.
3. **Choose the file** the user asked for:
   - *Flashcard CSV* (Anki, Quizlet): `write_file` to `outputs/cards.csv`, two columns `front,back`, with a header row `front,back`. Put any cell containing a comma or a quote inside double quotes and double the quotes inside it.
   - *Printable quiz*: `write_file` to `outputs/quiz.md` with the questions first and the answer key at the end. For Word, load the `docx` skill and use `from-text`.
   - *In the chat*: if they only want to practise now, ask the questions one at a time and wait for each answer.
4. **Call `present_file`** for each file and say how many cards or questions you made and which part of the material they cover.
5. Offer a follow-up: harder questions, only the topics they got wrong, or a different format.
