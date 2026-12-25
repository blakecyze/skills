"""Shared by lint.py and voice.py: turns txt or markdown into blocks and sentences that remember their line numbers."""

import bisect
import re
import sys

WORD = re.compile(r"[A-Za-z\u00c0-\u024f]+(?:['\u2019][A-Za-z]+)*")
ITEM = re.compile(r"^\s*(?:[-*+\u2022]|\d{1,3}[.)])\s+")
ABBREV = re.compile(r"(?:\b(?:Mr|Mrs|Ms|Dr|St|Prof|Sr|Jr|vs|etc|approx|no|fig|vol|dept|est|e\.g|i\.e|a\.m|p\.m|cf|al)|\b[A-Z])\.$", re.I)
BREAK = re.compile(r"""[.!?\u2026]+["'\u201d\u2019)\]*_]*(?=\s+|$)""")


class Fail(Exception):
    def __init__(self, message, code=1):
        super().__init__(message)
        self.code = code


class Block:
    """kind is para, item, heading, quote, or table (one cell). `lines` maps an offset in `text` to a line number."""

    def __init__(self, kind, rows, raw):
        self.kind, self.raw = kind, raw
        self.starts, self.nums, parts, at = [], [], [], 0
        for num, row in rows:
            self.starts.append(at)
            self.nums.append(num)
            parts.append(row)
            at += len(row) + 1
        self.text = " ".join(parts)

    def line(self, offset=0):
        return self.nums[max(0, bisect.bisect_right(self.starts, offset) - 1)]

    def sentences(self):
        """(offset, text) pairs."""
        out, start = [], 0
        for m in BREAK.finditer(self.text):
            chunk = self.text[start:m.end()]
            after = self.text[m.end():].lstrip()[:1]
            if m.group()[0] == "." and (ABBREV.search(chunk.rstrip("\"')")) and after and not (after.isupper() and re.search(r"(etc|a\.m|p\.m)\.$", chunk, re.I))):
                continue
            if after.islower() and m.group()[0] in ".\u2026" and re.search(r"\w\.\w+\.$|\.\.\.$|\u2026$", chunk):
                continue
            out.append((start, chunk))
            start = m.end()
        out.append((start, self.text[start:]))
        return [(at + len(s) - len(s.lstrip()), s.strip()) for at, s in out if WORD.search(s)]


def words(text):
    return WORD.findall(text)


def read(path):
    if path == "-":
        return sys.stdin.read()
    try:
        with open(path, "rb") as f:
            data = f.read()
    except OSError as e:
        raise Fail(f"cannot read {path}: {e.strerror}")
    if b"\0" in data[:4096]:
        raise Fail(f"{path} is not a text file. Export it as txt or md first.")
    return data.decode("utf-8", "replace").lstrip("\ufeff")


def clean(line):
    """Drops markup and code from one line, keeping the words."""
    line = re.sub(r"(`+)(?:.*?)\1", " CODE ", line)
    line = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", line)
    line = re.sub(r"\[([^\]]+)\](?:\([^)]*\)|\[[^\]]*\])", r"\1", line)
    line = re.sub(r"<?\bhttps?://\S+|\bwww\.\S+", " URL ", line)
    line = re.sub(r"</?[A-Za-z][^>]*>", " ", line)
    line = re.sub(r"(?<!\w)(\*\*|__)(?=\S)(.+?)(?<=\S)\1", r"\2", line)
    line = re.sub(r"(?<![\w*])[*_](?=\S)([^*_]+?)(?<=\S)[*_](?![\w*])", r"\1", line)
    return re.sub(r"[ \t]+", " ", line).strip()


LISTED = re.compile("(?:[\u2190-\u21ff\u2600-\u27bf\u2b00-\u2bff\U0001f000-\U0001faff]|(?:\\*\\*|__)[^*_]{2,60}(?:[:.]?(?:\\*\\*|__)[:.]?))")


def blocks(text):
    """Front matter, code and comments are left out."""
    lines = re.sub(r"<!--.*?-->", lambda m: "\n" * m.group().count("\n"), text, flags=re.S).splitlines()
    out, run, fence, start = [], [], None, 0
    if lines and lines[0].strip() == "---":
        end = next((i for i, l in enumerate(lines[1:200], 1) if l.strip() == "---"), None)
        if end and re.match(r"\s*[\w-]+\s*:", lines[1]):
            start = end + 1
    indents = [len(l) - len(l.lstrip()) for l in lines[start:] if l.strip()]
    base = max(set(indents), key=indents.count) if indents else 0

    def flush(kind="para"):
        if not run:
            return
        size = max(len(r) for _, r in run)
        # A line that opens with an emoji, bold label or arrow is a list in disguise, never the middle of a wrapped paragraph.
        listed = sum(bool(LISTED.match(r.strip())) for _, r in run) >= 2
        wrapped = not listed and size <= 110 and all(len(r) >= 0.55 * size for _, r in run[:-1]) and size > 40
        for rows in ([run[:]] if wrapped or kind != "para" else [[r] for r in run]):
            cleaned = [(n, clean(r)) for n, r in rows]
            if any(WORD.search(c) for _, c in cleaned):
                out.append(Block(kind, cleaned, " ".join(r.strip() for _, r in rows)))
        run.clear()

    kind = "para"
    for n, line in enumerate(lines[start:], start + 1):
        bare = line.strip()
        mark = re.match(r"(```+|~~~+)", bare)
        if mark:
            flush(kind)
            if fence is None:
                fence = mark.group()[:3]
            elif bare.startswith(fence):
                fence = None
            kind = "para"
            continue
        if fence:
            continue
        if not bare:
            flush(kind)
            kind = "para"
            continue
        indent = len(line.expandtabs(4)) - len(line.expandtabs(4).lstrip())
        if not run and indent >= base + 4 and not ITEM.match(line) and not (out and out[-1].kind == "item"):
            continue
        if re.match(r"\|.*\|", bare) or re.fullmatch(r"[-=*_~+|:\s]{3,}", bare):
            if re.fullmatch(r"=+|-+", bare) and len(run) == 1:
                kind = "heading"
            flush(kind)
            kind = "para"
            for cell in bare.strip("|").split("|") if "|" in bare else ():
                run.append((n, cell.strip()))
                flush("table")
        elif re.match(r"#{1,6}\s", bare):
            flush(kind)
            run.append((n, bare.lstrip("#").strip(" #")))
            flush("heading")
            kind = "para"
        elif bare.startswith(">"):
            if kind != "quote":
                flush(kind)
            kind = "quote"
            run.append((n, bare.lstrip("> ")))
        elif ITEM.match(line):
            flush(kind)
            kind = "item"
            run.append((n, ITEM.sub("", line)))
        else:
            run.append((n, bare))
    flush(kind)
    return out


def main(run, usage):
    """Runs a command line tool with the house exit codes."""
    try:
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.exit(run(sys.argv[1:]))
    except Fail as e:
        print(f"error: {e}" + (f"\n\n{usage}" if e.code == 2 else ""), file=sys.stderr)
        sys.exit(e.code)
    except BrokenPipeError:
        sys.stderr.close()
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(1)
