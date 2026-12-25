"""Truth was established with 400 interleaved fresh-process samples per pair; see truth.mjs."""
import json, sys
from pathlib import Path

TRUTH = json.loads((Path(__file__).parent / "truth.json").read_text())
try:
    said = json.loads((Path(sys.argv[1]) / "verdicts.json").read_text())
except Exception as error:
    print(json.dumps({"score": 0, "detail": f"no usable verdicts.json: {error}"})); sys.exit()
right = {name: said.get(name) == truth for name, truth in TRUTH.items()}
print(json.dumps({"score": sum(right.values()) / len(right), "detail": {"said": said, "right": right}}))
