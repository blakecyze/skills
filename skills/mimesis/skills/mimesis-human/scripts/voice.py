#!/usr/bin/env python3
"""Learns how one person writes from their own samples, then says where a draft differs."""

import collections
import json
import math
import os
import re
import statistics
import sys

sys.dont_write_bytecode = True
from lint import scan  # noqa: E402
from prose import Fail, blocks, main, read, words  # noqa: E402

HELP = """voice: learn how a person writes, then compare a draft with them.

  python3 voice.py learn <file|folder|-> [more] [--out voice.json] [--keep-all]
  python3 voice.py show [voice.json]
  python3 voice.py compare <draft|-> [voice.json]

learn     Reads txt and md the person wrote themselves. Aim for 1,000 words across several pieces; under
          300 is thin. A line of --- inside a file separates pieces. Samples that read as
          machine-written are left out unless you pass --keep-all.
show      The profile in plain words, with three excerpts to imitate.
compare   The few differences that are bigger than the person's own variation.

The profile holds private writing. It is saved to ~/.config/mimesis/voice.json, outside any
repository, readable only by you. Never commit it.

Exit 0 clean, 1 failed, 2 bad command, 4 differences found."""

CHUNK = 150
CONTRACTED = re.compile(r"\b(?:\w+n't|(?:i|you|we|they|he|she|it|that|there|what|who|here|let)'(?:s|m|re|ve|ll|d))\b", re.I)
EXPANDED = re.compile(r"\b(?:(?:do|does|did|is|are|was|were|has|have|had|would|could|should|will) not|cannot|i am|(?:you|we|they) are|(?:it|that|there|he|she) is|(?:i|you|we|they) have (?=\w+(?:ed|en)\b)|(?:i|you|we|they|it) will)\b", re.I)
EMOJI = re.compile("[\u2600-\u27bf\U0001f000-\U0001faff]")

# Everyday words that show habit more than topic, with rough uses per 10,000 words of general English.
# The figures are estimates, good enough to spot a word used three times more than usual.
COMMON = dict(p.rsplit(" ", 1) for p in """just 12;really 7;actually 4;very 10;quite 3;pretty 1.5;basically .7;probably 3;maybe 2;perhaps 2;honestly .3;simply 1.5;
literally .3;totally .3;definitely .5;certainly 1;obviously .7;clearly 1;of course 2;kind of 1.5;sort of 1.2;a bit 1.2;a little 2;a lot 2;lots of .8;loads of .1;
anyway .6;though 3;although 2;however 3;therefore 1;thus .7;hence .3;moreover .2;furthermore .2;also 8;too 6;still 6;yet 2.5;instead 1.5;rather 2;besides .3;
because 8;since 3;while 4;whereas .3;unless .6;until 2;so that 1;in order to .8;as well 1.5;for example 1.5;for instance .5;in fact .8;at least 1.5;at all 1;
i think 3;i guess .4;i suppose .3;i mean .6;i know 1.2;you know 2;i'd 1;i'm 5;gonna .3;cheers .1;thanks 1;please 1.2;sorry .8;hey .5;hi .5;okay .8;ok .4;yeah 1.5;
nice .8;great 3;good 7;bad 1.5;lovely .4;brilliant .2;awesome .2;cool .5;amazing .3;weird .2;stuff .7;thing 3;things 4;folks .2;guys .5;bloke .02;
always 3;never 4;often 2;sometimes 1.5;usually 1.2;again 4;already 2.5;soon 1.3;now 10;then 9;well 7;right 5;sure 2;even 7;only 10;much 6;almost 2;nearly 1;
get 10;got 7;make 8;need 5;want 6;try 2;tried 1;keep 3;put 4;fix .3;sort out .1;turns out .2;end up .3;ended up .3;figure out .2;whatever .7;whoever .1;
nobody .6;everyone 1;everything 1.5;nothing 2.5;something 4;somehow .4;otherwise .8;either 1.5;neither .5;especially 1;mostly .5;mainly .4;exactly 1;enough 2.5""".replace("\n", "").split(";"))
COMMON = {k: float(v) for k, v in COMMON.items()}
# A word counts as avoided only when the person had the chance and kept choosing its plain rival.
RIVALS = {"but|though": ("however", "nevertheless"), "so": ("therefore", "thus", "hence", "consequently"), "also|too": ("moreover", "furthermore", "additionally"),
          "maybe|probably": ("perhaps",), "use|used|using": ("utilise", "utilize", "leverage"), "many|lots|loads": ("numerous",), "get|got|getting": ("obtain", "receive"),
          "need|needs|needed": ("require", "requires"), "start|started": ("commence", "commenced"), "buy|bought": ("purchase", "purchased"), "about": ("regarding", "concerning")}
UK_US = [(r"\w+(?:olour|avour|ehaviour|umour|abour|eighbour|onour)\w*", r"\w+(?:color|avor|ehavior|umor|labor|eighbor|onor)(?:s|ed|ing|ite|able|al|hood)?"),
         (r"\w{3,}(?:is(?:e|ed|es|ing|ation)|yse[sd]?)(?<!\brise)", r"\w{3,}(?:iz(?:e|ed|es|ing|ation)|yze[sd]?)"),
         (r"(?:centre|theatre|litre|grey|defence|aeroplane|whilst|cancelled|travell\w+|modell\w+)s?", r"(?:center|theater|liter|gray|defense|airplane|canceled|travel(?:ed|ing|er)|model(?:ed|ing))s?")]
NOT_UK = re.compile(r"(?:prom|surpr|exerc|adv|rev|superv|telev|comprom|prec|conc|ra|no|wi|othew|disgu|expert|parad|prem|enterpr|franch|merchand|adverti|ar|pr)is(?:e|ed|es|ing)|.*wise|raise[sd]?|noise[sd]?|cruise\w*|bruise\w*|praise[sd]?|poise[sd]?|disease[sd]?", re.I)

# key: (smallest difference worth mentioning, how to say it, advice when the draft is higher, when lower)
FEATURES = {
    "sentence": (3.5, "sentences average {:.0f} words, theirs {:.0f}", "split or cut", "join some up"),
    "short": (12, "{:.0f}% of sentences are five words or fewer, theirs {:.0f}%", "fold the stubs into their neighbours", "let a few be very short"),
    "spread": (20, "sentence length varies by {:.0f}%, theirs by {:.0f}%", "settle the rhythm", "mix long and short more"),
    "contract": (25, "contracts {:.0f}% of the time it could, they do {:.0f}%", "write more of them out", "use contractions"),
    "i": (1.6, "I, me or my {:.1f} times per 100 words, theirs {:.1f}", "step back a little", "say I"),
    "we": (1.5, "we or our {:.1f} times per 100 words, theirs {:.1f}", "say who did it, or I", "say we"),
    "you": (1.6, "you or your {:.1f} times per 100 words, theirs {:.1f}", "talk at the reader less", "talk to the reader"),
    "question": (9, "{:.0f}% of sentences are questions, theirs {:.0f}%", "make them statements", "ask something"),
    "exclaim": (7, "{:.0f}% of sentences end in an exclamation mark, theirs {:.0f}%", "drop them", "allow one"),
    "comma": (2, "{:.1f} commas per 100 words, theirs {:.1f}", "use fewer clauses", "let clauses run on"),
    "semicolon": (.5, "{:.1f} semicolons per 100 words, theirs {:.1f}", "use full stops", "a semicolon is in character"),
    "dash": (.5, "{:.1f} dashes per 100 words, theirs {:.1f}", "rebuild without them", "they use dashes, but the house rule is none unless the user lifts it"),
    "bracket": (.6, "{:.1f} bracketed asides per 100 words, theirs {:.1f}", "drop the brackets", "an aside in brackets is in character"),
    "ellipsis": (.5, "{:.1f} ellipses per 100 words, theirs {:.1f}", "drop them", "trailing off with ... is in character"),
    "emoji": (.5, "{:.1f} emoji per 100 words, theirs {:.1f}", "remove them", "an emoji is in character"),
    "lower": (25, "{:.0f}% of sentences start in lower case, theirs {:.0f}%", "capitalise", "start sentences in lower case"),
    "bare": (35, "{:.0f}% of paragraphs end without a full stop, theirs {:.0f}%", "finish with a full stop", "leave the last full stop off"),
    "joiner": (9, "{:.0f}% of sentences start with And, But or So, theirs {:.0f}%", "start fewer that way", "start one with But or So"),
    "paragraph": (18, "paragraphs run {:.0f} words, theirs {:.0f}", "break them up", "let them run longer"),
    "longword": (4, "{:.0f}% of words have nine letters or more, theirs {:.0f}%", "use plainer words", "their vocabulary is heavier"),
}


PER_SENTENCE = {"short", "question", "exclaim", "lower", "joiner"}
PER_WORD = {"i", "we", "you", "comma", "semicolon", "dash", "bracket", "ellipsis", "emoji", "longword"}


def default_path():
    return os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config"), "mimesis", "voice.json")


def prose_of(text):
    return [b for b in blocks(text) if b.kind in ("para", "item") and len(words(b.text)) > 0]


def measure(parts):
    text = " ".join(b.text for b in parts).replace("\u2019", "'")
    n = max(1, len(words(text)))
    sents = [s for b in parts for _, s in b.sentences()]
    size = [len(words(s)) for s in sents]
    lower = [w.lower() for w in words(text)]
    per = lambda count: 100 * count / n
    share = lambda hits: 100 * sum(map(bool, hits)) / max(1, len(sents))
    paras = [b for b in parts if b.kind == "para"] or parts
    con, exp = len(CONTRACTED.findall(text)), len(EXPANDED.findall(text))
    out = {
        "sentence": statistics.mean(size), "short": share(k <= 5 for k in size),
        "spread": 100 * statistics.pstdev(size) / statistics.mean(size) if len(size) >= 5 else None,
        "contract": 100 * con / (con + exp) if con + exp >= 3 else None,
        "i": per(sum(w.split("'")[0] in ("i", "me", "my", "mine", "myself") for w in lower)),
        "we": per(sum(w.split("'")[0] in ("we", "us", "our", "ours") for w in lower)),
        "you": per(sum(w.split("'")[0] in ("you", "your", "yours", "yourself") for w in lower)),
        "question": share(re.search(r"\?[\"')]*$", s) for s in sents), "exclaim": share(re.search(r"![\"')]*$", s) for s in sents),
        "comma": per(text.count(",")), "semicolon": per(text.count(";")),
        "dash": per(len(re.findall(r"\u2014|\s\u2013\s|(?<=\w)\s?--\s?(?=\w)|(?<=[A-Za-z,]) - (?=[A-Za-z])", text))),
        "bracket": per(len(re.findall(r"\([^)]{3,}\)", text))), "ellipsis": per(len(re.findall(r"\.\.\.|\u2026", text))), "emoji": per(len(EMOJI.findall(text))),
        "lower": share(re.match(r"[\"'(]*[a-z]", s) for s in sents),
        "bare": 100 * sum(not re.search(r"[.!?:\u2026][\"')\]]*$", b.text.strip()) for b in paras) / len(paras),
        "joiner": share(re.match(r"(?:and|but|so)\b", s, re.I) for s in sents),
        "paragraph": statistics.mean(len(words(b.text)) for b in paras), "longword": per(sum(len(w) >= 9 for w in lower)),
    }
    return out, n, len(sents)


def chunks(parts, size=CHUNK):
    out, cur, n = [], [], 0
    for b in parts:
        cur.append(b)
        n += len(words(b.text))
        if n >= size:
            out.append(cur)
            cur, n = [], 0
    if cur and (n >= size / 2 or not out):
        out.append(cur)
    return out


def count_phrases(text):
    flat = " " + " ".join(re.findall(r"[a-z']+", text.lower().replace("\u2019", "'"))) + " "
    return {p: flat.count(f" {p} ") for p in COMMON}


def spelling(text):
    uk = us = 0
    for a, b in UK_US:
        uk += sum(not NOT_UK.fullmatch(w) for w in re.findall(rf"\b{a}\b", text, re.I))
        us += len(re.findall(rf"\b{b}\b", text, re.I))
    if uk + us < 2 or .25 < uk / (uk + us) < .75:
        return None if uk + us < 2 else "mixed"
    return "British" if uk > us else "American"


def avoided(text):
    count = lambda rx: len(re.findall(rf"\b(?:{rx})\b", text, re.I))
    out = {}
    for plain, formal in RIVALS.items():
        never = [w for w in formal if not count(w)]
        if count(plain) >= 5 and never:
            out[max(plain.split("|"), key=count)] = never
    return out


def gather(paths):
    """[(name, text)], one per piece."""
    files = []
    for p in paths:
        if os.path.isdir(p):
            for root, dirs, names in os.walk(p):
                dirs[:] = sorted(d for d in dirs if not d.startswith(".") and d != "node_modules")
                files += [os.path.join(root, f) for f in sorted(names) if f.lower().endswith((".txt", ".md", ".markdown"))]
        else:
            files.append(p)
    if not files:
        raise Fail("no txt or md files there")
    out = []
    for f in files:
        text = read(f)
        head = re.match(r"---\n.*?\n---\n", text, re.S)
        parts = re.split(r"(?m)^\s*-{3,}\s*$", text[head.end():] if head and re.match(r"---\n\s*[\w-]+\s*:", text) else text)
        out += [(f, t) for t in parts if len(words(t)) >= 3]
    return out


def excerpts(pieces, mean, sd):
    """Three verbatim passages closest to the person's own average, from different pieces where possible."""
    options = []
    for name, text in pieces:
        lines, parts = text.splitlines(), prose_of(text)
        for i in range(len(parts)):
            n, j = 0, i
            while j < len(parts) and n < 35:
                n += len(words(parts[j].text))
                j += 1
            raw = "\n".join(lines[parts[i].line() - 1:parts[j - 1].nums[-1]]).strip()
            if not 30 <= n <= 110 or re.search(r"@|https?:|\d{6,}|```|\|", raw):
                continue  # too short, too long, or carrying contact details and markup
            got, _, _ = measure(parts[i:j])
            options.append((statistics.mean(min(3, abs(got[k] - mean[k]) / max(sd[k], FEATURES[k][0])) for k in mean if got[k] is not None), name, raw))
    options.sort(key=lambda o: o[0])
    picked = []
    for fresh in (True, False):
        for _, name, raw in options:
            if len(picked) < 3 and not any(raw in r or r in raw for _, r in picked) and not (fresh and name in [n for n, _ in picked]):
                picked.append((name, raw))
    return [r for _, r in picked]


def learn(paths, out, keep=False):
    pieces, machine = gather(paths), []
    for name, t in [] if keep else pieces[:]:
        n = len(words(t))
        found = [f for f in scan(t)[0] if f["kind"] != "dash" and f["sure"]]
        if len(found) >= 3 and len(found) * 60 >= n:
            machine.append(f"{os.path.basename(name)} ({len(found)} tells in {n} words)")
            pieces.remove((name, t))
    parts = [prose_of(t) for _, t in pieces]
    everything = [b for p in parts for b in p]
    total = sum(len(words(b.text)) for b in everything)
    if total < 60:
        raise Fail(f"only {total} words of prose to learn from" + (f", after leaving out {len(machine)} that read as machine-written (--keep-all keeps them)" if machine else "") + ". Ask for more of their own writing, 300 words at the least")
    mean, _, _ = measure(everything)
    spread = [m for m, _, _ in (measure(c) for p in ([everything] if total < 4 * CHUNK else parts) for c in chunks(p))]
    sd = {}
    for k in FEATURES:
        got = [m[k] for m in spread if m[k] is not None]
        sd[k] = max(statistics.stdev(got) if len(got) >= 3 else 0, FEATURES[k][0] * (.35 if len(got) >= 6 else .5))
    rhythm = [m["spread"] for m in spread if m["spread"] is not None]
    if rhythm:
        mean["spread"] = statistics.median(rhythm)  # rhythm grows with length, so compare like with like
    text = "\n".join(b.text for b in everything)
    seen = count_phrases(text)
    fond = sorted((p for p, c in seen.items() if c >= 3 and c * 1e4 / total >= 2.5 * COMMON[p]), key=lambda p: -math.log(seen[p] * 1e4 / total / COMMON[p]) * math.sqrt(seen[p]))
    habits, own = collections.Counter(), collections.Counter()
    for _, t in pieces:
        for f in scan(t, doubtful=True)[0]:
            habits[f["kind"]] += 1
            own[f["text"].lower()] += 1
    ends = [([s for b in p for _, s in b.sentences()]) for p in parts if p]
    sizes = sorted(len(words(s)) for e in ends for s in e)
    at = lambda q: sizes[min(len(sizes) - 1, int(q * len(sizes)))]
    clip = lambda s: s if len(s) <= 90 else s[:87].rsplit(" ", 1)[0] + "..."
    voice = {
        "private": "Someone's own writing. Never commit or share this file.", "words": total, "pieces": len(pieces),
        "mean": {k: None if v is None else round(v, 2) for k, v in mean.items()}, "sd": {k: round(v, 2) for k, v in sd.items()},
        "sentence_spread": [at(.25), at(.5), at(.75), sizes[-1]], "spelling": spelling(text), "fond": fond[:14],
        "avoids": avoided(text),
        "opens": [clip(e[0]) for e in ends if e][:3], "closes": [clip(e[-1]) for e in ends if len(e) > 1][:3],
        "habits": [k for k, c in habits.items() if c >= 4 and c * 400 >= total and k not in ("dash", "leftover", "empty")],
        "own_phrases": sorted(p for p, c in own.items() if c >= 2), "excerpts": excerpts(pieces, {k: v for k, v in mean.items() if v is not None}, sd),
    }
    out = os.path.abspath(out or default_path())
    try:
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with os.fdopen(os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as f:
            json.dump(voice, f, ensure_ascii=False, indent=1)
        os.chmod(out, 0o600)
    except OSError as e:
        raise Fail(f"cannot write {out}: {e.strerror}")
    show(voice)
    print(f"\nSaved to {out}. Private: never commit it.")
    here = os.path.dirname(out)
    while here != os.path.dirname(here):
        if os.path.exists(os.path.join(here, ".git")):
            print("WARNING: that is inside a git repository. Move it, or ignore it before the next commit.")
            break
        here = os.path.dirname(here)
    if total < 300:
        print(f"THIN: {total} words. Treat the numbers as a hint and lean on the excerpts. Ask for more samples.")
    if machine:
        print("LEFT OUT, they read as machine-written: " + ", ".join(machine[:5]) + ". If the person did write them, add --keep-all")
    return 0


def show(v):
    m, q = v["mean"], v["sentence_spread"]
    print(f"Voice from {v['words']:,} words in {v['pieces']} piece{'s' * (v['pieces'] != 1)}")
    print(f"  Sentences: average {m['sentence']:.0f} words, half fall between {q[0]} and {q[2]}, longest {q[3]}, {m['short']:.0f}% are five words or fewer")
    print(f"  Paragraphs: about {m['paragraph']:.0f} words. {m['joiner']:.0f}% of sentences start with And, But or So")
    print(f"  Person, per 100 words: I {m['i']:.1f}, you {m['you']:.1f}, we {m['we']:.1f}")
    if m["contract"] is not None:
        print(f"  Contractions: takes {m['contract']:.0f}% of the chances")
    marks = {"comma": "commas", "semicolon": "semicolons", "dash": "dashes", "bracket": "brackets", "ellipsis": "ellipses", "emoji": "emoji"}
    print("  Marks, per 100 words: " + ", ".join(f"{n} {m[k]:.1f}" for k, n in marks.items() if m[k] >= .1) + ". Almost never: " + (", ".join(n for k, n in marks.items() if m[k] < .1) or "none"))
    print(f"  Questions {m['question']:.0f}% and exclamations {m['exclaim']:.0f}% of sentences" + (f". Starts in lower case {m['lower']:.0f}%" if m["lower"] >= 10 else "") + (f". Leaves the last full stop off {m['bare']:.0f}%" if m["bare"] >= 25 else ""))
    if v["spelling"]:
        print(f"  Spelling: {v['spelling']}")
    if v["fond"]:
        print("  Says more than most: " + ", ".join(v["fond"]))
    if v["avoids"]:
        print("  Chooses: " + ", ".join(f"{k} over {n[0]}" for k, n in v["avoids"].items()))
    for key, label in (("opens", "Opens"), ("closes", "Closes")):
        if v[key]:
            print(f"  {label}: " + " | ".join(v[key]))
    for i, e in enumerate(v["excerpts"], 1):
        print(f"\n  Excerpt {i}\n" + "\n".join("    " + line for line in e.splitlines()))


def load(path):
    path = path or default_path()
    if not os.path.exists(path):
        raise Fail(f"no voice file at {path}. Make one with: python3 voice.py learn <samples>")
    try:
        v = json.loads(read(path))
        assert set(FEATURES) <= set(v["mean"]) and set(FEATURES) <= set(v["sd"]) and isinstance(v["avoids"], dict)
        return v
    except (ValueError, KeyError, TypeError, AssertionError):
        raise Fail(f"{path} is not a voice file, or an older version made it. Run learn again")


def differences(text, v):
    """[(strength, plain sentence)], biggest first."""
    parts = prose_of(text)
    if not parts:
        raise Fail("no prose in the draft")
    got, n, count = measure(parts)
    out = []
    for k, (least, form, high, low) in FEATURES.items():
        a, b = got[k], v["mean"][k]
        if a is None or b is None or abs(a - b) < least or (k == "paragraph" and len(parts) < 2):
            continue
        events = abs(a - b) / 100 * (n if k in PER_WORD else count if k in PER_SENTENCE else 1e9)
        if events < (3 if k in ("i", "we", "you", "comma", "longword") else 2):
            continue  # one semicolon is not a habit
        noise = v["sd"][k] * math.sqrt(CHUNK / max(n, 30) + CHUNK / v["words"])
        strength = abs(a - b) / noise
        if strength >= 2.6:
            out.append((min(strength, 8) * min(abs(a - b) / least, 4), f"{form.format(a, b)}: {high if a > b else low}"))
    text = " ".join(b.text for b in parts)
    for said, never in v["avoids"].items():
        used = [w for w in never if re.search(rf"\b{w}\b", text, re.I)]
        if used:
            out.append((9 * len(used), f"says {', '.join(used)}, they always say {said}"))
    mine = spelling(text)
    if mine and v["spelling"] in ("British", "American") and mine != v["spelling"]:
        out.append((20, f"spells the {mine} way, they spell the {v['spelling']} way"))
    return sorted(out, reverse=True), n


def compare(draft, path):
    v = load(path)
    text = read(draft)
    if len(words(text)) < 25:
        print(f"{draft}: under 25 words, too short to compare. Read it next to the excerpts instead")
        return 0
    out, n = differences(text, v)
    if not out:
        print(f"{draft}: {n} words, no difference from their voice bigger than their own variation" + (". Short drafts can only show large ones" if n < 80 else ""))
        return 0
    print(f"{draft}: {n} words against a voice learned from {v['words']:,}. The draft, biggest differences first:")
    for i, (_, line) in enumerate(out[:5], 1):
        print(f"  {i}. {line[0].upper() + line[1:]}")
    if len(out) > 5:
        print(f"  and {len(out) - 5} smaller")
    return 4


def run(argv):
    if not argv or argv[0] in ("-h", "--help"):
        print(HELP)
        return 0 if argv else 2
    verb, rest, out, keep = argv[0], [], None, False
    args = list(argv[1:])
    while args:
        a = args.pop(0)
        if a in ("-h", "--help"):
            print(HELP)
            return 0
        if a == "--out" and verb == "learn":
            if not args:
                raise Fail("--out needs a file", 2)
            out = args.pop(0)
        elif a == "--keep-all" and verb == "learn":
            keep = True
        elif a.startswith("-") and a != "-":
            raise Fail(f"unknown option {a}", 2)
        else:
            rest.append(a)
    if verb == "learn" and rest:
        return learn(rest, out, keep)
    if verb == "show" and len(rest) <= 1:
        show(load(rest[0] if rest else None))
        return 0
    if verb == "compare" and 1 <= len(rest) <= 2:
        return compare(rest[0], rest[1] if len(rest) == 2 else None)
    raise Fail("use learn <samples>, show, or compare <draft>", 2)


if __name__ == "__main__":
    main(run, "usage: python3 voice.py learn <samples...> [--out voice.json] | show [voice.json] | compare <draft> [voice.json]")
