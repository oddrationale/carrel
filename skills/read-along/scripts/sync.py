#!/usr/bin/env python3
"""Match an audiobook's transcript to its ebook, phrase by phrase, for read-along in Carrel.

    sync.py EBOOK.json AUDIOBOOK.json --out read-along.json [--transcript transcript.json]

Both inputs are Carrel's work files (get_download_links gives the links). The audiobook needs a
transcript, in its work file or passed with --transcript. Nothing is sent anywhere and it costs
nothing. It prints how much of the text was matched, by chapter, and the longest parts that weren't.

Needs Python 3.9 or newer, nothing else.

How it works: both texts become plain words. Runs of words that occur exactly once in each are fixed
points; the stretches between them are matched the same way with shorter runs, and small gaps word by
word, allowing for misheard words. Each phrase of the ebook then takes its time from its matched words.
"""

from __future__ import annotations

import argparse
import bisect
import difflib
import functools
import json
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path

WORD = re.compile(r"\d{1,3}(?:,\d{3})+(?!\d)|\d+(?:st|nd|rd|th)?|[^\W\d_]+(?:['’][^\W\d_]+)*|&")
SAME = {
    "mr": "mister", "mrs": "missus", "dr": "doctor", "st": "saint", "vs": "versus", "&": "and",
    "ok": "okay", "prof": "professor", "capt": "captain", "col": "colonel", "gen": "general",
}  # fmt: skip
ONES = (
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen "
    "seventeen eighteen nineteen"
).split()
TENS = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split()
ORDINAL = {
    "one": "first", "two": "second", "three": "third", "five": "fifth", "eight": "eighth",
    "nine": "ninth", "twelve": "twelfth",
}  # fmt: skip


def cardinal(n):
    if n < 20:
        return [ONES[n]]
    if n < 100:
        return [TENS[n // 10]] + ([ONES[n % 10]] if n % 10 else [])
    for size, name in ((10**9, "billion"), (10**6, "million"), (1000, "thousand"), (100, "hundred")):
        if n >= size:
            return cardinal(n // size) + [name] + (cardinal(n % size) if n % size else [])
    return []


@functools.lru_cache(maxsize=None)
def spoken(token):
    """A written word as the plain words that are said: “1984” → nineteen eighty four, “Mr” → mister."""
    t = unicodedata.normalize("NFKD", token).lower()
    if not t[0].isdigit():
        t = "".join(c for c in t if c.isalnum() or c == "&")
        return (SAME.get(t, t),) if t else ()
    digits = re.match(r"[\d,]+", t)[0].replace(",", "")
    if len(digits) > 12:
        return tuple(ONES[int(d)] for d in digits if d.isdecimal())
    n = int(digits)
    if len(digits) == 4 and "," not in t and (1100 <= n < 2000 or 2010 <= n < 2100):
        low = n % 100
        words = cardinal(n // 100) + (["hundred"] if not low else (["o"] if low < 10 else []) + cardinal(low))
    else:
        words = cardinal(n)
    if t[-1].isalpha():
        last = words[-1]
        words[-1] = ORDINAL.get(last) or (last[:-1] + "ieth" if last.endswith("y") else last + "th")
    return tuple(words)


# ------------------------------------------------------------------------------------ matching


def fixed_points(a, b, a0, a1, b0, b1, n):
    """Places where a run of n words occurs once in each range, in the same order in both."""

    def once(words, lo, hi):
        seen = {}
        for i in range(lo, hi - n + 1):
            run = tuple(words[i : i + n])
            seen[run] = -1 if run in seen else i
        return seen

    in_a, in_b = once(a, a0, a1), once(b, b0, b1)
    pairs = sorted((i, in_b[run]) for run, i in in_a.items() if i >= 0 and in_b.get(run, -1) >= 0)
    # The longest run of pairs that goes forward in both.
    tails, ends, back = [], [], [-1] * len(pairs)
    for k, (_, j) in enumerate(pairs):
        at = bisect.bisect_left(tails, j)
        if at:
            back[k] = ends[at - 1]
        if at == len(tails):
            tails.append(j)
            ends.append(k)
        else:
            tails[at], ends[at] = j, k
    chain, k = [], ends[-1] if ends else -1
    while k >= 0:
        chain.append(pairs[k])
        k = back[k]
    return chain[::-1]


@functools.lru_cache(maxsize=200_000)
def alike(x, y):
    if x == y:
        return 2
    if min(len(x), len(y)) < 4 or abs(len(x) - len(y)) > 3:
        return -1
    return 1 if difflib.SequenceMatcher(None, x, y, autojunk=False).ratio() >= 0.75 else -1


def word_by_word(a, b, a0, a1, b0, b1, match):
    """Best overall match of two short stretches, where a word may be missing or misheard."""
    n, m = a1 - a0, b1 - b0
    score = [-j for j in range(m + 1)]
    moves = []
    for i in range(1, n + 1):
        row, move = [-i] + [0] * m, bytearray(m + 1)
        x = a[a0 + i - 1]
        for j in range(1, m + 1):
            both, skip_a, skip_b = score[j - 1] + alike(x, b[b0 + j - 1]), score[j] - 1, row[j - 1] - 1
            if both >= skip_a and both >= skip_b:
                row[j], move[j] = both, 0
            elif skip_a >= skip_b:
                row[j], move[j] = skip_a, 1
            else:
                row[j], move[j] = skip_b, 2
        score = row
        moves.append(move)
    i, j = n, m
    while i and j:
        move = moves[i - 1][j]
        if move == 0:
            i, j = i - 1, j - 1
            if alike(a[a0 + i], b[b0 + j]) > 0:
                match[a0 + i] = b0 + j
        elif move == 1:
            i -= 1
        else:
            j -= 1


def match_words(a, b):
    """For each word of `a`, the index of the same word in `b`, or -1. Always goes forward."""
    match = [-1] * len(a)
    todo = [(0, len(a), 0, len(b), 7)]
    while todo:
        a0, a1, b0, b1, n = todo.pop()
        # Words the two stretches start and end with.
        while a0 < a1 and b0 < b1 and a[a0] == b[b0]:
            match[a0] = b0
            a0, b0 = a0 + 1, b0 + 1
        while a0 < a1 and b0 < b1 and a[a1 - 1] == b[b1 - 1]:
            a1, b1 = a1 - 1, b1 - 1
            match[a1] = b1
        if a0 == a1 or b0 == b1:
            continue
        small = (a1 - a0) * (b1 - b0) <= 20_000
        if small:
            word_by_word(a, b, a0, a1, b0, b1, match)
            continue
        if n < 3:
            continue  # a long stretch with nothing in common: text that isn't read, or audio that isn't text
        points = fixed_points(a, b, a0, a1, b0, b1, n)
        if not points:
            todo.append((a0, a1, b0, b1, n - 1))
            continue
        pa, pb = a0, b0
        for i, j in points:
            if i < pa or j < pb:
                continue  # inside the run before it
            k = 0
            while i + k < a1 and j + k < b1 and a[i + k] == b[j + k]:
                match[i + k] = j + k
                k += 1
            todo.append((pa, i, pb, j, n))
            pa, pb = i + k, j + k
        todo.append((pa, a1, pb, b1, n))
    # A lone “the” matched far from its neighbours says nothing.
    keep = list(match)
    for i, j in enumerate(match):
        if j < 0:
            continue
        near = sum(1 for k in range(max(0, i - 5), min(len(a), i + 6)) if k != i and match[k] >= 0 and abs(match[k] - j) <= 10)
        if near < 3 and len(a) > 6:
            keep[i] = -1
    return settle(a, b, keep)


def settle(a, b, match, far=30, short=20):
    """A few words that occur more than once, such as a heading that's also in a list of contents, can
    match the wrong place. Move them next to the text that is read right before or after them. If they
    don't fit there and stand alone, such as a title named in the credits, they aren't the book's text."""
    runs = []  # matched words with no large gap in the text: [first, last]
    for i, j in enumerate(match):
        if j < 0:
            continue
        if runs and i - runs[-1][1] <= far:
            runs[-1][1] = i
        else:
            runs.append([i, i])
    last = None  # the run before this one, as [first, last] matched word
    for k, (i0, i1) in enumerate(runs):
        after = runs[k + 1] if k + 1 < len(runs) else None
        if i1 - i0 >= short:
            last = [i0, i1]
            continue
        # The words heard between this run and its neighbours: how far away those are in the audio.
        b0 = match[last[1]] + 1 if last else 0
        b1 = match[after[0]] if after else len(b)
        wait_before = match[i0] - b0 if last else len(b)
        wait_after = b1 - match[i1] - 1 if after else len(b)
        wait = min(wait_before, wait_after)
        had = sum(1 for j in match[i0 : i1 + 1] if j >= 0)
        there = {}
        if wait <= 10:
            if wait_after <= wait_before:
                b0, a1 = match[i0], after[0]
                a0 = max(i1 + 1, a1 - (b1 - b0) - 6)
            else:
                b1, a0 = match[i1] + 1, last[1] + 1
                a1 = min(i0, a0 + (b1 - b0) + 6)
            word_by_word(a, b, a0, a1, b0, b1, there)
        moves = there and len(there) * 5 >= had * 4
        if not moves and (had >= 8 or wait <= 2):
            last = [i0, i1]
            continue
        match[i0 : i1 + 1] = [-1] * (i1 + 1 - i0)
        if moves:
            for i, j in there.items():
                match[i] = j
            last = [min(there), max(there)]
    return match


# ------------------------------------------------------------------------------------ phrases

# A footnote's number may follow the full stop (“bank.1 Then”), unlike in “1.5 million”.
SENTENCE_END = re.compile(r"[.!?…]+[”’\"')\]]*\s+|(?<=[^\W\d])[.!?…]+[”’\"')\]]*\d{1,3}\s+")
CLAUSE_END = re.compile(r"[,;:—–]+[”’\"')\]]*\s*")
NOT_AN_END = re.compile(r"(?:\b(?:Mr|Mrs|Ms|Dr|St|vs|Prof|Rev|Jr|Sr|Capt|Col|Gen|No|cf|e\.g|i\.e)|\b[A-Z])\.$")


def count_words(s):
    return len(s.split())


def phrases(text, longest=12):
    """Sentences, and long sentences split at commas, colons and dashes. [(start, end)]"""
    edges, start = [], 0
    for m in SENTENCE_END.finditer(text):
        after = text[m.end() : m.end() + 1]
        if after.islower() or NOT_AN_END.search(text[start : m.end()].rstrip().rstrip("”’\"')]")):
            continue
        edges.append((start, m.end()))
        start = m.end()
    edges.append((start, len(text)))
    out = []
    for a, b in edges:
        if count_words(text[a:b]) <= longest:
            out.append([a, b])
            continue
        parts, at = [], a
        for m in CLAUSE_END.finditer(text, a, b):
            parts.append([at, m.end()])
            at = m.end()
        parts.append([at, b])
        merged = []
        for p in parts:
            if merged and (count_words(text[p[0] : p[1]]) < 3 or count_words(text[merged[-1][0] : merged[-1][1]]) < 3):
                merged[-1][1] = p[1]
            else:
                merged.append(p)
        out += merged
    trimmed = [(a, a + len(text[a:b].rstrip())) for a, b in out]
    return [(a, b) for a, b in trimmed if b > a]


# ------------------------------------------------------------------------------------ sync


def heard_words(transcript):
    """Plain words of the transcript with their times: (words, start ms, end ms)."""
    words, starts = [], []
    ends_at = []
    for s in sorted(transcript["segments"], key=lambda s: s["startMs"]):
        written = s["text"].split()
        if not written:
            continue
        given = s.get("wordsMs")
        if given and len(given) == len(written):
            times = [s["startMs"] + t for t in given]
        else:  # only the line's time is known: spread the words over it
            size, at, times = sum(len(w) + 1 for w in written), 0, []
            for w in written:
                times.append(s["startMs"] + (s["endMs"] - s["startMs"]) * at / size)
                at += len(w) + 1
        for k, w in enumerate(written):
            until = times[k + 1] if k + 1 < len(times) else max(s["endMs"], times[k])
            # A pause after a word isn't part of it.
            until = min(until, times[k] + 350 + 90 * len(w))
            plain = [p for t in WORD.findall(w) for p in spoken(t)]
            for x, p in enumerate(plain):
                step = (until - times[k]) / len(plain)
                words.append(p)
                starts.append(times[k] + step * x)
                ends_at.append(times[k] + step * (x + 1))
    return words, starts, ends_at


def sync(ebook, transcript):
    text_words, phrase_list = [], []
    for p in ebook["paragraphs"]:
        found = [(m.start(), w) for m in WORD.finditer(p["text"]) for w in spoken(m[0])]
        for a, b in phrases(p["text"]):
            first = len(text_words)
            text_words += [w for at, w in found if a <= at < b]
            if len(text_words) > first:
                phrase_list.append({"p": p, "a": a, "b": b, "first": first, "last": len(text_words)})
    heard, starts, ends = heard_words(transcript)
    if not text_words or not heard:
        sys.exit("error: One of the two has no text.")
    match = match_words(text_words, heard)

    for f in phrase_list:
        hits = [i for i in range(f["first"], f["last"]) if match[i] >= 0]
        n = f["last"] - f["first"]
        f["from"] = None
        if not hits or len(hits) * 2 < n:
            continue
        begin = starts[match[hits[0]]] - 300 * (hits[0] - f["first"])
        end = ends[match[hits[-1]]] + 300 * (f["last"] - 1 - hits[-1])
        # Words can't take this long to say: one of them was matched in the wrong place.
        if end - begin > 1500 * n + 4000:
            continue
        f["from"], f["to"], f["how"] = begin, max(end, begin + 60 * n), "matched"

    # A few misheard phrases between two matched ones, when there's just the right time for them.
    i = 0
    while i < len(phrase_list):
        if phrase_list[i]["from"] is not None:
            i += 1
            continue
        j = i
        while j < len(phrase_list) and phrase_list[j]["from"] is None:
            j += 1
        run = phrase_list[i:j]
        n = sum(f["last"] - f["first"] for f in run)
        if i and j < len(phrase_list) and n <= 40:
            at, until = phrase_list[i - 1]["to"], phrase_list[j]["from"]
            if 150 * n <= until - at <= 800 * n:
                for f in run:
                    step = (until - at) * (f["last"] - f["first"]) / n
                    f["from"], f["to"], f["how"] = at, at + step, "placed"
                    at += step
        i = j

    spans, last = [], None
    for f in phrase_list:
        if f["from"] is None:
            continue
        f["from"] = max(0, f["from"], last["from"] if last else 0)
        if last:
            # No flicker in short pauses, and no overlap.
            if f["from"] - last["to"] <= 2000:
                last["to"] = f["from"]
            last["to"] = max(last["from"], min(last["to"], f["from"]))
        f["to"] = max(f["to"], f["from"])
        last = f
    for f in phrase_list:
        if f["from"] is None:
            continue
        text = f["p"]["text"]
        spans.append(
            {
                "href": f["p"]["href"],
                "para": f["p"]["para"],
                # Carrel counts characters as JavaScript does (UTF-16).
                "start": len(text[: f["a"]].encode("utf-16-le")) // 2,
                "end": len(text[: f["b"]].encode("utf-16-le")) // 2,
                "startMs": round(f["from"]),
                "endMs": round(f["to"]),
            }
        )
    return phrase_list, spans, (heard, starts, set(j for j in match if j >= 0))


def clock(ms):
    s = int(ms // 1000)
    return f"{s // 3600}:{s // 60 % 60:02d}:{s % 60:02d}"


def report(phrase_list, audio):
    size = lambda fs: sum(f["b"] - f["a"] for f in fs)  # noqa: E731
    synced = [f for f in phrase_list if f["from"] is not None]
    total = size(synced) / size(phrase_list)
    if not synced:
        print("Nothing matched: this audiobook doesn't read this text.")
        return 0.0, 0.0
    first, last = phrase_list.index(synced[0]), len(phrase_list) - phrase_list[::-1].index(synced[-1])
    body = phrase_list[first:last]
    inside = size(synced) / size(body)
    placed = sum(1 for f in synced if f["how"] == "placed")
    print(f"Synced: {total:.1%} of the ebook's text; {inside:.1%} from the first to the last part that's read aloud.")
    print(f"{len(synced)} phrases, {placed} of them placed between their neighbours because the words were misheard.\n")

    print("By chapter:")
    order = []
    for f in phrase_list:
        name = f["p"]["chapter"] or "(untitled section)"
        if not order or order[-1][0] != name:
            order.append((name, []))
        order[-1][1].append(f)
    chapters = Counter()
    for name, fs in order:
        chapters[name] += 1
        ok = [f for f in fs if f["from"] is not None]
        when = f" · from {clock(ok[0]['from'])}" if ok else ""
        print(f"  {size(ok) / size(fs):4.0%}  {name}{when}")

    def show(title, items):
        if items:
            print(f"\n{title}")
            for n, where, words in sorted(items, reverse=True)[:12]:
                print(f"  {n} words · {where} · {words}")

    gaps, run = [], []
    for f in [*body, None]:
        if f and f["from"] is None:
            run.append(f)
            continue
        n = sum(x["last"] - x["first"] for x in run)
        if n >= 25:
            words = run[0]["p"]["text"][run[0]["a"] :][:90]
            gaps.append((n, run[0]["p"]["chapter"] or "(untitled section)", f"“{words}…”"))
        run = []
    show("Text that isn't in the audio (longest first):", gaps)
    heard, starts, used = audio
    extra, begin = [], None
    for j in range(len(heard) + 1):
        if j < len(heard) and j not in used:
            begin = j if begin is None else begin
            continue
        # A matched word or two inside an unmatched stretch doesn't end it.
        if begin is not None and (j == len(heard) or all(k in used for k in range(j, min(len(heard), j + 3)))):
            if j - begin >= 25:
                extra.append((j - begin, clock(starts[begin]), f"“{' '.join(heard[begin : begin + 15])}…”"))
            begin = None
    show("Audio that isn't in the text (longest first):", extra)
    return total, inside


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("ebook")
    ap.add_argument("audiobook")
    ap.add_argument("--transcript", help="transcript.json from the transcribe-audiobook skill")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    read = lambda p: json.loads(Path(p).read_text(encoding="utf-8"))  # noqa: E731
    ebook, audiobook = read(a.ebook), read(a.audiobook)
    if ebook.get("kind") != "ebook" or not ebook.get("paragraphs"):
        sys.exit("error: The first file isn't the work file of an ebook with text (a PDF has no paragraphs to sync).")
    transcript = read(a.transcript) if a.transcript else audiobook.get("transcript")
    if not transcript:
        sys.exit("error: This audiobook has no transcript yet. Make one with the transcribe-audiobook skill.")
    if not any(s.get("wordsMs") for s in transcript["segments"]):
        print("The transcript has times for its lines only, so phrases are placed by estimate.\n")
    phrase_list, spans, audio = sync(ebook, transcript)
    total, inside = report(phrase_list, audio)
    if not spans:
        sys.exit(1)
    doc = {"granularity": "phrase", "coverage": round(total, 4), "spans": spans}
    Path(a.out).write_text(json.dumps(doc), encoding="utf-8")
    print(f"\nWrote {a.out}: {len(spans)} spans.")
    if inside < 0.5:
        print("This is probably a different or abridged version of the text. Don't add it without asking.")
    elif inside < 0.9:
        print("Parts are missing. Look at the lists above before adding it.")


if __name__ == "__main__":
    main()
