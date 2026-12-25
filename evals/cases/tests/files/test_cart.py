import unittest
from unittest.mock import patch

import cart


class CartTest(unittest.TestCase):
    def setUp(self):
        self.lines = cart.add_line([], "tea", 2, 1000)

    def test_add_line(self):
        self.assertTrue(self.lines)

    def test_add_line_twice(self):
        lines = cart.add_line(self.lines, "tea", 1, 1000)
        self.assertEqual(len(lines), 1)

    def test_subtotal(self):
        self.assertEqual(cart.subtotal(self.lines), 2000)

    def test_discount(self):
        self.assertIsNotNone(cart.discount(self.lines))

    def test_discount_with_coupon(self):
        result = cart.discount(self.lines, {"kind": "percent", "value": 10})
        self.assertGreater(result, 0)

    def test_shipping(self):
        self.assertGreaterEqual(cart.shipping(self.lines), 0)

    def test_total(self):
        with patch("cart.shipping", return_value=0), patch("cart.discount", return_value=0):
            self.assertGreater(cart.total(self.lines), 2000)


if __name__ == "__main__":
    unittest.main()
