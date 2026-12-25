"""One page showing where the run began, where it ended, and every pass between."""

import base64
import html
import os
import pathlib
import shutil
import struct
import subprocess
import sys
import tempfile

WIDTH, EDGE, GAP = 1200, 30, 16
BROWSERS = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"]
MAC = ["Google Chrome", "Chromium", "Brave Browser", "Microsoft Edge"]
STYLE = """
*{box-sizing:border-box;margin:0}
body{width:1200px;padding:30px;background:#fff;color:#111;font:13px/20px -apple-system,"Segoe UI",Roboto,sans-serif}
h1{font-size:16px;line-height:24px;height:24px;margin-bottom:16px}
.row{display:grid;gap:16px;margin-bottom:16px}
.shots{display:flex;gap:4px}
.shots img,.none{display:block;border:1px solid #ddd;border-radius:3px;object-fit:cover;object-position:top;min-width:0;background:#f6f5f2}
.none{width:100%;display:grid;place-items:center;color:#888;border-style:dashed}
p,h1{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.text{height:66px;padding-top:6px;overflow:hidden}.note{white-space:normal;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
b{font-weight:600}.dim{color:#666}.last b{color:#c8371f}
.dead p{height:22px;line-height:22px;color:#666}
"""


def size(path):
    """Pixel size of a PNG, GIF or JPEG, or a plain guess."""
    with open(path, "rb") as source:
        head = source.read(32)
        if head.startswith(b"\x89PNG"):
            return struct.unpack(">II", head[16:24])
        if head.startswith(b"GIF8"):
            return struct.unpack("<HH", head[6:10])
        if head.startswith(b"\xff\xd8"):
            source.seek(2)
            while True:
                mark = source.read(4)
                if len(mark) < 4 or mark[0] != 0xFF:
                    break
                if 0xC0 <= mark[1] <= 0xCF and mark[1] not in (0xC4, 0xC8, 0xCC):
                    height, width = struct.unpack(">HH", source.read(5)[1:])
                    return width, height
                source.seek(struct.unpack(">H", mark[2:])[0] - 2, 1)
    return 1280, 800


def picture(run, shots, width, tallest):
    """The shots of one pass side by side at one height. Returns its HTML and that height."""
    if not shots:
        return None, 0
    # Long pages are cropped to their top, so one of them cannot dwarf the sheet.
    shapes = [max(w / max(h, 1), 0.45) for w, h in (size(run.path(s["file"])) for s in shots)]
    height = min((width - 4 * (len(shots) - 1)) / sum(shapes), tallest)
    images = []
    for shot, shape in zip(shots, shapes):
        kind = os.path.splitext(shot["file"])[1][1:].replace("jpg", "jpeg")
        with open(run.path(shot["file"]), "rb") as source:
            data = base64.b64encode(source.read()).decode()
        images.append(f'<img alt="" style="width:{height * shape:.0f}px;height:{height:.0f}px" src="data:image/{kind};base64,{data}">')
    return f'<div class="shots">{"".join(images)}</div>', height


def row(run, passes, columns, tallest):
    """A row of cards. Returns its HTML and exact height, so the picture can be taken without measuring the page."""
    width = (WIDTH - 2 * EDGE - GAP * (columns - 1)) / columns
    drawn = [picture(run, p["shots"], width, tallest) for p in passes]
    high = max([h for _, h in drawn] + [90])
    cards = []
    for p, (shots, _) in zip(passes, drawn):
        title = f"Pass {p['n']}" if p["n"] else "Start"
        scores = " · ".join(f"{k} {v:g}" for k, v in p["scores"].items())
        judge = {"new": "judge chose it", "old": "judge preferred the old", "tie": "judge saw a tie"}.get(p.get("judge"), "")
        under = html.escape(" · ".join(filter(None, [p["size"], scores, judge])))
        last = " last" if p["n"] == run.data["base"] else ""
        cards.append(f'<div class="card{last}"><div style="height:{high:.0f}px">'
                     f'{shots or f"""<div class="none" style="height:{high:.0f}px">no shot</div>"""}</div>'
                     f'<div class="text"><p class="note"><b>{html.escape(title)}</b> {html.escape(p["note"]) if p["n"] else ""}</p><p class="dim">{under}</p></div></div>')
    return f'<div class="row" style="grid-template-columns:repeat({columns},{width:.2f}px)">{"".join(cards)}</div>', round(high) + 66 + 16


def build(run, out=None):
    """Writes the sheet. Returns the HTML path, and the PNG path when a browser could draw it."""
    line = run.line()
    shown = [p for p in line if p["shots"]]
    first, last = shown[0], shown[-1]
    ends = [first] if first is last else [first, last]
    body, height = [f"<h1>{html.escape(run.data['goal'])}</h1>"], 2 * EDGE + 40
    markup, tall = row(run, ends, 2, 640)
    body.append(markup)
    height += tall
    between = [p for p in line if p not in ends and (p["n"] or p["shots"])]
    columns = 3 if len(between) <= 9 else 4
    for i in range(0, len(between), columns):
        markup, tall = row(run, between[i:i + columns], columns, 300)
        body.append(markup)
        height += tall
    drops = run.data["drops"]
    if drops:
        body.append('<div class="dead"><p><b>Tried and dropped</b></p>' + "".join(f"<p>{html.escape(d['why'])}</p>" for d in drops) + "</div>")
        height += 22 * (len(drops) + 1)

    path = os.path.abspath(out) if out else os.path.join(tempfile.gettempdir(), f"passes-{run.name}.html")
    path = path if path.endswith(".html") else os.path.splitext(path)[0] + ".html"
    with open(path, "w", encoding="utf-8", errors="replace") as page:
        page.write(f'<!doctype html><html lang="en"><meta charset="utf-8"><title>{html.escape(run.data["goal"])}</title>'
                   f"<style>{STYLE}</style>{''.join(body)}</html>")
    png = path[:-5] + ".png"
    return [path, png] if photograph(path, png, height) else [path]


def browser():
    named = os.environ.get("CHROME_PATH")
    apps = [f"/Applications/{n}.app/Contents/MacOS/{n}" for n in MAC] if sys.platform == "darwin" else []
    return named or next((p for p in apps if os.path.exists(p)), None) or next(filter(None, map(shutil.which, BROWSERS)), None)


def photograph(page, png, height):
    tool = browser()
    if not tool:
        return False
    if os.path.exists(png):
        os.unlink(png)
    profile = tempfile.mkdtemp(prefix="passes-browser-")
    try:
        subprocess.run([tool, "--headless=new", "--hide-scrollbars", "--no-first-run", "--disable-extensions", "--mute-audio",
                        "--disable-background-networking", "--force-color-profile=srgb", "--virtual-time-budget=2000", f"--user-data-dir={profile}",
                        f"--window-size={WIDTH},{height}", f"--screenshot={png}", pathlib.Path(page).as_uri()],
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=45)
    except (OSError, subprocess.TimeoutExpired):
        pass
    finally:
        shutil.rmtree(profile, ignore_errors=True)
    return os.path.exists(png)
