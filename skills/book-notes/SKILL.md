---
name: book-notes
description: Write a summary, chapter notes, cliff notes or a study guide for a book in the user's Carrel library and save it there to read in the app. Use when the user asks to summarize a book or chapter, wants notes, a recap of the story so far, or a study guide.
---

# Summaries and notes

Write about a book from its own text and save the result in Carrel, where it sits on the book's page and can be read on any device.

## Steps

1. **Find the book** with `library_overview` ("what I'm reading") or `search_library`. Call `get_book`: it shows notes that already exist and how far the reader has got.
2. **Settle the scope** with `read_text` without a chapter, which lists them. The numbers count front matter too, so "chapter 3" means the chapter *named* that, whatever its number. The scope is:
   - one chapter, a range, "up to where I am", or the whole book;
   - "Up to where I am" and "recap" mean the chapters before the first one marked *not reached yet*.
3. **Mind spoilers.** By default, cover nothing past the reader's furthest place. If the request goes further (for example "cliff notes for the whole book" when they're at 30%), say so in one sentence and ask whether to stop at their place or cover everything. If they've already said they want everything, or have finished the book, go ahead.
4. **Say how much reading it is** before a long job. The whole text goes through your context: characters ÷ 4 is about the number of tokens. Above roughly 300,000 characters, tell the user the size and wait for their go-ahead. Below that, just start.
5. **Read** every page of every chapter in scope with `read_text`. Work from the text, not from memory of the book. For a long book, go chapter by chapter: read one, write its notes, then move on; write the whole-book part last, from the chapter notes. If you can use subagents, give each a run of chapters.
6. **Write** in the style asked for. The templates are in [references/templates.md](references/templates.md): short summary, chapter notes, study guide. The default is a short summary for a whole book and chapter notes for a chapter.
7. **Check** names, events and quotes against the text. Quotes must be word for word.
8. **Save** with `save_notes`:
   - `kind`: `summary`, `chapter_notes` or `study_guide`;
   - `title`: short and specific, such as "Chapter 3: notes" or "The story so far (chapters 1–12)";
   - `from_chapter` and `to_chapter`: the chapters covered, as numbered by `read_text`. Leave both out only for the whole book. Carrel hides notes that reach past the reader's place, so this must be right;
   - `model`: your own model id;
   - `cost_usd`: only if a paid service charged for this.
   To redo notes that exist, send their `item_id` with the new text instead of `book_id` and the chapters; the old version is kept. When the user shares those notes, the tool first answers with what to tell them: do that, and wait for their yes.
9. **Answer** with the link the tool gives and two or three sentences on what's in it. Don't paste the whole text into the chat unless asked.

## Length

- Short summary: 150 to 300 words for a chapter, 400 to 800 for a book.
- Chapter notes: up to about a tenth of the chapter's length, usually 300 to 700 words.
- Study guide: as long as it needs, one section per chapter or theme.

## Style

- Plain Markdown: headings from `##` down, short paragraphs, lists where they help. No tables wider than three columns; people read on a phone. No HTML and no images.
- Don't repeat the title as a heading; the app shows it.
- Point to places by chapter name, and quote sparingly.
- Keep the author's claims apart from your own view: "Kahneman argues…".

If the write tools are missing, the connection can only read. Give the notes in your answer and say that saving them needs a “Full access” connection: disconnect in Carrel (Settings, Connections) and connect again.
