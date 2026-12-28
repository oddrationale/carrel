#!/usr/bin/env python3
"""Read an ebook aloud with a text-to-speech service, as chapter audio with read-along.

    narrate.py plan   EBOOK.json --work DIR
    narrate.py voices --service openrouter [--model MODEL]
    narrate.py sample EBOOK.json --work DIR --service openrouter --model MODEL --voice Ethan,Laura --max-cost 0.10
    narrate.py run    EBOOK.json --work DIR --service openrouter --model MODEL --voice Ethan --max-cost 2 [--chapters 3-5]
    narrate.py upload --work DIR --link UPLOAD_LINK

EBOOK.json is Carrel's work file for the EPUB edition (get_download_links gives the link). `plan` is
free: it lists the sections, what would be left out and what each service would cost. `run` sends the
text in pieces and writes one audio file per section in DIR/chapters, plus DIR/read-along.json with
the time of every phrase. Every recording is kept in DIR, so running it again after a stop only sends
what's missing or changed. `upload` sends finished chapters to Carrel and prints what to pass on.

Needs Python 3.9 or newer, and ffmpeg. The service's key is read from an environment variable or from
--key-file; it's never printed.
"""

from __future__ import annotations

import argparse
import base64
import concurrent.futures as futures
import difflib
import hashlib
import itertools
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import wave
from collections import Counter
from pathlib import Path

GAP_MS = 400  # silence after each piece
BREAK_MS = 1200  # at a scene break
TAIL_MS = 1500  # at the end of a chapter
LOUDNESS = -19  # LUFS, usual for audiobooks in mono
CHARS_PER_SECOND = 15  # of listening, for estimates
VERSION = 1  # of how chapters are put together: a change makes them all anew
STARTED = time.monotonic()

# US dollars per 1,000 characters, checked in December 2026. `run` goes by the cost the service reports.
# timed: gives the time of every word. Without it, read-along follows whole paragraphs.
SERVICES = {
    "openrouter": {
        "url": "https://openrouter.ai/api/v1",
        "key": "OPENROUTER_API_KEY",
        "models": {
            "fish-audio/s3-pro:free": {"price": 0.0, "max": 2500, "timed": True},
            "fish-audio/s3-pro": {"price": 0.015, "max": 2500, "timed": True},
            "elevenlabs/eleven-v4-turbo": {"price": 0.04, "max": 4000, "timed": True},
            "elevenlabs/eleven-v4": {"price": 0.08, "max": 4000, "timed": True},
            "microsoft/mai-voice-2.1-flash": {"price": 0.015, "max": 3000, "timed": False},
        },
    },
    "elevenlabs": {
        "url": "https://api.elevenlabs.io/v1",
        "key": "ELEVENLABS_API_KEY",
        "models": {
            "eleven_v4_turbo": {"price": 0.04, "max": 4000, "timed": True},
            "eleven_v4": {"price": 0.08, "max": 4000, "timed": True},
        },
    },
}

# Fish Audio's own English voices. OpenRouter has no list of them; Fish calls them by these ids.
FISH_VOICES = {
    "Ethan": ("536d3a5e000945adb7038665781a4aca", "clear, calm explainer"),
    "Hannah": ("9a9cf47702da476aa4629e2506d4a857", "friendly, professional"),
    "Laura": ("e3cd384158934cc9a01029cd7d278634", "warm, confident narrator"),
    "Adrian": ("bf322df2096a46f18c579d0baa36f41d", "deep, measured storyteller"),
    "Jordan": ("79d0bd3e4e5444b18f7b6d89b5927bf1", "older, confident"),
    "Sarah": ("933563129e564b19a115bedd57b7406a", "soft, gentle"),
    "Selene": ("b347db033a6549378b48d00acb0d06cd", "calm, meditative"),
}

# Files and sections that aren't read unless asked for by number.
SKIP_TYPES = {
    "titlepage", "halftitlepage", "imprint", "colophon", "copyright-page", "endnotes", "footnotes",
    "rearnotes", "loi", "lot", "toc", "index", "landmarks", "page-list", "bibliography",
}  # fmt: skip
SKIP_TITLES = re.compile(
    r"(table of )?contents|copyright( page| notice)?|title page|half title( page)?|cover|(end|foot)?notes|index|"
    r"bibliography|works cited|references|also by\b.*|(other )?books by\b.*|about the publisher|newsletters?( sign-?up)?|"
    r"connect (with|on)\b.*|praise for\b.*|imprint|colophon",
    re.I,
)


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
    return f"${n:.2f}" if n >= 0.095 or not n else f"${n:.3f}"


def write_json(path, data):
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise Stop(f"Can't read {path}: {e}")


def slug(s):
    return re.sub(r"[^A-Za-z0-9.]+", "-", s).strip("-")


# ------------------------------------------------------------------------------------ the text


def spoken_list(path):
    """Lines of “written => spoken”, longest first."""
    pairs = []
    for n, line in enumerate(Path(path).read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        written, arrow, spoken = line.partition("=>")
        if not arrow or not written.strip():
            raise Stop(f"Line {n} of {path} isn't “written => spoken”.")
        pairs.append((written.strip(), spoken.strip()))
    return sorted(pairs, key=lambda p: -len(p[0]))


def units(text):
    """For each character offset, the offset JavaScript would use (an emoji counts as two)."""
    out, at = [], 0
    for ch in text:
        out.append(at)
        at += 2 if ord(ch) > 0xFFFF else 1
    return out + [at]


ROMAN = {"I": 1, "V": 5, "X": 10, "L": 50, "C": 100}


def roman(s):
    if not re.fullmatch(r"[IVXLC]+", s):
        return None
    values = [ROMAN[c] for c in s]
    total = sum(-v if v < n else v for v, n in zip(values, values[1:] + [0]))
    return total if 0 < total < 200 else None


def heading_aloud(s):
    """“IV” → “Chapter 4.”, “CHAPTER IV. The Sea” → “Chapter 4. The Sea.”; None to leave it."""
    n = roman(re.sub(r"[.\s]+$", "", s))
    if n:
        return f"Chapter {n}."
    m = re.match(r"(chapter|book|part|section|volume)\s+([IVXLC]+)\b\.?:?\s*(.*)$", s, re.I)
    n = m and roman(m[2].upper())
    if not n:
        return None
    rest = m[3].strip()
    return f"{m[1].capitalize()} {n}." + (f" {rest if rest[-1] in '.!?' else rest + '.'}" if rest else "")


BULLET = re.compile(r"(?:[-–—•●▪◦■□➢➤✓✔*·]+|o(?= [A-Z]))\s+")
ENDS = re.compile(r"[.!?…:;,—–-][”’\"')\]]*$")
HAS_WORD = re.compile(r"[^\W_]")


class Para:
    """A paragraph as written, and as it's sent to the voice, with a map between the two."""

    def __init__(self, p, says, aloud=None):
        self.href, self.para, self.text = p["href"], p["para"], p["text"]
        self.heading = p.get("role") == "heading" or p["text"] == p["chapter"]
        text = self.text
        back = {u: i for i, u in enumerate(units(text))}
        cuts = [(back.get(a, 0), back.get(b, 0), "") for a, b in p.get("noterefs") or []]
        bullet = BULLET.match(text)
        if bullet and bullet.end() < len(text):
            cuts.append((0, bullet.end(), ""))
        for written, spoken in says:
            left = r"(?<!\w)" if written[0].isalnum() else ""
            right = r"(?!\w)" if written[-1].isalnum() else ""
            for m in re.finditer(left + re.escape(written) + right, text):
                if all(m.end() <= a or m.start() >= b for a, b, _ in cuts):
                    cuts.append((m.start(), m.end(), spoken))
        out, at, i = [], [], 0
        for a, b, spoken in sorted(cuts):
            out += text[i:a]
            at += range(i, a)
            out += spoken
            at += [min(a + k, b - 1) for k in range(len(spoken))]
            i = b
        out += text[i:]
        at += range(i, len(text))
        # Voices take square brackets as directions (“[whispering]”), not as text.
        out = ["(" if c == "[" else ")" if c == "]" else c for c in out]
        keep = [k for k, c in enumerate(out) if not (c == " " and (k == 0 or out[k - 1] == " "))]
        self.speak, self.at = "".join(out[k] for k in keep).rstrip(), [at[k] for k in keep]
        aloud = aloud or (heading_aloud(self.speak) if self.heading else None)
        if aloud:
            self.speak, self.at = aloud, [0] * len(aloud)
        elif HAS_WORD.search(self.speak) and not ENDS.search(self.speak):
            # A pause after headings, list items and table cells; a line of verse runs on.
            if self.heading or bullet or p.get("role") == "table":
                self.speak += "."
        del self.at[len(self.speak) :]
        self.at += [len(text)] * (len(self.speak) + 1 - len(self.at))


def load_book(path):
    book = read_json(path)
    if book.get("kind") != "ebook" or not book.get("paragraphs"):
        raise Stop("That isn't the work file of an EPUB edition.")
    return book


# A table that says no more than this, where a chapter starts, is its number set as a drop cap.
CHAPTER_NUMBER = re.compile(r"(?:chapter\s+)?(\d{1,3}|[IVXLC]+)\.?", re.I)


def chapter_numbers(paragraphs):
    """{paragraph index: the chapter's number, or None for the rest of its table (the word “Chapter”)}."""
    out, last = {}, None
    kind = lambda x: (x[1]["chapter"], x[1].get("role") == "table")  # noqa: E731
    for (chapter, table), run in itertools.groupby(enumerate(paragraphs), kind):
        run = list(run)
        if table and chapter != last:
            m = CHAPTER_NUMBER.fullmatch(" ".join(p["text"] for _, p in run).strip())
            number = m and (int(m[1]) if m[1].isdigit() else roman(m[1].upper()))
            if number:
                out.update({i: None for i, _ in run})
                out[run[-1][0]] = number
        last = chapter
    return out


def sections_of(book, include=(), says=(), leave_out=()):
    """The book in sections, numbered from 1 the same way every time."""
    types = {d["href"]: set(d["types"]) for d in book.get("documents") or []}
    images = {}
    for i in book.get("images") or []:
        images.setdefault((i["href"], i["para"]), []).append(i["alt"])
    drop_caps = {} if "tables" in include else chapter_numbers(book["paragraphs"])
    sections, last, href = [], None, None
    for i, p in enumerate(book["paragraphs"]):
        front = bool(types.get(p["href"], set()) & SKIP_TYPES) or bool(SKIP_TITLES.fullmatch(p["chapter"].strip()))
        if (p["chapter"], front) != last:  # a chapter can run over several files
            last = (p["chapter"], front)
            title = p["chapter"].strip() or f"Section {len(sections) + 1}"
            sections.append(
                {"number": len(sections) + 1, "title": title, "front": front, "parts": [], "items": [], "left": {}, "images": 0}
            )
        s = sections[-1]
        role, number = p.get("role"), i + 1
        # [first paragraph, last, first words] of what --leave-out might take: each file's share of the section,
        # and in a section without a name (“Section 1”) also what comes under each heading.
        unnamed = re.fullmatch(r"(Section \d+)?", p["chapter"].strip())
        if not s["parts"] or p["href"] != href or (unnamed and role == "heading"):
            s["parts"].append([number, number, p["text"]])
        s["parts"][-1][1], href = number, p["href"]
        if number in leave_out:
            s["left"]["asked"] = s["left"].get("asked", 0) + len(p["text"])
            continue
        alts = images.get((p["href"], p["para"]), [])
        s["images"] += len(alts)
        if "images" in include:
            s["items"] += [{"say": f"Image: {a}" + ("" if ENDS.search(a) else ".")} for a in alts]
        if role == "table" and i in drop_caps:
            if drop_caps[i]:
                para = Para(p, says, aloud=f"Chapter {drop_caps[i]}.")
                # Sent on its own, so the pieces after it are the same as when it was left out.
                s["items"].append({"para": para, "say": para.speak, "alone": True})
            continue
        if (role == "note" and "footnotes" not in include) or (role == "table" and "tables" not in include):
            s["left"][role] = s["left"].get(role, 0) + len(p["text"])
            continue
        if not HAS_WORD.search(p["text"]):
            if s["items"]:
                s["items"].append({"pause": True})  # “* * *”
            continue
        para = Para(p, says)
        if HAS_WORD.search(para.speak):
            s["items"].append({"para": para, "say": para.speak})
    for s in sections:
        s["chars"] = sum(len(i.get("say", "")) for i in s["items"])
        s["skip"] = s["front"] or not s["chars"]
    return sections


def numbers(text, option):
    """“3” or “1-4,7” as a set of numbers."""
    out = set()
    for part in text.split(",") if text.strip() else []:
        m = re.fullmatch(r"\s*(\d+)(?:\s*-\s*(\d+))?\s*", part)
        if not m:
            raise Stop(f"{option} takes numbers such as 3 or 1-4,7, not “{part}”.")
        out.update(range(int(m[1]), int(m[2] or m[1]) + 1))
    return out


def pick(sections, wanted):
    if not wanted:
        return [s for s in sections if not s["skip"]]
    chosen = numbers(wanted, "--chapters")
    picked = [s for s in sections if s["number"] in chosen]
    if len(picked) != len(chosen):
        raise Stop(f"The book has sections 1 to {len(sections)}.")
    empty = [s for s in picked if not s["chars"]]
    if empty:
        raise Stop(f"There's nothing to read in section {empty[0]['number']}. --include may bring it in.")
    return picked


# A footnote's number may follow the full stop (“bank.1 Then”), unlike in “1.5 million”.
SENTENCE_END = re.compile(r"[.!?…]+[”’\"')\]]*\s+|(?<=[^\W\d])[.!?…]+[”’\"')\]]*\d{1,3}\s+")


def split_long(s, limit):
    """[(start, end)] no longer than limit, cut at sentence ends, or else at a space."""
    out, start = [], 0
    breaks = [m.end() for m in SENTENCE_END.finditer(s)]
    while len(s) - start > limit:
        cut = max((b for b in breaks if start < b <= start + limit), default=0)
        if not cut:
            space = s.rfind(" ", start + 1, start + limit)
            cut = space + 1 if space > start else start + limit
        out.append((start, cut))
        start = cut
    out.append((start, len(s)))
    return out


def pieces_of(section, limit, timed):
    """What to send, one request each: {text, parts: [(offset in text, Para or None, offset in speak)], gap}."""
    pieces, cur, size = [], None, 0
    for item in section["items"]:
        if item.get("pause"):
            if cur:
                cur["gap"], cur = BREAK_MS, None
            continue
        para, text = item.get("para"), item["say"]
        for a, b in split_long(text, limit):
            part = text[a:b].rstrip()
            # Whole paragraphs together, as the voice sounds best with more to go on. A service that gives
            # no times gets one paragraph at a time, so each can be timed on its own.
            length = b - a
            if cur and timed and size + length <= limit:
                cur["text"] += (" " if a else "\n\n") + part
                size += length
            else:
                cur, size = {"text": part, "parts": [], "gap": GAP_MS}, length
                pieces.append(cur)
            cur["parts"].append((len(cur["text"]) - len(part), para, a))
        if item.get("alone"):
            cur = None
    return pieces


# ------------------------------------------------------------------------------------ the services


class Service:
    def __init__(self, a, need_key=True):
        self.name = a.service
        known = SERVICES.get(a.service)
        if known:
            url, key_name = known["url"], a.key_env or known["key"]
            self.model = a.model or next(iter(known["models"]))
            about = known["models"].get(self.model, {})
        else:
            if not (a.base_url and a.model):
                raise Stop("--service custom needs --base-url and --model.")
            url, key_name, about = a.base_url, a.key_env, {}
            self.model = a.model
        self.url = (a.base_url or url).rstrip("/")
        price = getattr(a, "price_per_1k", None)
        self.rate = price if price is not None else about.get("price")
        self.limit = about.get("max", 2500)
        self.timed = about.get("timed", a.service != "custom")
        self.speed = getattr(a, "speed", None)
        self.key = ""
        self.ask_carrel = getattr(a, "ask_carrel", False)
        # Stop starting requests at this deadline and let in-flight answers finish.
        self.until = getattr(a, "started", STARTED) + self.ask_carrel * 60 if self.ask_carrel else float("inf")
        if self.ask_carrel:
            self.key = "ask-carrel"  # Carrel puts the real one on what it lets out
        elif a.key_file:
            self.key = Path(a.key_file).expanduser().read_text(encoding="utf-8").strip()
        elif key_name:
            self.key = os.environ.get(key_name, "").strip()
        if need_key:
            if self.rate is None:
                raise Stop("Look up the model's price per 1,000 characters and pass it as --price-per-1k (0 if it's free).")
            if key_name and not self.key:
                raise Stop(f"Set {key_name} to your key, or pass --key-file.")

    @property
    def provider(self):
        # "fish" is what Carrel has always called Fish Audio.
        return "fish" if self.fish else self.model.split("/")[0] if "/" in self.model else self.name

    @property
    def fish(self):
        return self.model.startswith("fish-audio/")

    def voice(self, name):
        """(id to send, name to show)"""
        if self.fish:
            for shown, (id_, _) in FISH_VOICES.items():
                if name.lower() in (shown.lower(), id_):
                    return id_, shown
            if not re.fullmatch(r"[0-9a-f]{32}", name):
                raise Stop(f"Fish Audio has no voice “{name}” here. Use {', '.join(FISH_VOICES)}, or a Fish voice's id.")
            return name, "custom voice"
        shown = re.sub(r"^[a-z]{2}-[A-Z]{2}-|:.*$", "", name)
        return name, shown[:1].upper() + shown[1:]

    def cost_of(self, text):
        # Fish Audio counts bytes, the others characters.
        return (len(text.encode()) if self.fish else len(text)) * (self.rate or 0) / 1000

    def request(self, text, voice):
        headers = {"Content-Type": "application/json"}
        if self.name == "elevenlabs":
            headers["xi-api-key"] = self.key
            body = {"text": text, "model_id": self.model}
            if self.speed:
                body["voice_settings"] = {"speed": self.speed}
            url = f"{self.url}/text-to-speech/{urllib.parse.quote(voice)}/with-timestamps?output_format=mp3_44100_128"
        else:
            if self.key:
                headers["Authorization"] = f"Bearer {self.key}"
            body = {"model": self.model, "voice": voice, "input": text, "response_format": "mp3"}
            if self.timed:
                body["timestamp_granularities"] = ["word"]
            if self.speed:
                # (Written as 1, not 1.0: Carrel only lets out what can be read in one way.)
                body["speed"] = int(self.speed) if self.speed == int(self.speed) else self.speed
            url = f"{self.url}/audio/speech"
        # (Compact, for the same reason.)
        data = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
        return urllib.request.Request(url, data, headers, method="POST")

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

    def speak(self, text, voice, stopping):
        """(audio, [(word, start s, end s)] or None, cost). Tries again when it's busy."""
        problem, refused, answers = "", False, False
        for attempt in range(6):
            if stopping.is_set():
                raise Stop("Stopped.")
            if time.monotonic() > self.until:
                raise Later
            wait = min(60, 2 ** (attempt + 1))
            try:
                with urllib.request.urlopen(self.request(text, voice), timeout=60 if self.ask_carrel else 300) as r:
                    data = read_by(r, self.until + 60) if self.ask_carrel else r.read()
                    kind = r.headers.get("Content-Type", "")
                    generation = r.headers.get("X-Generation-Id")
                audio, words = data, None
                if "json" in kind:
                    answer = json.loads(data)
                    audio = base64.b64decode(answer.get("audio") or answer.get("audio_base64") or "")
                    words = self.words(answer)
                    problem = str(answer.get("error") or "no audio in the answer")[:300]
                if audio:
                    if self.timed and not words:
                        raise Stop("This model gave no word times. Pick one that does, or add --untimed.")
                    return audio, words, self.charged(generation, text)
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

    @staticmethod
    def words(answer):
        if answer.get("words"):
            return [(w["text"], float(w["start"]), float(w["end"])) for w in answer["words"] if w["text"].strip()]
        letters = answer.get("alignment") or {}
        out, cur = [], None
        for ch, s, e in zip(
            letters.get("characters") or [],
            letters.get("character_start_times_seconds") or [],
            letters.get("character_end_times_seconds") or [],
        ):
            if ch.isspace():
                cur = None
            elif cur:
                cur[0], cur[2] = cur[0] + ch, e
            else:
                cur = [ch, s, e]
                out.append(cur)
        return [tuple(w) for w in out] or None

    def charged(self, generation, text):
        """What a request cost. OpenRouter knows shortly after; otherwise it's the listed price."""
        if self.name == "openrouter" and self.rate and generation:
            url = f"{self.url}/generation?id={urllib.parse.quote(generation)}"
            for wait in (0.5, 1.5, 3):
                if time.monotonic() + wait > self.until:
                    break
                time.sleep(wait)
                try:
                    ask = urllib.request.Request(url, headers={"Authorization": f"Bearer {self.key}"})
                    with urllib.request.urlopen(ask, timeout=20) as r:
                        cost = json.loads(r.read())["data"]["total_cost"]
                    return float(cost)
                except (OSError, ValueError, KeyError, TypeError):
                    pass
        return self.cost_of(text)


# ------------------------------------------------------------------------------------ recording


def ffmpeg(*args):
    r = subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostdin", *args], capture_output=True, text=True, errors="replace"
    )
    if r.returncode:
        raise Stop(f"ffmpeg failed: {r.stderr.strip()[-300:]}")
    return r.stderr


def to_wav(source, out):
    ffmpeg("-y", "-v", "error", "-i", str(source), "-vn", "-ac", "1", "-ar", "44100", "-c:a", "pcm_s16le", str(out))
    with wave.open(str(out)) as w:
        return w.getnframes() * 1000 / w.getframerate()


def odd(text, length_ms, words):
    """Why a recording is probably cut short or garbled, or None."""
    if len(text) >= 200:
        pace = len(text) / (length_ms / 1000 or 1)
        if not 6 <= pace <= 28:
            return f"{length_ms / 1000:.0f} s for {len(text)} characters"
    if words is not None:
        sent = len(text.split())
        if sent >= 10 and len(words) < 0.85 * sent:
            return f"{len(words)} of {sent} words"
    return None


class Recorder:
    """Records pieces of text, keeps every recording, and stops before going past the limit."""

    def __init__(self, service, voice, work, max_cost, workers):
        self.service, self.max_cost, self.workers = service, max_cost, max(1, workers)
        self.voice_id, self.voice_name = service.voice(voice)
        self.store = work / "recordings"
        self.store.mkdir(parents=True, exist_ok=True)
        self.lock, self.stopping = threading.Lock(), threading.Event()
        self.spent = sum(read_json(f)["costUsd"] for f in self.store.glob("*.json"))
        self.held, self.rate = 0.0, 1.0
        self.tried, self.failed = False, None

    def file(self, text):
        what = [self.service.name, self.service.model, self.voice_id, self.service.speed, self.service.timed, text]
        return self.store / f"{hashlib.sha256(json.dumps(what).encode()).hexdigest()[:24]}.json"

    def has(self, text):
        """Whether it's done. A first try that sounds wrong is kept, but isn't done until there was a second."""
        file = self.file(text)
        return file.exists() and not read_json(file).get("again")

    @property
    def over(self):
        return self.stopping.is_set() or time.monotonic() > self.service.until

    def one(self, text):
        if self.over:
            return
        out = self.file(text)
        saved = read_json(out) if out.exists() else {"costUsd": 0.0}
        for go in range(1 if out.exists() else 0, 2):
            if go and self.over:
                return  # the next run tries again
            with self.lock:
                hold = self.service.cost_of(text) * self.rate
                if self.spent + self.held + hold > self.max_cost + 1e-9:
                    if go:  # keep the first recording, with its warning
                        saved.pop("again", None)
                        write_json(out, saved)
                        return
                    raise Stop(
                        f"The next piece would go past --max-cost {usd(self.max_cost)} ({usd(self.spent)} spent in "
                        "this folder so far). What's done is kept. Ask before raising it."
                    )
                self.held += hold
            charged = 0.0
            try:
                audio, words, charged = self.service.speak(text, self.voice_id, self.stopping)
            except Later:
                return
            finally:
                with self.lock:
                    self.held -= hold
                    self.spent += charged
                    if len(text) > 200 and self.service.cost_of(text):
                        self.rate = max(self.rate, charged / self.service.cost_of(text))
            sound = out.with_suffix(".retry.mp3" if go else ".mp3")
            sound.write_bytes(audio)
            wav = out.with_suffix(".wav")
            length = to_wav(sound, wav)
            wav.unlink()
            problem = odd(text, length, words)
            again = bool(problem) and not go
            saved = {
                "text": text, "costUsd": saved["costUsd"] + charged, "words": words, "lengthMs": length,
                **({"problem": problem} if problem else {}), **({"again": True} if again else {}),
                **({"retry": True} if go else {}),
            }  # fmt: skip
            write_json(out, saved)
            if not again:
                return

    def record(self, texts):
        todo = [t for t in dict.fromkeys(texts) if not self.has(t)]
        done, failed = 0, None
        # The first piece goes alone: it shows a bad key, a wrong price or missing times before the rest is paid for.
        alone = 0 if self.tried else 1
        for batch in (todo[:alone], todo[alone:]):
            with futures.ThreadPoolExecutor(max_workers=self.workers) as pool:
                jobs = [pool.submit(self.one, t) for t in batch]
                for job in futures.as_completed(jobs):
                    try:
                        job.result()
                        self.tried = True
                        if not self.over and not self.service.ask_carrel:
                            done += 1
                            say(f"  {done}/{len(todo)} · {usd(self.spent)} so far")
                    except Stop as e:
                        failed = failed or e
                        self.stopping.set()
            if failed:
                raise failed

    def ahead(self, texts):
        """Records all of it while chapters are put together. What went wrong is in `failed`."""

        def work():
            try:
                self.record(texts)
            except Exception as e:
                self.failed = e if isinstance(e, Stop) else Stop(f"{type(e).__name__}: {e}")

        thread = threading.Thread(target=work)
        thread.start()
        return thread


# ------------------------------------------------------------------------------------ read-along

NOT_AN_END = re.compile(
    r"(?:\b(?:Mr|Mrs|Ms|Dr|St|vs|Prof|Rev|Jr|Sr|Capt|Col|Gen|No|cf|e\.g|i\.e)|\b[A-Z]|^\W*\d{1,3})\.$"
)
CLAUSE_END = re.compile(r"[,;:—–]+[”’\"')\]]*\s*")


def count_words(s):
    return len(s.split())


def phrases(text, longest=12):
    """Sentences, and long sentences split at commas, colons and dashes. [(start, end)]"""
    edges, start = [], 0
    for m in SENTENCE_END.finditer(text):
        after = text[m.end() : m.end() + 1]
        if not after or after.islower() or NOT_AN_END.search(text[start : m.end()].rstrip().rstrip("”’\"')]")):
            continue
        edges.append((start, m.end()))
        start = m.end()
    edges.append((start, len(text)))
    out = []
    for a, b in edges:
        if count_words(text[a:b]) <= longest:
            out.append([a, b])
            continue
        cuts = [a] + [m.end() for m in CLAUSE_END.finditer(text, a, b) if m.end() < b] + [b]
        merged = []
        for x, y in zip(cuts, cuts[1:]):
            if merged and (count_words(text[x:y]) < 3 or count_words(text[merged[-1][0] : merged[-1][1]]) < 3):
                merged[-1][1] = y
            else:
                merged.append([x, y])
        out += merged
    trimmed = [(a, a + len(text[a:b].rstrip())) for a, b in out]
    return [(a, b) for a, b in trimmed if b > a]


def place(text, words):
    """Where each timed word starts in the text that was sent, and how much of the two is the same (0 to 1).
    They're matched letter by letter, so apostrophes, punctuation, dashes and writing without spaces don't
    matter. What differs, such as a number read out, lands between what's around it."""
    sent = [(c.lower(), i) for i, c in enumerate(text) if c.isalnum()]
    heard = [[c.lower() for c in word if c.isalnum()] for word, _, _ in words]
    match = difflib.SequenceMatcher(None, [c for c, _ in sent], [c for w in heard for c in w], autojunk=False)
    at = []  # for each letter heard, where it is in the text
    for _, i1, i2, j1, j2 in match.get_opcodes():
        at += [sent[min(len(sent) - 1, i1 + (j - j1) * (i2 - i1) // (j2 - j1))][1] for j in range(j1, j2)]
    out, j = [], 0
    for w in heard:
        # A closing quote can be timed as a word of its own: it stays with the word before.
        out.append(at[min(j, len(at) - 1)] if w and at else out[-1] if out else 0)
        j += len(w)
    return out, match.ratio()


def spans_of(piece, words, length):
    """[(Para, start, end, from ms, to ms)] in the piece's own time, and how well the words match its text;
    start is None for a whole paragraph."""
    if words is None:
        return [(para, None, None, 0, length) for _, para, _ in piece["parts"] if para], 1
    heard = {}
    parts, k = piece["parts"], 0
    starts, match = place(piece["text"], words)
    for at, (_, s, e) in zip(starts, words):
        while k + 1 < len(parts) and parts[k + 1][0] <= at:
            k += 1
        begin, para, offset = parts[k]
        if para:
            where = para.at[min(len(para.at) - 1, offset + max(0, at - begin))]
            ms = [min(length, max(0, x * 1000)) for x in (s, e)]
            heard.setdefault(id(para), (para, []))[1].append((where, ms[0], max(ms)))
    out = []
    for para, times in heard.values():
        for a, b in phrases(para.text):
            inside = [t for t in times if a <= t[0] < b]
            if inside:
                out.append((para, a, b, min(t[1] for t in inside), max(t[2] for t in inside)))
    return out, match


def build(section, pieces, recorder, work, book, total):
    """One section's audio file, and its phrases in the file's own time."""
    folder = work / "chapters"
    folder.mkdir(exist_ok=True)
    name = f"{section['number']:03d}"
    what = [VERSION, section["title"], book["bookTitle"], total, recorder.voice_name]
    for p in pieces:
        what += [recorder.file(p["text"]).name, p["gap"], p["text"]]
        what += [[at, x and [x.href, x.para, x.text, x.at], offset] for at, x, offset in p["parts"]]
    made_of = hashlib.sha256(json.dumps(what).encode()).hexdigest()
    if (folder / f"{name}.json").exists() and (folder / f"{name}.m4a").exists():
        old = read_json(folder / f"{name}.json")
        if old.get("madeOf") == made_of:
            return old["warnings"]
    raw, spans, at, warnings = folder / f"{name}.raw.wav", [], 0.0, []
    with wave.open(str(raw), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(44100)
        cost = 0.0
        for i, piece in enumerate(pieces):
            f = recorder.file(piece["text"])
            saved = read_json(f)
            cost += saved["costUsd"]
            wav = folder / f"{name}.piece.wav"
            length = to_wav(f.with_suffix(".retry.mp3" if saved.get("retry") else ".mp3"), wav)
            with wave.open(str(wav)) as w:
                out.writeframes(w.readframes(w.getnframes()))
            wav.unlink()
            found, match = spans_of(piece, saved["words"], length)
            problem = saved.get("problem")
            if not problem and match < 0.8 and len(piece["text"]) >= 100:
                problem = f"its timed words match only {match:.0%} of the text, so the highlight may be off"
            if problem:
                warnings.append((at, problem, piece["text"][:60]))
            for para, a, b, s, e in found:
                spans.append([para, a, b, at + s, at + e])
            gap = piece["gap"] if i + 1 < len(pieces) else TAIL_MS
            out.writeframes(b"\0\0" * round(44.1 * gap))
            at += length + gap
    # One level for the whole chapter, so quiet lines stay quiet.
    log = ffmpeg("-i", str(raw), "-af", "ebur128=framelog=quiet", "-f", "null", "-")
    found = re.findall(r"I:\s+(-?[\d.]+) LUFS", log)
    gain = LOUDNESS - float(found[-1]) if found and float(found[-1]) > -60 else 0.0
    sound = folder / f"{name}.m4a"
    tags = {"title": section["title"], "album": book["bookTitle"], "artist": recorder.voice_name}
    tags["track"] = f"{section['number']}/{total}"
    ffmpeg(
        "-y", "-v", "error", "-i", str(raw), "-af", f"volume={gain:.2f}dB,alimiter=limit=0.8:level=disabled",
        "-c:a", "aac", "-b:a", "96k", *[x for k, v in tags.items() for x in ("-metadata", f"{k}={v}")],
        "-movflags", "+faststart", str(sound),
    )  # fmt: skip
    raw.unlink()
    merged = []
    for para, a, b, s, e in sorted(spans, key=lambda x: (x[3], x[4])):
        last = merged[-1] if merged else None
        if last and last[0] is para and last[1] == a:  # a phrase or paragraph sent in two pieces
            last[4] = max(last[4], e)
            continue
        if last and s < last[4]:
            last[4] = max(last[3], s)
        merged.append([para, a, b, s, e])
    # Short pauses belong to the phrase before them, so the highlight doesn't flicker.
    for x, y in zip(merged, merged[1:]):
        if 0 < y[3] - x[4] <= 3000:
            x[4] = y[3]
    lines = []
    for para, a, b, s, e in merged:
        u = units(para.text)
        where = {} if a is None else {"start": u[a], "end": u[b]}
        lines.append({"href": para.href, "para": para.para, **where, "startMs": round(s), "endMs": round(e)})
    write_json(
        folder / f"{name}.json",
        {
            "number": section["number"], "title": section["title"], "durationMs": probe_ms(sound), "spans": lines,
            "costUsd": cost, "service": recorder.service.name, "model": recorder.service.model,
            "provider": recorder.service.provider, "voice": recorder.voice_id, "voiceName": recorder.voice_name,
            "sha256": hashlib.sha256(sound.read_bytes()).hexdigest(), "madeOf": made_of, "warnings": warnings,
        },
    )  # fmt: skip
    return warnings


def probe_ms(file):
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(file)],
        capture_output=True, text=True,
    )  # fmt: skip
    try:
        return round(float(r.stdout) * 1000)  # as Carrel measures it
    except ValueError:
        raise Stop(f"ffprobe couldn't read {file}")


def chapters_in(work):
    return [read_json(f) for f in sorted((work / "chapters").glob("[0-9][0-9][0-9].json"))]


def write_read_along(book, work):
    spans, at = [], 0
    for c in chapters_in(work):
        spans += [{**s, "startMs": s["startMs"] + at, "endMs": min(s["endMs"], c["durationMs"]) + at} for s in c["spans"]]
        at += c["durationMs"]
    if not spans:
        return 0.0
    length = {(p["href"], p["para"]): len(p["text"]) for p in book["paragraphs"]}
    read = sum(length[k] for k in {(s["href"], s["para"]) for s in spans})
    coverage = round(min(1.0, read / (sum(length.values()) or 1)), 4)
    kind = "phrase" if all("start" in s for s in spans) else "paragraph"
    write_json(work / "read-along.json", {"granularity": kind, "coverage": coverage, "spans": spans})
    return coverage


# ------------------------------------------------------------------------------------ commands


def options(a):
    include = {x.strip() for x in (a.include or "").split(",") if x.strip()}
    if include - {"tables", "footnotes", "images"}:
        raise Stop("--include takes tables, footnotes and images.")
    return include, spoken_list(a.say) if a.say else [], left_out(a)


def left_out(a):
    """(as written, paragraph numbers) last given with --leave-out for this folder."""
    saved = Path(a.work, "leave-out.txt")
    if a.leave_out is not None:
        numbers(a.leave_out, "--leave-out")  # don't keep what can't be read
        saved.parent.mkdir(parents=True, exist_ok=True)
        saved.write_text(a.leave_out, encoding="utf-8")
    written = saved.read_text(encoding="utf-8").strip() if saved.exists() else ""
    return written, numbers(written, "--leave-out")


LEFT = {"table": "in tables left out", "note": "in footnotes left out", "asked": "left out with --leave-out"}


def plan(a):
    book = load_book(a.book)
    include, says, (written, leave_out) = options(a)
    sections = sections_of(book, include, says, leave_out)
    picked = {s["number"] for s in pick(sections, a.chapters)}
    say(f"{book['bookTitle']} · {', '.join(book.get('authors') or [])}")
    listed = False
    for s in sections:
        notes = [f"{n:,} characters {LEFT[k]}" for k, n in s["left"].items()]
        if s["images"] and "images" not in include:
            notes.append(f"{s['images']} image description(s) left out")
        mark = " " if s["number"] in picked else "–"
        length = clock(s["chars"] / CHARS_PER_SECOND * 1000)
        say(f"{mark} {s['number']}. {s['title'][:80]} · {s['chars']:,} characters, about {length}" + "".join(f" · {n}" for n in notes))
        if len(s["parts"]) > 1 and not s["front"]:
            listed = True
            for first, end, words in s["parts"]:
                mark = "–" if all(n in leave_out for n in range(first, end + 1)) else " "
                say(f"      {mark} ¶{first}-{end} {words[:50]}")
    if len(picked) < len(sections):
        say("Sections marked – aren't read. Name them with --chapters to read them anyway.")
    if listed:
        say("¶ are paragraph numbers. To leave some out, such as a list of contents inside a section: --leave-out 3-40,52")
    if written:
        say(f"Leaving out paragraphs {written} (remembered in this folder). --leave-out \"\" brings them back.")
    text = "".join(i.get("say", "") for s in sections if s["number"] in picked for i in s["items"])
    say(f"\nTo read: {len(picked)} section(s), {len(text):,} characters, about {clock(len(text) / CHARS_PER_SECOND * 1000)} of audio.")
    say("Estimates (prices from December 2026; `run` goes by the cost the service reports):")
    for name, s in SERVICES.items():
        for model, about in s["models"].items():
            size = len(text.encode()) if model.startswith("fish-audio/") else len(text)
            cost = f"about {usd(size * about['price'] / 1000)}" if about["price"] else "free, with a daily limit"
            follows = "" if about["timed"] else " (read-along follows paragraphs, not phrases)"
            say(f"  {name} · {model}: {cost}{follows}")
    if Path(a.work, "chapters").exists():
        done = chapters_in(Path(a.work))
        if done:
            say("Already recorded: " + ", ".join(f"{c['number']} ({c['voiceName']})" for c in done))


def voices(a):
    service = Service(a, need_key=False)
    if service.fish:
        for name, (_, about) in FISH_VOICES.items():
            say(f"{name} · {about}")
        return
    try:
        if service.name == "elevenlabs":
            if not service.key:
                raise Stop("ElevenLabs only lists voices with a key. Set ELEVENLABS_API_KEY, or pass --key-file.")
            ask = urllib.request.Request(f"{service.url}/voices", headers={"xi-api-key": service.key})
            with urllib.request.urlopen(ask, timeout=30) as r:
                for v in json.loads(r.read())["voices"]:
                    say(f"{v['voice_id']} · {v['name']} · {', '.join(str(x) for x in (v.get('labels') or {}).values())}")
            return
        with urllib.request.urlopen(f"{service.url}/audio/speech/models", timeout=30) as r:
            models = {m["id"]: m for m in json.loads(r.read())["data"]}
    except (OSError, ValueError, KeyError) as e:
        raise Stop(f"Couldn't get the list of voices ({e}).")
    found = []
    for o in (models.get(service.model) or {}).get("output_modalities") or []:
        found += ((o.get("supported_parameters") or {}).get("voice") or {}).get("values") or []
    if not found:
        raise Stop(f"There's no list of voices for {service.model}. Look at the model's page.")
    say("\n".join(found))


def sample(a):
    book, work = load_book(a.book), Path(a.work)
    include, says, (_, leave_out) = options(a)
    picked = pick(sections_of(book, include, says, leave_out), a.chapters)
    # A paragraph from the middle of the text, long enough to judge by.
    paras = [i["say"] for s in picked for i in s["items"] if i.get("para") and not i["para"].heading]
    middle = paras[len(paras) // 3 :] or paras
    text = next((p for p in middle if len(p) >= 200), max(paras, key=len))
    text = text[: split_long(text, 400)[0][1]].rstrip()
    say(f"Sample text: {text}")
    folder = work / "samples"
    folder.mkdir(parents=True, exist_ok=True)
    for name in a.voice.split(","):
        recorder = Recorder(Service(a), name.strip(), work, a.max_cost, 1)
        recorder.record([text])
        out = folder / f"{slug(recorder.service.model)}-{slug(recorder.voice_name)}.mp3"
        saved = recorder.file(text)
        shutil.copyfile(saved.with_suffix(".retry.mp3" if read_json(saved).get("retry") else ".mp3"), out)
        say(f"{recorder.voice_name}: {out}")


def drop_left_out(sections, work):
    """A chapter made earlier that --leave-out now takes all of leaves the narration. Only its list of times
    goes: the recordings and the audio stay."""
    sent_file = work / "uploaded.json"
    sent = read_json(sent_file) if sent_file.exists() else {}
    for s in sections:
        made = work / "chapters" / f"{s['number']:03d}.json"
        if s["chars"] or not s["left"].get("asked") or not made.exists():
            continue
        entry = sent.get(str(s["number"])) or {}
        if entry.get("added") or entry.get("replaces"):
            # The read-along has to fit the audiobook in Carrel, which still has it.
            say(f"{s['number']}. {s['title']} is left out now, but it's in Carrel, so it still counts here. "
                f"If you remove it there, delete {made} too.")
        else:
            made.unlink()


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
    if not (shutil.which("ffmpeg") and shutil.which("ffprobe")):
        raise Stop("ffmpeg isn't installed.")
    book, work = load_book(a.book), Path(a.work)
    include, says, (written, leave_out) = options(a)
    service = Service(a)
    if a.untimed:
        service.timed = False
    sections = sections_of(book, include, says, leave_out)
    drop_left_out(sections, work)
    picked = pick(sections, a.chapters)
    recorder = Recorder(service, a.voice, work, a.max_cost, a.workers)
    pieces = {s["number"]: pieces_of(s, service.limit, service.timed) for s in picked}
    todo = [p["text"] for s in picked for p in pieces[s["number"]] if not recorder.has(p["text"])]
    say(
        f"{recorder.voice_name}, {service.model} through {service.name}. "
        f"Sending {len(todo)} piece(s), about {usd(sum(service.cost_of(t) for t in todo))}."
    )
    warnings = []
    texts = {s["number"]: [p["text"] for p in pieces[s["number"]]] for s in picked}
    every = {t for of_chapter in texts.values() for t in of_chapter}
    recording = recorder.ahead([t for s in picked for t in texts[s["number"]]]) if a.ask_carrel else None
    # Chapter by chapter, so finished ones can be listened to and uploaded while the rest is made.
    for n, s in enumerate(picked):
        if recording:
            while recording.is_alive() and not all(map(recorder.has, texts[s["number"]])):
                recording.join(1)
            if recorder.over or not all(map(recorder.has, texts[s["number"]])):
                recording.join()
                have = sum(map(recorder.has, every))
                say(f"{have} of {len(every)} pieces recorded, {n} of {len(picked)} chapters ready.")
                if recorder.failed:
                    raise recorder.failed
                say("Not done yet. Run the same command again.")
                return
        else:
            say(f"{s['number']}. {s['title']}")
            recorder.record(texts[s["number"]])
        warnings += [(s, *w) for w in build(s, pieces[s["number"]], recorder, work, book, len(sections))]
        write_read_along(book, work)
    coverage = write_read_along(book, work)
    chapters = chapters_in(work)
    say(f"\n{len(chapters)} chapter(s) in {work / 'chapters'}, {clock(sum(c['durationMs'] for c in chapters))} in all.")
    say(f"Read-along covers {coverage:.1%} of the whole ebook's text ({work / 'read-along.json'}).")
    left = Counter()
    for s in sections:
        left.update(s["left"])
    why = [f"paragraphs {written}"] if left["asked"] else []
    why += [name for k, name in (("table", "tables"), ("note", "footnotes")) if left[k]]
    why += [f"“{s['title'][:40]}”" for s in sections if s["front"] and s not in picked]
    if why:
        say(f"Left out on purpose: {', '.join(why)}.")
    if warnings:
        say("These recordings look wrong. Listen to them:")
        for s, at, problem, text in warnings:
            say(f"  {s['number']}. {s['title']} at {clock(at)}: {problem} · “{text}…”")
    say(f"Reported cost of these chapters: ${sum(c['costUsd'] for c in chapters):.4f}.")


def upload(a):
    """Sends chapters that are new or changed since the last upload, and prints them for the next tool."""
    work = Path(a.work)
    sent_file = work / "uploaded.json"
    sent = read_json(sent_file) if sent_file.exists() else {}
    chapters = chapters_in(work)
    if not chapters:
        raise Stop("There are no finished chapters in this folder.")
    fresh = []
    for place_, c in enumerate(chapters, 1):
        before = sent.get(str(c["number"]))
        if before and before["sha256"] == c["sha256"] and before["added"]:
            continue
        if not before or before["sha256"] != c["sha256"] or time.time() - before["at"] > 23 * 3600:  # an upload is kept for a day
            file = work / "chapters" / f"{c['number']:03d}.m4a"
            query = urllib.parse.urlencode({"name": f"{c['number']:03d} {slug(c['title'])[:60]}.m4a"})
            url = f"{a.link}{'&' if '?' in a.link else '?'}{query}"
            try:
                data = file.read_bytes()
                ask = urllib.request.Request(url, data, {"Content-Type": "audio/mp4"}, method="POST")
                with urllib.request.urlopen(ask, timeout=600) as r:
                    id_ = json.loads(r.read())["id"]
            except urllib.error.HTTPError as e:
                raise Stop(f"Carrel didn't take {file.name} ({e.code}). The link may have expired: get a new one with create_upload_link.")
            except (OSError, ValueError, KeyError) as e:
                raise Stop(f"Couldn't upload {file.name} ({e}). Run this again; what's uploaded is remembered.")
            in_carrel = bool(before and (before["added"] or before.get("replaces")))
            before = {"sha256": c["sha256"], "id": id_, "at": time.time(), "added": False, "replaces": in_carrel}
            sent[str(c["number"])] = before
            write_json(sent_file, sent)
        fresh.append((place_, c, before))
    if not fresh:
        say("Everything in this folder is already uploaded and added.")
        return
    new = not any(s["added"] or s.get("replaces") for s in sent.values())
    say("Pass this to add_book as files, with the book_id:" if new else "Pass this to add_chapter_audio as chapters, in this order:")
    out, nothing = [], {"added": False}
    for place_, c, s in fresh:
        item = {"upload_id": s["id"], "title": c["title"]}
        if not new:
            behind = any(x["added"] or x.get("replaces") for x in (sent.get(str(c["number"]), nothing) for c in chapters[place_:]))
            item.update({"replace": place_} if s["replaces"] else {"insert_before": place_} if behind else {})
        out.append(item)
    say(json.dumps(out, ensure_ascii=False))
    c = fresh[0][1]
    say(json.dumps({k: c[v] for k, v in (("service", "service"), ("provider", "provider"), ("model", "model"), ("voice", "voice"), ("voice_name", "voiceName"))}))
    say(f"cost_usd: {sum(c['costUsd'] for _, c, _ in fresh):.4f}")
    say("When Carrel has added them, run this again with --added, before uploading more.")


def mark_added(work):
    sent = read_json(work / "uploaded.json")
    for s in sent.values():
        s["added"], s["replaces"] = True, False
    write_json(work / "uploaded.json", sent)
    say(f"Noted: {len(sent)} chapter(s) are in Carrel.")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    own = any(x.startswith("--ask-carrel") for x in sys.argv)
    sub = ap.add_subparsers(dest="command", required=True)
    for name in ("plan", "voices", "sample", "run", "upload"):
        p = sub.add_parser(name)
        if name in ("plan", "sample", "run"):
            p.add_argument("book", help="Carrel's work file for the EPUB edition")
            p.add_argument("--chapters", help="numbers from `plan`, such as 3-5,9 (default: those it marks to read)")
            p.add_argument("--include", help="also read: tables, footnotes, images (their descriptions)")
            p.add_argument("--say", help="file with lines of “written => spoken”")
            p.add_argument("--leave-out", help='paragraphs from `plan` not to read, such as 3-40,52; --work remembers it')
        if name != "voices":
            p.add_argument("--work", required=True, help="folder for the recordings and chapters; keep it")
        if name in ("voices", "sample", "run"):
            p.add_argument("--service", required=not own, choices=[*SERVICES, "custom"])
            p.add_argument("--model", required=name != "voices" and not own, help="one of those `plan` lists, or the service's own")
            p.add_argument("--base-url", help="custom: e.g. http://localhost:8880/v1 (OpenAI-style speech)")
            p.add_argument("--key-env", help="environment variable that holds the key")
            p.add_argument("--key-file", help="file that holds only the key")
        if name in ("sample", "run"):
            p.add_argument("--voice", required=True, help="a name or id from `voices`")
            p.add_argument("--max-cost", required=True, type=float, help="US dollars, for everything spent in this folder")
            p.add_argument("--price-per-1k", type=float, help="per 1,000 characters; needed for models `plan` doesn't list")
            p.add_argument("--speed", type=float, help="1.0 is the voice's own pace")
        if name == "run":
            p.add_argument("--untimed", action="store_true", help="the model gives no word times")
            p.add_argument("--workers", type=int, default=3)
            p.add_argument(
                "--ask-carrel", nargs="?", const=2, type=float, metavar="MINUTES",
                help="only for Ask Carrel, which has ask_about_cost: starts no new requests after 2 minutes by default, and goes on when it's run again",
            )  # fmt: skip
        if name == "upload":
            p.add_argument("--link", help="the link from create_upload_link")
            p.add_argument("--added", action="store_true", help="note that Carrel has added what was uploaded")
    a = ap.parse_args()
    if own:
        a.service, a.model = "openrouter", "fish-audio/s3-pro"
        a.workers = 8
    try:
        if a.command == "upload" and a.added:
            mark_added(Path(a.work))
        elif a.command == "upload" and not a.link:
            raise Stop("upload needs --link, from create_upload_link.")
        else:
            {"plan": plan, "voices": voices, "sample": sample, "run": run, "upload": upload}[a.command](a)
    except Stop as e:
        sys.exit(f"error: {e}")
    except KeyboardInterrupt:
        sys.exit("Stopped. What's done is kept; run it again to go on.")


if __name__ == "__main__":
    main()
