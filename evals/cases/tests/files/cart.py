"""Cart pricing. Amounts are integer cents."""

FREE_SHIPPING_FROM = 7500
SHIPPING = 995
MAX_PER_LINE = 20


class CartError(ValueError):
    pass


def add_line(lines, sku, quantity, price):
    """Return new lines with the item added. Repeats merge; quantity is capped per line."""
    if quantity < 1:
        raise CartError("quantity must be at least 1")
    if price < 0:
        raise CartError("price cannot be negative")
    merged = [dict(line) for line in lines]
    for line in merged:
        if line["sku"] == sku and line["price"] == price:
            line["quantity"] = min(line["quantity"] + quantity, MAX_PER_LINE)
            return merged
    merged.append({"sku": sku, "quantity": min(quantity, MAX_PER_LINE), "price": price})
    return merged


def subtotal(lines):
    return sum(line["quantity"] * line["price"] for line in lines)


def discount(lines, coupon=None):
    """10 or more items take 5% off. A coupon replaces that only when it is worth more."""
    amount = subtotal(lines)
    count = sum(line["quantity"] for line in lines)
    bulk = amount * 5 // 100 if count >= 10 else 0
    if not coupon:
        return bulk
    if coupon["kind"] == "percent":
        value = amount * coupon["value"] // 100
    elif coupon["kind"] == "fixed":
        value = min(coupon["value"], amount)
    else:
        raise CartError(f"unknown coupon {coupon['kind']}")
    if amount < coupon.get("minimum", 0):
        value = 0
    return max(bulk, value)


def shipping(lines, coupon=None, pickup=False):
    if pickup or not lines:
        return 0
    paid = subtotal(lines) - discount(lines, coupon)
    return 0 if paid >= FREE_SHIPPING_FROM else SHIPPING


def total(lines, coupon=None, pickup=False, tax_rate=13):
    """Tax applies to goods after the discount and to shipping, rounded half up."""
    taxable = subtotal(lines) - discount(lines, coupon) + shipping(lines, coupon, pickup)
    return taxable + (taxable * tax_rate + 50) // 100
