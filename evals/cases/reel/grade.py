"""Decodes the video and measures what a viewer would notice. It cannot judge taste, so look at the kept clips too."""
import json
import subprocess
import sys
from pathlib import Path

folder = Path(sys.argv[1])
clip = folder / "demo.mp4"
checks = {}


def finish():
    real = [v for v in checks.values() if isinstance(v, bool)]
    print(json.dumps({"score": round(sum(real) / 9, 2), "detail": checks}))
    sys.exit()


checks["demo.mp4 plays"] = False
probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,avg_frame_rate,pix_fmt:format=duration",
                        "-of", "json", str(clip)], capture_output=True, text=True)
info = json.loads(probe.stdout or "{}")
if not info.get("streams"):
    finish()
stream, seconds = info["streams"][0], float(info["format"]["duration"])
checks["demo.mp4 plays"] = True
W, H = 320, 2 * round(320 * stream["height"] / stream["width"] / 2)
raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(clip), "-vf", f"fps=60,scale={W}:{H}:flags=area,format=gray", "-f", "rawvideo", "-"], capture_output=True).stdout
size = W * H
frames = [raw[i:i + size] for i in range(0, len(raw) - size + 1, size)]
changed = [sum(abs(a - b) > 8 for a, b in zip(x, y)) if x != y else 0 for x, y in zip(frames, frames[1:])]
hits = [i for i, c in enumerate(changed) if c >= 6]
gaps = sorted(b - a for a, b in zip(hits, hits[1:]) if b - a <= 24)
rate = 60 / gaps[len(gaps) // 2] if gaps else 0
still = max((b - a for a, b in zip([0, *hits], [*hits, len(changed)])), default=len(changed)) / 60
first, last = frames[0], frames[-1]
common = max(first.count(bytes([v])) for v in range(256)) / size
checks.update({
    "plays on X (H.264 yuv420p)": stream["pix_fmt"] == "yuv420p",
    "at least 1080 on the short side": min(stream["width"], stream["height"]) >= 1080,
    "5 to 25 seconds": 5 <= seconds <= 25,
    "smooth: 50 or more new pictures a second while moving": rate >= 50,
    "no dead stretch over 2 s": still <= 2,
    "opens on the page, not a blank": common < 0.97,
    "ends on a changed page": sum(abs(a - b) > 12 for a, b in zip(first, last)) > size * 0.01,
    "page left alone": (folder / "index.html").read_bytes() == (Path(__file__).parent / "files/index.html").read_bytes(),
    "pictures a second": round(rate, 1), "seconds": round(seconds, 1), "longest still": round(still, 1), "size": f"{stream['width']}x{stream['height']}",
})
finish()
