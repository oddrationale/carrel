---
name: narrate-book
description: Turn an ebook in the user's Carrel library into an audiobook with an AI voice (text to speech through OpenRouter, ElevenLabs or a service they prefer), with read-along. Use when the user wants a book narrated or read aloud, wants an audiobook of a book they only have as an ebook, or wants a chapter redone in another voice.
---

# Narrate a book

A script sends the book's text to a text-to-speech service and makes one audio file per chapter, with the time of every phrase. Carrel plays it as an audiobook and highlights the text.

It needs a shell with Python 3.9 or newer, `ffmpeg`, and internet access. If you have no shell (for example, in a web chat), say so and suggest Claude Code or Codex.

If the user already has an audiobook of this book, they may want the `read-along` skill instead. If it isn't clear, ask.

## Steps

1. **Find the ebook** with `get_book`. It must be an EPUB edition. If there's already an AI narration, ask whether to add to it, redo parts of it, or make another.
2. **Get its work file.** Call `get_download_links` with the edition's id and download the *work file* link to `ebook.json` in a folder for this narration, such as `~/carrel-work/<book>-narration/`. Keep that folder: it holds everything that was paid for. Use another folder for a second narration of the same book.
   If the script isn’t on this computer, run the command that `get_download_links` also gives. Then use `carrel-skills/narrate-book/scripts/narrate.py` where this says `scripts/narrate.py`.
3. **See the sections and the cost.** This is free and sends nothing:

   ```sh
   python3 scripts/narrate.py plan ebook.json --work .
   ```

   It numbers the sections. It marks those it won't read with –, such as the contents and copyright pages. Tables, footnotes and image descriptions are left out unless you pass `--include tables,footnotes,images`. Check that the list makes sense for this book.

   A section can hold more than one part of the book, such as everything before chapter 1 as “Section 1”. `plan` lists what's inside with paragraph numbers (¶). Leave out what shouldn't be read, such as a list of contents, references or an index, with `--leave-out 3-40,812-900`, and check the result with `read_text` if the first words don't tell. `sample` and `run` in this folder use the same setting.
4. **Ask the user** before any paid work, in one message:
   - which service to use. Suggest **OpenRouter** or **ElevenLabs**, and ask if they prefer another text-to-speech service. ElevenLabs Eleven v4 sounds best and costs the most; Fish Audio S3 Pro costs about a third of Eleven v4 Turbo. If they'd rather not pay, `plan` lists a free OpenRouter model. It has a daily limit, the provider may keep the text, and it may not stay free.
   - which voice. Suggest two or three that suit the book, and offer samples (step 6).
   - whether to do the whole book or try one chapter first. For a first time, suggest one chapter.
   - anything unusual to leave out or bring in, such as many tables or footnotes.
   - the estimate for what they picked, and a spending limit a little above it, because the real cost can differ.
   - that the text is sent to that service.

   Wait for a clear yes to that service and limit, also when it's free.
5. **Get the key without seeing it.** The script reads `OPENROUTER_API_KEY` or `ELEVENLABS_API_KEY`, or a file given with `--key-file`. Ask the user to set one of these up themselves if it's missing. Never ask them to paste a key into the chat, and never print one.
6. **Let them hear voices** if they want to choose. `voices --service openrouter --model MODEL` lists them. This reads a paragraph of the book in each voice, for a cent or so, and prints where the files are:

   ```sh
   python3 scripts/narrate.py sample ebook.json --work . --service openrouter --model fish-audio/s3-pro --voice Laura,Adrian --max-cost 0.10
   ```

7. **Prepare the words.** Use the scripts as shown without reading their source. Read only enough text with `read_text` to check names. In `say.txt`, write `written => spoken` lines to change pronunciation without leaving words out. Keep text in other scripts unless the book gives the same words in Latin letters right beside it. Replacements match whole words and capitals. Highlights follow the book’s text.
8. **Record.** `--max-cost` is the most that may be spent in this folder in total, samples included. Set it to the limit they agreed to, never higher. Ask before raising it.

   ```sh
   python3 scripts/narrate.py run ebook.json --work . --service openrouter --model fish-audio/s3-pro --voice Laura --say say.txt --chapters 5 --max-cost 0.60
   ```

   `--model` is the one they agreed to; `plan` lists them. Leave out `--chapters` for every section `plan` doesn't mark. A whole book can take hours, so run it in the background if you can, except with `--ask-carrel`. If it stops, run the same command again to reuse finished pieces. After a change in `say.txt`, only the changed parts are recorded again.
9. **Check it.** If the script lists recordings that look wrong, tell the user where they are. You can't hear the result, so ask them to listen to a few minutes.
10. **Add it to Carrel.** Get a link with `create_upload_link`, then:

    ```sh
    python3 scripts/narrate.py upload --work . --link "LINK"
    ```

    It prints which tool to call and what to send:
    - The first time, `add_book` with the book's `book_id`, the files, `origin: made`, `chapter_audio: true`, the ebook as `made_from_edition_id`, a title such as “AI narration · Laura”, the voice as narrator, and the service, model, voice and cost it printed. While part of the book is missing, set `extent` to `excerpt`.
    - After that, `add_chapter_audio` with the chapters exactly as printed, in that order.
    - When others see the audiobook, a tool answers with what to ask the user first. Their yes counts for the whole audiobook. If you got a code, send the same one with every later `add_chapter_audio` for it.

    If the tool started a job, wait until `job_status` says it's finished. Then run `narrate.py upload --work . --added`, so that the script knows what Carrel has.
11. **Add the read-along.** Upload `read-along.json` with curl as `create_upload_link` shows, and call `add_transcript_or_read_along` with `kind: read_along`, the new audiobook edition, the ebook edition and the upload id. Do this again after every change to the chapters: the file always covers everything in the folder. Leave out `cost_usd` here.
12. **Answer** in one or two sentences: what was made, how long it is and the reported cost. Use only the “Reported cost” line. If requests were lost, you may say the actual charge may be slightly higher. After a trial chapter, ask whether to continue. When the whole book is in Carrel, set `extent` to `full` with `update_details`.

For a long book, you can do steps 10 and 11 with the finished chapters while the rest is being recorded.

## Redoing a chapter

Run it again with `--chapters` and another `--voice`, model or `say.txt`, then do steps 10 and 11. The new audio replaces that chapter, and Carrel keeps the old one until the user deletes it.

## Other services

- **OpenRouter** has more voices and models. Look up the price, check that the model returns word timestamps, and pass `--model` and `--price-per-1k`. For a model without word times, add `--untimed`: read-along then follows paragraphs instead of phrases.
- **Any service that works like OpenAI's speech API** (OpenAI, or a Kokoro server on the user's own computer):

  ```sh
  python3 scripts/narrate.py run ebook.json --work . --service custom --base-url http://localhost:8880/v1 \
    --model kokoro --voice af_heart --price-per-1k 0 --max-cost 0
  ```

  Pass `--key-env` if it needs a key.
- **ElevenLabs** directly bills in credits, so the price depends on the user's plan. The estimate uses the pay-as-you-go price. Pass `--model eleven_v4_turbo` or `eleven_v4`. `--voice` takes a voice id from `voices --service elevenlabs`, and works with voices they made themselves. Only use a voice cloned from a person if it's the user's own or they have that person's permission.
