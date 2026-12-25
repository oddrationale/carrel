---
name: read-along
description: Sync an audiobook with its ebook in the user's Carrel library, so the text is highlighted while the audio plays. Use when the user owns a book in both forms and asks for read-along, synced text and audio, or to follow the text while listening.
---

# Read-along

A script matches an audiobook's transcript to the ebook's text, phrase by phrase. It runs on this computer, sends nothing anywhere and costs nothing. Only making the transcript costs money, if there isn't one yet.

It needs a shell with Python 3.9 or newer. If you have no shell here (a chat on the web, for example), say so and suggest Claude Code or Codex.

## Steps

1. **Find the pair** with `get_book`: an EPUB edition and an audiobook edition that read the same text. An abridged audiobook, an excerpt or an adaptation only fits an ebook with that same text. If the book says it already has read-along for the pair, say so and ask before making it again.
2. **Check for a transcript.** If the audiobook has none, use the `transcribe-audiobook` skill first. That's the paid part, and it asks the user before spending anything. One chapter is enough for a trial.
3. **Get both work files.** Call `get_download_links` for each edition and download the *work file* links to `ebook.json` and `audiobook.json`. The links are private and last an hour. Get the audiobook's again if the transcript was added after you downloaded it, or pass `--transcript transcript.json`.
   If the script isn’t on this computer, the answer of `get_download_links` also has a command that gets it; then use `carrel-skills/read-along/scripts/sync.py` where this says `scripts/sync.py`.
4. **Match them:**

   ```sh
   python3 scripts/sync.py ebook.json audiobook.json --out read-along.json
   ```

5. **Read the report.** It gives the share of text synced, by chapter, and the longest stretches found on one side only.
   - Front matter, notes, an index or an "about the author" that isn't read aloud is normal. So is an opening like "This is Audible".
   - From the first to the last part read aloud, 95% or more is a good result.
   - Missing chapters or a low share mean the editions differ, or only some chapters were transcribed. Tell the user what's missing and ask before adding it.
   - If the script says the text is probably a different version, don't add it unless the user wants it anyway.
6. **Add it to Carrel.** Get a link with `create_upload_link`, upload `read-along.json`, and call `add_transcript_or_read_along` with `kind: read_along`, both edition ids and the upload id. Leave `cost_usd` out: the transcript already records what was paid.
7. **Answer** with how much is synced and anything that isn't, in a sentence or two. Read-along starts from the headphones button in the reader. Parts that aren't synced play without highlighting.
