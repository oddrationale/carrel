---
name: read-along
description: Sync an audiobook with its ebook in the user's Carrel library, so the text is highlighted while the audio plays. Use when the user owns a book in both forms and asks for read-along, synced text and audio, or to follow the text while listening.
---

# Read-along

A script matches an audiobook's transcript to the ebook's text, phrase by phrase. It runs on this computer, sends nothing and is free. If there is no transcript yet, making one costs money.

It needs a shell with Python 3.9 or newer. If you have no shell (for example, in a web chat), say so and suggest Claude Code or Codex.

## Steps

1. **Find the pair** with `get_book`: an EPUB edition and an audiobook edition that read the same text. An abridged audiobook, an excerpt or an adaptation only fits an ebook with that same text. If the pair already has read-along, say so and ask before making it again.
2. **Check for a transcript.** If the audiobook has none, use the `transcribe-audiobook` skill first. It costs money, and it asks the user before spending anything. One chapter is enough for a trial.
3. **Get both work files.** Call `get_download_links` for each edition and download the *work file* links to `ebook.json` and `audiobook.json`. The links are private and last an hour. If the transcript was added after you downloaded `audiobook.json`, download it again or pass `--transcript transcript.json`.
   If the script isn’t on this computer, run the command that `get_download_links` also gives. Then use `carrel-skills/read-along/scripts/sync.py` where this says `scripts/sync.py`.
4. **Match them:**

   ```sh
   python3 scripts/sync.py ebook.json audiobook.json --out read-along.json
   ```

5. **Read the report.** It gives the share of text synced, by chapter, and the longest stretches found on one side only.
   - Front matter, notes, an index or an "about the author" that isn't read aloud is normal, and so is an opening like "This is Audible".
   - Between the first and the last part read aloud, 95% or more is good.
   - Missing chapters or a low share mean the editions differ, or only some chapters were transcribed. Tell the user what's missing and ask before adding it.
   - If the script says the text is probably a different version, don't add it unless the user wants it anyway.
6. **Add it to Carrel.** Get a link with `create_upload_link`, upload `read-along.json`, and call `add_transcript_or_read_along` with `kind: read_along`, both edition ids and the upload id. Leave out `cost_usd`: the transcript already records the cost.
7. **Answer** in one or two sentences: how much is synced, and what isn't. Read-along starts from the headphones button in the reader. Parts that aren't synced play without highlighting.
