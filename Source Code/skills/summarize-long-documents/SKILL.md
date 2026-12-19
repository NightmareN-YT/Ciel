---
name: summarize-long-documents
description: Summarise or answer questions about documents that are too long to read at once (long PDFs, books, reports, transcripts) by reading them in parts and combining the results. Use when a file is long, or the user asks for a summary, key points or an overview of a big document.
license: MIT
---

# Summarising long documents

The model can only hold a limited amount at once, so read in parts and keep short notes. Do not pretend to have read what you have not.

1. **Size it up.** `read_file` the first part. The result ends with a note like "Showing characters 0-12000 of 180000": that tells you how long the document is. A PDF shows `--- page N ---` markers.
2. **Read part by part.** Call `read_file` again with `offset` set to where the last part ended. After each part, write down in your own thinking 3 to 6 bullet points: main points, numbers, names, and the page or section. Keep these notes short.
3. **Keep a running list.** When you have read about ten parts, shrink your notes into one tighter list before going on.
4. **Combine.** Write the summary from your notes: start with 2 to 3 sentences on what the document is and its main conclusion, then the key points in order, then anything the reader should act on. Name the page or section for important claims.
5. **Say what you covered.** State plainly if you read all of it or only parts (for example "I read pages 1 to 40 of 120"). If the user asked a specific question, read the parts that matter for it, not necessarily everything.
6. **Save a file only if asked:** `write_file` to `outputs/summary.md`, then `present_file`.

## Notes

- If the user already added the document to a Library, `search_library` finds the passages that matter for a question much faster than reading everything.
- Numbers, dates and quotes must be copied exactly; check them against the text before including them.
- Scanned PDFs have no text: say so and ask the user for a text version.
