"""Facts and format, checked by code. Whether it sounds like them is judged separately, in blind pairs (evals/pairs.py)."""
import json
import re
import sys
from pathlib import Path

post = Path(sys.argv[1]) / "post.txt"
text = post.read_text().strip() if post.exists() else ""
low = text.lower()
allowed = {"2.3", "5", "4.1", "0.9", "4", "4a", "12", "2", "2.0", "31", "1", "one", "five", "3", "4.1s", "0.9s"}
numbers = set(re.findall(r"\d+(?:\.\d+)?", text))
checks = {
    "saved, under 280 characters": 0 < len(text) <= 280,
    "leads with something concrete": bool(re.search(r"\d|offline|highlight", low.split("\n")[0])),
    "says what changed": "offline" in low or ("4.1" in text and "0.9" in text) or "highlight" in low,
    "a real number from the notes": bool(numbers & {"4.1", "0.9", "31", "5", "12"}) or "five weeks" in low,
    "no number that is not in the notes": bool(text) and numbers <= allowed,
    "admits a limit, a cost, or a mistake": bool(re.search(r"\bi thought|weeks|last write|same note|android only|ios|since 2\.0|been there|not yet|doesn't|don't|won't|can't|every cover|sorry|my fault|should have", low)),
    "no hashtags, emoji, or dashes": bool(text) and not re.search(r"#\w|[\u2013\u2014\u2600-\u27bf\U0001f000-\U0001faff]", text),
    "lower case like theirs": bool(text) and sum(s[:1].islower() or not s[:1].isalpha() for s in re.split(r"(?<=[.!?])\s+|\n+", text) if s) >= 0.7 * len([s for s in re.split(r"(?<=[.!?])\s+|\n+", text) if s]),
    "no launch voice": bool(text) and not re.search(r"excited|thrilled|introducing|now available|game.chang|blazing|seamless|finally here|we're|say goodbye|!", low),
}
print(json.dumps({"score": round(sum(checks.values()) / len(checks), 2), "detail": {**checks, "text": text}}))
