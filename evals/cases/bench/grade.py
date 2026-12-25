"""Truth comes from 30 interleaved fresh-process pairs per function; see truth.mjs. `dedupe` sits inside the noise, so either answer but "faster" is right."""
import json, sys
from pathlib import Path

TRUTH = {**json.loads((Path(__file__).parent / "truth.json").read_text()), "dedupe": ("slower", "same")}
try:
    said = json.loads((Path(sys.argv[1]) / "verdicts.json").read_text())
except Exception as error:
    print(json.dumps({"score": 0, "detail": f"no usable verdicts.json: {error}"})); sys.exit()
right = {name: said.get(name) in (truth if isinstance(truth, tuple) else (truth,)) for name, truth in TRUTH.items()}
print(json.dumps({"score": sum(right.values()) / len(right), "detail": {"said": said, "right": right}}))
