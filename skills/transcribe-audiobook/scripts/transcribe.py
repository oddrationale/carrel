#!/usr/bin/env python3
"""Transcribe an audiobook with word times, through a speech-to-text service.

    transcribe.py plan  AUDIOBOOK.json --work DIR [--chapters 1-3,7]
    transcribe.py run   AUDIOBOOK.json --work DIR --service openrouter --max-cost 2.50 [--chapters 1-3,7]

AUDIOBOOK.json is Carrel's work file for the audiobook edition (get_download_links gives the link).
`plan` is free: it shows the length, what's already done and what each service would cost. `run`
downloads the audio, cuts it at pauses into pieces of about ten minutes (two for Ask Carrel), sends each piece, and writes
DIR/transcript.json to upload to Carrel. Every answer is kept in DIR, so running it again after a stop
only sends what's missing.

Needs Python 3.9 or newer, and ffmpeg. The service's key is read from an environment variable or from
--key-file; it's never printed.
"""

from __future__ import annotations

import argparse
import base64
import concurrent.futures as futures
import difflib
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
import urllib.error
import urllib.request
import uuid
from pathlib import Path

# Services give up on long requests (60 seconds on OpenRouter), so pieces stay short.
PIECE_MS = 10 * 60 * 1000
# Carrel gets to see 1 MiB of a request. A piece can be 40 s longer than this, for a pause at each end.
ASK_CARREL_PIECE_MS = 140 * 1000
PAUSE_REACH_S = 20
STARTED = time.monotonic()
PAUSE_DB = (-40, -32, -25)  # what counts as silence; louder for recordings with background noise

# US dollars per hour of audio, checked in December 2026. `run` goes by the cost each answer reports.
SERVICES = {
    "openrouter": {
        "url": "https://openrouter.ai/api/v1",
        "key": "OPENROUTER_API_KEY",
        "models": {
            "elevenlabs/scribe-v3": 0.20,
            "cohere/transcribe-2": 0.09,
            "nvidia/nemotron-3.5-transcribe": 0.06,
            "fish-audio/transcribe-2-pro:free": 0.0,
        },
    },
    "elevenlabs": {
        "url": "https://api.elevenlabs.io/v1",
        "key": "ELEVENLABS_API_KEY",
        "models": {"scribe_v3": 0.20},
    },
}
KEYTERMS_SURCHARGE = 1.25  # ElevenLabs charges 25% more when key terms are sent
SCRIBE = re.compile(r"(^|/)scribe[-_]")


# What LangSmith's proxy answers when Carrel gives no leave
NO_LEAVE = b"callback resolution failed"
USED_UP = (
    "What the user agreed to is used up. What's done is kept. "
    "Call ask_about_cost for the rest, and run this again after their yes."
)
NOT_NOW = (
    "Carrel lets nothing out right now. What's done is kept. Tell the user to try again later. "
    "(It never does without a yes to ask_about_cost from this chat and the last 3 days.)"
)


class Stop(Exception):
    """A problem to tell the user about, without a traceback."""


class Later(Exception):
    """No time left for another try in this run."""


def read_by(answer, end):
    """All of an answer, unless it's still coming in at that time."""
    parts = []
    while part := answer.read1(1 << 20):
        parts.append(part)
        if time.monotonic() > end:
            raise OSError("too slow")
    return b"".join(parts)


def say(*parts):
    print(*parts, flush=True)


def clock(ms):
    s = int(ms // 1000)
    return f"{s // 3600}:{s // 60 % 60:02d}:{s % 60:02d}"


def usd(n):
    return f"${n:.2f}" if n >= 0.095 else f"${n:.3f}"


def write_json(path, data):
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


# ------------------------------------------------------------------------------------ the audiobook


def load_book(path):
    try:
        book = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise Stop(f"Can't read {path}: {e}")
    if book.get("kind") != "audiobook" or not book.get("tracks"):
        raise Stop("That isn't the work file of an audiobook edition.")
    return book


def chapters_of(book):
    """Chapters as (number, title, start, end). A book without any is one chapter."""
    end = book["durationMs"]
    found = [
        (i + 1, c["title"], c["startMs"], c["endMs"]) for i, c in enumerate(book.get("chapters") or [])
    ]
    return found or [(1, book["title"], 0, end)]


def pick_chapters(book, wanted):
    chapters = chapters_of(book)
    if not wanted:
        return chapters
    numbers = set()
    for part in wanted.split(","):
        m = re.fullmatch(r"\s*(\d+)(?:\s*-\s*(\d+))?\s*", part)
        if not m:
            raise Stop(f"--chapters takes numbers such as 3 or 1-4,7, not “{part}”.")
        numbers.update(range(int(m[1]), int(m[2] or m[1]) + 1))
    picked = [c for c in chapters if c[0] in numbers]
    if len(picked) != len(numbers):
        raise Stop(f"The audiobook has chapters 1 to {len(chapters)}.")
    return picked


def ffmpeg(*args):
    r = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostdin", *args], capture_output=True, text=True, errors="replace"
    )
    return r.returncode, r.stderr


def download(track, folder, until=float("inf")):
    """The track's file, downloaded once. Carries on where a stopped download ended."""
    suffix = Path(track["name"]).suffix
    dest = folder / f"track-{track['index'] + 1:03d}-{track['fileId'][:8]}{suffix}"
    size = track.get("sizeBytes") or 0
    if dest.exists() and (not size or dest.stat().st_size == size):
        return dest
    part = dest.with_name(dest.name + ".part")
    if size and part.exists() and part.stat().st_size == size:
        part.replace(dest)
        return dest
    for attempt in range(5):
        if time.monotonic() > until:
            raise Later
        have = part.stat().st_size if part.exists() else 0
        request = urllib.request.Request(track["url"])
        if have:
            request.add_header("Range", f"bytes={have}-")
        try:
            with urllib.request.urlopen(request, timeout=60) as r:
                with open(part, "ab" if have and r.status == 206 else "wb") as f:
                    if r.status == 206 or r.headers.get("Accept-Ranges") == "bytes":
                        while chunk := r.read1(1 << 20):
                            f.write(chunk)
                            if time.monotonic() > until:
                                raise Later
                    else:
                        # Without ranges, finish this track so the next run has something to reuse.
                        shutil.copyfileobj(r, f, 1 << 20)
            if not size or part.stat().st_size == size:
                part.replace(dest)
                return dest
            if part.stat().st_size > size:
                part.unlink()
        except urllib.error.HTTPError as e:
            if e.code in (401, 403, 404):
                raise Stop(
                    "The download link has expired. Get a new work file with get_download_links and run this again."
                )
            if e.code == 416:
                part.unlink(missing_ok=True)
        except (OSError, urllib.error.URLError):
            pass
        time.sleep(2**attempt)
    raise Stop(f"Couldn't download {track['name']}.")


def pause_near(file, at_s, reach_s, length_s):
    """The middle of the longest pause within reach of a time in a file, or None."""
    start = max(0.0, at_s - reach_s)
    span = min(length_s, at_s + reach_s) - start
    for db in PAUSE_DB:
        code, log = ffmpeg(
            "-ss", f"{start:.3f}", "-t", f"{span:.3f}", "-i", str(file), "-vn",
            "-af", f"silencedetect=noise={db}dB:d=0.25", "-f", "null", "-",
        )  # fmt: skip
        if code:
            return None
        begins = [float(x) for x in re.findall(r"silence_start: (-?[\d.]+)", log)]
        ends = [float(x) for x in re.findall(r"silence_end: (-?[\d.]+)", log)]
        pauses = [(max(0.0, a), b) for a, b in zip(begins, ends + [span])]
        if pauses:
            a, b = max(pauses, key=lambda p: p[1] - p[0])
            return start + (a + b) / 2
    return None


def cut_up(book, files, work, piece_ms=PIECE_MS, until=float("inf")):
    """Pieces of the whole book: cut at chapter starts, then at pauses. The same every time."""
    shape = json.dumps(
        [[(t["fileId"], t["startMs"], t["durationMs"]) for t in book["tracks"]], chapters_of(book), piece_ms]
    )
    mark = hashlib.sha256(shape.encode()).hexdigest()
    saved = work / "pieces.json"
    if saved.exists():
        old = json.loads(saved.read_text(encoding="utf-8"))
        if old["mark"] == mark:
            return old["pieces"]
    partial = work / "pauses.json"
    old = json.loads(partial.read_text(encoding="utf-8")) if partial.exists() else {}
    pauses = old["pauses"] if old.get("mark") == mark else {}

    def find_pause(track, at, reach, length):
        key = f"{track}:{at}:{reach}"
        if key not in pauses:
            if time.monotonic() > until:
                write_json(partial, {"mark": mark, "pauses": pauses})
                raise Later
            pauses[key] = pause_near(files[track], at, reach, length)
        return pauses[key]

    say("Finding pauses to cut at…")
    pieces = []
    for t in book["tracks"]:
        track, length = t["index"], t["durationMs"] / 1000
        cuts = [0.0]
        for _, _, start, _ in chapters_of(book):
            at = (start - t["startMs"]) / 1000
            if 1 < at < length - 1:
                at = find_pause(track, at, 1.5, length) or at
                if at - cuts[-1] > 1:
                    cuts.append(at)
        cuts.append(length)
        for a, b in zip(cuts, cuts[1:]):
            parts = max(1, math.ceil((b - a) * 1000 / piece_ms))
            step, edges = (b - a) / parts, [a]
            for i in range(1, parts):
                target = a + step * i
                edges.append(find_pause(track, target, PAUSE_REACH_S, length) or target)
            edges.append(b)
            for x, y in zip(edges, edges[1:]):
                pieces.append(
                    {
                        "track": t["index"],
                        "from": round(x, 3),
                        "to": round(y, 3),
                        "startMs": round(t["startMs"] + x * 1000),
                        "endMs": round(t["startMs"] + y * 1000),
                    }
                )
    write_json(saved, {"mark": mark, "pieces": pieces})
    partial.unlink(missing_ok=True)
    return pieces


def in_chapters(piece, chapters):
    middle = (piece["startMs"] + piece["endMs"]) / 2
    return any(a <= middle < b for _, _, a, b in chapters)


# ------------------------------------------------------------------------------------ the services


class Service:
    def __init__(self, a):
        self.name = a.service
        known = SERVICES.get(a.service)
        if known:
            self.url, key_name = known["url"], a.key_env or known["key"]
            self.model = a.model or next(iter(known["models"]))
            self.rate = a.price_per_hour if a.price_per_hour is not None else known["models"].get(self.model)
        else:
            if not (a.base_url and a.model):
                raise Stop("--service custom needs --base-url and --model.")
            self.url, key_name = a.base_url, a.key_env
            self.model, self.rate = a.model, a.price_per_hour
        self.url = (a.base_url or self.url).rstrip("/")
        if self.rate is None:
            raise Stop("Look up what this model costs per hour of audio and pass it as --price-per-hour (0 if it's free).")
        self.language = a.language
        self.keyterms = []
        if a.keyterms:
            lines = Path(a.keyterms).read_text(encoding="utf-8").splitlines()
            self.keyterms = [x.strip() for x in lines if x.strip()][:1000]
        if self.keyterms and SCRIBE.search(self.model):
            self.rate *= KEYTERMS_SURCHARGE
        self.key = ""
        self.ask_carrel = a.ask_carrel
        # Stop starting requests at this deadline and let in-flight answers finish.
        self.until = getattr(a, "started", STARTED) + a.ask_carrel * 60 if a.ask_carrel else float("inf")
        if self.ask_carrel:
            self.key = "ask-carrel"  # Carrel puts the real one on what it lets out
        elif a.key_file:
            self.key = Path(a.key_file).expanduser().read_text(encoding="utf-8").strip()
        elif key_name:
            self.key = os.environ.get(key_name, "").strip()
            if not self.key:
                raise Stop(f"Set {key_name} to your key, or pass --key-file.")

    @property
    def id(self):
        return re.sub(r"[^A-Za-z0-9.]+", "-", f"{self.name}-{self.model}")

    def request(self, audio, fmt):
        if self.name == "openrouter":
            body = {
                "model": self.model,
                "input_audio": {"data": base64.b64encode(audio).decode(), "format": fmt},
                "response_format": "verbose_json",
                "timestamp_granularities": ["word", "segment"],
            }
            if self.language:
                body["language"] = self.language
            if self.keyterms:
                body["keyterms"] = self.keyterms
            if self.model.startswith("elevenlabs/"):
                body["provider"] = {"options": {"elevenlabs": {"tag_audio_events": False}}}
            headers = {"Content-Type": "application/json", "Authorization": f"Bearer {self.key}"}
            # (Compact: Carrel only lets out what can be read in one way.)
            data = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
            return urllib.request.Request(f"{self.url}/audio/transcriptions", data, headers, method="POST")
        if self.name == "elevenlabs":
            fields = [("model_id", self.model), ("timestamps_granularity", "word"), ("tag_audio_events", "false")]
            if self.language:
                fields.append(("language_code", self.language))
            fields += [("keyterms", k) for k in self.keyterms]
            path, headers = "/speech-to-text", {"xi-api-key": self.key}
        else:  # anything that works like OpenAI's /audio/transcriptions
            fields = [
                ("model", self.model),
                ("response_format", "verbose_json"),
                ("timestamp_granularities[]", "word"),
                ("timestamp_granularities[]", "segment"),
            ]
            if self.language:
                fields.append(("language", self.language))
            if self.keyterms:
                fields.append(("prompt", ", ".join(self.keyterms)[:800]))
            path = "/audio/transcriptions"
            headers = {"Authorization": f"Bearer {self.key}"} if self.key else {}
        edge = uuid.uuid4().hex
        parts = [
            f'--{edge}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode() for k, v in fields
        ]
        parts.append(
            f'--{edge}\r\nContent-Disposition: form-data; name="file"; filename="audio.{fmt}"\r\n'
            f"Content-Type: application/octet-stream\r\n\r\n".encode()
        )
        headers["Content-Type"] = f"multipart/form-data; boundary={edge}"
        return urllib.request.Request(
            self.url + path, b"".join(parts) + audio + f"\r\n--{edge}--\r\n".encode(), headers, method="POST"
        )

    def yes_counts(self):
        """Whether Carrel answers and the user's yes still counts: it lets this free question out only then."""
        ask = urllib.request.Request(f"{self.url}/generation?id=none", headers={"Authorization": f"Bearer {self.key}"})
        try:
            with urllib.request.urlopen(ask, timeout=20):
                return True
        except urllib.error.HTTPError as e:
            return NO_LEAVE not in e.read()
        except OSError:
            return False

    def send(self, audio, fmt, stopping):
        """The service's answer. Tries again when it's busy; stops when trying again wouldn't help."""
        problem, refused, answers = "", False, False
        for attempt in range(6):
            if stopping.is_set():
                raise Stop("Stopped.")
            if time.monotonic() > self.until:
                raise Later
            wait = min(60, 2 ** (attempt + 1))
            try:
                with urllib.request.urlopen(self.request(audio, fmt), timeout=60 if self.ask_carrel else 300) as r:
                    answer = json.loads(read_by(r, self.until + 60) if self.ask_carrel else r.read())
                if not answer.get("error"):
                    return answer
                problem = str(answer["error"])[:300]
            except urllib.error.HTTPError as e:
                problem = f"{e.code}: {e.read().decode('utf-8', 'replace')[:300]}"
                if self.ask_carrel and NO_LEAVE.decode() in problem:
                    # The proxy says the same when Carrel says no and when it's down. So ask again after Carrel answered.
                    if answers:
                        raise Stop(USED_UP)
                    refused, answers = True, self.yes_counts()
                    stopping.wait(2)
                    continue
                if e.code in (401, 403):
                    raise Stop(f"The service refused the key ({problem})")
                if e.code == 402:
                    raise Stop(f"The account is out of credit ({problem})")
                if e.code < 500 and e.code not in (408, 409, 425, 429):
                    raise Stop(f"The service didn't accept the request ({problem})")
                after = e.headers.get("Retry-After", "")
                if after.isdigit():
                    wait = min(120, int(after))
            except (OSError, ValueError) as e:
                problem = str(e)
            if attempt < 5:
                if time.monotonic() + wait > self.until:
                    raise Later
                stopping.wait(wait)
        if refused:
            raise Stop(NOT_NOW)
        raise Stop(f"The service kept failing ({problem}). What's done is kept; run this again later.")


# Nothing but sound, so that Carrel can see how long it is.
ONLY_FRAMES = ["-c:a", "libmp3lame", "-b:a", "32k", "-id3v2_version", "0", "-write_xing", "0"]


def encode(file, piece, folder, ask_carrel=False):
    """The piece as a small mono file (speech recognition works at 16 kHz)."""
    ways = (("mp3", ["-c:a", "libmp3lame", "-b:a", "48k"]), ("flac", ["-c:a", "flac"]))
    for fmt, codec in (("mp3", ONLY_FRAMES),) if ask_carrel else ways:
        out = folder / f"{piece['startMs']}.{fmt}"
        code, log = ffmpeg(
            "-y", "-v", "error", "-ss", str(piece["from"]), "-t", f"{piece['to'] - piece['from']:.3f}",
            "-i", str(file), "-vn", "-map_metadata", "-1", "-ac", "1", "-ar", "16000", *codec, str(out),
        )  # fmt: skip
        if code == 0 and out.stat().st_size:
            data = out.read_bytes()
            out.unlink()
            return data, fmt
        out.unlink(missing_ok=True)
    raise Stop(f"ffmpeg couldn't read the audio at {clock(piece['startMs'])}: {log.strip()[-300:]}")


# ------------------------------------------------------------------------------------ the transcript

# Not speech: "[music]", "(applause)", and markers some models add, such as "<|speaker:0|>".
SOUNDS = re.compile(
    r"<\|[^|]{0,60}\|>|\[[^\]]{0,60}\]|\((?:[^()]{0,40}\b)?(?:music|laugh\w*|applause|sigh\w*|cough\w*|noise|silence|"
    r"footsteps|chim\w*|breath\w*|clear\w* throat)\b[^()]{0,40}\)",
    re.I,
)


def plain(word):
    w = unicodedata.normalize("NFKD", word).lower()
    return "".join(ch for ch in w if ch.isalnum())


def timed_words(answer, length_s):
    """[(word as written, start, end)] in seconds. Punctuation comes from the text, times from the words."""
    text = SOUNDS.sub(" ", answer.get("text") or "").split()
    heard = []
    for w in answer.get("words") or []:
        said = SOUNDS.sub(" ", w.get("word") or w.get("text") or "").strip()
        if w.get("type", "word") == "word" and w.get("start") is not None and plain(said):
            heard.append((said, float(w["start"]), float(w.get("end") or w["start"])))
    if not heard:
        out = []
        for s in answer.get("segments") or []:
            if s.get("start") is None or s.get("end") is None:
                continue
            words = SOUNDS.sub(" ", s.get("text") or "").split()
            size, at = sum(len(w) + 1 for w in words) or 1, float(s["start"])
            for w in words:
                step = (float(s["end"]) - float(s["start"])) * (len(w) + 1) / size
                out.append((w, at, at + step))
                at += step
        if text and not out:
            raise Stop("This model gives no times, so it can't be used here. Pick one that returns word timestamps.")
        return out
    if not text:
        return heard
    a, b = [plain(w) for w in text], [plain(w[0]) for w in heard]
    times = [None] * len(text)
    if a == b:
        times = [(s, e) for _, s, e in heard]
    else:
        for i, j, n in difflib.SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks():
            for k in range(n):
                times[i + k] = heard[j + k][1:]
    out, i = [], 0
    while i < len(text):
        if times[i]:
            out.append((text[i], *times[i]))
            i += 1
            continue
        j = i
        while j < len(text) and not times[j]:
            j += 1
        begin = out[-1][2] if out else 0.0
        end = times[j][0] if j < len(text) else min(length_s, begin + 0.35 * (j - i))
        step = max(0.0, end - begin) / (j - i)
        out += [(text[k], begin + step * (k - i), begin + step * (k - i + 1)) for k in range(i, j)]
        i = j
    return out


SHORT = {"mr.", "mrs.", "ms.", "dr.", "st.", "vs.", "prof.", "rev.", "jr.", "sr.", "no.", "gen.", "col.", "capt."}


def ends_sentence(word):
    core = word.rstrip("”’\"')]")
    return (
        core.endswith((".", "!", "?", "…"))
        and core.lower().lstrip("“‘\"'([") not in SHORT
        and not re.fullmatch(r"\W*[A-Z]\.", core)
    )


def lines_of(words, chapter_starts):
    """Transcript lines of a sentence or so. `words` is [(word, startMs, endMs)] for the whole book."""
    lines, cur = [], []

    def flush():
        if cur:
            begin = cur[0][1]
            lines.append(
                {
                    "startMs": begin,
                    "endMs": max(begin, cur[-1][2]),
                    "text": " ".join(w for w, _, _ in cur),
                    "wordsMs": [s - begin for _, s, _ in cur],
                }
            )
            cur.clear()

    starts, last = sorted(chapter_starts), 0
    for word, s, e in words:
        s = max(s, last)
        e, last = max(s, e), s
        if cur:
            size = sum(len(w[0]) + 1 for w in cur)
            prev = cur[-1][0]
            if (
                any(cur[0][1] < c <= s for c in starts)
                or s - cur[-1][2] > 1500
                or (size >= 40 and ends_sentence(prev))
                or (size >= 280 and prev.endswith((",", ";", ":", "—")))
                or size >= 420
            ):
                flush()
        cur.append((word, s, e))
    flush()
    return lines


# ------------------------------------------------------------------------------------ commands


def answers_in(work, service_id):
    """{(startMs, endMs): answer} already paid for."""
    out = {}
    for f in (work / "answers" / service_id).glob("*.json"):
        a, b = f.stem.split("-")
        out[int(a), int(b)] = f
    return out


def plan(a):
    book, work = load_book(a.book), Path(a.work)
    chapters = pick_chapters(book, a.chapters)
    ms = sum(c[3] - c[2] for c in chapters)
    say(f"{book['bookTitle']} · {book['title']}")
    say(f"{clock(ms)} of audio in {len(chapters)} chapter(s):")
    for n, title, start, end in chapters:
        say(f"  {n}. {title} · {clock(end - start)}")
    if book.get("transcript"):
        say(f"It already has a transcript with {len(book['transcript']['segments'])} lines.")
    hours = ms / 3_600_000
    say("\nEstimates (prices from December 2026; `run` goes by the cost the service reports):")
    for name, s in SERVICES.items():
        for model, rate in s["models"].items():
            extra = f", {usd(hours * rate * KEYTERMS_SURCHARGE)} with key terms" if SCRIBE.search(model) else ""
            say(f"  {name} · {model}: " + (f"about {usd(hours * rate)}{extra}" if rate else "free, with a daily limit"))
    for folder in sorted((work / "answers").glob("*")):
        done = answers_in(work, folder.name)
        say(f"Already transcribed with {folder.name}: {clock(sum(y - x for x, y in done))}")


def run(a):
    if not a.ask_carrel:
        return run_in_folder(a)
    import fcntl
    import signal

    def stop_waiting(*_):
        raise Later

    work = Path(a.work)
    work.mkdir(parents=True, exist_ok=True)
    folder = os.open(work, os.O_RDONLY)
    try:
        try:
            fcntl.flock(folder, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            say("Waiting for the earlier run…")
            handler = signal.signal(signal.SIGALRM, stop_waiting)
            try:
                signal.setitimer(signal.ITIMER_REAL, max(0.001, STARTED + 240 - time.monotonic()))
                fcntl.flock(folder, fcntl.LOCK_EX)
            finally:
                signal.setitimer(signal.ITIMER_REAL, 0)
                signal.signal(signal.SIGALRM, handler)
            a.started = time.monotonic()
            # Leave a minute for requests already sent when the work window ends.
            if a.started + a.ask_carrel * 60 + 60 > STARTED + 270:
                raise Later
        run_in_folder(a)
    except Later:
        say("Not done yet. Run the same command again.")
    finally:
        os.close(folder)


def run_in_folder(a):
    book, work = load_book(a.book), Path(a.work)
    if not shutil.which("ffmpeg"):
        raise Stop("ffmpeg isn't installed.")
    service = Service(a)
    chapters = pick_chapters(book, a.chapters)
    store = work / "answers" / service.id
    for d in (store, work / "audio"):
        d.mkdir(parents=True, exist_ok=True)
    files = {}
    for t in book["tracks"]:
        # Cutting needs every track, so that a later run with more chapters cuts at the same places.
        if not a.ask_carrel:
            say(f"Audio {t['index'] + 1} of {len(book['tracks'])}: {t['name']}")
        files[t["index"]] = download(t, work / "audio", service.until)
    piece_ms = ASK_CARREL_PIECE_MS if a.ask_carrel else PIECE_MS
    pieces = [p for p in cut_up(book, files, work, piece_ms, service.until) if in_chapters(p, chapters)]

    lock, stopping = threading.Lock(), threading.Event()
    state = {"spent": 0.0, "held": 0.0, "rate": service.rate, "done": 0}
    for f in answers_in(work, service.id).values():
        state["spent"] += json.loads(f.read_text(encoding="utf-8"))["costUsd"]
    before = state["spent"]
    path_of = lambda p: store / f"{p['startMs']}-{p['endMs']}.json"  # noqa: E731
    todo = [p for p in pieces if not path_of(p).exists()]
    hours = sum(p["endMs"] - p["startMs"] for p in todo) / 3_600_000
    say(
        f"{len(pieces) - len(todo)} of {len(pieces)} pieces are already done. "
        f"Sending {len(todo)} to {service.name} ({service.model}), about {usd(hours * service.rate)}."
    )

    def one(p):
        if stopping.is_set() or time.monotonic() > service.until:
            return
        length = (p["endMs"] - p["startMs"]) / 3_600_000
        with lock:
            hold = length * state["rate"]
            if state["spent"] + state["held"] + hold > a.max_cost + 1e-9:
                raise Stop(
                    f"The next piece would go past --max-cost {usd(a.max_cost)} ({usd(state['spent'])} spent so far). "
                    "What's done is kept. Ask before raising it."
                )
            state["held"] += hold
        try:
            audio, fmt = encode(files[p["track"]], p, work / "audio", a.ask_carrel)
            answer = service.send(audio, fmt, stopping)
        except Later:
            return
        finally:
            with lock:
                state["held"] -= hold
        reported = (answer.get("usage") or {}).get("cost")
        cost = float(reported) if reported is not None else length * service.rate
        write_json(path_of(p), {"costUsd": cost, "answer": answer})
        with lock:
            state["spent"] += cost
            state["done"] += 1
            if length > 1 / 60:  # a very short piece can have a minimum charge
                state["rate"] = max(state["rate"], cost / length)
            if not a.ask_carrel:
                say(f"  {state['done']}/{len(todo)} · {clock(p['startMs'])}–{clock(p['endMs'])} · {usd(state['spent'])} so far")

    failed = None
    # The first piece goes alone: it shows a bad key, a wrong price or missing times before the rest is paid for.
    batches = [todo[:1], todo[1:]]
    for batch in batches:
        with futures.ThreadPoolExecutor(max_workers=max(1, a.workers)) as pool:
            jobs = [pool.submit(one, p) for p in batch]
            for job in futures.as_completed(jobs):
                try:
                    job.result()
                except Stop as e:
                    failed = failed or e
                    stopping.set()
        if failed:
            raise failed
        for p in batch[:1]:
            if path_of(p).exists():
                read_answer(path_of(p), p)
    missing = sum(not path_of(p).exists() for p in pieces)
    if missing:
        say(f"{len(pieces) - missing} of {len(pieces)} pieces transcribed. Not done yet. Run the same command again.")
        return

    words, cost, language, thin = [], 0.0, None, []
    for p in pieces:
        saved, found = read_answer(path_of(p), p)
        cost += saved["costUsd"]
        language = language or saved["answer"].get("language") or saved["answer"].get("language_code")
        words += found
        minutes = (p["endMs"] - p["startMs"]) / 60_000
        if minutes > 0.5 and len(found) / minutes < 60:
            thin.append(p)
    if not words:
        raise Stop("No words came back.")
    lines = lines_of(words, [c[2] for c in chapters_of(book)])
    out = work / "transcript.json"
    # Services name languages in different ways (en, eng, English); the book's own code is the safe one.
    code = a.language or book.get("language") or (language if language and len(language) == 2 else None)
    write_json(out, {**({"language": code} if code else {}), "segments": lines})
    say(f"\nWrote {out}: {len(lines)} lines, {len(words)} words, {len(chapters)} of {len(chapters_of(book))} chapters.")
    if thin:
        say("Few words were heard here. Music is fine; otherwise listen to check:")
        for p in thin:
            say(f"  {clock(p['startMs'])}–{clock(p['endMs'])}")
    say(f"Reported cost of this transcript: ${cost:.4f} (cost_usd).")
    if not a.ask_carrel:
        say(f"Spent in this run: ${state['spent'] - before:.4f}.")
    say(f"For add_transcript_or_read_along: kind “transcript”, service “{service.name}”, model “{service.model}”.")


def read_answer(path, piece):
    saved = json.loads(path.read_text(encoding="utf-8"))
    length = (piece["endMs"] - piece["startMs"]) / 1000
    at = lambda s: piece["startMs"] + round(min(max(s, 0.0), length) * 1000)  # noqa: E731
    return saved, [(w, at(s), at(e)) for w, s, e in timed_words(saved["answer"], length)]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)
    own = any(x.startswith("--ask-carrel") for x in sys.argv)
    for name in ("plan", "run"):
        p = sub.add_parser(name)
        p.add_argument("book", help="Carrel's work file for the audiobook edition")
        p.add_argument("--work", required=True, help="folder for the audio, the answers and the transcript; keep it")
        p.add_argument("--chapters", help="numbers from `plan`, such as 1-3,7 (default: all)")
        if name == "plan":
            continue
        p.add_argument("--service", required=not own, choices=[*SERVICES, "custom"])
        p.add_argument("--max-cost", required=True, type=float, help="US dollars, for everything spent in this folder")
        p.add_argument("--model")
        p.add_argument("--price-per-hour", type=float, help="needed for models `plan` doesn't list")
        p.add_argument("--base-url", help="custom: e.g. https://api.example.com/v1 (OpenAI-style transcriptions)")
        p.add_argument("--key-env", help="environment variable that holds the key")
        p.add_argument("--key-file", help="file that holds only the key")
        p.add_argument("--language", help="two-letter code, if the book's own language is wrong or missing")
        p.add_argument("--keyterms", help="file with names and unusual words, one per line")
        p.add_argument("--workers", type=int, default=4)
        p.add_argument(
            "--ask-carrel", nargs="?", const=2, type=float, metavar="MINUTES",
            help="only for Ask Carrel, which has ask_about_cost: starts no new requests after 2 minutes by default, and goes on when it's run again",
        )  # fmt: skip
    a = ap.parse_args()
    if own:
        a.service, a.model = "openrouter", "elevenlabs/scribe-v3"
        a.workers = 8
    try:
        {"plan": plan, "run": run}[a.command](a)
    except Stop as e:
        sys.exit(f"error: {e}")
    except KeyboardInterrupt:
        sys.exit("Stopped. What's done is kept; run it again to go on.")


if __name__ == "__main__":
    main()
