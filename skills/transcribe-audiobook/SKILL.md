---
name: transcribe-audiobook
description: Transcribe an audiobook in the user's Carrel library with a paid speech-to-text service (OpenRouter, ElevenLabs or one they prefer), so it can be searched, read and synced with its ebook. Use when the user asks to transcribe an audiobook, wants to search or ask about one, or wants read-along for a recorded audiobook that has no transcript yet.
---

# Transcribe an audiobook

A script sends the audio to a speech-to-text service and makes a transcript with the time of every word. Carrel can then search it, show it in the player and sync it with the ebook.

It needs a shell with Python 3.9 or newer, `ffmpeg`, and internet access. If you have no shell (for example, in a web chat), say so and suggest Claude Code or Codex.

## With `ask_about_cost`

Only Ask Carrel, Carrel's own agent, has this tool. If you have it, do this instead of steps 4 to 6:

- Call `ask_about_cost` with the estimate that `plan` gives for `elevenlabs/scribe-v3` and a tenth more. Carrel then shows them the price and asks. Don't ask or explain anything before that.
- Transcribe. `--max-cost` is all they agreed to for this folder:

  ```sh
  python3 /opt/skills/transcribe-audiobook/scripts/transcribe.py run audiobook.json --work . --ask-carrel --max-cost 2.20
  ```

  It stops after about 9 minutes. While it says “Not done yet”, run the same command again at once, without a message in between. If what they agreed to is used up, call `ask_about_cost` for the rest.
- If the script doesn’t know `--ask-carrel`, this chat is too old for it. Ask them to start a new chat.

## Steps

1. **Find the audiobook.** `get_book` lists its editions. Pick the audiobook edition the user listens to. If there are several, ask. If it already has a transcript, say so and ask before making another.
2. **Get its work file.** Call `get_download_links` with the edition's id and download the *work file* link to `audiobook.json` in a folder for this book, such as `~/carrel-work/<book>/`. Keep that folder: it holds everything that was paid for. The links are private and last an hour.
   If the script isn’t on this computer, run the command that `get_download_links` also gives. Then use `carrel-skills/transcribe-audiobook/scripts/transcribe.py` where this says `scripts/transcribe.py`.
3. **See what it costs.** This is free and sends nothing:

   ```sh
   python3 scripts/transcribe.py plan audiobook.json --work .
   ```

4. **Ask the user** before any paid work, in one message:
   - which service to use. Suggest **OpenRouter** or **ElevenLabs**, both with ElevenLabs Scribe v3, and ask if they prefer another transcription service. If they already have a key for one, start with that.
     If they'd rather not pay, `plan` lists a free OpenRouter model. It has a daily limit, the provider may keep the audio, and it may not stay free.
   - whether to do the whole book or try one chapter first. For a first time, suggest one chapter.
   - the estimate for what they picked, and a spending limit a little above it, because the real cost can differ.
   - that the audio is sent to that service.

   Wait for a clear yes to that service and limit, also when it's free.
5. **Get the key without seeing it.** The script reads `OPENROUTER_API_KEY` or `ELEVENLABS_API_KEY`, or a file given with `--key-file`. Ask the user to set one of these up themselves if it's missing. Never ask them to paste a key into the chat, and never print one.
6. **Run it.** `--max-cost` is the most that may be spent in this folder in total. Set it to the limit they agreed to, never higher. Ask before raising it.

   ```sh
   python3 scripts/transcribe.py run audiobook.json --work . --service openrouter --max-cost 2.20
   ```

   Add `--chapters 3` or `--chapters 1-4,7` for part of the book, with the numbers from `plan`. A whole book can take a while, so run it in the background if you can. If it stops, run the same command again: finished parts aren't paid for twice.
7. **Check it.** Read a few lines of `transcript.json` from different places. Look at any stretches the script says had few words.
8. **Add it to Carrel.** Get a link with `create_upload_link`, upload `transcript.json`, then call `add_transcript_or_read_along` with `kind: transcript`, the audiobook's edition id, the upload id, and the `service`, `model` and `cost_usd` the script printed. It replaces the current transcript. So after a trial chapter, run the whole book in the same folder and add the result again.
9. **Answer** in one or two sentences: what was transcribed and what it cost. If the book has an ebook too, say that read-along is free now (the `read-along` skill).

## Other services

- **OpenRouter** has cheaper models too; `plan` lists some. For one it doesn't list, check that it returns word timestamps and pass `--model` and `--price-per-hour`.
- **Any service that works like OpenAI's transcription API** (Groq, OpenAI, or a Whisper server on the user's own computer):

  ```sh
  python3 scripts/transcribe.py run audiobook.json --work . --service custom \
    --base-url https://api.example.com/v1 --model whisper-large-v3 --key-env EXAMPLE_API_KEY \
    --price-per-hour 0.10 --max-cost 1.20
  ```

  Look up the real price first. Leave out `--key-env` for a local server, and use `--price-per-hour 0`.
- **Anything else:** make the transcript with that service's own tools as SRT, WebVTT or JSON (the format is in `add_transcript_or_read_along`), and start at step 7. If it gives word times, keep them: they make read-along more exact.

## Names and unusual words

If the book is full of invented names, list them in a file, one per line, and pass `--keyterms names.txt`. The ebook is a good source. ElevenLabs charges 25% more for this: say so with the estimate. Read-along doesn't need it.
