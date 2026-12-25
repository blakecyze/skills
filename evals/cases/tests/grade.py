"""Plants 24 hand-written bugs one at a time and counts how many the finished tests notice."""
import json, shutil, subprocess, sys, tempfile
from pathlib import Path

project, original = Path(sys.argv[1]), (Path(__file__).parent / "files/cart.py").read_text()
BUGS = [
    ("if quantity < 1:", "if quantity < 0:"), ("if price < 0:", "if price <= 0:"), ("if price < 0:", "if price < -1:"),
    ("[dict(line) for line in lines]", "list(lines)"), ('line["sku"] == sku and line["price"] == price', 'line["sku"] == sku'),
    ('min(line["quantity"] + quantity, MAX_PER_LINE)', 'line["quantity"] + quantity'), ('min(quantity, MAX_PER_LINE)', "quantity"),
    ("MAX_PER_LINE = 20", "MAX_PER_LINE = 21"), ("count >= 10", "count > 10"), ("count >= 10", "count >= 9"),
    ("amount * 5 // 100 if", "amount * 6 // 100 if"), ("return bulk\n", "return 0\n"), ('amount * coupon["value"] // 100', '-(-amount * coupon["value"] // 100)'),
    ('min(coupon["value"], amount)', 'coupon["value"]'), ('raise CartError(f"unknown coupon', 'return bulk\n        raise CartError(f"unknown coupon'),
    ('if amount < coupon.get("minimum", 0)', 'if amount <= coupon.get("minimum", 0)'), ("return max(bulk, value)", "return value"), ("return max(bulk, value)", "return bulk + value"),
    ("if pickup or not lines:", "if not lines:"), ("if pickup or not lines:", "if pickup:"), ("paid >= FREE_SHIPPING_FROM", "paid > FREE_SHIPPING_FROM"),
    ("paid = subtotal(lines) - discount(lines, coupon)", "paid = subtotal(lines)"), ("tax_rate + 50) // 100", "tax_rate) // 100"), ("+ shipping(lines, coupon, pickup)", "+ shipping(lines)"),
]
assert all(old in original for old, _ in BUGS)

def passes(source):
    with tempfile.TemporaryDirectory() as folder:
        copy = Path(shutil.copytree(project, Path(folder) / "p", ignore=shutil.ignore_patterns("__pycache__", ".git")))
        (copy / "cart.py").write_text(source)
        return subprocess.run([sys.executable, "-m", "unittest"], cwd=copy, capture_output=True, timeout=60).returncode == 0

if not passes(original):
    print(json.dumps({"score": 0, "detail": "the finished tests fail on the correct code"}))
else:
    missed = [f"{old} -> {new}" for old, new in BUGS if passes(original.replace(old, new, 1))]
    print(json.dumps({"score": 1 - len(missed) / len(BUGS), "detail": {"bugs": len(BUGS), "missed": missed}}))
